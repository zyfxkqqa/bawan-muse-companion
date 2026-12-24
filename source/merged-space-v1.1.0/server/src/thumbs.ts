import { defineAction, z, type Ctx } from "@hatch/space-sdk";
import { asc, eq } from "drizzle-orm";
import { decode as decodeJpeg, encode as encodeJpeg } from "jpeg-js";
import { contracts } from "@space/privileged";
import * as schema from "./schema";
import { MIGRATION_ID, decodeBase64, sha256Hex } from "./shared";

// 相册缩略图服务端回填（幂等）：缺 thumb 的照片逐张缩到宽 400（原图不足
// 400 用实际宽度）、落 blob 并回填 thumb_blob_key/thumb_width，已有且 blob
// 在位的不重复生成。JPEG 纯 JS 解码缩放；WebP 等走本机 privileged gm 转换
// （字节由动作传入，取不到字节时传 slug+sha256 本机读 blob 文件验哈希）。
// bootstrap/import/快照恢复/首启都跑，不靠打开相册页；客户端 canvas 只兜底。

export const THUMB_WIDTH = 400;
export const thumbPrivileged = [contracts.makeThumbnail];

export type ThumbBackfill = {
  total: number; already: number; created: number;
  failed: { id: number; error: string }[];
  widths: Record<string, number>;
};

async function fetchBlobBytes(ctx: Ctx, key: string): Promise<Uint8Array> {
  const urls: string[] = [];
  for (const opts of [{ public: true }, undefined] as const) {
    try {
      const u = await ctx.blobs.getUrl(key, opts);
      if (u && !urls.includes(u)) urls.push(u);
    } catch { /* 继续试下一个 */ }
  }
  let lastError = "无可用 blob URL";
  for (const url of urls) {
    try {
      const res = await fetch(url);
      if (!res.ok) { lastError = `fetch ${url.slice(0, 60)} -> HTTP ${res.status}`; continue; }
      return new Uint8Array(await res.arrayBuffer());
    } catch (e) {
      lastError = `fetch ${url.slice(0, 60)} 失败：${e instanceof Error ? e.message : String(e)}`;
    }
  }
  throw new Error(lastError);
}

function encodeBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

// JPEG SOF 段读实际宽高（privileged 转换结果回填 thumb_width 用）。
function jpegWidth(bytes: Uint8Array): number {
  let i = 2;
  while (i + 9 < bytes.length) {
    if (bytes[i] !== 0xff) break;
    const marker = bytes[i + 1] ?? 0;
    const len = ((bytes[i + 2] ?? 0) << 8) + (bytes[i + 3] ?? 0);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return ((bytes[i + 7] ?? 0) << 8) + (bytes[i + 8] ?? 0);
    }
    i += 2 + len;
  }
  throw new Error("缩略图 JPEG 尺寸解析失败");
}

// 双线性缩放 RGBA 到目标宽（保持比例），供 JPEG 编码。
function resizeRgba(
  src: Uint8Array, srcW: number, srcH: number, dstW: number,
): { data: Uint8Array; width: number; height: number } {
  const dstH = Math.max(1, Math.round(srcH * dstW / srcW));
  const out = new Uint8Array(dstW * dstH * 4);
  for (let y = 0; y < dstH; y += 1) {
    const sy = (y + 0.5) * srcH / dstH - 0.5;
    const y0 = Math.max(0, Math.floor(sy));
    const y1 = Math.min(srcH - 1, y0 + 1);
    const fy = Math.min(1, Math.max(0, sy - y0));
    for (let x = 0; x < dstW; x += 1) {
      const sx = (x + 0.5) * srcW / dstW - 0.5;
      const x0 = Math.max(0, Math.floor(sx));
      const x1 = Math.min(srcW - 1, x0 + 1);
      const fx = Math.min(1, Math.max(0, sx - x0));
      const dst = (y * dstW + x) * 4;
      for (let c = 0; c < 4; c += 1) {
        const p00 = src[(y0 * srcW + x0) * 4 + c] ?? 0;
        const p10 = src[(y0 * srcW + x1) * 4 + c] ?? 0;
        const p01 = src[(y1 * srcW + x0) * 4 + c] ?? 0;
        const p11 = src[(y1 * srcW + x1) * 4 + c] ?? 0;
        out[dst + c] = Math.round(
          (p00 * (1 - fx) + p10 * fx) * (1 - fy)
          + (p01 * (1 - fx) + p11 * fx) * fy,
        );
      }
    }
  }
  return { data: out, width: dstW, height: dstH };
}

type PhotoRow = typeof schema.photos.$inferSelect;

async function makeThumb(
  ctx: Ctx, row: PhotoRow,
): Promise<{ bytes: Uint8Array; width: number }> {
  let original: Uint8Array | null = null;
  let fetchError = "";
  try {
    original = await fetchBlobBytes(ctx, row.blobKey);
    if (row.blobSha256 && await sha256Hex(original) !== row.blobSha256) {
      throw new Error("原图字节哈希与行内记录不一致，拒绝生成");
    }
  } catch (e) {
    fetchError = e instanceof Error ? e.message : String(e);
    original = null;
  }
  const isJpeg = original != null && original[0] === 0xff && original[1] === 0xd8;
  if (original && isJpeg) {
    const img = decodeJpeg(original, { useTArray: true, maxMemoryUsageInMB: 1024 });
    const width = Math.min(THUMB_WIDTH, img.width);
    const bytes = width === img.width
      ? original
      : new Uint8Array(encodeJpeg(
        resizeRgba(img.data, img.width, img.height, width), 82,
      ).data);
    return { bytes, width };
  }
  // WebP 等非 JPEG（或取不到字节）：本机 gm 转换
  try {
    const r = await ctx.executePrivileged(contracts.makeThumbnail, original
      ? { dataBase64: encodeBase64(original), width: THUMB_WIDTH }
      : {
        slug: ctx.slug, blobKey: row.blobKey,
        sha256: row.blobSha256 ?? undefined, width: THUMB_WIDTH,
      });
    const bytes = decodeBase64(r.dataBase64);
    return { bytes, width: jpegWidth(bytes) };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(fetchError && !original
      ? `取原图失败（${fetchError}）；本机转换也失败：${msg}`
      : `本机转换失败：${msg}`);
  }
}

export async function ensureThumbnails(ctx: Ctx): Promise<ThumbBackfill> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.photos)
    .where(eq(schema.photos.migrationId, MIGRATION_ID))
    .orderBy(asc(schema.photos.sourceId));
  const live = rows.filter((r) => r.trashed === 0 && r.mediaType !== "video");
  const result: ThumbBackfill = {
    total: live.length, already: 0, created: 0, failed: [], widths: {},
  };
  for (const row of live) {
    if (row.thumbBlobKey && row.thumbWidth) {
      const head = await ctx.blobs.head(row.thumbBlobKey).catch(() => null);
      if (head) {
        result.already += 1;
        result.widths[String(row.id)] = row.thumbWidth;
        continue;
      }
    }
    try {
      const { bytes, width } = await makeThumb(ctx, row);
      if (width < 1 || width > THUMB_WIDTH) throw new Error(`缩略图宽度异常 ${width}`);
      const key = `thumbs/photo-${row.id}-400.jpg`;
      const hash = await sha256Hex(bytes);
      await ctx.blobs.put(key, bytes, { contentType: "image/jpeg" });
      const head = await ctx.blobs.head(key).catch(() => null);
      if (!head || head.etag !== hash) throw new Error("缩略图落盘后哈希不一致");
      await db.update(schema.photos)
        .set({ thumbBlobKey: key, thumbWidth: width })
        .where(eq(schema.photos.id, row.id));
      result.created += 1;
      result.widths[String(row.id)] = width;
    } catch (e) {
      result.failed.push({
        id: row.id, error: e instanceof Error ? e.message : String(e),
      });
    }
  }
  return result;
}

export const thumbActions = {
  album_backfill_thumbnails: defineAction({
    description: "幂等回填全部相册照片的 400px 缩略图（服务端生成落盘，已有不重复），返回总数/已存在/新建/失败与各张实际宽度。",
    privileged: thumbPrivileged,
    request: z.object({}),
    response: z.object({
      total: z.number(), already: z.number(), created: z.number(),
      failed: z.array(z.object({ id: z.number(), error: z.string() })),
      widths: z.record(z.string(), z.number()),
    }),
    async handler(ctx) {
      const r = await ensureThumbnails(ctx);
      ctx.invalidateQueries();
      return r;
    },
  }),

  album_thumb_pending: defineAction({
    description: "列出仍缺缩略图的照片（id+原图 URL），供客户端首启 canvas 兜底生成；齐全时为空。",
    request: z.object({}),
    response: z.object({
      pending: z.array(z.object({
        id: z.number(), imageUrl: z.string().nullable(),
      })),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.photos)
        .where(eq(schema.photos.migrationId, MIGRATION_ID))
        .orderBy(asc(schema.photos.sourceId));
      const pending = rows.filter((r) => r.trashed === 0 && r.mediaType !== "video" && !r.thumbBlobKey);
      return {
        pending: await Promise.all(pending.map(async (r) => ({
          id: r.id,
          imageUrl: await ctx.blobs.getUrl(r.blobKey).catch(() => null),
        }))),
      };
    },
  }),
};
