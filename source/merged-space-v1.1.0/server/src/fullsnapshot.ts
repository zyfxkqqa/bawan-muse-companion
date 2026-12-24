import { z, type Ctx } from "@hatch/space-sdk";
import { sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import * as schema from "./schema";
import {
  MIGRATION_ID, getState, setStates, sha256Hex, stableStringify,
} from "./shared";
import {
  SPECS, allRows, batchAll, insertStmt, listSectionRows, normalizeRow,
  specBySection, type Row,
} from "./manifest";
import { ensureThumbnails } from "./thumbs";

// 全量快照（第 7 项）：核心域 + 相册媒体全部 13 分区完整行（含原 target ID）、
// 全部 ID 映射、行内 blob 清单与照片缩略图字段；restore 真解析、校验哈希与
// blob 后按原 ID batch 写回，损坏/冲突直接失败且不写任何数据。
// 删除演练只在自测范围内调用 clearFull（不暴露为用户按钮）。

const rowSchema = z.record(
  z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]),
);
const fullSnapshotSchema = z.object({
  version: z.literal(1),
  migrationId: z.string(),
  createdAt: z.number(),
  sections: z.record(z.string(), z.array(rowSchema)),
  idMap: z.array(z.object({
    domain: z.string(), sourceId: z.number(),
    targetId: z.number().nullable(), status: z.string(),
  })),
  blobs: z.array(z.object({
    key: z.string(), sha256: z.string().nullable(),
    sizeBytes: z.number().nullable(), contentType: z.string(),
  })),
});
export type FullSnapshot = z.infer<typeof fullSnapshotSchema>;

export async function buildFullSnapshot(
  ctx: Ctx,
): Promise<{ snapshot: FullSnapshot; hash: string; counts: Record<string, number> }> {
  const sections: Record<string, Row[]> = {};
  const counts: Record<string, number> = {};
  const blobs: FullSnapshot["blobs"] = [];
  const seen = new Set<string>();
  for (const spec of SPECS) {
    const raw = await allRows(ctx, sql`SELECT * FROM ${sql.raw(spec.table)}
      WHERE migration_id = ${MIGRATION_ID} ORDER BY source_id`);
    const rows = raw.map((r) => {
      const out: Row = { id: r.id ?? null, ...normalizeRow(spec, r) };
      if (spec.section === "photos") {
        out.thumbBlobKey = r.thumbBlobKey ?? null;
        out.thumbWidth = r.thumbWidth ?? null;
      }
      return out;
    });
    sections[spec.section] = rows;
    counts[spec.section] = rows.length;
    for (const row of rows) {
      for (const bf of spec.blobFields) {
        const key = row[bf.key];
        if (typeof key !== "string" || !key || seen.has(key)) continue;
        seen.add(key);
        const head = await ctx.blobs.head(key).catch(() => null);
        blobs.push({
          key,
          sha256: bf.sha && typeof row[bf.sha] === "string"
            ? row[bf.sha] as string : head?.etag ?? null,
          sizeBytes: head?.sizeBytes ?? null,
          contentType: head?.contentType ?? "application/octet-stream",
        });
      }
      const thumbKey = row.thumbBlobKey;
      if (typeof thumbKey === "string" && thumbKey && !seen.has(thumbKey)) {
        seen.add(thumbKey);
        const head = await ctx.blobs.head(thumbKey).catch(() => null);
        blobs.push({
          key: thumbKey, sha256: head?.etag ?? null,
          sizeBytes: head?.sizeBytes ?? null,
          contentType: head?.contentType ?? "image/jpeg",
        });
      }
    }
  }
  const mapRows = await allRows(ctx, sql`SELECT domain, source_id, target_id, status
    FROM id_map WHERE migration_id = ${MIGRATION_ID} ORDER BY domain, source_id`);
  const snapshot: FullSnapshot = {
    version: 1, migrationId: MIGRATION_ID, createdAt: Date.now(),
    sections,
    idMap: mapRows.map((r) => ({
      domain: String(r.domain), sourceId: Number(r.sourceId),
      targetId: r.targetId == null ? null : Number(r.targetId),
      status: String(r.status),
    })),
    blobs,
  };
  const json = stableStringify(snapshot);
  const hash = await sha256Hex(json);
  await setStates(ctx, [
    ["full_snapshot_json", json], ["full_snapshot_sha256", hash],
    ["full_snapshot_at", String(snapshot.createdAt)],
  ]);
  return { snapshot, hash, counts };
}

export async function loadFullSnapshot(
  ctx: Ctx,
): Promise<{ snapshot: FullSnapshot; hash: string }> {
  const json = await getState(ctx, "full_snapshot_json");
  const hash = await getState(ctx, "full_snapshot_sha256");
  if (!json || !hash) throw new Error("没有全量快照（或不完整），无法恢复");
  let raw: unknown;
  try { raw = JSON.parse(json) as unknown; } catch {
    throw new Error("全量快照已损坏（JSON 解析失败），已保留现场、未写入任何数据");
  }
  const parsed = fullSnapshotSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error("全量快照已损坏（结构校验失败），已保留现场、未写入任何数据");
  }
  const actual = await sha256Hex(stableStringify(parsed.data));
  if (actual !== hash) {
    throw new Error("全量快照已损坏（哈希不一致），已保留现场、未写入任何数据");
  }
  if (parsed.data.migrationId !== MIGRATION_ID) {
    throw new Error("全量快照 migration_id 不匹配，已保留现场、未写入任何数据");
  }
  return { snapshot: parsed.data, hash };
}

// 只删本迁移范围全部行（自测演练用）；blob、清单、快照、非迁移行保留。
export async function clearFull(ctx: Ctx): Promise<Record<string, number>> {
  const db = ctx.db<typeof schema>();
  const deleted: Record<string, number> = {};
  const stmts: BatchItem<"sqlite">[] = [];
  for (const spec of SPECS) {
    deleted[spec.section] = (await listSectionRows(ctx, spec)).length;
    stmts.push(db.run(sql`DELETE FROM ${sql.raw(spec.table)}
      WHERE migration_id = ${MIGRATION_ID}`) as BatchItem<"sqlite">);
  }
  stmts.push(db.run(sql`UPDATE id_map SET target_id = NULL, status = 'pending'
    WHERE migration_id = ${MIGRATION_ID}`) as BatchItem<"sqlite">);
  await batchAll(ctx, stmts);
  return deleted;
}

export async function restoreFull(
  ctx: Ctx,
): Promise<{ created: Record<string, number>; thumbsCreated: number }> {
  const { snapshot } = await loadFullSnapshot(ctx);
  for (const b of snapshot.blobs) {
    const head = await ctx.blobs.head(b.key).catch(() => null);
    if (!head || (b.sha256 && head.etag !== b.sha256)) {
      throw new Error(`全量快照 blob ${b.key} 缺失或哈希不一致，已保留现场、未写入任何数据`);
    }
  }
  // 原 ID 冲突检查（被其它迁移/来源行占用则失败保留现场）
  for (const spec of SPECS) {
    const rows = snapshot.sections[spec.section] ?? [];
    if (rows.length === 0) continue;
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
  const before: Record<string, number> = {};
  for (const spec of SPECS) {
    before[spec.section] = (await listSectionRows(ctx, spec)).length;
  }
  const db = ctx.db<typeof schema>();
  const stmts: BatchItem<"sqlite">[] = [];
  for (const spec of SPECS) {
    for (const row of snapshot.sections[spec.section] ?? []) {
      stmts.push(insertStmt(ctx, spec, normalizeRow(spec, row),
        MIGRATION_ID, Number(row.id)) as BatchItem<"sqlite">);
    }
  }
  for (const m of snapshot.idMap) {
    stmts.push(db.run(sql`
      INSERT INTO id_map (migration_id, domain, source_id, target_id, idempotency_key, status)
      VALUES (${MIGRATION_ID}, ${m.domain}, ${m.sourceId}, ${m.targetId},
        ${`${MIGRATION_ID}:${m.domain}:${m.sourceId}`}, ${m.status})
      ON CONFLICT(idempotency_key) DO UPDATE SET target_id = excluded.target_id,
        status = excluded.status, migration_id = excluded.migration_id`,
    ) as BatchItem<"sqlite">);
  }
  await batchAll(ctx, stmts);
  // 缩略图字段回填（快照里有就按原 key 写回），缺的服务端自动补齐
  const thumbStmts: BatchItem<"sqlite">[] = [];
  for (const row of snapshot.sections.photos ?? []) {
    if (typeof row.thumbBlobKey === "string" && row.thumbBlobKey) {
      thumbStmts.push(db.run(sql`UPDATE photos
        SET thumb_blob_key = ${row.thumbBlobKey},
            thumb_width = ${typeof row.thumbWidth === "number" ? row.thumbWidth : null}
        WHERE id = ${Number(row.id)} AND migration_id = ${MIGRATION_ID}`,
      ) as BatchItem<"sqlite">);
    }
  }
  await batchAll(ctx, thumbStmts);
  const thumbs = await ensureThumbnails(ctx);
  const created: Record<string, number> = {};
  for (const spec of SPECS) {
    created[spec.section] =
      (await listSectionRows(ctx, spec)).length - (before[spec.section] ?? 0);
  }
  void specBySection;
  return { created, thumbsCreated: thumbs.created };
}
