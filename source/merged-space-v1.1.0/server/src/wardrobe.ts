import { defineAction, z, type Ctx } from "@hatch/space-sdk";
import { asc, desc, eq, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import * as schema from "./schema";
import { MIGRATION_ID, markStale } from "./shared";
import { batchAll, loadManifest, saveManifest, syncManifestMutable } from "./manifest";

// 衣橱域：服装 + 资产库；当前穿着归衣橱（is_current 唯一真源，batch 原子切换）。
export const outfitOut = z.object({
  id: z.number(), sourceId: z.number(), name: z.string(), pieces: z.string(),
  occasion: z.string(), note: z.string(), imageUrl: z.string().nullable(),
  photoSha256: z.string().nullable(), isCurrent: z.boolean(), isFavorite: z.boolean(),
  praised: z.boolean(), isDefault: z.boolean(), sourceCreatedAt: z.number(),
});
export const libraryOut = z.object({
  id: z.number(), sourceId: z.number(), type: z.string(), name: z.string(),
  note: z.string(), tags: z.array(z.string()), imageUrl: z.string().nullable(),
  sourceCreatedAt: z.number(),
});

export function parseTags(json: string): string[] {
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch { return []; }
}

type OutfitRow = typeof schema.outfits.$inferSelect;
type LibraryRow = typeof schema.wardrobeLibrary.$inferSelect;

async function outfitToOut(ctx: Ctx, r: OutfitRow): Promise<z.infer<typeof outfitOut>> {
  return {
    id: r.id, sourceId: r.sourceId, name: r.name, pieces: r.pieces,
    occasion: r.occasion, note: r.note,
    imageUrl: r.photoBlobKey ? await ctx.blobs.getUrl(r.photoBlobKey).catch(() => null) : null,
    photoSha256: r.photoSha256, isCurrent: r.isCurrent, isFavorite: r.isFavorite,
    praised: r.praised, isDefault: r.isDefault, sourceCreatedAt: r.sourceCreatedAt,
  };
}
async function libraryToOut(ctx: Ctx, r: LibraryRow): Promise<z.infer<typeof libraryOut>> {
  return {
    id: r.id, sourceId: r.sourceId, type: r.type, name: r.name, note: r.note,
    tags: parseTags(r.tagsJson),
    imageUrl: r.blobKey ? await ctx.blobs.getUrl(r.blobKey).catch(() => null) : null,
    sourceCreatedAt: r.sourceCreatedAt,
  };
}

export const wardrobeActions = {
  wardrobe_list: defineAction({
    description: "列出衣橱服装（当前穿着优先）与资产库，供衣橱页签使用。",
    request: z.object({}),
    response: z.object({ outfits: z.array(outfitOut), library: z.array(libraryOut) }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.outfits)
        .where(eq(schema.outfits.migrationId, MIGRATION_ID))
        .orderBy(desc(schema.outfits.isCurrent), desc(schema.outfits.isFavorite), asc(schema.outfits.sourceId));
      const libraryRows = await db.select().from(schema.wardrobeLibrary)
        .where(eq(schema.wardrobeLibrary.migrationId, MIGRATION_ID))
        .orderBy(asc(schema.wardrobeLibrary.sourceId));
      return {
        outfits: await Promise.all(rows.map((r) => outfitToOut(ctx, r))),
        library: await Promise.all(libraryRows.map((r) => libraryToOut(ctx, r))),
      };
    },
  }),

  wardrobe_set_current: defineAction({
    description: "把一套服装设为当前穿着（衣橱域唯一真源，batch 原子切换）；同步清单并标记旧核对过期。",
    request: z.object({ id: z.number().int() }),
    response: z.object({ id: z.number(), name: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.outfits).where(eq(schema.outfits.id, args.id));
      if (!row) throw new Error("服装不存在");
      const stmts: BatchItem<"sqlite">[] = [
        db.run(sql`UPDATE outfits SET is_current = 0 WHERE migration_id = ${MIGRATION_ID}`),
        db.run(sql`UPDATE outfits SET is_current = 1 WHERE id = ${args.id}`),
      ];
      await batchAll(ctx, stmts);
      const manifest = await loadManifest(ctx);
      if (manifest) {
        for (const r of manifest.sections.outfits ?? []) {
          r.isCurrent = r.sourceId === row.sourceId;
        }
        await saveManifest(ctx, manifest);
      }
      await markStale(ctx, ["core"]);
      ctx.invalidateQueries();
      return { id: args.id, name: row.name };
    },
  }),

  wardrobe_toggle_favorite: defineAction({
    description: "切换一套服装的收藏（wardrobe 域）；同步清单并标记旧核对过期。",
    request: z.object({ id: z.number().int() }),
    response: z.object({ id: z.number(), isFavorite: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.outfits).where(eq(schema.outfits.id, args.id));
      if (!row) throw new Error("服装不存在");
      const next = !row.isFavorite;
      await db.update(schema.outfits).set({ isFavorite: next }).where(eq(schema.outfits.id, args.id));
      await syncManifestMutable(ctx, "outfits", row.sourceId, { isFavorite: next });
      await markStale(ctx, ["core"]);
      ctx.invalidateQueries();
      return { id: args.id, isFavorite: next };
    },
  }),
};
