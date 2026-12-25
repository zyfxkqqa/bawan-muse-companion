import { defineAction, z, type Ctx } from "@hatch/space-sdk";
import { asc, eq, sql } from "drizzle-orm";
import * as schema from "./schema";
import {
  MIGRATION_ID, getState, markStale, setState, sha256Hex,
} from "./shared";
import { loadManifest, saveManifest, syncManifestMutable } from "./manifest";
import { deleteRow, getRow, imageInput, insertRow, updateRow, uploadImage } from "./crud";
import { characterDocOut } from "./role";
import { photoOut, photoToOut } from "./pilot";

// 主人自改动作集：七页签全部增删改（复用 crud 底座同步清单/映射/核对过期）。
// 删除类只删行与映射、blob 保留；相册先移回收站，回收站里可彻底删除（真删行+图片文件，不可恢复）。

const okOut = z.object({ ok: z.literal(true) });
const idOut = z.object({ id: z.number() });
export const backupSettingsOut = z.object({
  autoEnabled: z.boolean(),
  destination: z.enum(["drive", "local"]),
  folder: z.string().trim().max(160),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "时间格式要像 03:00"),
  retentionDays: z.number().int().min(1, "保留天数至少 1 天").max(365, "保留天数最多 365 天"),
});

async function stale(ctx: Ctx, scopes: ("pilot" | "core" | "media")[]) {
  await markStale(ctx, scopes);
  ctx.invalidateQueries();
}

export const manageActions = {
  // ---- 角色面板：关联记忆 ----
  memory_save: defineAction({
    description: "新增或编辑一条关联记忆（分类+内容），保存后同步清单。",
    request: z.object({
      id: z.number().int().optional(),
      category: z.string().trim().min(1, "分类不能为空").max(40),
      text: z.string().trim().min(1, "记忆内容不能为空").max(1000),
    }),
    response: idOut,
    async handler(ctx, args) {
      const now = Date.now();
      if (args.id) {
        await updateRow(ctx, "memories", args.id, {
          category: args.category, text: args.text, sourceUpdatedAt: now,
        });
        await stale(ctx, ["core"]);
        return { id: args.id };
      }
      const r = await insertRow(ctx, "memories", {
        category: args.category, text: args.text, sourceUpdatedAt: now,
      });
      await stale(ctx, ["core"]);
      return { id: r.id };
    },
  }),
  memory_delete: defineAction({
    description: "删除一条关联记忆（行与映射一并移除，同步清单）。",
    request: z.object({ id: z.number().int() }),
    response: okOut,
    async handler(ctx, args): Promise<z.infer<typeof okOut>> {
      await deleteRow(ctx, "memories", args.id);
      await stale(ctx, ["core"]);
      return { ok: true };
    },
  }),

  // ---- 角色面板：状态足迹 ----
  history_delete: defineAction({
    description: "删除一条状态足迹记录，同步清单。",
    request: z.object({ id: z.number().int() }),
    response: okOut,
    async handler(ctx, args): Promise<z.infer<typeof okOut>> {
      await deleteRow(ctx, "history", args.id);
      await stale(ctx, ["core"]);
      return { ok: true };
    },
  }),
  history_clear: defineAction({
    description: "清空全部状态足迹记录（行/映射/清单同步移除）。",
    request: z.object({}),
    response: z.object({ deleted: z.number() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.characterHistory)
        .where(eq(schema.characterHistory.migrationId, MIGRATION_ID));
      for (const r of rows) await deleteRow(ctx, "history", r.id);
      await stale(ctx, ["core"]);
      return { deleted: rows.length };
    },
  }),

  // ---- 角色面板：参考图 ----
  ref_add: defineAction({
    description: "新增一张参考图（上传图片+说明，可设为当前服装参考）。",
    request: z.object({
      caption: z.string().trim().min(1, "说明不能为空").max(120),
      scope: z.enum(["current", "default"]).default("default"),
      image: imageInput,
    }),
    response: idOut,
    async handler(ctx, args) {
      const up = await uploadImage(ctx, "refs", args.image);
      if (args.scope === "current") await demoteRefs(ctx);
      const r = await insertRow(ctx, "refs", {
        scope: args.scope, kind: "upload", blobKey: up.key, assetKey: null,
        caption: args.caption, sourceCreatedAt: Date.now(),
      });
      await stale(ctx, ["core"]);
      return { id: r.id };
    },
  }),
  ref_set_current: defineAction({
    description: "把一张参考图设为当前服装参考（其余自动降为常服参考）。",
    request: z.object({ id: z.number().int() }),
    response: okOut,
    async handler(ctx, args): Promise<z.infer<typeof okOut>> {
      await getRow(ctx, "refs", args.id);
      await demoteRefs(ctx);
      await updateRow(ctx, "refs", args.id, { scope: "current" });
      await stale(ctx, ["core"]);
      return { ok: true };
    },
  }),
  ref_replace_image: defineAction({
    description: "替换一张参考图的图片（可同时改说明），旧图 blob 保留可恢复。",
    request: z.object({
      id: z.number().int(),
      caption: z.string().trim().min(1).max(120).optional(),
      image: imageInput,
    }),
    response: okOut,
    async handler(ctx, args): Promise<z.infer<typeof okOut>> {
      await getRow(ctx, "refs", args.id);
      const up = await uploadImage(ctx, "refs", args.image);
      await updateRow(ctx, "refs", args.id, {
        blobKey: up.key, assetKey: null,
        ...(args.caption ? { caption: args.caption } : {}),
      });
      await stale(ctx, ["core"]);
      return { ok: true };
    },
  }),
  ref_delete: defineAction({
    description: "删除一张参考图（行与映射移除，图片 blob 保留）。",
    request: z.object({ id: z.number().int() }),
    response: okOut,
    async handler(ctx, args): Promise<z.infer<typeof okOut>> {
      await deleteRow(ctx, "refs", args.id);
      await stale(ctx, ["core"]);
      return { ok: true };
    },
  }),

  // ---- 声音：参数 / 预设 / 生成记录 ----
  voice_params_save: defineAction({
    description: "保存声音参数（模型/语速/音量等现有参数逐项修改），同步清单。",
    request: z.object({
      params: z.record(z.string().max(60),
        z.union([z.string().max(120), z.number(), z.boolean()])),
    }),
    response: z.object({
      params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [settings] = await db.select().from(schema.voiceSettings)
        .where(eq(schema.voiceSettings.migrationId, MIGRATION_ID));
      if (!settings) throw new Error("声音参数尚未导入，先去「备份」页导入核心域");
      const current = JSON.parse(settings.paramsJson) as Record<string, unknown>;
      // 只改已有参数键，不凭空新增未知键
      const merged: Record<string, string | number | boolean> = {};
      for (const [k, v] of Object.entries(current)) {
        const next = args.params[k];
        merged[k] = (next === undefined ? v : next) as string | number | boolean;
        if (typeof merged[k] === "number" && !Number.isFinite(merged[k] as number)) {
          throw new Error(`参数 ${k} 不是有效数字`);
        }
      }
      const paramsJson = JSON.stringify(merged);
      const sha = await sha256Hex(paramsJson);
      await updateRow(ctx, "voiceSettings", settings.id, {
        paramsJson, sourceSettingsSha256: sha,
      });
      await stale(ctx, ["core"]);
      return { params: merged };
    },
  }),
  voice_preset_save: defineAction({
    description: "新增或编辑一个声音预设（名称/试听文本/绑定声线，参数取当前声音参数快照）。",
    request: z.object({
      id: z.number().int().optional(),
      name: z.string().trim().min(1, "预设名称不能为空").max(60),
      text: z.string().trim().max(500).default(""),
      voiceId: z.number().int().optional(),
    }),
    response: idOut,
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      let voiceSourceId: number | null = null;
      let voiceTitle = "";
      if (args.voiceId) {
        const [v] = await db.select().from(schema.voices)
          .where(eq(schema.voices.id, args.voiceId));
        if (!v) throw new Error("所选声线不存在");
        voiceSourceId = v.sourceId;
        voiceTitle = v.title;
      }
      if (args.id) {
        await updateRow(ctx, "voicePresets", args.id, {
          name: args.name, text: args.text,
          ...(args.voiceId ? { voiceSourceId, voiceTitle } : {}),
        });
        await stale(ctx, ["core"]);
        return { id: args.id };
      }
      const [settings] = await db.select().from(schema.voiceSettings)
        .where(eq(schema.voiceSettings.migrationId, MIGRATION_ID));
      const r = await insertRow(ctx, "voicePresets", {
        name: args.name, paramsJson: settings?.paramsJson ?? "{}",
        voiceSourceId, voiceTitle, text: args.text,
        sourceCreatedAt: Date.now(),
      });
      await stale(ctx, ["core"]);
      return { id: r.id };
    },
  }),
  voice_preset_delete: defineAction({
    description: "删除一个声音预设，同步清单。",
    request: z.object({ id: z.number().int() }),
    response: okOut,
    async handler(ctx, args): Promise<z.infer<typeof okOut>> {
      await deleteRow(ctx, "voicePresets", args.id);
      await stale(ctx, ["core"]);
      return { ok: true };
    },
  }),
  voice_clip_delete: defineAction({
    description: "删除一条生成记录（行与映射移除，音频 blob 保留）。",
    request: z.object({ id: z.number().int() }),
    response: okOut,
    async handler(ctx, args): Promise<z.infer<typeof okOut>> {
      await deleteRow(ctx, "clips", args.id);
      await stale(ctx, ["media"]);
      return { ok: true };
    },
  }),

  // ---- 衣橱：服装 / 资产库 ----
  outfit_save: defineAction({
    description: "新增收录或编辑一套服装（名称/组成/场景/备注/夸过/常服，可上传或替换图片）。",
    request: z.object({
      id: z.number().int().optional(),
      name: z.string().trim().min(1, "服装名称不能为空").max(80),
      pieces: z.string().trim().max(500).default(""),
      occasion: z.string().trim().max(60).default(""),
      note: z.string().trim().max(500).default(""),
      praised: z.boolean().default(false),
      isDefault: z.boolean().default(false),
      image: imageInput.optional(),
    }),
    response: idOut,
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const photo = args.image ? await uploadImage(ctx, "wardrobe", args.image) : null;
      if (args.isDefault) {
        const rows = await db.select().from(schema.outfits)
          .where(eq(schema.outfits.migrationId, MIGRATION_ID));
        for (const r of rows) {
          if (r.isDefault && r.id !== args.id) {
            await updateRow(ctx, "outfits", r.id, { isDefault: false });
          }
        }
      }
      const fields = {
        name: args.name, pieces: args.pieces, occasion: args.occasion,
        note: args.note, praised: args.praised, isDefault: args.isDefault,
        ...(photo ? { photoBlobKey: photo.key, photoSha256: photo.sha256 } : {}),
      };
      if (args.id) {
        await updateRow(ctx, "outfits", args.id, fields);
        await stale(ctx, ["core"]);
        return { id: args.id };
      }
      const r = await insertRow(ctx, "outfits", {
        ...fields, photosJson: "[]",
        photoBlobKey: photo?.key ?? null, photoSha256: photo?.sha256 ?? null,
        isCurrent: false, isFavorite: false, genPrompt: null,
        sourceCreatedAt: Date.now(),
      });
      await stale(ctx, ["core"]);
      return { id: r.id };
    },
  }),
  outfit_delete: defineAction({
    description: "删除一套服装；若删的是当前穿着，自动把下一套设为当前穿着。",
    request: z.object({ id: z.number().int() }),
    response: z.object({ ok: z.literal(true), promoted: z.string().nullable() }),
    async handler(ctx, args): Promise<{ ok: true; promoted: string | null }> {
      const db = ctx.db<typeof schema>();
      const row = await getRow(ctx, "outfits", args.id);
      await deleteRow(ctx, "outfits", args.id);
      let promoted: string | null = null;
      if (row.isCurrent === true) {
        const rest = await db.select().from(schema.outfits)
          .where(eq(schema.outfits.migrationId, MIGRATION_ID))
          .orderBy(asc(schema.outfits.sourceId));
        const next = rest[0];
        if (next) {
          await updateRow(ctx, "outfits", next.id, { isCurrent: true });
          promoted = next.name;
        }
      }
      await stale(ctx, ["core"]);
      return { ok: true, promoted };
    },
  }),
  library_save: defineAction({
    description: "新增或编辑一件资产库单品（类型/名称/备注/标签，可上传或替换图片）。",
    request: z.object({
      id: z.number().int().optional(),
      type: z.string().trim().min(1, "类型不能为空").max(40),
      name: z.string().trim().min(1, "名称不能为空").max(80),
      note: z.string().trim().max(500).default(""),
      tags: z.array(z.string().trim().min(1).max(30)).max(12).default([]),
      image: imageInput.optional(),
    }),
    response: idOut,
    async handler(ctx, args) {
      const photo = args.image ? await uploadImage(ctx, "wardrobe-library", args.image) : null;
      const fields = {
        type: args.type, name: args.name, note: args.note,
        tagsJson: JSON.stringify(args.tags),
        ...(photo ? { blobKey: photo.key, blobSha256: photo.sha256 } : {}),
      };
      if (args.id) {
        await updateRow(ctx, "library", args.id, fields);
        await stale(ctx, ["core"]);
        return { id: args.id };
      }
      const r = await insertRow(ctx, "library", {
        ...fields, blobKey: photo?.key ?? null, blobSha256: photo?.sha256 ?? null,
        genPrompt: null, sourceCreatedAt: Date.now(),
      });
      await stale(ctx, ["core"]);
      return { id: r.id };
    },
  }),
  library_delete: defineAction({
    description: "删除一件资产库单品（行与映射移除，图片 blob 保留）。",
    request: z.object({ id: z.number().int() }),
    response: okOut,
    async handler(ctx, args): Promise<z.infer<typeof okOut>> {
      await deleteRow(ctx, "library", args.id);
      await stale(ctx, ["core"]);
      return { ok: true };
    },
  }),

  // ---- 相册：上传 / 编辑 / 封面 / 回收站 ----
  album_save: defineAction({
    description: "上传新增或编辑一张相册照片（标题/备注/分类；新增必须带图片）。",
    request: z.object({
      id: z.number().int().optional(),
      title: z.string().trim().min(1, "标题不能为空").max(120),
      note: z.string().trim().max(500).default(""),
      category: z.enum(["work", "daily", "out"]).default("daily"),
      image: imageInput.optional(),
    }),
    response: idOut,
    async handler(ctx, args) {
      if (args.id) {
        await updateRow(ctx, "photos", args.id, {
          title: args.title, note: args.note, category: args.category,
        });
        await stale(ctx, ["pilot", "media"]);
        return { id: args.id };
      }
      if (!args.image) throw new Error("新增照片要先选一张图片");
      const up = await uploadImage(ctx, "album", args.image);
      const db = ctx.db<typeof schema>();
      const live = await db.select().from(schema.photos)
        .where(eq(schema.photos.migrationId, MIGRATION_ID));
      const r = await insertRow(ctx, "photos", {
        sourcePhotoKey: `user-${Date.now()}`,
        title: args.title, note: args.note, category: args.category,
        mediaType: "photo", mimeType: args.image.mimeType,
        blobKey: up.key, blobSha256: up.sha256,
        trashed: 0, isFavorite: false,
        isCover: !live.some((p) => p.isCover && p.trashed === 0),
        sourceCreatedAt: Date.now(),
      });
      await stale(ctx, ["pilot", "media"]);
      return { id: r.id };
    },
  }),
  album_set_cover: defineAction({
    description: "把一张照片设为相册封面（封面唯一，首屏同步）。",
    request: z.object({ id: z.number().int() }),
    response: okOut,
    async handler(ctx, args): Promise<z.infer<typeof okOut>> {
      const row = await getRow(ctx, "photos", args.id);
      if (Number(row.trashed) !== 0) throw new Error("回收站里的照片不能设为封面，先恢复它");
      if (row.mediaType === "video") throw new Error("视频不能设为封面，选一张照片作封面");
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.photos)
        .where(eq(schema.photos.migrationId, MIGRATION_ID));
      for (const r of rows) {
        const want = r.id === args.id;
        if (r.isCover !== want) await updateRow(ctx, "photos", r.id, { isCover: want });
      }
      const manifest = await loadManifest(ctx);
      if (manifest) {
        manifest.pilotPhotoSourceId = Number(row.sourceId);
        await saveManifest(ctx, manifest);
      }
      await stale(ctx, ["pilot", "media"]);
      return { ok: true };
    },
  }),
  album_trash: defineAction({
    description: "把一张照片移入回收站（可恢复）；若移的是封面，自动把下一张设为封面。",
    request: z.object({ id: z.number().int() }),
    response: z.object({ ok: z.literal(true), promotedCover: z.string().nullable() }),
    async handler(ctx, args): Promise<{ ok: true; promotedCover: string | null }> {
      const row = await getRow(ctx, "photos", args.id);
      await updateRow(ctx, "photos", args.id, { trashed: 1, isCover: false });
      let promotedCover: string | null = null;
      if (row.isCover === true) {
        const db = ctx.db<typeof schema>();
        const rest = (await db.select().from(schema.photos)
          .where(eq(schema.photos.migrationId, MIGRATION_ID))
          .orderBy(asc(schema.photos.sourceId)))
          .filter((p) => p.trashed === 0 && p.mediaType !== "video");
        const next = rest[0];
        if (next) {
          await updateRow(ctx, "photos", next.id, { isCover: true });
          promotedCover = next.title;
          const manifest = await loadManifest(ctx);
          if (manifest) {
            manifest.pilotPhotoSourceId = next.sourceId;
            await saveManifest(ctx, manifest);
          }
        }
      }
      await stale(ctx, ["pilot", "media"]);
      return { ok: true, promotedCover };
    },
  }),
  album_restore: defineAction({
    description: "把回收站里的一张照片恢复到相册。",
    request: z.object({ id: z.number().int() }),
    response: okOut,
    async handler(ctx, args): Promise<z.infer<typeof okOut>> {
      await updateRow(ctx, "photos", args.id, { trashed: 0 });
      await stale(ctx, ["pilot", "media"]);
      return { ok: true };
    },
  }),
  album_trash_list: defineAction({
    description: "列出回收站里的照片（可恢复，也可彻底删除真删不可恢复）。",
    request: z.object({}),
    response: z.object({ photos: z.array(photoOut) }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = (await db.select().from(schema.photos)
        .where(eq(schema.photos.migrationId, MIGRATION_ID))
        .orderBy(asc(schema.photos.sourceId)))
        .filter((p) => p.trashed !== 0);
      return { photos: await Promise.all(rows.map((r) => photoToOut(ctx, r))) };
    },
  }),
  album_purge: defineAction({
    description: "彻底删除回收站里的一张照片：真删行/映射/清单与原图+缩略图文件（仍被别处引用的文件保留），删后不可恢复；不在回收站的照片拒绝。",
    request: z.object({ id: z.number().int() }),
    response: z.object({
      ok: z.literal(true), title: z.string(),
      blobsDeleted: z.number(), blobsKept: z.number(),
    }),
    async handler(ctx, args): Promise<{
      ok: true; title: string; blobsDeleted: number; blobsKept: number;
    }> {
      const db = ctx.db<typeof schema>();
      const [photo] = await db.select().from(schema.photos)
        .where(eq(schema.photos.id, args.id));
      if (!photo || photo.migrationId !== MIGRATION_ID) {
        throw new Error("照片不存在（可能已被彻底删除）");
      }
      if (photo.trashed === 0) {
        throw new Error("这张照片不在回收站，先移入回收站再彻底删除");
      }
      const keys = [...new Set(
        [photo.blobKey, photo.thumbBlobKey].filter((k): k is string => !!k),
      )];
      await deleteRow(ctx, "photos", args.id);
      // 图片文件：确认没有其它行再引用才真删，避免误删共用文件
      let blobsDeleted = 0;
      let blobsKept = 0;
      const deletedKeys: string[] = [];
      for (const key of keys) {
        const refs = await db.all<{ n: number }>(sql`
          SELECT
            (SELECT count(*) FROM photos WHERE blob_key = ${key} OR thumb_blob_key = ${key})
            + (SELECT count(*) FROM scenes WHERE image_blob_key = ${key})
            + (SELECT count(*) FROM character_ref_images WHERE blob_key = ${key})
            + (SELECT count(*) FROM outfits WHERE photo_blob_key = ${key})
            + (SELECT count(*) FROM wardrobe_library WHERE blob_key = ${key})
            + (SELECT count(*) FROM voices WHERE sample_key = ${key})
            + (SELECT count(*) FROM voice_clips WHERE blob_key = ${key})
            AS n`);
        if (Number(refs[0]?.n ?? 0) > 0) { blobsKept += 1; continue; }
        await ctx.blobs.delete(key);
        const head = await ctx.blobs.head(key).catch(() => null);
        if (head) throw new Error(`照片行已删，但图片文件 ${key} 删除后仍在，请重试彻底删除`);
        blobsDeleted += 1;
        deletedKeys.push(key);
      }
      // 清单媒体表与示例封面指针同步（删的是示例封面则指向现封面或清空）
      const manifest = await loadManifest(ctx);
      if (manifest) {
        manifest.media = manifest.media.filter((m) => !deletedKeys.includes(m.key));
        if (manifest.pilotPhotoSourceId === photo.sourceId) {
          const rest = (await db.select().from(schema.photos)
            .where(eq(schema.photos.migrationId, MIGRATION_ID))
            .orderBy(asc(schema.photos.sourceId)))
            .filter((p) => p.trashed === 0);
          manifest.pilotPhotoSourceId =
            rest.find((p) => p.isCover)?.sourceId ?? rest[0]?.sourceId ?? null;
        }
        await saveManifest(ctx, manifest);
      }
      await stale(ctx, ["pilot", "media"]);
      return { ok: true, title: photo.title, blobsDeleted, blobsKept };
    },
  }),

  // ---- 场景 ----
  scene_save: defineAction({
    description: "新增或编辑一个场景（名称/分类/描述氛围，可上传或替换场景图）。",
    request: z.object({
      id: z.number().int().optional(),
      name: z.string().trim().min(1, "场景名称不能为空").max(80),
      category: z.enum(["家里", "办公室", "外出"]),
      description: z.string().trim().max(1000).default(""),
      image: imageInput.optional(),
    }),
    response: idOut,
    async handler(ctx, args) {
      const photo = args.image ? await uploadImage(ctx, "scenes", args.image) : null;
      const fields = {
        name: args.name, category: args.category, description: args.description,
        ...(photo ? { imageBlobKey: photo.key, imageSha256: photo.sha256 } : {}),
      };
      if (args.id) {
        await updateRow(ctx, "scenes", args.id, fields);
        await stale(ctx, ["pilot"]);
        return { id: args.id };
      }
      const r = await insertRow(ctx, "scenes", {
        ...fields, imageBlobKey: photo?.key ?? null,
        imageSha256: photo?.sha256 ?? null, genPrompt: null,
        isFavorite: false, sourceCreatedAt: Date.now(),
      });
      await stale(ctx, ["pilot"]);
      return { id: r.id };
    },
  }),
  scene_delete: defineAction({
    description: "删除一个场景（行与映射移除，场景图 blob 保留）。",
    request: z.object({ id: z.number().int() }),
    response: okOut,
    async handler(ctx, args): Promise<z.infer<typeof okOut>> {
      await deleteRow(ctx, "scenes", args.id);
      await stale(ctx, ["pilot"]);
      return { ok: true };
    },
  }),
  scene_set_location: defineAction({
    description: "把场景设为她当前地点（同步角色面板「她此刻」位置）。",
    request: z.object({ id: z.number().int() }),
    response: z.object({ location: z.string() }),
    async handler(ctx, args) {
      const scene = await getRow(ctx, "scenes", args.id);
      const db = ctx.db<typeof schema>();
      const [profile] = await db.select().from(schema.characterProfile)
        .where(eq(schema.characterProfile.migrationId, MIGRATION_ID));
      if (!profile) throw new Error("角色档案尚未导入");
      const parsed = characterDocOut.safeParse(JSON.parse(profile.docJson) as unknown);
      if (!parsed.success) throw new Error("角色档案格式异常，未做任何修改");
      const now = Date.now();
      const location = String(scene.name);
      const nextDoc = {
        ...parsed.data, location,
        statusUpdatedAt: new Date(now).toISOString(),
        updatedAt: new Date(now).toISOString(),
      };
      const docJson = JSON.stringify(nextDoc);
      const docSha256 = await sha256Hex(docJson);
      await db.update(schema.characterProfile)
        .set({ docJson, docSha256, sourceUpdatedAt: now })
        .where(eq(schema.characterProfile.id, profile.id));
      await syncManifestMutable(ctx, "profile", profile.sourceId, {
        docJson, docSha256, sourceUpdatedAt: now,
      });
      await stale(ctx, ["core"]);
      return { location };
    },
  }),

  // ---- 故事 ----
  story_save: defineAction({
    description: "新增或编辑一条故事支线（标题/场景/时间/穿着/氛围/设定/开场/偏好/标签/状态）。",
    request: z.object({
      id: z.number().int().optional(),
      title: z.string().trim().min(1, "故事标题不能为空").max(120),
      scene: z.string().trim().max(120).default(""),
      time: z.string().trim().max(60).default(""),
      outfit: z.string().trim().max(120).default(""),
      mood: z.string().trim().max(120).default(""),
      setting: z.string().trim().max(2000).default(""),
      opening: z.string().trim().max(2000).default(""),
      preferences: z.string().trim().max(1000).default(""),
      tags: z.array(z.string().trim().min(1).max(30)).max(12).default([]),
      status: z.enum(["ready", "ongoing", "done"]).default("ready"),
    }),
    response: idOut,
    async handler(ctx, args) {
      const now = Date.now();
      const fields = {
        title: args.title, scene: args.scene, time: args.time,
        outfit: args.outfit, mood: args.mood, setting: args.setting,
        opening: args.opening, preferences: args.preferences,
        tagsJson: JSON.stringify(args.tags), status: args.status,
        sourceUpdatedAt: now,
      };
      if (args.id) {
        await updateRow(ctx, "stories", args.id, fields);
        await stale(ctx, ["core"]);
        return { id: args.id };
      }
      const r = await insertRow(ctx, "stories", {
        ...fields, isFavorite: false, openCount: 0,
        lastOpenedAt: null, sideChatTitle: null, sourceCreatedAt: now,
      });
      await stale(ctx, ["core"]);
      return { id: r.id };
    },
  }),
  story_delete: defineAction({
    description: "删除一条故事支线及其旁聊开启状态记录，同步清单（已开的旁聊本身不删）。",
    request: z.object({ id: z.number().int() }),
    response: okOut,
    async handler(ctx, args): Promise<z.infer<typeof okOut>> {
      await deleteRow(ctx, "stories", args.id);
      await setState(ctx, `story_chat:${args.id}`, "[]");
      await setState(ctx, `story_state:${args.id}`, "");
      await setState(ctx, `story_branch:${args.id}`, "");
      await setState(ctx, `story_branch_package:${args.id}`, "");
      await stale(ctx, ["core"]);
      return { ok: true };
    },
  }),

};

type BackupSettings = z.infer<typeof backupSettingsOut>;
const BACKUP_DEFAULTS: BackupSettings = {
  autoEnabled: false, destination: "drive", folder: "", time: "03:00",
  retentionDays: 30,
};
export async function loadBackupSettings(ctx: Ctx): Promise<BackupSettings> {
  const raw = await getState(ctx, "backup_settings");
  if (raw) {
    const parsed = backupSettingsOut.safeParse(JSON.parse(raw) as unknown);
    if (parsed.success) return parsed.data;
  }
  // 未保存过设置时，默认值从角色附加规则的备份条文案读（文件夹/时间/保留天数），
  // 与规则口径一致；自动开关保持关，主人自己在备份页开。
  const db = ctx.db<typeof schema>();
  const [profile] = await db.select().from(schema.characterProfile)
    .where(eq(schema.characterProfile.migrationId, MIGRATION_ID));
  const doc = profile
    ? characterDocOut.safeParse(JSON.parse(profile.docJson) as unknown) : null;
  const rule = doc?.success
    ? doc.data.rules.find((r) => /备份/.test(r.label + r.detail)) : undefined;
  if (!rule) return BACKUP_DEFAULTS;
  const text = `${rule.label} ${rule.detail}`;
  const folder = text.match(/「([^」]+)」/)?.[1] ?? BACKUP_DEFAULTS.folder;
  const timeMatch = text.match(/(\d{1,2}):(\d{2})/);
  const time = timeMatch
    ? `${String(Number(timeMatch[1])).padStart(2, "0")}:${timeMatch[2]}`
    : BACKUP_DEFAULTS.time;
  const retention = Number(text.match(/保留\s*(\d+)\s*天/)?.[1] ?? BACKUP_DEFAULTS.retentionDays);
  return {
    ...BACKUP_DEFAULTS, folder, time,
    retentionDays: retention >= 1 && retention <= 365 ? retention : BACKUP_DEFAULTS.retentionDays,
    destination: /Drive/i.test(text) ? "drive" : BACKUP_DEFAULTS.destination,
  };
}

async function demoteRefs(ctx: Ctx) {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.characterRefImages)
    .where(eq(schema.characterRefImages.migrationId, MIGRATION_ID));
  for (const r of rows) {
    if (r.scope === "current") await updateRow(ctx, "refs", r.id, { scope: "default" });
  }
}
