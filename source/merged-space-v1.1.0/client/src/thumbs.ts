import { api } from "./api";

// 首启缩略图幂等补齐：先调服务端回填（bootstrap/import 同一路径），
// 仍缺的（非 JPEG 等服务端不生成的）用 canvas 缩到宽 400 上传兜底。
// 全部齐全时两次调用都是空转，不重复生成。
export async function backfillThumbnailsOnFirstLoad(): Promise<boolean> {
  const r = await api.album_backfill_thumbnails({});
  let changed = r.created > 0;
  if (r.failed.length > 0) {
    const { pending } = await api.album_thumb_pending({});
    for (const p of pending) {
      if (!p.imageUrl) continue;
      try {
        const img = new Image();
        img.src = p.imageUrl;
        await img.decode();
        const width = Math.min(400, img.naturalWidth || 400);
        const height = Math.max(
          1, Math.round((img.naturalHeight || width) * width / (img.naturalWidth || width)),
        );
        const canvas = document.createElement("canvas");
        canvas.width = width; canvas.height = height;
        canvas.getContext("2d")?.drawImage(img, 0, 0, width, height);
        const dataBase64 = canvas.toDataURL("image/jpeg", 0.82).split(",")[1] ?? "";
        if (dataBase64) {
          await api.album_set_thumbnail({ id: p.id, dataBase64, width });
          changed = true;
        }
      } catch { /* 单张失败保留原图展示，下次首启再试 */ }
    }
  }
  if (changed) await api.media_verify({}).catch(() => null);
  return changed;
}
