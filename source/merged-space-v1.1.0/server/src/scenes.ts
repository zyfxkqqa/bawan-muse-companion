import { defineAction, z } from "@hatch/space-sdk";
import { desc, eq } from "drizzle-orm";
import * as schema from "./schema";
import { MIGRATION_ID, markStale } from "./shared";
import { syncManifestMutable } from "./manifest";
import { sceneOut, sceneToOut } from "./pilot";

// 场景域动作（收藏优先；收藏切换同步清单并标记旧核对过期）。
export const scenesActions = {
  scenes_list: defineAction({
    description: "列出场景（收藏优先、原始创建时间倒序），供场景页签使用。",
    request: z.object({}),
    response: z.object({ scenes: z.array(sceneOut) }),
    async handler(ctx) {
      const rows = await ctx.db<typeof schema>().select().from(schema.scenes)
        .where(eq(schema.scenes.migrationId, MIGRATION_ID))
        .orderBy(desc(schema.scenes.isFavorite), desc(schema.scenes.sourceCreatedAt));
      return { scenes: await Promise.all(rows.map((r) => sceneToOut(ctx, r))) };
    },
  }),

  scenes_toggle_favorite: defineAction({
    description: "切换一个场景的收藏（scenes 域）；同步清单并标记旧核对过期。",
    request: z.object({ id: z.number().int() }),
    response: z.object({ id: z.number(), isFavorite: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.scenes).where(eq(schema.scenes.id, args.id));
      if (!row) throw new Error("场景不存在");
      const next = !row.isFavorite;
      await db.update(schema.scenes).set({ isFavorite: next }).where(eq(schema.scenes.id, args.id));
      await syncManifestMutable(ctx, "scenes", row.sourceId, { isFavorite: next });
      await markStale(ctx, ["pilot"]);
      ctx.invalidateQueries();
      return { id: args.id, isFavorite: next };
    },
  }),
};
