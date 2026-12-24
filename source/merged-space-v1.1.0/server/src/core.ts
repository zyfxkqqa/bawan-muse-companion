import { z, type Ctx } from "@hatch/space-sdk";
import { eq } from "drizzle-orm";
import * as schema from "./schema";
import {
  MIGRATION_ID, checkOut, getState, isStale, setStates, sha256Hex, type Check,
} from "./shared";
import {
  listSectionRows, loadManifest, markMapsVerified, specBySection, verifySection,
} from "./manifest";
import { parseDoc } from "./role";

// 核心域编排：角色/衣橱/故事/声音各分区逐字段核对（manifest 通用引擎）+ 唯一性检查。
export const CORE_SECTIONS = [
  "profile", "memories", "history", "refs", "outfits", "library",
  "stories", "voices", "voiceSettings", "voicePresets",
];
export const MEDIA_SECTIONS = ["photos", "clips"];

export const coreCountsOut = z.object({
  memories: z.number(), history: z.number(), refImages: z.number(), rules: z.number(),
  outfits: z.number(), library: z.number(), stories: z.number(),
  voices: z.number(), presets: z.number(),
});
export const coreVerifyOut = z.object({
  passed: z.boolean(), checkedAt: z.number(), stale: z.boolean(),
  counts: coreCountsOut, checks: z.array(checkOut),
});
export type CoreVerify = z.infer<typeof coreVerifyOut>;

export async function coreCounts(ctx: Ctx): Promise<z.infer<typeof coreCountsOut>> {
  const db = ctx.db<typeof schema>();
  const count = async (section: string) =>
    (await listSectionRows(ctx, specBySection(section))).length;
  const [profile] = await db.select().from(schema.characterProfile)
    .where(eq(schema.characterProfile.migrationId, MIGRATION_ID));
  const doc = parseDoc(profile?.docJson);
  return {
    memories: await count("memories"),
    history: await count("history"),
    refImages: await count("refs"),
    rules: doc.rules?.length ?? 0,
    outfits: await count("outfits"),
    library: await count("library"),
    stories: await count("stories"),
    voices: await count("voices"),
    presets: await count("voicePresets"),
  };
}

export async function verifyCore(ctx: Ctx): Promise<CoreVerify> {
  const manifest = await loadManifest(ctx);
  const checks: Check[] = [];
  if (!manifest) {
    checks.push({
      label: "私有清单在位", ok: false,
      detail: "还没有清单：先经导入参数导入，或在备份页从当前库捕获清单",
    });
  } else {
    for (const section of CORE_SECTIONS) {
      checks.push(...await verifySection(ctx, manifest, section));
    }
  }
  const db = ctx.db<typeof schema>();
  const outfits = await db.select().from(schema.outfits)
    .where(eq(schema.outfits.migrationId, MIGRATION_ID));
  const voices = await db.select().from(schema.voices)
    .where(eq(schema.voices.migrationId, MIGRATION_ID));
  const [profile] = await db.select().from(schema.characterProfile)
    .where(eq(schema.characterProfile.migrationId, MIGRATION_ID));
  const doc = parseDoc(profile?.docJson);
  const rules = doc.rules ?? [];
  checks.push({
    label: "当前穿着归衣橱且唯一",
    ok: outfits.filter((o) => o.isCurrent).length === 1,
    detail: `当前穿着「${outfits.find((o) => o.isCurrent)?.name ?? "无"}」· 收藏 ${outfits.filter((o) => o.isFavorite).length} 套`,
  });
  const services = [...new Set(voices.map((v) => v.service))];
  checks.push({
    label: "当前声线归声音且唯一（全部声线原样）",
    ok: voices.filter((v) => v.isCurrent).length === 1,
    detail: `当前「${voices.find((v) => v.isCurrent)?.title ?? "无"}」· 声线共 ${voices.length} 条 · 服务 ${services.join("/")}`,
  });
  checks.push({
    label: "角色档案 doc 哈希自洽",
    ok: !!profile && (await sha256Hex(profile.docJson)) === profile.docSha256,
    detail: profile
      ? `doc ${profile.docSha256.slice(0, 16)}… · 规则 ${rules.length} 条（启用 ${rules.filter((r) => r.enabled).length}）`
      : "档案未导入",
  });
  const passed = checks.every((c) => c.ok);
  if (passed) {
    await markMapsVerified(ctx, CORE_SECTIONS.map((s) => specBySection(s).domain));
  }
  const result: CoreVerify = {
    passed, checkedAt: Date.now(), stale: false,
    counts: await coreCounts(ctx), checks,
  };
  await setStates(ctx, [
    ["core_last_verify", JSON.stringify(result)], ["verify_stale:core", "0"],
  ]);
  return result;
}

export async function getCoreVerify(ctx: Ctx): Promise<CoreVerify | null> {
  const raw = await getState(ctx, "core_last_verify");
  if (!raw) return null;
  const v = JSON.parse(raw) as CoreVerify;
  return { ...v, stale: await isStale(ctx, "core", v.checkedAt) };
}
