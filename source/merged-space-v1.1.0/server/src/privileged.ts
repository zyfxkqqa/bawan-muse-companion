import { definePrivilegedContracts, definePrivilegedHandlers, z } from "@hatch/space-sdk";
import { homedir } from "node:os";
import { join } from "node:path";

// 本机特权处理：WebP 等非 JPEG 原图服务端纯 JS 解不了，交给本机
// GraphicsMagick 缩到目标宽转 JPEG。字节由动作传入；动作取不到字节时
// 传 slug+blobKey+sha256，本机按 blob 对象布局读文件（对象文件名是
// sha256(key)，objects/<前2位>/<sha256(key)>）并验内容哈希。
// 共享副本无本机处理时动作捕获失败、走客户端 canvas 兜底。

export const contracts = definePrivilegedContracts({
  makeThumbnail: {
    request: z.object({
      dataBase64: z.string().max(40_000_000).optional(),
      slug: z.string().max(80).optional(),
      blobKey: z.string().max(300).optional(),
      sha256: z.string().length(64).optional(),
      width: z.number().int().min(1).max(400),
    }),
    response: z.object({
      dataBase64: z.string(),
      byteLength: z.number(),
    }),
    timeoutMs: 60_000,
  },
});

function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64.replace(/\s/g, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}
function encodeBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export const handlers = definePrivilegedHandlers(contracts, {
  async makeThumbnail(args) {
    let bytes: Uint8Array;
    if (args.dataBase64) {
      bytes = decodeBase64(args.dataBase64);
    } else if (args.slug && args.blobKey && args.sha256) {
      if (!/^[a-z0-9][a-z0-9-]*$/.test(args.slug) || !/^[0-9a-f]{64}$/.test(args.sha256)) {
        throw new Error("slug/sha256 格式不对");
      }
      const keyDigest = await crypto.subtle.digest(
        "SHA-256", new TextEncoder().encode(args.blobKey),
      );
      const keyHash = [...new Uint8Array(keyDigest)]
        .map((b) => b.toString(16).padStart(2, "0")).join("");
      const path = join(
        homedir(), "workspace", "ts-spaces", args.slug,
        "blobs", "objects", keyHash.slice(0, 2), keyHash,
      );
      bytes = new Uint8Array(await Bun.file(path).arrayBuffer());
      const digest = await crypto.subtle.digest("SHA-256", bytes.buffer as ArrayBuffer);
      const hex = [...new Uint8Array(digest)]
        .map((b) => b.toString(16).padStart(2, "0")).join("");
      if (hex !== args.sha256) throw new Error("本机 blob 文件哈希与行内记录不一致");
    } else {
      throw new Error("makeThumbnail 需要 dataBase64 或 slug+blobKey+sha256");
    }
    const proc = Bun.spawn(
      ["gm", "convert", "-", "-resize", `${args.width}x>`, "-quality", "82", "jpg:-"],
      { stdin: "pipe", stdout: "pipe", stderr: "pipe" },
    );
    proc.stdin.write(bytes);
    await proc.stdin.end();
    const [out, err, code] = await Promise.all([
      new Response(proc.stdout).arrayBuffer(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (code !== 0 || out.byteLength === 0) {
      throw new Error(`gm convert 失败（exit ${code}）：${err.slice(0, 200)}`);
    }
    const thumb = new Uint8Array(out);
    return { dataBase64: encodeBase64(thumb), byteLength: thumb.length };
  },
});
