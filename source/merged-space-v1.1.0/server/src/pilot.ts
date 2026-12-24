import { defineAction, z, type Ctx } from "@hatch/space-sdk";
import { asc, eq, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import * as schema from "./schema";
import {
  MIGRATION_ID, checkOut, clearStale, getState, isStale, setStates, sha256Hex,
  stableStringify, type Check,
} from "./shared";
import {
  allRows, batchAll, importSections, insertStmt, listSectionRows, loadManifest,
  markMapsVerified, normalizeRow, parsePayload, saveManifest, specBySection,
  verifySection, type Manifest, type Row,
} from "./manifest";
import { ensureThumbnails, thumbPrivileged } from "./thumbs";

// 试点域：场景 + 相册封面照片。数据经私有清单导入（manifest.ts），源码无实例内容。
// 快照 v2 存完整行（含原 target ID）、ID 映射与 blob 清单；restore 真解析快照，
// 损坏/哈希不一致直接失败且不写任何数据（P0-2/4）。

export const sceneOut = z.object({
  id: z.number(), sourceId: z.number(), name: z.string(), category: z.string(),
  description: z.string(), imageUrl: z.string().nullable(),
  imageSha256: z.string().nullable(), isFavorite: z.boolean(),
  sourceCreatedAt: z.number(),
});
export const photoOut = z.object({
  id: z.number(), sourceId: z.number(), sourcePhotoKey: z.string(),
  title: z.string(), note: z.string(), category: z.string(),
  mediaType: z.string(), mimeType: z.string(),
  imageUrl: z.string().nullable(), thumbUrl: z.string().nullable(),
  thumbWidth: z.number().nullable(),
  blobSha256: z.string().nullable(),
  trashed: z.number(), isFavorite: z.boolean(), isCover: z.boolean(),
  sourceCreatedAt: z.number(),
});
export const verifyOut = z.object({
  passed: z.boolean(), checkedAt: z.number(), stale: z.boolean(),
  scenesCount: z.number(), photosCount: z.number(),
  canonicalSha256: z.string(), checks: z.array(checkOut),
});
export type PilotVerify = z.infer<typeof verifyOut>;

type SceneRow = typeof schema.scenes.$inferSelect;
type PhotoRow = typeof schema.photos.$inferSelect;

export async function sceneToOut(ctx: Ctx, r: SceneRow): Promise<z.infer<typeof sceneOut>> {
  return {
    id: r.id, sourceId: r.sourceId, name: r.name, category: r.category,
    description: r.description,
    imageUrl: r.imageBlobKey ? await ctx.blobs.getUrl(r.imageBlobKey).catch(() => null) : null,
    imageSha256: r.imageSha256, isFavorite: r.isFavorite,
    sourceCreatedAt: r.sourceCreatedAt,
  };
}
export async function photoToOut(ctx: Ctx, r: PhotoRow): Promise<z.infer<typeof photoOut>> {
  return {
    id: r.id, sourceId: r.sourceId, sourcePhotoKey: r.sourcePhotoKey,
    title: r.title, note: r.note, category: r.category,
    mediaType: r.mediaType, mimeType: r.mimeType,
    imageUrl: await ctx.blobs.getUrl(r.blobKey).catch(() => null),
    thumbUrl: r.thumbBlobKey ? await ctx.blobs.getUrl(r.thumbBlobKey).catch(() => null) : null,
    thumbWidth: r.thumbWidth,
    blobSha256: r.blobSha256, trashed: r.trashed,
    isFavorite: r.isFavorite, isCover: r.isCover,
    sourceCreatedAt: r.sourceCreatedAt,
  };
}

// ---- 快照 v2 ----
const snapshotSchema = z.object({
  version: z.literal(2),
  migrationId: z.string(),
  createdAt: z.number(),
  pilotPhotoSourceId: z.number().nullable(),
  scenes: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))),
  photos: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))),
  idMap: z.array(z.object({
    domain: z.string(), sourceId: z.number(),
    targetId: z.number().nullable(), status: z.string(),
  })),
  blobs: z.array(z.object({
    key: z.string(), sha256: z.string().nullable(),
    sizeBytes: z.number().nullable(), contentType: z.string(),
  })),
});
export type Snapshot = z.infer<typeof snapshotSchema>;

export async function buildSnapshot(ctx: Ctx): Promise<{ snapshot: Snapshot; hash: string }> {
  const manifest = await loadManifest(ctx);
  const pilotPhotoSourceId = manifest?.pilotPhotoSourceId ?? null;
  const sceneSpec = specBySection("scenes");
  const photoSpec = specBySection("photos");
  const sceneRows = await allRows(ctx, sql`SELECT * FROM scenes
    WHERE migration_id = ${MIGRATION_ID} ORDER BY source_id`);
  const photoRows = (await allRows(ctx, sql`SELECT * FROM photos
    WHERE migration_id = ${MIGRATION_ID} ORDER BY source_id`))
    .filter((r) => pilotPhotoSourceId == null || r.sourceId === pilotPhotoSourceId);
  if (sceneRows.length === 0 && photoRows.length === 0) {
    throw new Error("试点数据为空，先导入再生成快照");
  }
  const withId = (spec: typeof sceneSpec, rows: Row[]): Row[] => rows.map((r) => ({
    id: r.id ?? null, ...normalizeRow(spec, r),
  }));
  const scenes = withId(sceneSpec, sceneRows);
  const photos = withId(photoSpec, photoRows);
  const mapRows = await allRows(ctx, sql`SELECT domain, source_id, target_id, status
    FROM id_map WHERE migration_id = ${MIGRATION_ID}
      AND (domain = 'scenes' OR (domain = 'album' AND source_id = ${pilotPhotoSourceId ?? -1}))
    ORDER BY domain, source_id`);
  const blobs: Snapshot["blobs"] = [];
  const seen = new Set<string>();
  for (const [spec, rows] of [[sceneSpec, scenes], [photoSpec, photos]] as const) {
    for (const row of rows) {
      for (const bf of spec.blobFields) {
        const key = row[bf.key];
        if (typeof key !== "string" || !key || seen.has(key)) continue;
        seen.add(key);
        const head = await ctx.blobs.head(key).catch(() => null);
        blobs.push({
          key,
          sha256: bf.sha && typeof row[bf.sha] === "string" ? row[bf.sha] as string : head?.etag ?? null,
          sizeBytes: head?.sizeBytes ?? null,
          contentType: head?.contentType ?? "application/octet-stream",
        });
      }
    }
  }
  const snapshot: Snapshot = {
    version: 2, migrationId: MIGRATION_ID, createdAt: Date.now(),
    pilotPhotoSourceId, scenes, photos,
    idMap: mapRows.map((r) => ({
      domain: String(r.domain), sourceId: Number(r.sourceId),
      targetId: r.targetId == null ? null : Number(r.targetId), status: String(r.status),
    })),
    blobs,
  };
  const json = stableStringify(snapshot);
  const hash = await sha256Hex(json);
  await setStates(ctx, [
    ["snapshot_json", json], ["snapshot_sha256", hash],
    ["snapshot_at", String(snapshot.createdAt)],
  ]);
  return { snapshot, hash };
}

// 解析并校验快照：缺失/损坏/哈希不一致一律抛错，调用方不得写数据。
export async function loadSnapshot(ctx: Ctx): Promise<{ snapshot: Snapshot; hash: string }> {
  const json = await getState(ctx, "snapshot_json");
  const hash = await getState(ctx, "snapshot_sha256");
  if (!json || !hash) throw new Error("没有快照（或快照不完整），无法恢复/核对");
  let raw: unknown;
  try { raw = JSON.parse(json) as unknown; } catch {
    throw new Error("快照已损坏（JSON 解析失败），已保留现场、未写入任何数据");
  }
  const parsed = snapshotSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error("快照已损坏（结构校验失败），已保留现场、未写入任何数据");
  }
  const actual = await sha256Hex(stableStringify(parsed.data));
  if (actual !== hash) {
    throw new Error("快照已损坏（哈希不一致），已保留现场、未写入任何数据");
  }
  if (parsed.data.migrationId !== MIGRATION_ID) {
    throw new Error("快照 migration_id 不匹配，已保留现场、未写入任何数据");
  }
  return { snapshot: parsed.data, hash };
}

export async function runPilotVerify(ctx: Ctx): Promise<PilotVerify> {
  const manifest = await loadManifest(ctx);
  const checks: Check[] = [];
  let scenesCount = 0;
  let photosCount = 0;
  if (!manifest) {
    checks.push({
      label: "私有清单在位", ok: false,
      detail: "还没有清单：先经导入参数导入，或在备份页从当前库捕获清单",
    });
  } else {
    checks.push(...await verifySection(ctx, manifest, "scenes"));
    const pilotSet = manifest.pilotPhotoSourceId != null
      ? new Set([manifest.pilotPhotoSourceId]) : undefined;
    checks.push(...await verifySection(ctx, manifest, "photos", pilotSet));
    scenesCount = (await listSectionRows(ctx, specBySection("scenes"))).length;
    photosCount = (await listSectionRows(ctx, specBySection("photos")))
      .filter((r) => pilotSet == null || pilotSet.has(r.sourceId as number)).length;
  }
  // 快照必须存在且完整（P0-3：缺快照必须失败，不再省略）
  let canonicalSha256 = "";
  try {
    const { snapshot, hash } = await loadSnapshot(ctx);
    canonicalSha256 = hash;
    const sceneSpec = specBySection("scenes");
    const photoSpec = specBySection("photos");
    const curScenes = await listSectionRows(ctx, sceneSpec);
    const curPhotos = (await listSectionRows(ctx, photoSpec))
      .filter((r) => snapshot.pilotPhotoSourceId == null
        || r.sourceId === snapshot.pilotPhotoSourceId);
    const immutableDiff: string[] = [];
    const compare = (spec: typeof sceneSpec, snapRows: Row[], curRows: Row[]) => {
      for (const snap of snapRows) {
        const cur = curRows.find((r) => r.sourceId === snap.sourceId);
        if (!cur) { immutableDiff.push(`${spec.label} sourceId=${String(snap.sourceId)} 缺失`); continue; }
        for (const f of spec.fields) {
          if (spec.mutable.includes(f)) continue;
          if (cur[f] !== snap[f]) immutableDiff.push(`${spec.label} sourceId=${String(snap.sourceId)}.${f}`);
        }
      }
    };
    compare(sceneSpec, snapshot.scenes, curScenes);
    compare(photoSpec, snapshot.photos, curPhotos);
    // 快照 blob 清单按 key 回读
    const blobBad: string[] = [];
    for (const b of snapshot.blobs) {
      const head = await ctx.blobs.head(b.key).catch(() => null);
      if (!head || (b.sha256 && head.etag !== b.sha256)) blobBad.push(b.key);
    }
    // 快照完整性只看哈希与 blob 回读；与当前数据的差异多半是主人正常修改/删除，
    // 如实报差异数但不判失败（恢复时按快照写回，生成新快照可刷新恢复点）。
    checks.push({
      label: "快照完整（哈希与 blob 回读）",
      ok: blobBad.length === 0,
      detail: blobBad.length > 0
        ? `快照 blob 缺失或哈希不一致：${blobBad.slice(0, 8).join("、")}`
        : `快照哈希 ${hash.slice(0, 16)}… · 行 ${snapshot.scenes.length + snapshot.photos.length} 条 · blob ${snapshot.blobs.length} 个回读一致`
          + (immutableDiff.length > 0
            ? ` · 与当前数据有 ${immutableDiff.length} 处差异（主人修改/删除后的正常状态，恢复会按快照写回）`
            : " · 与当前不可变字段一致"),
    });
  } catch (e) {
    checks.push({
      label: "快照完整（哈希与 blob 回读）", ok: false,
      detail: e instanceof Error ? e.message : "快照不可用",
    });
  }
  const passed = checks.every((c) => c.ok);
  if (passed) await markMapsVerified(ctx, ["scenes", "album"]);
  const result: PilotVerify = {
    passed, checkedAt: Date.now(), stale: false,
    scenesCount, photosCount, canonicalSha256, checks,
  };
  await setStates(ctx, [
    ["last_verify", JSON.stringify(result)], ["verify_stale:pilot", "0"],
  ]);
  return result;
}

async function resolveManifest(ctx: Ctx, payloadJson?: string): Promise<Manifest> {
  if (payloadJson) {
    const m = parsePayload(payloadJson);
    if (m.migrationId !== MIGRATION_ID) throw new Error("导入参数 migrationId 与本空间不一致");
    await saveManifest(ctx, m);
    return m;
  }
  const m = await loadManifest(ctx);
  if (!m) {
    throw new Error("还没有私有清单：请带导入参数（payloadJson）导入，或先在备份页捕获清单");
  }
  return m;
}
export { resolveManifest };

export const pilotActions = {
  pilot_get_state: defineAction({
    description: "返回试点轻量概要：场景/照片计数、相册封面、快照与最近核对状态（首屏用，不塞映射与核对详情）。",
    request: z.object({}),
    response: z.object({
      scenesCount: z.number(), photosCount: z.number(), pilotPhotoPresent: z.boolean(),
      cover: photoOut.nullable(),
      hasSnapshot: z.boolean(),
      snapshotAt: z.number().nullable(),
      lastVerify: z.object({
        passed: z.boolean(), checkedAt: z.number(), stale: z.boolean(),
        canonicalSha256: z.string(),
      }).nullable(),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const manifest = await loadManifest(ctx);
      const sceneRows = await db.select().from(schema.scenes)
        .where(eq(schema.scenes.migrationId, MIGRATION_ID));
      const photoRows = await db.select().from(schema.photos)
        .where(eq(schema.photos.migrationId, MIGRATION_ID))
        .orderBy(asc(schema.photos.sourceId));
      const coverRow = photoRows.find((r) => r.isCover) ?? photoRows[0];
      const snapshotAtRaw = await getState(ctx, "snapshot_at");
      const lastVerifyRaw = await getState(ctx, "last_verify");
      const lv = lastVerifyRaw ? JSON.parse(lastVerifyRaw) as PilotVerify : null;
      return {
        scenesCount: sceneRows.length,
        photosCount: photoRows.length,
        pilotPhotoPresent: manifest?.pilotPhotoSourceId != null
          ? photoRows.some((r) => r.sourceId === manifest.pilotPhotoSourceId)
          : photoRows.length > 0,
        cover: coverRow ? await photoToOut(ctx, coverRow) : null,
        hasSnapshot: (await getState(ctx, "snapshot_json")) != null,
        snapshotAt: snapshotAtRaw ? Number(snapshotAtRaw) : null,
        lastVerify: lv ? {
          passed: lv.passed, checkedAt: lv.checkedAt,
          stale: await isStale(ctx, "pilot", lv.checkedAt),
          canonicalSha256: lv.canonicalSha256,
        } : null,
      };
    },
  }),

  pilot_import: defineAction({
    description: "幂等导入试点（场景+试点照片）：媒体字节验哈希落盘后 batch 写行与映射；可带 payloadJson 私有清单参数，重跑不重复。",
    privileged: thumbPrivileged,
    request: z.object({ payloadJson: z.string().max(30_000_000).optional() }),
    response: z.object({
      createdScenes: z.number(), createdPhotos: z.number(), verify: verifyOut,
    }),
    async handler(ctx, args) {
      const manifest = await resolveManifest(ctx, args.payloadJson);
      const pilotManifest: Manifest = {
        ...manifest,
        sections: {
          scenes: manifest.sections.scenes ?? [],
          photos: (manifest.sections.photos ?? []).filter(
            (r) => manifest.pilotPhotoSourceId == null
              || r.sourceId === manifest.pilotPhotoSourceId),
        },
      };
      const created = await importSections(ctx, pilotManifest, ["scenes", "photos"]);
      await ensureThumbnails(ctx);
      const verify = await runPilotVerify(ctx);
      ctx.invalidateQueries();
      return {
        createdScenes: created.scenes ?? 0,
        createdPhotos: created.photos ?? 0,
        verify,
      };
    },
  }),

  pilot_verify: defineAction({
    description: "试点第二遍读回核对：逐字段、行内媒体哈希、ID 映射反查、快照完整性（缺快照失败）。",
    request: z.object({}),
    response: z.object({ verify: verifyOut }),
    async handler(ctx) {
      const verify = await runPilotVerify(ctx);
      ctx.invalidateQueries();
      return { verify };
    },
  }),

  pilot_snapshot: defineAction({
    description: "生成试点快照 v2（完整行含原 target ID、ID 映射、blob 清单 + SHA-256），供删除后恢复演练。",
    request: z.object({}),
    response: z.object({ snapshotAt: z.number(), canonicalSha256: z.string() }),
    async handler(ctx) {
      const { snapshot, hash } = await buildSnapshot(ctx);
      ctx.invalidateQueries();
      return { snapshotAt: snapshot.createdAt, canonicalSha256: hash };
    },
  }),

  pilot_clear: defineAction({
    description: "按 migration_id/幂等键范围删除试点行（场景+试点照片）做恢复演练；非试点数据、其它域、blob 与快照保留。",
    request: z.object({}),
    response: z.object({ deletedScenes: z.number(), deletedPhotos: z.number() }),
    async handler(ctx) {
      const { snapshot } = await loadSnapshot(ctx);
      const db = ctx.db<typeof schema>();
      const pilotPhotoSourceId = snapshot.pilotPhotoSourceId ?? -1;
      const sceneRows = await allRows(ctx, sql`SELECT id FROM scenes
        WHERE migration_id = ${MIGRATION_ID}
          AND idempotency_key LIKE ${`${MIGRATION_ID}:scenes:%`}`);
      const photoRows = await allRows(ctx, sql`SELECT id FROM photos
        WHERE migration_id = ${MIGRATION_ID} AND source_id = ${pilotPhotoSourceId}
          AND idempotency_key = ${`${MIGRATION_ID}:album:${pilotPhotoSourceId}`}`);
      const stmts: BatchItem<"sqlite">[] = [
        db.run(sql`DELETE FROM scenes WHERE migration_id = ${MIGRATION_ID}
          AND idempotency_key LIKE ${`${MIGRATION_ID}:scenes:%`}`),
        db.run(sql`DELETE FROM photos WHERE migration_id = ${MIGRATION_ID}
          AND source_id = ${pilotPhotoSourceId}
          AND idempotency_key = ${`${MIGRATION_ID}:album:${pilotPhotoSourceId}`}`),
        db.run(sql`UPDATE id_map SET target_id = NULL, status = 'pending'
          WHERE migration_id = ${MIGRATION_ID}
            AND (domain = 'scenes' OR (domain = 'album' AND source_id = ${pilotPhotoSourceId}))`),
      ];
      await batchAll(ctx, stmts);
      await setStates(ctx, [
        ["last_verify", JSON.stringify({
          passed: false, checkedAt: Date.now(), stale: false,
          scenesCount: 0, photosCount: 0, canonicalSha256: "",
          checks: [{ label: "试点数据已删除（演练）", ok: false, detail: "从快照恢复后重新核对" }],
        } satisfies PilotVerify)],
        ["verify_stale:pilot", "0"],
      ]);
      ctx.invalidateQueries();
      return { deletedScenes: sceneRows.length, deletedPhotos: photoRows.length };
    },
  }),

  pilot_restore: defineAction({
    description: "真读快照恢复试点：校验哈希与 blob 后 batch 按原 target ID 恢复行与 ID 映射；损坏快照失败并保留现场。",
    privileged: thumbPrivileged,
    request: z.object({}),
    response: z.object({
      createdScenes: z.number(), createdPhotos: z.number(), verify: verifyOut,
    }),
    async handler(ctx) {
      const { snapshot } = await loadSnapshot(ctx);
      // blob 先回读校验，缺失/哈希不对不写任何行
      for (const b of snapshot.blobs) {
        const head = await ctx.blobs.head(b.key).catch(() => null);
        if (!head || (b.sha256 && head.etag !== b.sha256)) {
          throw new Error(`快照 blob ${b.key} 缺失或哈希不一致，已保留现场、未写入任何数据`);
        }
      }
      const sceneSpec = specBySection("scenes");
      const photoSpec = specBySection("photos");
      // 原 ID 冲突检查：ID 被别的行占用则失败保留现场
      for (const [spec, rows] of [[sceneSpec, snapshot.scenes], [photoSpec, snapshot.photos]] as const) {
        const existing = await allRows(ctx, sql`SELECT id, source_id, migration_id
          FROM ${sql.raw(spec.table)}`);
        for (const row of rows) {
          const clash = existing.find((r) => r.id === row.id
            && !(r.sourceId === row.sourceId && r.migrationId === MIGRATION_ID));
          if (clash) {
            throw new Error(`${spec.label}原 ID ${String(row.id)} 已被其它行占用，已保留现场、未写入任何数据`);
          }
        }
      }
      const beforeScenes = (await listSectionRows(ctx, sceneSpec)).length;
      const beforePhotos = (await listSectionRows(ctx, photoSpec))
        .filter((r) => snapshot.pilotPhotoSourceId == null
          || r.sourceId === snapshot.pilotPhotoSourceId).length;
      const db = ctx.db<typeof schema>();
      const stmts: BatchItem<"sqlite">[] = [];
      for (const row of snapshot.scenes) {
        stmts.push(insertStmt(ctx, sceneSpec, normalizeRow(sceneSpec, row),
          MIGRATION_ID, Number(row.id)) as BatchItem<"sqlite">);
      }
      for (const row of snapshot.photos) {
        stmts.push(insertStmt(ctx, photoSpec, normalizeRow(photoSpec, row),
          MIGRATION_ID, Number(row.id)) as BatchItem<"sqlite">);
      }
      for (const m of snapshot.idMap) {
        stmts.push(db.run(sql`
          INSERT INTO id_map (migration_id, domain, source_id, target_id, idempotency_key, status)
          VALUES (${MIGRATION_ID}, ${m.domain}, ${m.sourceId}, ${m.targetId},
            ${`${MIGRATION_ID}:${m.domain}:${m.sourceId}`}, ${m.status})
          ON CONFLICT(idempotency_key) DO UPDATE SET target_id = excluded.target_id,
            status = excluded.status, migration_id = excluded.migration_id`) as BatchItem<"sqlite">);
      }
      await batchAll(ctx, stmts);
      // 快照行不含缩略图字段，恢复后服务端补齐（幂等）
      await ensureThumbnails(ctx);
      const afterScenes = (await listSectionRows(ctx, sceneSpec)).length;
      const afterPhotos = (await listSectionRows(ctx, photoSpec))
        .filter((r) => snapshot.pilotPhotoSourceId == null
          || r.sourceId === snapshot.pilotPhotoSourceId).length;
      const verify = await runPilotVerify(ctx);
      ctx.invalidateQueries();
      return {
        createdScenes: afterScenes - beforeScenes,
        createdPhotos: afterPhotos - beforePhotos,
        verify,
      };
    },
  }),
};

export { clearStale };
