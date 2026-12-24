import { z, type Ctx, type SpaceDb } from "@hatch/space-sdk";
import { sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import * as schema from "./schema";
import {
  MIGRATION_ID, decodeBase64, getState, setState, sha256Hex, stableStringify,
  type Check,
} from "./shared";

// 私有清单引擎（P0-1/3/5/6）：实例行数据与媒体字节不进源码。
// 来源二选一：导入参数 payloadJson（源数据+媒体 base64，落盘前验 SHA-256），
// 或 manifest_capture 从当前库第二遍读回生成（origin 标注，不冒充源核对）。
// 清单只存 pilot_state 私有键；核对逐字段对照清单、按行内 blob key 回读哈希、
// ID 映射逐条反查目标行。

export type Row = Record<string, string | number | boolean | null>;
export type MediaItem = { key: string; sha256: string; contentType: string; dataBase64?: string };
export type Manifest = {
  version: 1;
  migrationId: string;
  origin: "import-payload" | "captured-from-target";
  capturedAt: number;
  pilotPhotoSourceId: number | null;
  sections: Record<string, Row[]>;
  media: MediaItem[];
};

type Spec = {
  section: string; // 清单分区名
  table: string; // SQL 表名（白名单常量）
  domain: string; // id_map domain
  label: string;
  fields: string[]; // camelCase 字段（不含 id/migrationId/idempotencyKey）
  boolFields: string[];
  blobFields: { key: string; sha: string | null }[];
  mutable: string[]; // 用户可切换字段（收藏/当前），切换时同步清单
};

const F = {
  scenes: ["sourceId", "name", "category", "description", "imageBlobKey", "imageSha256", "genPrompt", "isFavorite", "sourceCreatedAt"],
  photos: ["sourceId", "sourcePhotoKey", "title", "note", "category", "mediaType", "mimeType", "blobKey", "blobSha256", "trashed", "isFavorite", "isCover", "sourceCreatedAt"],
  profile: ["sourceId", "docJson", "docSha256", "sourceUpdatedAt"],
  memories: ["sourceId", "category", "text", "sourceUpdatedAt"],
  history: ["sourceId", "location", "mood", "activity", "outfit", "note", "sourceCreatedAt"],
  refs: ["sourceId", "scope", "kind", "blobKey", "assetKey", "caption", "sourceCreatedAt"],
  outfits: ["sourceId", "name", "pieces", "occasion", "note", "photosJson", "photoBlobKey", "photoSha256", "isCurrent", "isFavorite", "praised", "isDefault", "genPrompt", "sourceCreatedAt"],
  library: ["sourceId", "type", "name", "note", "tagsJson", "blobKey", "blobSha256", "genPrompt", "sourceCreatedAt"],
  stories: ["sourceId", "title", "scene", "time", "outfit", "mood", "setting", "opening", "preferences", "tagsJson", "status", "isFavorite", "openCount", "lastOpenedAt", "sideChatTitle", "sourceCreatedAt", "sourceUpdatedAt"],
  voices: ["sourceId", "title", "author", "description", "refId", "sampleKey", "sampleSha256", "tagsJson", "likeCount", "taskCount", "isCurrent", "service", "sourceCreatedAt"],
  voiceSettings: ["sourceId", "paramsJson", "sourceSettingsSha256", "sourceTextLength", "syncedAt", "syncedRefId", "seededServices"],
  voicePresets: ["sourceId", "name", "paramsJson", "voiceSourceId", "voiceTitle", "text", "sourceCreatedAt"],
  clips: ["sourceId", "voiceSourceId", "voiceTargetId", "voiceTitle", "refId", "model", "text", "textSha256", "status", "blobKey", "blobSha256", "format", "httpStatus", "durationSec", "sizeBytes", "error", "service", "sourceCreatedAt"],
};

export const SPECS: Spec[] = [
  { section: "scenes", table: "scenes", domain: "scenes", label: "场景", fields: F.scenes, boolFields: ["isFavorite"], blobFields: [{ key: "imageBlobKey", sha: "imageSha256" }], mutable: ["isFavorite"] },
  { section: "photos", table: "photos", domain: "album", label: "相册", fields: F.photos, boolFields: ["isFavorite", "isCover"], blobFields: [{ key: "blobKey", sha: "blobSha256" }], mutable: ["isFavorite"] },
  { section: "profile", table: "character_profile", domain: "character", label: "角色档案", fields: F.profile, boolFields: [], blobFields: [], mutable: [] },
  { section: "memories", table: "character_memories", domain: "character_memory", label: "记忆", fields: F.memories, boolFields: [], blobFields: [], mutable: [] },
  { section: "history", table: "character_history", domain: "character_history", label: "足迹", fields: F.history, boolFields: [], blobFields: [], mutable: [] },
  { section: "refs", table: "character_ref_images", domain: "character_ref", label: "参考图", fields: F.refs, boolFields: [], blobFields: [{ key: "blobKey", sha: null }], mutable: [] },
  { section: "outfits", table: "outfits", domain: "wardrobe", label: "衣橱", fields: F.outfits, boolFields: ["isCurrent", "isFavorite", "praised", "isDefault"], blobFields: [{ key: "photoBlobKey", sha: "photoSha256" }], mutable: ["isCurrent", "isFavorite"] },
  { section: "library", table: "wardrobe_library", domain: "wardrobe_library", label: "资产库", fields: F.library, boolFields: [], blobFields: [{ key: "blobKey", sha: "blobSha256" }], mutable: [] },
  { section: "stories", table: "stories", domain: "story", label: "故事", fields: F.stories, boolFields: ["isFavorite"], blobFields: [], mutable: ["isFavorite", "status", "openCount", "lastOpenedAt", "sideChatTitle"] },
  { section: "voices", table: "voices", domain: "voice", label: "声线", fields: F.voices, boolFields: ["isCurrent"], blobFields: [{ key: "sampleKey", sha: "sampleSha256" }], mutable: ["isCurrent"] },
  { section: "voiceSettings", table: "voice_settings", domain: "voice_settings", label: "声音参数", fields: F.voiceSettings, boolFields: [], blobFields: [], mutable: [] },
  { section: "voicePresets", table: "voice_presets", domain: "voice_preset", label: "声音预设", fields: F.voicePresets, boolFields: [], blobFields: [], mutable: [] },
  { section: "clips", table: "voice_clips", domain: "voice_clip", label: "生成记录", fields: F.clips, boolFields: [], blobFields: [{ key: "blobKey", sha: "blobSha256" }], mutable: [] },
];
export const specBySection = (section: string): Spec => {
  const s = SPECS.find((x) => x.section === section);
  if (!s) throw new Error(`未知分区 ${section}`);
  return s;
};

const snake = (camel: string) => camel.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const camel = (s: string) => s.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

type Db = SpaceDb<typeof schema>;
async function allRows(ctx: Ctx, query: ReturnType<typeof sql>): Promise<Row[]> {
  const db: Db = ctx.db<typeof schema>();
  const rows = await db.all<Record<string, unknown>>(query);
  return rows.map((r) => {
    const out: Row = {};
    for (const [k, v] of Object.entries(r)) {
      out[camel(k)] = (v === undefined ? null : v) as Row[string];
    }
    return out;
  });
}

export async function listSectionRows(ctx: Ctx, spec: Spec, migrationId = MIGRATION_ID): Promise<Row[]> {
  const rows = await allRows(ctx, sql`SELECT * FROM ${sql.raw(spec.table)}
    WHERE migration_id = ${migrationId} ORDER BY source_id ASC`);
  return rows.map((r) => normalizeRow(spec, r));
}

// 行归一化：只留清单字段，布尔字段转 boolean，缺失补 null。
export function normalizeRow(spec: Spec, row: Row): Row {
  const out: Row = {};
  for (const f of spec.fields) {
    let v = row[f] ?? null;
    if (spec.boolFields.includes(f)) v = v === true || v === 1;
    out[f] = v;
  }
  return out;
}

const manifestSchema = z.object({
  version: z.literal(1),
  migrationId: z.string().min(1),
  origin: z.enum(["import-payload", "captured-from-target"]),
  capturedAt: z.number(),
  pilotPhotoSourceId: z.number().nullable(),
  sections: z.record(z.string(), z.array(z.record(
    z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]),
  ))),
  media: z.array(z.object({
    key: z.string().min(1), sha256: z.string(),
    contentType: z.string(), dataBase64: z.string().optional(),
  })),
});

export async function loadManifest(ctx: Ctx): Promise<Manifest | null> {
  const raw = await getState(ctx, "private_manifest");
  if (!raw) return null;
  const parsed = manifestSchema.safeParse(JSON.parse(raw) as unknown);
  return parsed.success ? parsed.data : null;
}
export async function saveManifest(ctx: Ctx, m: Manifest) {
  // 媒体字节不长期存清单（已落 blob），只留 key/哈希/类型清单
  const slim: Manifest = { ...m, media: m.media.map(({ dataBase64: _b, ...rest }) => rest) };
  await setState(ctx, "private_manifest", JSON.stringify(slim));
}

// 解析导入参数：校验分区/字段白名单，返回清单（origin=import-payload）。
export function parsePayload(payloadJson: string): Manifest {
  let raw: unknown;
  try { raw = JSON.parse(payloadJson) as unknown; } catch { throw new Error("导入参数不是合法 JSON"); }
  const parsed = manifestSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`导入参数格式不对：${parsed.error.issues[0]?.message ?? "未知"}`);
  const m = parsed.data;
  for (const [section, rows] of Object.entries(m.sections)) {
    const spec = specBySection(section);
    for (const row of rows) {
      for (const k of Object.keys(row)) {
        if (!spec.fields.includes(k)) throw new Error(`${section} 含未知字段 ${k}，已拒绝导入`);
      }
      if (typeof row.sourceId !== "number") throw new Error(`${section} 有行缺 sourceId，已拒绝导入`);
    }
  }
  return { ...m, origin: "import-payload" };
}

// 从当前库捕获清单（第二遍读回）：行字段 + 行内 blob 清单（head 哈希/大小）。
export async function captureManifest(ctx: Ctx): Promise<Manifest> {
  const sections: Record<string, Row[]> = {};
  const media: MediaItem[] = [];
  const seen = new Set<string>();
  for (const spec of SPECS) {
    const rows = await listSectionRows(ctx, spec);
    sections[spec.section] = rows;
    for (const row of rows) {
      for (const bf of spec.blobFields) {
        const key = row[bf.key];
        if (typeof key !== "string" || !key || seen.has(key)) continue;
        seen.add(key);
        const head = await ctx.blobs.head(key).catch(() => null);
        media.push({
          key,
          sha256: (bf.sha && typeof row[bf.sha] === "string" ? row[bf.sha] as string : head?.etag ?? ""),
          contentType: head?.contentType ?? "application/octet-stream",
        });
      }
    }
  }
  const cover = (sections.photos ?? []).find((p) => p.isCover === true);
  const m: Manifest = {
    version: 1, migrationId: MIGRATION_ID, origin: "captured-from-target",
    capturedAt: Date.now(),
    pilotPhotoSourceId: typeof cover?.sourceId === "number" ? cover.sourceId : null,
    sections, media,
  };
  await saveManifest(ctx, m);
  return m;
}

// 媒体字节真导入（P0-1）：逐个解码→SHA-256 校验→落盘→head 回读 etag；
// 无字节时要求目标已存在且 etag 一致，否则拒绝（媒体未落盘不得标记 migrated）。
export async function importMedia(ctx: Ctx, media: MediaItem[]): Promise<number> {
  let written = 0;
  for (const item of media) {
    if (item.dataBase64) {
      const bytes = decodeBase64(item.dataBase64);
      const hash = await sha256Hex(bytes);
      if (item.sha256 && hash !== item.sha256) {
        throw new Error(`媒体 ${item.key} 字节哈希与清单不一致，已拒绝导入`);
      }
      await ctx.blobs.put(item.key, bytes, { contentType: item.contentType });
      written += 1;
    }
    const head = await ctx.blobs.head(item.key).catch(() => null);
    if (!head) throw new Error(`媒体 ${item.key} 未落盘（无字节且目标缺失），已拒绝导入`);
    if (item.sha256 && head.etag !== item.sha256) {
      throw new Error(`媒体 ${item.key} 落盘后哈希不一致，已拒绝导入`);
    }
  }
  return written;
}

function insertStmt(ctx: Ctx, spec: Spec, row: Row, migrationId: string, explicitId?: number) {
  const db: Db = ctx.db<typeof schema>();
  const cols = ["migration_id", "idempotency_key", ...spec.fields.map(snake)];
  const vals: (string | number | null)[] = [
    migrationId, `${migrationId}:${spec.domain}:${String(row.sourceId)}`,
    ...spec.fields.map((f) => {
      const v = row[f] ?? null;
      return typeof v === "boolean" ? (v ? 1 : 0) : v;
    }),
  ];
  if (explicitId != null) { cols.unshift("id"); vals.unshift(explicitId); }
  return db.run(sql`INSERT OR IGNORE INTO ${sql.raw(spec.table)}
    (${sql.raw(cols.join(", "))}) VALUES (${sql.join(vals.map((v) => sql`${v}`), sql`, `)})`);
}

async function batchAll(ctx: Ctx, stmts: BatchItem<"sqlite">[]) {
  if (stmts.length === 0) return;
  const db = ctx.db<typeof schema>();
  const [first, ...rest] = stmts;
  if (first) await db.batch([first, ...rest]);
}

// 幂等导入指定分区：媒体先落盘验哈希，行 batch 插入（冲突忽略防并发），
// 再回读目标 ID 并 batch 写 ID 映射。返回各分区新建数。
export async function importSections(
  ctx: Ctx, manifest: Manifest, sections: string[],
): Promise<Record<string, number>> {
  const wanted = new Set(sections);
  const mediaKeys = new Set<string>();
  for (const section of sections) {
    const spec = specBySection(section);
    for (const row of manifest.sections[section] ?? []) {
      for (const bf of spec.blobFields) {
        const key = row[bf.key];
        if (typeof key === "string" && key) mediaKeys.add(key);
      }
    }
  }
  await importMedia(ctx, manifest.media.filter((m) => mediaKeys.has(m.key)));
  // 行引用了媒体但清单没给媒体条目：目标必须已有且哈希对得上
  const listed = new Set(manifest.media.map((m) => m.key));
  for (const section of sections) {
    const spec = specBySection(section);
    for (const row of manifest.sections[section] ?? []) {
      for (const bf of spec.blobFields) {
        const key = row[bf.key];
        if (typeof key !== "string" || !key || listed.has(key)) continue;
        const head = await ctx.blobs.head(key).catch(() => null);
        const want = bf.sha ? row[bf.sha] : null;
        if (!head || (typeof want === "string" && want && head.etag !== want)) {
          throw new Error(`${spec.label}行内媒体 ${key} 未落盘或哈希不一致，已拒绝导入`);
        }
      }
    }
  }
  void wanted;
  const created: Record<string, number> = {};
  for (const section of sections) {
    const spec = specBySection(section);
    const rows = (manifest.sections[section] ?? []).map((r) => normalizeRow(spec, r));
    const before = await listSectionRows(ctx, spec, manifest.migrationId);
    const beforeIds = new Set(before.map((r) => r.sourceId));
    // 已存在行不可变字段必须与清单一致，否则拒绝（防错源复用）
    for (const row of rows) {
      const existing = before.find((r) => r.sourceId === row.sourceId);
      if (!existing) continue;
      for (const f of spec.fields) {
        if (spec.mutable.includes(f)) continue;
        if (existing[f] !== row[f]) {
          throw new Error(`${spec.label} sourceId=${String(row.sourceId)} 已存在且字段 ${f} 与清单不一致，已拒绝导入`);
        }
      }
    }
    await batchAll(ctx, rows.map((r) => insertStmt(ctx, spec, r, manifest.migrationId) as BatchItem<"sqlite">));
    const after = await allRows(ctx, sql`SELECT id, source_id FROM ${sql.raw(spec.table)}
      WHERE migration_id = ${manifest.migrationId}`);
    const idBySource = new Map(after.map((r) => [r.sourceId, r.id]));
    created[section] = rows.filter((r) => !beforeIds.has(r.sourceId)).length;
    const db: Db = ctx.db<typeof schema>();
    await batchAll(ctx, rows.map((r) => db.run(sql`
      INSERT INTO id_map (migration_id, domain, source_id, target_id, idempotency_key, status)
      VALUES (${manifest.migrationId}, ${spec.domain}, ${r.sourceId as number},
        ${(idBySource.get(r.sourceId) as number | undefined) ?? null},
        ${`${manifest.migrationId}:${spec.domain}:${String(r.sourceId)}`}, 'migrated')
      ON CONFLICT(idempotency_key) DO UPDATE SET target_id = excluded.target_id,
        migration_id = excluded.migration_id,
        status = CASE WHEN id_map.status = 'verified' THEN 'verified' ELSE 'migrated' END`,
    ) as BatchItem<"sqlite">));
  }
  return created;
}

// 逐字段核对一个分区（P0-3）：计数、全部字段、行内 blob 哈希、ID 映射反查。
export async function verifySection(
  ctx: Ctx, manifest: Manifest, section: string,
  onlySourceIds?: Set<number>,
): Promise<Check[]> {
  const spec = specBySection(section);
  const expected = (manifest.sections[section] ?? [])
    .map((r) => normalizeRow(spec, r))
    .filter((r) => !onlySourceIds || onlySourceIds.has(r.sourceId as number));
  const actualAll = await listSectionRows(ctx, spec, manifest.migrationId);
  const actual = actualAll.filter((r) => !onlySourceIds || onlySourceIds.has(r.sourceId as number));
  const checks: Check[] = [];
  checks.push({
    label: `${spec.label}计数 ${expected.length}`,
    ok: actual.length === expected.length,
    detail: `当前 ${actual.length} 条 · 清单 ${expected.length} 条（来源 ${manifest.origin}）`,
  });
  const diffs: string[] = [];
  for (const exp of expected) {
    const act = actual.find((r) => r.sourceId === exp.sourceId);
    if (!act) { diffs.push(`sourceId=${String(exp.sourceId)} 缺失`); continue; }
    for (const f of spec.fields) {
      if (act[f] !== exp[f]) diffs.push(`sourceId=${String(exp.sourceId)}.${f}`);
    }
  }
  checks.push({
    label: `${spec.label}逐字段一致（含收藏/当前等可变字段）`,
    ok: diffs.length === 0,
    detail: diffs.length === 0 ? `${expected.length} 条全部字段与清单一致` : `不一致：${diffs.slice(0, 8).join("、")}`,
  });
  // 行内 blob key 回读哈希（不用清单/常量 key 代替行内引用）
  let blobTotal = 0;
  const blobBad: string[] = [];
  for (const act of actual) {
    for (const bf of spec.blobFields) {
      const key = act[bf.key];
      if (typeof key !== "string" || !key) continue;
      blobTotal += 1;
      const head = await ctx.blobs.head(key).catch(() => null);
      const want = bf.sha ? act[bf.sha] : null;
      if (!head || (typeof want === "string" && want && head.etag !== want)) {
        blobBad.push(`sourceId=${String(act.sourceId)}`);
      }
    }
  }
  if (spec.blobFields.length > 0) {
    checks.push({
      label: `${spec.label}行内媒体 SHA-256 一致（${blobTotal} 个）`,
      ok: blobBad.length === 0,
      detail: blobBad.length === 0
        ? "按行内 blob key 回读，etag 与行内哈希逐一相同"
        : `缺失或哈希不一致：${blobBad.join("、")}`,
    });
  }
  // ID 映射逐条反查：domain/sourceId/幂等键/status + 目标行存在且对得上
  const mapRows = await allRows(ctx, sql`SELECT * FROM id_map
    WHERE migration_id = ${manifest.migrationId} AND domain = ${spec.domain}`);
  const targetRows = await allRows(ctx, sql`SELECT id, source_id, migration_id
    FROM ${sql.raw(spec.table)} WHERE migration_id = ${manifest.migrationId}`);
  const mapBad: string[] = [];
  for (const exp of expected) {
    const m = mapRows.find((r) => r.sourceId === exp.sourceId);
    if (!m) { mapBad.push(`sourceId=${String(exp.sourceId)} 无映射`); continue; }
    if (m.idempotencyKey !== `${manifest.migrationId}:${spec.domain}:${String(exp.sourceId)}`) {
      mapBad.push(`sourceId=${String(exp.sourceId)} 幂等键不对`);
    }
    if (m.status !== "migrated" && m.status !== "verified") {
      mapBad.push(`sourceId=${String(exp.sourceId)} status=${String(m.status)}`);
    }
    const target = targetRows.find((r) => r.id === m.targetId);
    if (!target || target.sourceId !== exp.sourceId) {
      mapBad.push(`sourceId=${String(exp.sourceId)} 目标行反查失败`);
    }
  }
  checks.push({
    label: `${spec.label} ID 映射逐条反查（${expected.length} 条）`,
    ok: mapBad.length === 0,
    detail: mapBad.length === 0
      ? "domain/sourceId/幂等键/status 与目标行逐条对得上"
      : mapBad.slice(0, 8).join("、"),
  });
  return checks;
}

export async function markMapsVerified(ctx: Ctx, domains: string[]) {
  const db: Db = ctx.db<typeof schema>();
  await batchAll(ctx, domains.map((d) => db.run(sql`
    UPDATE id_map SET status = 'verified'
    WHERE migration_id = ${MIGRATION_ID} AND domain = ${d} AND target_id IS NOT NULL`,
  ) as BatchItem<"sqlite">));
}

// 真实证据（P0-6）：每域计数/canonical 哈希/blob 清单 + 第二遍读回计数比对。
export type Evidence = {
  generatedAt: number;
  migrationId: string;
  manifestOrigin: string;
  domains: {
    section: string; label: string; count: number; secondReadbackCount: number;
    canonicalSha256: string;
    blobs: { key: string; rowSha256: string | null; etag: string | null; sizeBytes: number | null; ok: boolean }[];
  }[];
  idMap: { domain: string; sourceId: number; targetId: number | null; status: string }[];
};
export async function generateEvidence(ctx: Ctx): Promise<Evidence> {
  const manifest = await loadManifest(ctx);
  const domains: Evidence["domains"] = [];
  for (const spec of SPECS) {
    const rows = await listSectionRows(ctx, spec);
    const blobs: Evidence["domains"][number]["blobs"] = [];
    for (const row of rows) {
      for (const bf of spec.blobFields) {
        const key = row[bf.key];
        if (typeof key !== "string" || !key) continue;
        const head = await ctx.blobs.head(key).catch(() => null);
        const rowSha = bf.sha && typeof row[bf.sha] === "string" ? row[bf.sha] as string : null;
        blobs.push({
          key, rowSha256: rowSha, etag: head?.etag ?? null,
          sizeBytes: head?.sizeBytes ?? null,
          ok: !!head && (!rowSha || head.etag === rowSha),
        });
      }
    }
    const second = await listSectionRows(ctx, spec);
    domains.push({
      section: spec.section, label: spec.label,
      count: rows.length, secondReadbackCount: second.length,
      canonicalSha256: await sha256Hex(stableStringify(rows)),
      blobs,
    });
  }
  const mapRows = await allRows(ctx, sql`SELECT domain, source_id, target_id, status
    FROM id_map WHERE migration_id = ${MIGRATION_ID} ORDER BY domain, source_id`);
  const evidence: Evidence = {
    generatedAt: Date.now(), migrationId: MIGRATION_ID,
    manifestOrigin: manifest?.origin ?? "none",
    domains,
    idMap: mapRows.map((r) => ({
      domain: String(r.domain), sourceId: Number(r.sourceId),
      targetId: r.targetId == null ? null : Number(r.targetId), status: String(r.status),
    })),
  };
  await setState(ctx, "evidence_json", JSON.stringify(evidence));
  return evidence;
}

// 可变字段切换后同步清单，避免核对拿旧值误报。
export async function syncManifestMutable(
  ctx: Ctx, section: string, sourceId: number, patch: Row,
) {
  const manifest = await loadManifest(ctx);
  if (!manifest) return;
  const rows = manifest.sections[section] ?? [];
  const row = rows.find((r) => r.sourceId === sourceId);
  if (!row) return;
  Object.assign(row, patch);
  await saveManifest(ctx, manifest);
}

export { insertStmt, batchAll, allRows };
