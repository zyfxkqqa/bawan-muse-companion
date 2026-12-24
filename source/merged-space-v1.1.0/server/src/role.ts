import { defineAction, z, type Ctx } from "@hatch/space-sdk";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import * as schema from "./schema";
import { MIGRATION_ID, markStale, sha256Hex } from "./shared";
import { syncManifestMutable } from "./manifest";
import { photoOut, photoToOut } from "./pilot";

// 角色域：档案 doc 原文 + 记忆/足迹/参考图；当前穿着/声线只读引用衣橱/声音。
// 名字等资料全部读档案 doc，源码不写死任何实例内容。
export const characterDocOut = z.object({
  name: z.string(), gender: z.string(), age: z.number(), height: z.string(),
  birthday: z.string(), city: z.string(), timezone: z.string(), role: z.string(),
  callUser: z.string(), personality: z.string(), appearance: z.string(),
  defaultOutfit: z.string(), outfit: z.string(), voice: z.string(),
  speakingStyle: z.string(), likes: z.string(), dislikes: z.string(),
  relationship: z.string(), statusNote: z.string(), location: z.string(),
  mood: z.string(), activity: z.string(), expression: z.string(),
  statusUpdatedAt: z.string(),
  traits: z.array(z.object({ label: z.string(), value: z.number() })),
  proactiveEnabled: z.boolean(), proactiveLevel: z.number(),
  proactiveStartHour: z.number(), proactiveEndHour: z.number(),
  proactiveVoice: z.boolean(), proactiveSelfie: z.boolean(),
  proactiveDailyShare: z.boolean(), proactiveAffection: z.boolean(),
  proactiveNote: z.string(), lastProactiveAt: z.string(), nextProactiveAt: z.string(),
  firstPersonView: z.boolean(), nsfwMode: z.boolean(), autoSync: z.boolean(),
  rules: z.array(z.object({
    id: z.string(), label: z.string(), detail: z.string(), enabled: z.boolean(),
  })),
  updatedAt: z.string(),
});



export type CharacterDoc = {
  name?: string; location?: string;
  rules?: { id: string; label: string; detail: string; enabled: boolean }[];
};
export function parseDoc(json: string | undefined): CharacterDoc {
  if (!json) return {};
  try { return JSON.parse(json) as CharacterDoc; } catch { return {}; }
}

export const roleActions = {
  character_get: defineAction({
    description: "返回角色档案、关联记忆、状态足迹、参考图，并只读引用衣橱当前穿着与声音当前声线。",
    request: z.object({}),
    response: z.object({
      doc: characterDocOut.nullable(),
      memories: z.array(z.object({
        id: z.number(), sourceId: z.number(), category: z.string(),
        text: z.string(), sourceUpdatedAt: z.number(),
      })),
      history: z.array(z.object({
        id: z.number(), sourceId: z.number(), location: z.string(), mood: z.string(),
        activity: z.string(), outfit: z.string(), note: z.string(),
        sourceCreatedAt: z.number(),
      })),
      refImages: z.array(z.object({
        id: z.number(), sourceId: z.number(), scope: z.string(), kind: z.string(),
        assetKey: z.string().nullable(), caption: z.string(), sourceCreatedAt: z.number(),
      })),
      currentOutfit: z.object({
        id: z.number(), sourceId: z.number(), name: z.string(),
      }).nullable(),
      currentVoice: z.object({
        id: z.number(), sourceId: z.number(), title: z.string(),
        service: z.string(), refId: z.string(),
      }).nullable(),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const [profile] = await db.select().from(schema.characterProfile)
        .where(eq(schema.characterProfile.migrationId, MIGRATION_ID));
      const memories = await db.select().from(schema.characterMemories)
        .where(eq(schema.characterMemories.migrationId, MIGRATION_ID))
        .orderBy(asc(schema.characterMemories.sourceId));
      const history = await db.select().from(schema.characterHistory)
        .where(eq(schema.characterHistory.migrationId, MIGRATION_ID))
        .orderBy(desc(schema.characterHistory.sourceCreatedAt));
      const refs = await db.select().from(schema.characterRefImages)
        .where(eq(schema.characterRefImages.migrationId, MIGRATION_ID))
        .orderBy(asc(schema.characterRefImages.sourceId));
      const [currentOutfit] = await db.select().from(schema.outfits)
        .where(and(eq(schema.outfits.migrationId, MIGRATION_ID), eq(schema.outfits.isCurrent, true)));
      const [currentVoice] = await db.select().from(schema.voices)
        .where(and(eq(schema.voices.migrationId, MIGRATION_ID), eq(schema.voices.isCurrent, true)));
      let doc: z.infer<typeof characterDocOut> | null = null;
      if (profile) {
        const parsed = characterDocOut.safeParse(JSON.parse(profile.docJson) as unknown);
        doc = parsed.success ? parsed.data : null;
      }
      return {
        doc,
        memories: memories.map((m) => ({
          id: m.id, sourceId: m.sourceId, category: m.category,
          text: m.text, sourceUpdatedAt: m.sourceUpdatedAt,
        })),
        history: history.map((h) => ({
          id: h.id, sourceId: h.sourceId, location: h.location, mood: h.mood,
          activity: h.activity, outfit: h.outfit, note: h.note,
          sourceCreatedAt: h.sourceCreatedAt,
        })),
        refImages: refs.map((r) => ({
          id: r.id, sourceId: r.sourceId, scope: r.scope, kind: r.kind,
          assetKey: r.assetKey, caption: r.caption, sourceCreatedAt: r.sourceCreatedAt,
        })),
        currentOutfit: currentOutfit
          ? { id: currentOutfit.id, sourceId: currentOutfit.sourceId, name: currentOutfit.name }
          : null,
        currentVoice: currentVoice
          ? {
              id: currentVoice.id, sourceId: currentVoice.sourceId,
              title: currentVoice.title, service: currentVoice.service, refId: currentVoice.refId,
            }
          : null,
      };
    },
  }),

  // 首屏唯一请求：封面 + 角色概要（不含规则全文）+ 当前穿着/声线 + 七页签计数。
  // 规则/记忆/足迹/参考图改 character_section 按需分页拉取，首屏不再一次全拉。
  home_summary: defineAction({
    description: "首屏概要（单请求）：相册封面、角色概要（不含规则全文）、当前穿着/声线、七页签计数与缩略图齐全标志。",
    request: z.object({}),
    response: z.object({
      doc: characterDocOut.nullable(),
      cover: photoOut.nullable(),
      currentOutfit: z.object({ id: z.number(), name: z.string() }).nullable(),
      currentVoice: z.object({
        id: z.number(), title: z.string(), service: z.string(),
      }).nullable(),
      counts: z.object({
        scenes: z.number(), photos: z.number(), outfits: z.number(),
        stories: z.number(), voices: z.number(), memories: z.number(),
        history: z.number(), refImages: z.number(), rules: z.number(),
        rulesEnabled: z.number(), library: z.number(), clips: z.number(),
        favorites: z.number(), coverCount: z.number(),
      }),
      thumbsComplete: z.boolean(),
    }),
    async handler(ctx: Ctx) {
      const db = ctx.db<typeof schema>();
      // 单 SQL 计数 + 并行查询，首屏概要不串行打十几次库
      const countSql = sql`SELECT
        (SELECT count(*) FROM scenes WHERE migration_id = ${MIGRATION_ID}) AS scenes,
        (SELECT count(*) FROM outfits WHERE migration_id = ${MIGRATION_ID}) AS outfits,
        (SELECT count(*) FROM stories WHERE migration_id = ${MIGRATION_ID}) AS stories,
        (SELECT count(*) FROM voices WHERE migration_id = ${MIGRATION_ID}) AS voices,
        (SELECT count(*) FROM character_memories WHERE migration_id = ${MIGRATION_ID}) AS memories,
        (SELECT count(*) FROM character_history WHERE migration_id = ${MIGRATION_ID}) AS history,
        (SELECT count(*) FROM character_ref_images WHERE migration_id = ${MIGRATION_ID}) AS refImages,
        (SELECT count(*) FROM wardrobe_library WHERE migration_id = ${MIGRATION_ID}) AS library,
        (SELECT count(*) FROM voice_clips WHERE migration_id = ${MIGRATION_ID}) AS clips`;
      const [countRows, profileRows, photoRows, outfitRows, voiceRows] =
        await Promise.all([
          db.all<Record<string, number>>(countSql),
          db.select().from(schema.characterProfile)
            .where(eq(schema.characterProfile.migrationId, MIGRATION_ID)),
          db.select().from(schema.photos)
            .where(and(eq(schema.photos.migrationId, MIGRATION_ID), eq(schema.photos.trashed, 0)))
            .orderBy(asc(schema.photos.sourceId)),
          db.select().from(schema.outfits)
            .where(and(eq(schema.outfits.migrationId, MIGRATION_ID), eq(schema.outfits.isCurrent, true))),
          db.select().from(schema.voices)
            .where(and(eq(schema.voices.migrationId, MIGRATION_ID), eq(schema.voices.isCurrent, true))),
        ]);
      const c = countRows[0] ?? {};
      const profile = profileRows[0];
      const currentOutfit = outfitRows[0];
      const currentVoice = voiceRows[0];
      let doc: z.infer<typeof characterDocOut> | null = null;
      let rulesTotal = 0;
      let rulesEnabled = 0;
      if (profile) {
        const parsed = characterDocOut.safeParse(JSON.parse(profile.docJson) as unknown);
        if (parsed.success) {
          rulesTotal = parsed.data.rules.length;
          rulesEnabled = parsed.data.rules.filter((r) => r.enabled).length;
          doc = { ...parsed.data, rules: [] };
        }
      }
      const coverRow = photoRows.find((r) => r.isCover) ?? photoRows[0];
      return {
        doc,
        cover: coverRow ? await photoToOut(ctx, coverRow) : null,
        currentOutfit: currentOutfit
          ? { id: currentOutfit.id, name: currentOutfit.name } : null,
        currentVoice: currentVoice
          ? { id: currentVoice.id, title: currentVoice.title, service: currentVoice.service }
          : null,
        counts: {
          scenes: Number(c.scenes ?? 0),
          photos: photoRows.length,
          outfits: Number(c.outfits ?? 0),
          stories: Number(c.stories ?? 0),
          voices: Number(c.voices ?? 0),
          memories: Number(c.memories ?? 0),
          history: Number(c.history ?? 0),
          refImages: Number(c.refImages ?? 0),
          rules: rulesTotal,
          rulesEnabled,
          library: Number(c.library ?? 0),
          clips: Number(c.clips ?? 0),
          favorites: photoRows.filter((r) => r.isFavorite).length,
          coverCount: photoRows.filter((r) => r.isCover).length,
        },
        thumbsComplete: photoRows.filter((r) => r.mediaType !== "video").every((r) => !!r.thumbBlobKey && !!r.thumbWidth),
      };
    },
  }),

  // 角色面板分层内容按需分页：规则/记忆/足迹/参考图展开时才拉。
  character_section: defineAction({
    description: "按需分页返回角色面板分层内容（附加规则/关联记忆/状态足迹/参考图），展开折叠区时才请求。",
    request: z.object({
      section: z.enum(["rules", "memories", "history", "refs"]),
      offset: z.number().int().min(0).default(0),
      limit: z.number().int().min(1).max(50).default(10),
    }),
    response: z.object({
      total: z.number(), offset: z.number(), limit: z.number(),
      rules: z.array(z.object({
        id: z.string(), label: z.string(), detail: z.string(), enabled: z.boolean(),
      })),
      memories: z.array(z.object({
        id: z.number(), category: z.string(), text: z.string(),
      })),
      history: z.array(z.object({
        id: z.number(), location: z.string(), mood: z.string(),
        activity: z.string(), outfit: z.string(), note: z.string(),
        sourceCreatedAt: z.number(),
      })),
      refs: z.array(z.object({
        id: z.number(), scope: z.string(), kind: z.string(),
        assetKey: z.string().nullable(), caption: z.string(),
        imageUrl: z.string().nullable(),
      })),
    }),
    async handler(ctx: Ctx, args) {
      const db = ctx.db<typeof schema>();
      const empty = { rules: [], memories: [], history: [], refs: [] };
      const page = <T,>(rows: T[]) => rows.slice(args.offset, args.offset + args.limit);
      if (args.section === "rules") {
        const [profile] = await db.select().from(schema.characterProfile)
          .where(eq(schema.characterProfile.migrationId, MIGRATION_ID));
        const parsed = profile
          ? characterDocOut.safeParse(JSON.parse(profile.docJson) as unknown) : null;
        const rules = parsed?.success ? parsed.data.rules : [];
        return {
          ...empty, total: rules.length, offset: args.offset, limit: args.limit,
          rules: page(rules),
        };
      }
      if (args.section === "memories") {
        const rows = await db.select().from(schema.characterMemories)
          .where(eq(schema.characterMemories.migrationId, MIGRATION_ID))
          .orderBy(asc(schema.characterMemories.sourceId));
        return {
          ...empty, total: rows.length, offset: args.offset, limit: args.limit,
          memories: page(rows).map((m) => ({ id: m.id, category: m.category, text: m.text })),
        };
      }
      if (args.section === "history") {
        const rows = await db.select().from(schema.characterHistory)
          .where(eq(schema.characterHistory.migrationId, MIGRATION_ID))
          .orderBy(desc(schema.characterHistory.sourceCreatedAt));
        return {
          ...empty, total: rows.length, offset: args.offset, limit: args.limit,
          history: page(rows).map((h) => ({
            id: h.id, location: h.location, mood: h.mood, activity: h.activity,
            outfit: h.outfit, note: h.note, sourceCreatedAt: h.sourceCreatedAt,
          })),
        };
      }
      const rows = await db.select().from(schema.characterRefImages)
        .where(eq(schema.characterRefImages.migrationId, MIGRATION_ID))
        .orderBy(asc(schema.characterRefImages.sourceId));
      return {
        ...empty, total: rows.length, offset: args.offset, limit: args.limit,
        refs: await Promise.all(page(rows).map(async (r) => ({
          id: r.id, scope: r.scope, kind: r.kind, assetKey: r.assetKey,
          caption: r.caption,
          imageUrl: r.blobKey ? await ctx.blobs.getUrl(r.blobKey).catch(() => null) : null,
        }))),
      };
    },
  }),

  // 主人自改角色资料与开关：只更新白名单字段，合并进现有 doc，
  // 规则/记忆/足迹/当前穿着声线/状态字段一律不动；同步清单并标旧核对过期。
  character_update_settings: defineAction({
    description: "主人修改角色核心资料（姓名/身份/城市/性格/关系/喜好/说话方式/称呼/常服等）与开关（主动找你/程度/时段/NSFW/一人称/自动联动/主动语音自拍等），保存到角色档案并同步清单。",
    request: z.object({
      // 角色资料
      name: z.string().trim().min(1, "姓名不能为空").max(40).optional(),
      role: z.string().trim().min(1, "身份不能为空").max(60).optional(),
      city: z.string().trim().min(1, "城市不能为空").max(40).optional(),
      age: z.number().int().min(1, "年龄不对").max(150, "年龄不对").optional(),
      height: z.string().trim().min(1, "身高不能为空").max(30).optional(),
      callUser: z.string().trim().min(1, "称呼不能为空").max(40).optional(),
      personality: z.string().trim().min(1, "性格不能为空").max(200).optional(),
      appearance: z.string().trim().min(1, "外貌不能为空").max(500).optional(),
      relationship: z.string().trim().min(1, "关系不能为空").max(200).optional(),
      speakingStyle: z.string().trim().min(1, "说话方式不能为空").max(300).optional(),
      likes: z.string().trim().min(1, "喜欢不能为空").max(300).optional(),
      dislikes: z.string().trim().min(1, "不喜欢不能为空").max(300).optional(),
      defaultOutfit: z.string().trim().min(1, "常服不能为空").max(200).optional(),
      // 开关与主动找你
      proactiveEnabled: z.boolean().optional(),
      proactiveLevel: z.number().int().min(0, "程度要在 0–100 之间").max(100, "程度要在 0–100 之间").optional(),
      proactiveStartHour: z.number().int().min(0).max(23).optional(),
      proactiveEndHour: z.number().int().min(0).max(23).optional(),
      proactiveVoice: z.boolean().optional(),
      proactiveSelfie: z.boolean().optional(),
      proactiveDailyShare: z.boolean().optional(),
      proactiveAffection: z.boolean().optional(),
      proactiveNote: z.string().trim().max(500).optional(),
      firstPersonView: z.boolean().optional(),
      nsfwMode: z.boolean().optional(),
      autoSync: z.boolean().optional(),
      // 她此刻状态
      location: z.string().trim().min(1, "位置不能为空").max(60).optional(),
      mood: z.string().trim().min(1, "心情不能为空").max(60).optional(),
      expression: z.string().trim().max(60).optional(),
      activity: z.string().trim().max(300).optional(),
      statusNote: z.string().trim().max(300).optional(),
      // 性格条与附加规则（整表保存，逐条开关/编辑/增删都走这里）
      traits: z.array(z.object({
        label: z.string().trim().min(1, "性格条名称不能为空").max(20),
        value: z.number().int().min(0).max(100),
      })).max(12).optional(),
      rules: z.array(z.object({
        id: z.string().min(1).max(64),
        label: z.string().trim().min(1, "规则名称不能为空").max(80),
        detail: z.string().trim().max(500),
        enabled: z.boolean(),
      })).max(60).optional(),
    }),
    response: z.object({ doc: characterDocOut }),
    async handler(ctx: Ctx, args): Promise<{ doc: z.infer<typeof characterDocOut> }> {
      const db = ctx.db<typeof schema>();
      const [profile] = await db.select().from(schema.characterProfile)
        .where(eq(schema.characterProfile.migrationId, MIGRATION_ID));
      if (!profile) throw new Error("角色档案尚未导入，先去「备份」页导入再改");
      const current = characterDocOut.safeParse(JSON.parse(profile.docJson) as unknown);
      if (!current.success) throw new Error("角色档案格式异常，未做任何修改");
      // 只合并白名单字段（args 已由 schema 限定），其余 doc 字段原样保留
      const patch = Object.fromEntries(
        Object.entries(args).filter(([, v]) => v !== undefined),
      );
      const merged = { ...current.data, ...patch };
      if (merged.proactiveStartHour >= merged.proactiveEndHour) {
        throw new Error("主动时段不对：开始时间要早于结束时间（暂不支持跨夜）");
      }
      const now = Date.now();
      const nextDoc = { ...merged, updatedAt: new Date(now).toISOString() };
      const docJson = JSON.stringify(nextDoc);
      const docSha256 = await sha256Hex(docJson);
      await db.update(schema.characterProfile)
        .set({ docJson, docSha256, sourceUpdatedAt: now })
        .where(eq(schema.characterProfile.id, profile.id));
      await syncManifestMutable(ctx, "profile", profile.sourceId, {
        docJson, docSha256, sourceUpdatedAt: now,
      });
      await markStale(ctx, ["core"]);
      ctx.invalidateQueries();
      return { doc: nextDoc };
    },
  }),
};
