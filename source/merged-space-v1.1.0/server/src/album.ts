import { defineAction, z, type Ctx } from "@hatch/space-sdk";
import { and, asc, eq, sql } from "drizzle-orm";
import * as schema from "./schema";
import { MIGRATION_ID, decodeBase64, markStale, sha256Hex } from "./shared";
import { syncManifestMutable } from "./manifest";
import { photoOut, photoToOut } from "./pilot";

// 相册域：SQL 分页（WHERE+LIMIT/OFFSET+COUNT）、400px 真缩略图（客户端生成后上传落盘）。
export const albumActions = {
  album_list: defineAction({
    description: "SQL 分页列出相册照片（可按分类/最爱筛选），返回本页照片（含缩略图 URL）与筛选后总数。",
    request: z.object({
      offset: z.number().int().min(0).default(0),
      limit: z.number().int().min(1).max(60).default(12),
      category: z.enum(["all", "work", "daily", "out"]).default("all"),
      favoriteOnly: z.boolean().default(false),
    }),
    response: z.object({
      photos: z.array(photoOut), total: z.number(),
      offset: z.number(), limit: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const conds = [
        eq(schema.photos.migrationId, MIGRATION_ID),
        eq(schema.photos.trashed, 0),
        ...(args.category === "all" ? [] : [eq(schema.photos.category, args.category)]),
        ...(args.favoriteOnly ? [eq(schema.photos.isFavorite, true)] : []),
      ];
      const where = and(...conds);
      const [countRow] = await db.select({ n: sql<number>`count(*)` })
        .from(schema.photos).where(where);
      const page = await db.select().from(schema.photos).where(where)
        .orderBy(asc(schema.photos.sourceId)).limit(args.limit).offset(args.offset);
      return {
        photos: await Promise.all(page.map((r) => photoToOut(ctx, r))),
        total: Number(countRow?.n ?? 0), offset: args.offset, limit: args.limit,
      };
    },
  }),

  album_toggle_favorite: defineAction({
    description: "切换一张相册照片的最爱（album 域）；同步清单并标记旧核对过期。",
    request: z.object({ id: z.number().int() }),
    response: z.object({ id: z.number(), isFavorite: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.photos).where(eq(schema.photos.id, args.id));
      if (!row) throw new Error("照片不存在");
      const next = !row.isFavorite;
      await db.update(schema.photos).set({ isFavorite: next }).where(eq(schema.photos.id, args.id));
      await syncManifestMutable(ctx, "photos", row.sourceId, { isFavorite: next });
      await markStale(ctx, ["pilot", "media"]);
      ctx.invalidateQueries();
      return { id: args.id, isFavorite: next };
    },
  }),

  album_set_thumbnail: defineAction({
    description: "保存一张照片的 400px 缩略图（JPEG base64，验宽后落 blob 并回填 thumb 字段）。",
    request: z.object({
      id: z.number().int(),
      dataBase64: z.string().min(100).max(2_000_000),
      width: z.number().int().min(1).max(400),
    }),
    response: z.object({ id: z.number(), thumbWidth: z.number(), thumbSha256: z.string() }),
    async handler(ctx: Ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.photos).where(eq(schema.photos.id, args.id));
      if (!row) throw new Error("照片不存在");
      const bytes = decodeBase64(args.dataBase64);
      const hash = await sha256Hex(bytes);
      const key = `thumbs/photo-${row.id}-400.jpg`;
      await ctx.blobs.put(key, bytes, { contentType: "image/jpeg" });
      const head = await ctx.blobs.head(key).catch(() => null);
      if (!head || head.etag !== hash) throw new Error("缩略图落盘后哈希不一致");
      await db.update(schema.photos)
        .set({ thumbBlobKey: key, thumbWidth: args.width })
        .where(eq(schema.photos.id, args.id));
      await markStale(ctx, ["media"]);
      ctx.invalidateQueries();
      return { id: args.id, thumbWidth: args.width, thumbSha256: hash };
    },
  }),
};
