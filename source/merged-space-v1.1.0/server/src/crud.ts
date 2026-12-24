import { z, type Ctx } from "@hatch/space-sdk";
import { sql } from "drizzle-orm";
import * as schema from "./schema";
import { MIGRATION_ID, decodeBase64, sha256Hex } from "./shared";
import {
  allRows, insertStmt, loadManifest, normalizeRow, saveManifest, specBySection,
  type Row,
} from "./manifest";

// 主人自改的通用增删改底座：所有写操作同步私有清单 + ID 映射，
// 逐字段核对口径不变（新行进清单、删行出清单、改行同步字段）。
// 删除只删行与映射，blob 保留（快照恢复仍可找回媒体）。

const snake = (camel: string) => camel.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

export const imageInput = z.object({
  dataBase64: z.string().min(100).max(9_000_000),
  mimeType: z.string().max(60),
});
export type ImageInput = z.infer<typeof imageInput>;

const IMAGE_EXT: Record<string, string> = {
  "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif",
};

// 上传图片落 blob：验类型/大小/哈希，登记进清单媒体表，返回 key 与哈希。
export async function uploadImage(
  ctx: Ctx, prefix: string, image: ImageInput,
): Promise<{ key: string; sha256: string }> {
  const ext = IMAGE_EXT[image.mimeType];
  if (!ext) throw new Error("只支持 JPG / PNG / WebP / GIF 图片");
  const bytes = decodeBase64(image.dataBase64);
  if (bytes.length === 0 || bytes.length > 6_500_000) {
    throw new Error("图片太大（上限约 6MB），换一张小一点的");
  }
  const sha256 = await sha256Hex(bytes);
  const key = `${prefix}/${sha256.slice(0, 16)}-${Date.now()}.${ext}`;
  await ctx.blobs.put(key, bytes, { contentType: image.mimeType });
  const head = await ctx.blobs.head(key).catch(() => null);
  if (!head || head.etag !== sha256) throw new Error("图片落盘后哈希不一致，未保存");
  const manifest = await loadManifest(ctx);
  if (manifest && !manifest.media.some((m) => m.key === key)) {
    manifest.media.push({ key, sha256, contentType: image.mimeType });
    await saveManifest(ctx, manifest);
  }
  return { key, sha256 };
}

async function findRow(ctx: Ctx, section: string, id: number): Promise<Row> {
  const spec = specBySection(section);
  const rows = await allRows(ctx, sql`SELECT * FROM ${sql.raw(spec.table)}
    WHERE id = ${id} AND migration_id = ${MIGRATION_ID}`);
  const row = rows[0];
  if (!row) throw new Error(`${spec.label}不存在（可能已被删除）`);
  return normalizeRow(spec, row);
}

export async function getRow(ctx: Ctx, section: string, id: number): Promise<Row> {
  return findRow(ctx, section, id);
}

// 新增一行：sourceId 取现最大值+1，写行 + ID 映射 + 清单行。
export async function insertRow(
  ctx: Ctx, section: string, fields: Row,
): Promise<{ id: number; sourceId: number }> {
  const spec = specBySection(section);
  const db = ctx.db<typeof schema>();
  const maxRows = await allRows(ctx, sql`SELECT max(source_id) AS m FROM ${sql.raw(spec.table)}
    WHERE migration_id = ${MIGRATION_ID}`);
  const sourceId = Number(maxRows[0]?.m ?? 0) + 1;
  const row = normalizeRow(spec, { ...fields, sourceId });
  await db.run(insertStmt(ctx, spec, row, MIGRATION_ID));
  const idRows = await allRows(ctx, sql`SELECT id FROM ${sql.raw(spec.table)}
    WHERE migration_id = ${MIGRATION_ID} AND source_id = ${sourceId}`);
  const id = Number(idRows[0]?.id ?? 0);
  if (!id) throw new Error(`${spec.label}新增失败，未写入`);
  await db.run(sql`INSERT INTO id_map
    (migration_id, domain, source_id, target_id, idempotency_key, status)
    VALUES (${MIGRATION_ID}, ${spec.domain}, ${sourceId}, ${id},
      ${`${MIGRATION_ID}:${spec.domain}:${sourceId}`}, 'migrated')
    ON CONFLICT(idempotency_key) DO UPDATE SET target_id = excluded.target_id,
      migration_id = excluded.migration_id`);
  const manifest = await loadManifest(ctx);
  if (manifest) {
    const rows = manifest.sections[section] ?? [];
    rows.push(row);
    manifest.sections[section] = rows;
    await saveManifest(ctx, manifest);
  }
  return { id, sourceId };
}

// 修改一行指定字段并同步清单对应行。
export async function updateRow(
  ctx: Ctx, section: string, id: number, patch: Row,
): Promise<{ sourceId: number }> {
  const spec = specBySection(section);
  const existing = await findRow(ctx, section, id);
  const entries = Object.entries(patch).filter(([k]) => spec.fields.includes(k));
  if (entries.length === 0) return { sourceId: Number(existing.sourceId) };
  const db = ctx.db<typeof schema>();
  const sets = entries.map(([k, v]) =>
    sql`${sql.raw(snake(k))} = ${typeof v === "boolean" ? (v ? 1 : 0) : v}`);
  await db.run(sql`UPDATE ${sql.raw(spec.table)}
    SET ${sql.join(sets, sql`, `)} WHERE id = ${id}`);
  const manifest = await loadManifest(ctx);
  if (manifest) {
    const row = (manifest.sections[section] ?? [])
      .find((r) => r.sourceId === existing.sourceId);
    if (row) Object.assign(row, Object.fromEntries(entries));
    await saveManifest(ctx, manifest);
  }
  return { sourceId: Number(existing.sourceId) };
}

// 删除一行 + ID 映射 + 清单行（blob 保留）。
export async function deleteRow(
  ctx: Ctx, section: string, id: number,
): Promise<{ sourceId: number }> {
  const spec = specBySection(section);
  const existing = await findRow(ctx, section, id);
  const db = ctx.db<typeof schema>();
  await db.run(sql`DELETE FROM ${sql.raw(spec.table)} WHERE id = ${id}`);
  await db.run(sql`DELETE FROM id_map
    WHERE migration_id = ${MIGRATION_ID} AND domain = ${spec.domain}
      AND source_id = ${Number(existing.sourceId)}`);
  const manifest = await loadManifest(ctx);
  if (manifest) {
    manifest.sections[section] = (manifest.sections[section] ?? [])
      .filter((r) => r.sourceId !== existing.sourceId);
    await saveManifest(ctx, manifest);
  }
  return { sourceId: Number(existing.sourceId) };
}
