import { z, type Ctx } from "@hatch/space-sdk";
import { eq } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import * as schema from "./schema";

// 各域共享工具（唯一出处）：迁移 id、哈希、状态 KV、核对形状、核对过期标记。
// 私有实例数据不进源码：行数据与媒体字节经导入参数进入，只存数据库（见 manifest.ts）。
export const MIGRATION_ID = "827a6a44-8b58-48cd-a032-4fe66c7e0aeb";

export const checkOut = z.object({ label: z.string(), ok: z.boolean(), detail: z.string() });
export type Check = z.infer<typeof checkOut>;

export const idMapOut = z.object({
  domain: z.string(), sourceId: z.number(),
  targetId: z.number().nullable(), status: z.string(),
});
export type IdMapRow = typeof schema.idMap.$inferSelect;

export async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const buf = await crypto.subtle.digest("SHA-256", bytes.buffer as ArrayBuffer);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// 稳定 canonical JSON：对象键排序，数组保序，供快照/核对/证据哈希。
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

export function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64.replace(/\s/g, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

export async function getState(ctx: Ctx, key: string): Promise<string | null> {
  const [row] = await ctx.db<typeof schema>().select().from(schema.pilotState)
    .where(eq(schema.pilotState.key, key));
  return row?.value ?? null;
}

// 状态 KV 批量写入（单 batch 原子提交，防半成品）。
export async function setStates(ctx: Ctx, pairs: [string, string][]) {
  if (pairs.length === 0) return;
  const db = ctx.db<typeof schema>();
  const now = Date.now();
  const stmts: BatchItem<"sqlite">[] = pairs.map(([key, value]) => db.insert(schema.pilotState)
    .values({ key, value, updatedAt: now })
    .onConflictDoUpdate({ target: schema.pilotState.key, set: { value, updatedAt: now } }));
  const [first, ...rest] = stmts;
  if (first) await db.batch([first, ...rest]);
}
export async function setState(ctx: Ctx, key: string, value: string) {
  await setStates(ctx, [[key, value]]);
}

// 核对过期：收藏/当前切换后旧核对不再显示通过，标过期等重跑。
export type VerifyScope = "pilot" | "core" | "media";
export async function markStale(ctx: Ctx, scopes: VerifyScope[]) {
  await setStates(ctx, scopes.map((s) => [`verify_stale:${s}`, String(Date.now())] as [string, string]));
}
export async function isStale(ctx: Ctx, scope: VerifyScope, checkedAt: number | null): Promise<boolean> {
  const raw = await getState(ctx, `verify_stale:${scope}`);
  if (!raw) return false;
  return checkedAt == null || Number(raw) > checkedAt;
}
export async function clearStale(ctx: Ctx, scope: VerifyScope) {
  await setState(ctx, `verify_stale:${scope}`, "0");
}
