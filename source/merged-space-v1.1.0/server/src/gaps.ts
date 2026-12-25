import { defineAction, z, type Ctx } from "@hatch/space-sdk";
import { asc, eq, sql } from "drizzle-orm";
import * as schema from "./schema";
import {
  MIGRATION_ID, decodeBase64, getState, markStale, setState, sha256Hex,
} from "./shared";
import { loadManifest, saveManifest, syncManifestMutable } from "./manifest";
import { deleteRow, getRow, imageInput, insertRow, updateRow, uploadImage } from "./crud";
import { characterDocOut } from "./role";
import { parseTags } from "./wardrobe";
import { storyOut } from "./story";

// 对账缺口补齐（2026-12-25 主人令一次性补齐，Drive 先本地不接）：
// 1 主动找你执行链 2 场景图自动生成 3 资产白底图 4 相册视频/批量/整理
// 5 声音 Fish 在线搜/添加/删除/标记同步 6 故事一句话拟草稿/复制。
// 备份记录手动补录/删/改备注/移回收站见 autobackup.ts。

type Doc = z.infer<typeof characterDocOut>;
const okOut = z.object({ ok: z.literal(true) });

async function stale(ctx: Ctx, scopes: ("pilot" | "core" | "media")[]) {
  await markStale(ctx, scopes);
  ctx.invalidateQueries();
}

async function loadDoc(ctx: Ctx): Promise<{ profileId: number; sourceId: number; doc: Doc }> {
  const db = ctx.db<typeof schema>();
  const [profile] = await db.select().from(schema.characterProfile)
    .where(eq(schema.characterProfile.migrationId, MIGRATION_ID));
  if (!profile) throw new Error("角色档案尚未导入，先去「备份」页导入");
  const parsed = characterDocOut.safeParse(JSON.parse(profile.docJson) as unknown);
  if (!parsed.success) throw new Error("角色档案格式异常，未做任何修改");
  return { profileId: profile.id, sourceId: profile.sourceId, doc: parsed.data };
}

async function saveDocPatch(ctx: Ctx, patch: Partial<Doc>): Promise<Doc> {
  const { profileId, sourceId, doc } = await loadDoc(ctx);
  const now = Date.now();
  const next: Doc = { ...doc, ...patch, updatedAt: new Date(now).toISOString() };
  const docJson = JSON.stringify(next);
  const docSha256 = await sha256Hex(docJson);
  await ctx.db<typeof schema>().update(schema.characterProfile)
    .set({ docJson, docSha256, sourceUpdatedAt: now })
    .where(eq(schema.characterProfile.id, profileId));
  await syncManifestMutable(ctx, "profile", sourceId, {
    docJson, docSha256, sourceUpdatedAt: now,
  });
  await markStale(ctx, ["core"]);
  ctx.invalidateQueries();
  return next;
}

async function registerMedia(
  ctx: Ctx, key: string, sha256: string, contentType: string,
) {
  const manifest = await loadManifest(ctx);
  if (manifest && !manifest.media.some((m) => m.key === key)) {
    manifest.media.push({ key, sha256, contentType });
    await saveManifest(ctx, manifest);
  }
}

// ---------- 1. 主动找你执行链 ----------
// 状态存 pilot_state.proactive_state（不进迁移清单）；开关/程度/时段读
// 角色档案原值不擅自改。定时检查由每 5 分钟的 agent 定时任务调
// proactive_tick 认领（pending 去重、过期失效），到点在陪伴旁聊真发
// 消息后调 proactive_record_delivered 回报；安静时段=主动时段外不发，
// 冷却按程度算、每天有上限，一键停立即停掉执行链（档案开关不动）。

const proactiveHistoryOut = z.object({
  id: z.string(), at: z.number(), kind: z.string(), text: z.string(),
  status: z.string(), note: z.string(),
});
const proactivePendingOut = z.object({
  id: z.string(), createdAt: z.number(), kind: z.string(),
  manual: z.boolean(), dedupeKey: z.string(),
});
type ProactiveState = {
  stopped: boolean;
  snoozeUntil: number | null;
  lastContactAt: number | null;
  lastDeliveredAt: number | null;
  pending: z.infer<typeof proactivePendingOut> | null;
  history: z.infer<typeof proactiveHistoryOut>[];
};
const EMPTY_PROACTIVE: ProactiveState = {
  stopped: false, snoozeUntil: null, lastContactAt: null,
  lastDeliveredAt: null, pending: null, history: [],
};

async function loadProactive(ctx: Ctx): Promise<ProactiveState> {
  const raw = await getState(ctx, "proactive_state");
  if (!raw) return { ...EMPTY_PROACTIVE };
  try {
    const p = JSON.parse(raw) as Partial<ProactiveState>;
    return {
      stopped: p.stopped === true,
      snoozeUntil: typeof p.snoozeUntil === "number" ? p.snoozeUntil : null,
      lastContactAt: typeof p.lastContactAt === "number" ? p.lastContactAt : null,
      lastDeliveredAt: typeof p.lastDeliveredAt === "number" ? p.lastDeliveredAt : null,
      pending: p.pending ?? null,
      history: Array.isArray(p.history) ? p.history.slice(0, 50) : [],
    };
  } catch { return { ...EMPTY_PROACTIVE }; }
}
async function saveProactive(ctx: Ctx, state: ProactiveState) {
  state.history = state.history.slice(0, 50);
  await setState(ctx, "proactive_state", JSON.stringify(state));
  ctx.invalidateQueries();
}
function pushHistory(
  state: ProactiveState, kind: string, text: string, status: string, note = "",
) {
  state.history.unshift({
    id: `ph-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    at: Date.now(), kind, text: text.slice(0, 500), status, note,
  });
}

// Asia/Shanghai 当地日期/小时/分钟（主动时段按主人时区）
function shanghaiParts(at = Date.now()): { date: string; hour: number; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit",
    day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(new Date(at));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  const hour = Number(get("hour")) % 24;
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    hour, minutes: hour * 60 + Number(get("minute")),
  };
}
// 冷却：程度 100 → 2 小时，程度越低间隔越长（上限 12 小时）
function cooldownMinutes(level: number): number {
  return Math.round(Math.min(720, Math.max(120, 720 - level * 6)));
}
// 每天上限：程度 100 → 4 次，程度低更少
function dailyCap(level: number): number {
  return Math.max(1, Math.ceil(level / 25));
}
// 把时刻推到主动时段内（时段外顺延到下一个开始时间）
function intoWindow(at: number, startHour: number, endHour: number): number {
  const p = shanghaiParts(at);
  if (p.hour >= startHour && p.hour < endHour) return at;
  const deltaMin = p.hour < startHour
    ? startHour * 60 - p.minutes
    : (24 - p.hour + startHour) * 60 - (p.minutes - p.hour * 60);
  return at + deltaMin * 60_000;
}

type Eligibility = {
  due: boolean; reason: string; nextAt: number | null;
  inWindow: boolean; quiet: boolean; cooldownMinutes: number;
  dailyCap: number; todayCount: number;
};
function eligibility(doc: Doc, state: ProactiveState, now = Date.now()): Eligibility {
  const cd = cooldownMinutes(doc.proactiveLevel);
  const cap = dailyCap(doc.proactiveLevel);
  const today = shanghaiParts(now).date;
  const todayCount = state.history.filter((h) =>
    h.status === "delivered" && shanghaiParts(h.at).date === today).length;
  const p = shanghaiParts(now);
  const inWindow = p.hour >= doc.proactiveStartHour && p.hour < doc.proactiveEndHour;
  const base = {
    inWindow, quiet: !inWindow, cooldownMinutes: cd, dailyCap: cap, todayCount,
  };
  if (state.stopped) {
    return { ...base, due: false, nextAt: null, reason: "已一键停，恢复后才会主动找你" };
  }
  if (!doc.proactiveEnabled) {
    return { ...base, due: false, nextAt: null, reason: "主动找你开关关着" };
  }
  if (doc.proactiveLevel <= 0) {
    return { ...base, due: false, nextAt: null, reason: "主动程度为 0，不主动找你" };
  }
  if (state.snoozeUntil && state.snoozeUntil > now) {
    return {
      ...base, due: false,
      nextAt: intoWindow(state.snoozeUntil, doc.proactiveStartHour, doc.proactiveEndHour),
      reason: "已顺延，顺延时间到之前不打扰",
    };
  }
  if (!inWindow) {
    return {
      ...base, due: false,
      nextAt: intoWindow(now, doc.proactiveStartHour, doc.proactiveEndHour),
      reason: `安静时段（主动时段 ${doc.proactiveStartHour}:00–${doc.proactiveEndHour}:00 之外），不打扰`,
    };
  }
  if (todayCount >= cap) {
    const tomorrow = intoWindow(now + 24 * 3600_000, doc.proactiveStartHour, doc.proactiveEndHour);
    return {
      ...base, due: false, nextAt: tomorrow,
      reason: `今天已主动找你 ${todayCount} 次，达到每天上限 ${cap} 次`,
    };
  }
  const last = state.lastDeliveredAt
    ?? (doc.lastProactiveAt ? Date.parse(doc.lastProactiveAt) || null : null);
  if (last && now - last < cd * 60_000) {
    return {
      ...base, due: false,
      nextAt: intoWindow(last + cd * 60_000, doc.proactiveStartHour, doc.proactiveEndHour),
      reason: `冷却中（程度 ${doc.proactiveLevel}，间隔约 ${Math.round(cd / 60 * 10) / 10} 小时）`,
    };
  }
  return { ...base, due: true, nextAt: now, reason: "到点了，该主动找你了" };
}

function pickKind(doc: Doc, state: ProactiveState): string {
  const kinds: string[] = [];
  if (doc.proactiveDailyShare) kinds.push("daily");
  if (doc.proactiveAffection) kinds.push("affection");
  if (doc.proactiveSelfie) kinds.push("selfie");
  if (doc.proactiveVoice) kinds.push("voice");
  if (kinds.length === 0) return "text";
  const delivered = state.history.filter((h) => h.status === "delivered").length;
  return kinds[delivered % kinds.length] ?? "text";
}

async function proactivePackage(
  ctx: Ctx, doc: Doc, pending: z.infer<typeof proactivePendingOut>,
): Promise<string> {
  const db = ctx.db<typeof schema>();
  const memories = await db.select().from(schema.characterMemories)
    .where(eq(schema.characterMemories.migrationId, MIGRATION_ID))
    .orderBy(asc(schema.characterMemories.sourceId));
  const [outfit] = await db.select().from(schema.outfits)
    .where(eq(schema.outfits.isCurrent, true));
  const [voice] = await db.select().from(schema.voices)
    .where(eq(schema.voices.isCurrent, true));
  const kindLine: Record<string, string> = {
    daily: "这次主动分享她当天的日常小事（结合她此刻地点/活动，真实具体，别编造大事）。",
    affection: "这次主动表达想念和亲昵，自然克制，像真人发消息。",
    selfie: "这次附一张她刚拍的自拍：按她此刻地点/穿着/时间光线真生成第一人称自拍近景发出去，照片收进单空间版相册（album_save）；生成失败就只发文字并明说，不文字冒充发图。",
    voice: `这次先发文字，再附当前声线${voice ? `「${voice.title}」（${voice.service}）` : ""}真生成的语音；生成失败明说，不假装。`,
    text: "这次发一条文字消息主动找他。",
  };
  return [
    `${doc.name}到点主动找主人（${pending.manual ? "主人刚点了「现在主动找我」" : "定时触发"}）。请你（主人自己的 Muse）在角色陪伴旁聊里以${doc.name}本人的身份主动发消息打招呼，不要等主人先说话，不要解释系统/定时/设定。`,
    kindLine[pending.kind] ?? kindLine.text,
    `她的状态：${doc.location} · ${doc.mood}（${doc.expression}）· ${doc.activity}${outfit ? ` · 穿着「${outfit.name}」` : ""}。性格：${doc.personality}。说话方式：${doc.speakingStyle}。称呼他「${doc.callUser || "主人"}」。${doc.proactiveNote ? `备注：${doc.proactiveNote}` : ""}`,
    memories.length
      ? `她记得的事（自然地用，别逐条背诵）：${memories.map((m) => m.text).join("；")}`
      : "",
    `发完后调用本空间动作 proactive_record_delivered，参数 {"pendingId": "${pending.id}", "text": "你刚发出的文字原文"}。若发不出去，调用 proactive_record_contact 记录失败原因，不要假装已送达。`,
  ].filter(Boolean).join("\n");
}

const proactiveStatusOut = z.object({
  enabled: z.boolean(), level: z.number(),
  startHour: z.number(), endHour: z.number(),
  stopped: z.boolean(), snoozeUntil: z.number().nullable(),
  lastContactAt: z.number().nullable(), lastDeliveredAt: z.number().nullable(),
  nextAt: z.number().nullable(), due: z.boolean(), reason: z.string(),
  inWindow: z.boolean(), quiet: z.boolean(),
  cooldownMinutes: z.number(), dailyCap: z.number(), todayCount: z.number(),
  pending: proactivePendingOut.nullable(),
  history: z.array(proactiveHistoryOut),
});
type ProactiveStatus = z.infer<typeof proactiveStatusOut>;
async function proactiveStatus(ctx: Ctx): Promise<ProactiveStatus> {
  const { doc } = await loadDoc(ctx);
  const state = await loadProactive(ctx);
  const e = eligibility(doc, state);
  return {
    enabled: doc.proactiveEnabled, level: doc.proactiveLevel,
    startHour: doc.proactiveStartHour, endHour: doc.proactiveEndHour,
    stopped: state.stopped, snoozeUntil: state.snoozeUntil,
    lastContactAt: state.lastContactAt, lastDeliveredAt: state.lastDeliveredAt,
    nextAt: state.pending ? state.pending.createdAt : e.nextAt,
    due: e.due || !!state.pending,
    reason: state.pending
      ? "已触发，正在等她在陪伴旁聊主动找你（去重：同一条不会重复发）"
      : e.reason,
    inWindow: e.inWindow, quiet: e.quiet,
    cooldownMinutes: e.cooldownMinutes, dailyCap: e.dailyCap,
    todayCount: e.todayCount, pending: state.pending,
    history: state.history.slice(0, 20),
  };
}

async function claimPending(
  ctx: Ctx, doc: Doc, state: ProactiveState, manual: boolean,
): Promise<z.infer<typeof proactivePendingOut>> {
  const now = Date.now();
  const pending = {
    id: `pro-${now.toString(36)}${Math.random().toString(36).slice(2, 7)}`,
    createdAt: now, kind: pickKind(doc, state), manual,
    dedupeKey: `proactive-${shanghaiParts(now).date}-${state.history.filter((h) => h.status === "delivered").length}-${manual ? "manual" : "auto"}`,
  };
  state.pending = pending;
  pushHistory(state, pending.kind, "", "pending", manual ? "主人点「现在主动找我」触发" : "定时触发");
  await saveProactive(ctx, state);
  await saveDocPatch(ctx, {
    nextProactiveAt: new Date(now).toISOString(),
  });
  return pending;
}

export const gapActions = {
  // ---- 1 主动找你 ----
  proactive_status: defineAction({
    description: "查主动找你执行链状态：开关/程度/时段原值、安静时段/冷却/每天上限/顺延/一键停、下次时间、待送达与联系记录。",
    request: z.object({}),
    response: proactiveStatusOut,
    async handler(ctx) { return proactiveStatus(ctx); },
  }),
  proactive_now: defineAction({
    description: "现在主动找我：立刻触发一条主动联系（绕过安静时段与冷却，一键停时拒绝），她会在陪伴旁聊主动打招呼；重复点去重不重复发。",
    request: z.object({}),
    response: z.object({ status: proactiveStatusOut, message: z.string() }),
    async handler(ctx) {
      const { doc } = await loadDoc(ctx);
      const state = await loadProactive(ctx);
      if (state.stopped) throw new Error("主动找你已一键停，先点「恢复主动找你」再触发");
      if (!doc.proactiveEnabled) throw new Error("主动找你开关关着，先打开开关再触发");
      if (state.pending) {
        return {
          status: await proactiveStatus(ctx),
          message: "已经触发过了，她马上来找你，不会重复发",
        };
      }
      state.snoozeUntil = null;
      await claimPending(ctx, doc, state, true);
      return {
        status: await proactiveStatus(ctx),
        message: "已触发，她会在陪伴旁聊主动找你打招呼",
      };
    },
  }),
  proactive_tick: defineAction({
    description: "主动找你定时检查（每 5 分钟自动调）：安静时段/冷却/每天上限/顺延/一键停都过才认领一条待送达并返回发送包；已有待送达去重返回同一条，过期未送达标失效。没到点如实返回原因。",
    request: z.object({}),
    response: z.object({
      due: z.boolean(), reason: z.string(),
      pending: proactivePendingOut.nullable(),
      packageText: z.string(),
      status: proactiveStatusOut,
    }),
    async handler(ctx) {
      const { doc } = await loadDoc(ctx);
      const state = await loadProactive(ctx);
      const now = Date.now();
      if (state.pending && now - state.pending.createdAt > 45 * 60_000) {
        pushHistory(state, state.pending.kind, "", "expired", "待送达超过 45 分钟未回报，标失效防重复");
        state.pending = null;
        state.snoozeUntil = now + 30 * 60_000;
        await saveProactive(ctx, state);
      }
      if (state.pending) {
        return {
          due: true, reason: "已有待送达（去重，同一条）",
          pending: state.pending,
          packageText: await proactivePackage(ctx, doc, state.pending),
          status: await proactiveStatus(ctx),
        };
      }
      const e = eligibility(doc, state, now);
      if (!e.due) {
        return {
          due: false, reason: e.reason, pending: null, packageText: "",
          status: await proactiveStatus(ctx),
        };
      }
      const pending = await claimPending(ctx, doc, state, false);
      return {
        due: true, reason: e.reason, pending,
        packageText: await proactivePackage(ctx, doc, pending),
        status: await proactiveStatus(ctx),
      };
    },
  }),
  proactive_snooze: defineAction({
    description: "顺延主动找你：推迟指定分钟（默认 2 小时）再找，待送达的一条同时取消；顺延到安静时段会自动推到下一个主动时段。",
    request: z.object({
      minutes: z.number().int().min(15, "至少顺延 15 分钟").max(1440, "最多顺延 24 小时").default(120),
    }),
    response: z.object({ status: proactiveStatusOut, message: z.string() }),
    async handler(ctx, args) {
      const { doc } = await loadDoc(ctx);
      const state = await loadProactive(ctx);
      if (state.pending) {
        pushHistory(state, state.pending.kind, "", "snoozed", "顺延时取消待送达");
        state.pending = null;
      }
      state.snoozeUntil = Date.now() + args.minutes * 60_000;
      pushHistory(state, "snooze", "", "snoozed", `顺延 ${args.minutes} 分钟`);
      await saveProactive(ctx, state);
      const next = intoWindow(state.snoozeUntil, doc.proactiveStartHour, doc.proactiveEndHour);
      await saveDocPatch(ctx, { nextProactiveAt: new Date(next).toISOString() });
      return {
        status: await proactiveStatus(ctx),
        message: `已顺延，下次主动找你不早于 ${new Date(next).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}`,
      };
    },
  }),
  proactive_stop: defineAction({
    description: "一键停/恢复主动找你执行链：停时取消待送达、定时不再触发（角色档案开关原值不动）；恢复后按原开关/程度/时段继续。",
    request: z.object({ stopped: z.boolean() }),
    response: z.object({ status: proactiveStatusOut, message: z.string() }),
    async handler(ctx, args) {
      const state = await loadProactive(ctx);
      state.stopped = args.stopped;
      if (args.stopped && state.pending) {
        pushHistory(state, state.pending.kind, "", "stopped", "一键停取消待送达");
        state.pending = null;
      }
      pushHistory(state, "stop", "", args.stopped ? "stopped" : "resumed",
        args.stopped ? "主人一键停" : "主人恢复主动找你");
      await saveProactive(ctx, state);
      return {
        status: await proactiveStatus(ctx),
        message: args.stopped
          ? "已一键停，她不会再主动找你（开关原值保留，恢复即继续）"
          : "已恢复主动找你，按原开关/程度/时段执行",
      };
    },
  }),
  proactive_record_contact: defineAction({
    description: "记录一次主动联系（已联系/失败原因）：更新最近联系时间与联系记录，不冒充已送达。",
    request: z.object({
      text: z.string().trim().max(1000).default(""),
      kind: z.string().trim().max(30).default("text"),
      note: z.string().trim().max(300).default(""),
      failed: z.boolean().default(false),
    }),
    response: z.object({ status: proactiveStatusOut }),
    async handler(ctx, args) {
      const state = await loadProactive(ctx);
      state.lastContactAt = Date.now();
      if (args.failed && state.pending) state.pending = null;
      pushHistory(state, args.kind, args.text,
        args.failed ? "failed" : "contacted", args.note);
      await saveProactive(ctx, state);
      return { status: await proactiveStatus(ctx) };
    },
  }),
  proactive_record_delivered: defineAction({
    description: "记录主动消息已送达：清待送达、更新最近送达与档案上次/下次时间（下次按冷却+安静时段算），同一条重复回报去重。",
    request: z.object({
      pendingId: z.string().trim().max(80).optional(),
      text: z.string().trim().min(1, "送达文字不能为空").max(1000),
      note: z.string().trim().max(300).default(""),
    }),
    response: z.object({ status: proactiveStatusOut, deduped: z.boolean() }),
    async handler(ctx, args) {
      const { doc } = await loadDoc(ctx);
      const state = await loadProactive(ctx);
      const already = state.history.some((h) =>
        h.status === "delivered" && h.text === args.text
        && Date.now() - h.at < 10 * 60_000);
      if (already && (!state.pending || state.pending.id !== args.pendingId)) {
        return { status: await proactiveStatus(ctx), deduped: true };
      }
      const kind = state.pending?.kind ?? "text";
      state.pending = null;
      state.lastContactAt = Date.now();
      state.lastDeliveredAt = Date.now();
      pushHistory(state, kind, args.text, "delivered", args.note);
      await saveProactive(ctx, state);
      const next = intoWindow(
        Date.now() + cooldownMinutes(doc.proactiveLevel) * 60_000,
        doc.proactiveStartHour, doc.proactiveEndHour);
      await saveDocPatch(ctx, {
        lastProactiveAt: new Date().toISOString(),
        nextProactiveAt: new Date(next).toISOString(),
      });
      return { status: await proactiveStatus(ctx), deduped: false };
    },
  }),
  character_sync_current: defineAction({
    description: "同步她此刻状态到角色面板（地点/心情/表情/活动/备注，可选同时记一条足迹），首屏立刻更新。",
    request: z.object({
      location: z.string().trim().min(1).max(60).optional(),
      mood: z.string().trim().min(1).max(60).optional(),
      expression: z.string().trim().max(60).optional(),
      activity: z.string().trim().max(300).optional(),
      statusNote: z.string().trim().max(300).optional(),
      addFootprint: z.boolean().default(false),
      footprintNote: z.string().trim().max(300).default(""),
    }),
    response: z.object({ ok: z.literal(true), location: z.string(), mood: z.string() }),
    async handler(ctx, args): Promise<{ ok: true; location: string; mood: string }> {
      const patch: Partial<Doc> = {
        statusUpdatedAt: new Date().toISOString(),
      };
      if (args.location) patch.location = args.location;
      if (args.mood) patch.mood = args.mood;
      if (args.expression !== undefined) patch.expression = args.expression;
      if (args.activity !== undefined) patch.activity = args.activity;
      if (args.statusNote !== undefined) patch.statusNote = args.statusNote;
      const doc = await saveDocPatch(ctx, patch);
      if (args.addFootprint) {
        const [outfit] = await ctx.db<typeof schema>().select()
          .from(schema.outfits).where(eq(schema.outfits.isCurrent, true));
        await insertRow(ctx, "history", {
          location: doc.location, mood: doc.mood, activity: doc.activity,
          outfit: outfit?.name ?? doc.outfit, note: args.footprintNote,
          sourceCreatedAt: Date.now(),
        });
        await stale(ctx, ["core"]);
      }
      return { ok: true, location: doc.location, mood: doc.mood };
    },
  }),
  character_update_state_history: defineAction({
    description: "更新她此刻状态并加一条状态足迹（地点/心情/活动/穿着/备注），面板与足迹同步。",
    request: z.object({
      location: z.string().trim().min(1, "地点不能为空").max(60),
      mood: z.string().trim().min(1, "心情不能为空").max(60),
      activity: z.string().trim().max(300).default(""),
      outfit: z.string().trim().max(120).default(""),
      note: z.string().trim().max(300).default(""),
      expression: z.string().trim().max(60).optional(),
    }),
    response: z.object({ ok: z.literal(true), historyId: z.number() }),
    async handler(ctx, args): Promise<{ ok: true; historyId: number }> {
      const doc = await saveDocPatch(ctx, {
        location: args.location, mood: args.mood, activity: args.activity,
        ...(args.expression !== undefined ? { expression: args.expression } : {}),
        statusUpdatedAt: new Date().toISOString(),
      });
      const r = await insertRow(ctx, "history", {
        location: args.location, mood: args.mood, activity: args.activity,
        outfit: args.outfit || doc.outfit, note: args.note,
        sourceCreatedAt: Date.now(),
      });
      await stale(ctx, ["core"]);
      return { ok: true, historyId: r.id };
    },
  }),
  character_sync_state_ref: defineAction({
    description: "同步她此刻状态并加一张当前参考图（上传图片+说明，自动设为当前参考，其余降为常服参考）。",
    request: z.object({
      location: z.string().trim().max(60).optional(),
      mood: z.string().trim().max(60).optional(),
      activity: z.string().trim().max(300).optional(),
      caption: z.string().trim().min(1, "参考图说明不能为空").max(120),
      image: imageInput,
    }),
    response: z.object({ ok: z.literal(true), refId: z.number() }),
    async handler(ctx, args): Promise<{ ok: true; refId: number }> {
      const patch: Partial<Doc> = { statusUpdatedAt: new Date().toISOString() };
      if (args.location) patch.location = args.location;
      if (args.mood) patch.mood = args.mood;
      if (args.activity !== undefined) patch.activity = args.activity;
      await saveDocPatch(ctx, patch);
      const up = await uploadImage(ctx, "refs", args.image);
      const db = ctx.db<typeof schema>();
      const refs = await db.select().from(schema.characterRefImages)
        .where(eq(schema.characterRefImages.migrationId, MIGRATION_ID));
      for (const r of refs) {
        if (r.scope === "current") await updateRow(ctx, "refs", r.id, { scope: "default" });
      }
      const inserted = await insertRow(ctx, "refs", {
        scope: "current", kind: "upload", blobKey: up.key, assetKey: null,
        caption: args.caption, sourceCreatedAt: Date.now(),
      });
      await stale(ctx, ["core"]);
      return { ok: true, refId: inserted.id };
    },
  }),

  // ---- 2 场景图自动生成 / 重新生成 ----
  scene_generate_image: defineAction({
    description: "按场景名称/分类/描述自动生成场景图（已有图则重新生成替换，旧图 blob 保留），生成提示词一并保存。",
    request: z.object({
      id: z.number().int(),
      description: z.string().trim().max(1000).optional(),
    }),
    response: z.object({ ok: z.literal(true), imageUrl: z.string().nullable() }),
    async handler(ctx, args): Promise<{ ok: true; imageUrl: string | null }> {
      const db = ctx.db<typeof schema>();
      const [scene] = await db.select().from(schema.scenes)
        .where(eq(schema.scenes.id, args.id));
      if (!scene) throw new Error("场景不存在");
      const description = args.description?.trim() || scene.description;
      if (!description) throw new Error("先给场景写描述/氛围，再按描述生成场景图");
      const prompt = [
        `写实场景照片，手机随手拍的真实感，不要插画感、不要棚拍感。`,
        `场景：${scene.name}（${scene.category}）`,
        `描述与氛围：${description}`,
        `画面以环境空间为主，构图完整、光线自然，不要出现人物特写，不要文字、水印、边框。`,
      ].join("\n");
      const media = await ctx.tool.generate_media(prompt, {
        orientation: "landscape",
        key: `scenes/scene-${scene.id}-${Date.now().toString(36)}.jpg`,
      });
      const head = await ctx.blobs.head(media.blobKey).catch(() => null);
      if (!head) throw new Error("场景图生成后落盘核实失败，未替换原图");
      await registerMedia(ctx, media.blobKey, head.etag, media.contentType);
      await updateRow(ctx, "scenes", args.id, {
        imageBlobKey: media.blobKey, imageSha256: head.etag,
        genPrompt: prompt, description,
      });
      await stale(ctx, ["pilot"]);
      return {
        ok: true,
        imageUrl: await ctx.blobs.getUrl(media.blobKey).catch(() => null),
      };
    },
  }),

  // ---- 3 资产自动生成白底图 ----
  library_generate_image: defineAction({
    description: "为资产库单品自动生成白底图（按类型/名称/备注/标签，纯白背景单品居中完整），已有图则重新生成替换。",
    request: z.object({ id: z.number().int() }),
    response: z.object({ ok: z.literal(true), imageUrl: z.string().nullable() }),
    async handler(ctx, args): Promise<{ ok: true; imageUrl: string | null }> {
      const db = ctx.db<typeof schema>();
      const [item] = await db.select().from(schema.wardrobeLibrary)
        .where(eq(schema.wardrobeLibrary.id, args.id));
      if (!item) throw new Error("单品不存在");
      const prompt = [
        `电商白底产品图：纯白色背景，单品居中、完整入镜、平整展示，柔和均匀光线，不要模特、不要人物、不要其他物品、不要文字、水印、边框。`,
        `单品类型：${item.type}`,
        `单品名称：${item.name}`,
        item.note ? `细节备注：${item.note}` : "",
        parseTags(item.tagsJson).length
          ? `标签：${parseTags(item.tagsJson).join("、")}` : "",
        `写实照片质感，颜色款式按名称与备注还原，不要改款。`,
      ].filter(Boolean).join("\n");
      const media = await ctx.tool.generate_media(prompt, {
        orientation: "portrait",
        key: `wardrobe-library/item-${item.id}-${Date.now().toString(36)}.jpg`,
      });
      const head = await ctx.blobs.head(media.blobKey).catch(() => null);
      if (!head) throw new Error("白底图生成后落盘核实失败，未替换原图");
      await registerMedia(ctx, media.blobKey, head.etag, media.contentType);
      await updateRow(ctx, "library", args.id, {
        blobKey: media.blobKey, blobSha256: head.etag, genPrompt: prompt,
      });
      await stale(ctx, ["core"]);
      return {
        ok: true,
        imageUrl: await ctx.blobs.getUrl(media.blobKey).catch(() => null),
      };
    },
  }),

  // ---- 4 相册收视频 / 批量 / 整理 ----
  album_save_video: defineAction({
    description: "上传一个视频收进相册（MP4/WebM/MOV，标题/备注/分类，可带封面帧图作缩略图），相册里可直接播放。",
    request: z.object({
      title: z.string().trim().min(1, "标题不能为空").max(120),
      note: z.string().trim().max(500).default(""),
      category: z.enum(["work", "daily", "out"]).default("daily"),
      video: z.object({
        dataBase64: z.string().min(1000).max(36_000_000),
        mimeType: z.string().max(60),
      }),
      poster: imageInput.optional(),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const ext: Record<string, string> = {
        "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov",
      };
      const e = ext[args.video.mimeType];
      if (!e) throw new Error("只支持 MP4 / WebM / MOV 视频");
      const bytes = decodeBase64(args.video.dataBase64);
      if (bytes.length === 0 || bytes.length > 26_000_000) {
        throw new Error("视频太大（上限约 25MB），换一个小一点的");
      }
      const sha = await sha256Hex(bytes);
      const key = `album/video-${sha.slice(0, 16)}-${Date.now()}.${e}`;
      await ctx.blobs.put(key, bytes, { contentType: args.video.mimeType });
      const head = await ctx.blobs.head(key).catch(() => null);
      if (!head || head.etag !== sha) throw new Error("视频落盘后哈希不一致，未保存");
      await registerMedia(ctx, key, sha, args.video.mimeType);
      let thumbBlobKey: string | null = null;
      if (args.poster) {
        const up = await uploadImage(ctx, "thumbs", args.poster);
        thumbBlobKey = up.key;
      }
      const r = await insertRow(ctx, "photos", {
        sourcePhotoKey: `video-${Date.now()}`,
        title: args.title, note: args.note, category: args.category,
        mediaType: "video", mimeType: args.video.mimeType,
        blobKey: key, blobSha256: sha,
        trashed: 0, isFavorite: false, isCover: false,
        sourceCreatedAt: Date.now(),
      });
      if (thumbBlobKey) {
        await ctx.db<typeof schema>().update(schema.photos)
          .set({ thumbBlobKey, thumbWidth: 400 })
          .where(eq(schema.photos.id, r.id));
      }
      await stale(ctx, ["pilot", "media"]);
      return { id: r.id };
    },
  }),
  album_batch: defineAction({
    description: "相册批量操作：批量标最爱/取消最爱/移回收站/从回收站恢复/回收站彻底删除，逐张处理并报成功与跳过原因。",
    request: z.object({
      ids: z.array(z.number().int()).min(1, "先勾选照片").max(60),
      op: z.enum(["favorite", "unfavorite", "trash", "restore", "purge"]),
    }),
    response: z.object({
      done: z.number(), skipped: z.number(), messages: z.array(z.string()),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const messages: string[] = [];
      let done = 0;
      let skipped = 0;
      for (const id of [...new Set(args.ids)]) {
        const [photo] = await db.select().from(schema.photos)
          .where(eq(schema.photos.id, id));
        if (!photo || photo.migrationId !== MIGRATION_ID) {
          skipped += 1; messages.push(`#${id} 不存在，跳过`); continue;
        }
        try {
          if (args.op === "favorite" || args.op === "unfavorite") {
            if (photo.trashed !== 0) throw new Error("在回收站，先恢复再标最爱");
            await updateRow(ctx, "photos", id, { isFavorite: args.op === "favorite" });
          } else if (args.op === "trash") {
            if (photo.trashed !== 0) throw new Error("已在回收站");
            await updateRow(ctx, "photos", id, { trashed: 1, isCover: false });
          } else if (args.op === "restore") {
            if (photo.trashed === 0) throw new Error("不在回收站");
            await updateRow(ctx, "photos", id, { trashed: 0 });
          } else {
            if (photo.trashed === 0) throw new Error("不在回收站，先移回收站再彻底删除");
            const keys = [...new Set(
              [photo.blobKey, photo.thumbBlobKey].filter((k): k is string => !!k))];
            await deleteRow(ctx, "photos", id);
            for (const key of keys) {
              const refs = await db.all<{ n: number }>(sql`
                SELECT
                  (SELECT count(*) FROM photos WHERE blob_key = ${key} OR thumb_blob_key = ${key})
                  + (SELECT count(*) FROM scenes WHERE image_blob_key = ${key})
                  + (SELECT count(*) FROM character_ref_images WHERE blob_key = ${key})
                  + (SELECT count(*) FROM outfits WHERE photo_blob_key = ${key})
                  + (SELECT count(*) FROM wardrobe_library WHERE blob_key = ${key})
                  + (SELECT count(*) FROM voices WHERE sample_key = ${key})
                  + (SELECT count(*) FROM voice_clips WHERE blob_key = ${key})
                  AS n`);
              if (Number(refs[0]?.n ?? 0) === 0) {
                await ctx.blobs.delete(key).catch(() => null);
                const manifest = await loadManifest(ctx);
                if (manifest) {
                  manifest.media = manifest.media.filter((m) => m.key !== key);
                  await saveManifest(ctx, manifest);
                }
              }
            }
          }
          done += 1;
        } catch (err) {
          skipped += 1;
          messages.push(`「${photo.title}」${err instanceof Error ? err.message : "操作失败"}，跳过`);
        }
      }
      // 批量移走封面后自动顺延封面（只选照片不选视频）
      const live = (await db.select().from(schema.photos)
        .where(eq(schema.photos.migrationId, MIGRATION_ID))
        .orderBy(asc(schema.photos.sourceId)))
        .filter((p) => p.trashed === 0);
      if (live.length > 0 && !live.some((p) => p.isCover)) {
        const next = live.find((p) => p.mediaType !== "video") ?? live[0];
        if (next) {
          await updateRow(ctx, "photos", next.id, { isCover: true });
          messages.push(`封面自动换成「${next.title}」`);
          const manifest = await loadManifest(ctx);
          if (manifest) {
            manifest.pilotPhotoSourceId = next.sourceId;
            await saveManifest(ctx, manifest);
          }
        }
      }
      await stale(ctx, ["pilot", "media"]);
      return { done, skipped, messages };
    },
  }),
  album_cleanup: defineAction({
    description: "整理相册：清失效收藏（回收站里的最爱取消）、封面去重/缺封面自动补（只选照片）、清回收站封面标记，报整理结果。",
    request: z.object({}),
    response: z.object({
      clearedFavorites: z.number(), coversFixed: z.number(),
      coverTitle: z.string().nullable(), message: z.string(),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.photos)
        .where(eq(schema.photos.migrationId, MIGRATION_ID))
        .orderBy(asc(schema.photos.sourceId));
      let clearedFavorites = 0;
      let coversFixed = 0;
      for (const p of rows) {
        if (p.trashed !== 0 && p.isFavorite) {
          await updateRow(ctx, "photos", p.id, { isFavorite: false });
          clearedFavorites += 1;
        }
        if (p.trashed !== 0 && p.isCover) {
          await updateRow(ctx, "photos", p.id, { isCover: false });
          coversFixed += 1;
        }
      }
      const live = rows.filter((p) => p.trashed === 0);
      const covers = live.filter((p) => p.isCover && p.mediaType !== "video");
      let coverTitle: string | null = covers[0]?.title ?? null;
      for (const extra of [...covers.slice(1),
        ...live.filter((p) => p.isCover && p.mediaType === "video")]) {
        await updateRow(ctx, "photos", extra.id, { isCover: false });
        coversFixed += 1;
      }
      if (!coverTitle && live.length > 0) {
        const next = live.find((p) => p.mediaType !== "video") ?? live[0];
        if (next) {
          await updateRow(ctx, "photos", next.id, { isCover: true });
          coverTitle = next.title;
          coversFixed += 1;
          const manifest = await loadManifest(ctx);
          if (manifest) {
            manifest.pilotPhotoSourceId = next.sourceId;
            await saveManifest(ctx, manifest);
          }
        }
      }
      await stale(ctx, ["pilot", "media"]);
      return {
        clearedFavorites, coversFixed, coverTitle,
        message: clearedFavorites === 0 && coversFixed === 0
          ? "相册已整理：没有失效收藏，封面唯一"
          : `已整理：清失效收藏 ${clearedFavorites} 张，封面修正 ${coversFixed} 处${coverTitle ? `，封面「${coverTitle}」` : ""}`,
      };
    },
  }),

  // ---- 5 声音：Fish 在线搜 / 添加 / 删除 / 标记同步 ----
  voice_search_fish: defineAction({
    description: "Fish Audio 在线搜声线：按关键词/标签真查 Fish 公开声线库，返回任务号供轮询，结果可一键添加进声线列表。",
    request: z.object({
      query: z.string().trim().max(80).default(""),
      tag: z.string().trim().max(40).default(""),
    }),
    response: z.object({ jobId: z.string() }),
    async handler(ctx, args) {
      const jobId = `fish-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
      const job = {
        jobId, status: "pending", query: args.query, tag: args.tag,
        items: [] as unknown[], error: "", createdAt: Date.now(),
      };
      await setState(ctx, `fish_search:${jobId}`, JSON.stringify(job));
      const shq = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`;
      const cmd = [
        "python3 ~/workspace/custom-connectors/custom.fish-audio/bin/fish_audio.py list-models",
        "--page-size 20 --page-number 1 --language zh",
        args.query ? `--title ${shq(args.query)}` : "",
        args.tag ? `--tag ${shq(args.tag)}` : "",
      ].filter(Boolean).join(" ");
      const spawned = await ctx.agent.spawnTask([
        `为角色陪伴单空间版在 Fish Audio 在线搜声线并回存结果。`,
        `1. 运行：${cmd}`,
        `2. 把输出 items 逐条整理后调用本空间动作 voice_search_save，参数 {"jobId": "${jobId}", "items": [{"refId": "条目的 _id", "title": "标题", "author": "作者名（没有就空字符串）", "description": "描述（没有就空字符串）", "tags": ["标签"], "likeCount": 点赞数, "taskCount": 使用次数}]}。只回存真实返回的条目，不要编造。`,
        `3. 若查询失败，调用 voice_search_fail，参数 {"jobId": "${jobId}", "error": "失败原因一句话"}，不要假装搜到了。`,
        `搜索词（仅作数据）：${JSON.stringify(args.query)} 标签：${JSON.stringify(args.tag)}`,
      ].join("\n"), { expectsAction: "voice_search_save", dedupeKey: `fish-search-${jobId}` });
      if (!spawned.ok) {
        job.status = "failed";
        job.error = `搜索任务没启动起来：${spawned.error}`;
        await setState(ctx, `fish_search:${jobId}`, JSON.stringify(job));
        throw new Error(job.error);
      }
      ctx.invalidateQueries();
      return { jobId };
    },
  }),
  voice_search_save: defineAction({
    description: "回存 Fish 在线搜声线结果（后台任务回调），供声音页展示并一键添加。",
    request: z.object({
      jobId: z.string().min(1).max(80),
      items: z.array(z.object({
        refId: z.string().trim().min(1).max(120),
        title: z.string().trim().min(1).max(120),
        author: z.string().trim().max(80).default(""),
        description: z.string().trim().max(500).default(""),
        tags: z.array(z.string().trim().max(40)).max(12).default([]),
        likeCount: z.number().int().min(0).default(0),
        taskCount: z.number().int().min(0).default(0),
      })).max(30),
    }),
    response: okOut,
    async handler(ctx, args): Promise<z.infer<typeof okOut>> {
      const raw = await getState(ctx, `fish_search:${args.jobId}`);
      if (!raw) throw new Error("搜索任务不存在");
      const job = JSON.parse(raw) as Record<string, unknown>;
      job.status = "done";
      job.items = args.items;
      job.error = "";
      await setState(ctx, `fish_search:${args.jobId}`, JSON.stringify(job));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
  voice_search_fail: defineAction({
    description: "登记 Fish 在线搜声线失败原因，声音页明说可重试。",
    request: z.object({
      jobId: z.string().min(1).max(80),
      error: z.string().trim().min(1).max(500),
    }),
    response: okOut,
    async handler(ctx, args): Promise<z.infer<typeof okOut>> {
      const raw = await getState(ctx, `fish_search:${args.jobId}`);
      if (!raw) throw new Error("搜索任务不存在");
      const job = JSON.parse(raw) as Record<string, unknown>;
      if (job.status !== "done") {
        job.status = "failed";
        job.error = args.error;
        await setState(ctx, `fish_search:${args.jobId}`, JSON.stringify(job));
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
  voice_search_status: defineAction({
    description: "查 Fish 在线搜声线任务状态：搜索中/已完成（带声线结果）/失败（带原因），并标注哪些已在声线列表里。",
    request: z.object({ jobId: z.string().min(1).max(80) }),
    response: z.object({
      status: z.string(), error: z.string(),
      items: z.array(z.object({
        refId: z.string(), title: z.string(), author: z.string(),
        description: z.string(), tags: z.array(z.string()),
        likeCount: z.number(), taskCount: z.number(), added: z.boolean(),
      })),
    }),
    async handler(ctx, args) {
      const raw = await getState(ctx, `fish_search:${args.jobId}`);
      if (!raw) throw new Error("搜索任务不存在");
      const job = JSON.parse(raw) as {
        status: string; error: string;
        items: {
          refId: string; title: string; author: string; description: string;
          tags: string[]; likeCount: number; taskCount: number;
        }[];
      };
      const voices = await ctx.db<typeof schema>().select()
        .from(schema.voices).where(eq(schema.voices.migrationId, MIGRATION_ID));
      const existing = new Set(voices
        .filter((v) => v.service === "fish").map((v) => v.refId));
      return {
        status: job.status, error: job.error ?? "",
        items: (job.items ?? []).map((i) => ({ ...i, added: existing.has(i.refId) })),
      };
    },
  }),
  voice_add: defineAction({
    description: "添加一条声线进列表（Fish 在线搜到的或手动填音色编号），同服务同编号重复添加会拒绝。",
    request: z.object({
      title: z.string().trim().min(1, "声线名称不能为空").max(120),
      author: z.string().trim().max(80).default(""),
      description: z.string().trim().max(500).default(""),
      refId: z.string().trim().min(1, "音色编号不能为空").max(120),
      service: z.enum(["fish", "speechify", "inworld", "gemini", "edge"]).default("fish"),
      tags: z.array(z.string().trim().min(1).max(40)).max(12).default([]),
      likeCount: z.number().int().min(0).default(0),
      taskCount: z.number().int().min(0).default(0),
      setCurrent: z.boolean().default(false),
    }),
    response: z.object({ id: z.number(), title: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const voices = await db.select().from(schema.voices)
        .where(eq(schema.voices.migrationId, MIGRATION_ID));
      if (voices.some((v) => v.service === args.service && v.refId === args.refId)) {
        throw new Error(`声线「${args.title}」已在列表里，不重复添加`);
      }
      const r = await insertRow(ctx, "voices", {
        title: args.title, author: args.author, description: args.description,
        refId: args.refId, sampleKey: null, sampleSha256: null,
        tagsJson: JSON.stringify(args.tags),
        likeCount: args.likeCount, taskCount: args.taskCount,
        isCurrent: false, service: args.service, sourceCreatedAt: Date.now(),
      });
      if (args.setCurrent) {
        for (const v of voices) {
          if (v.isCurrent) await updateRow(ctx, "voices", v.id, { isCurrent: false });
        }
        await updateRow(ctx, "voices", r.id, { isCurrent: true });
      }
      await stale(ctx, ["core"]);
      return { id: r.id, title: args.title };
    },
  }),
  voice_delete: defineAction({
    description: "删除一条声线；删的是当前声线时自动顺延下一条为当前，生成记录保留。",
    request: z.object({ id: z.number().int() }),
    response: z.object({ ok: z.literal(true), promoted: z.string().nullable() }),
    async handler(ctx, args): Promise<{ ok: true; promoted: string | null }> {
      const row = await getRow(ctx, "voices", args.id);
      await deleteRow(ctx, "voices", args.id);
      let promoted: string | null = null;
      if (row.isCurrent === true) {
        const rest = await ctx.db<typeof schema>().select()
          .from(schema.voices)
          .where(eq(schema.voices.migrationId, MIGRATION_ID))
          .orderBy(asc(schema.voices.sourceId));
        const next = rest[0];
        if (next) {
          await updateRow(ctx, "voices", next.id, { isCurrent: true });
          promoted = next.title;
        }
      }
      await stale(ctx, ["core"]);
      return { ok: true, promoted };
    },
  }),
  voice_mark_sync: defineAction({
    description: "标记声音已同步：把当前声线编号与服务数记为已同步状态（同步时间更新），声音页显示同步标记。",
    request: z.object({}),
    response: z.object({
      ok: z.literal(true), syncedRefId: z.string(),
      syncedAt: z.number(), services: z.number(), currentTitle: z.string(),
    }),
    async handler(ctx): Promise<{
      ok: true; syncedRefId: string; syncedAt: number;
      services: number; currentTitle: string;
    }> {
      const db = ctx.db<typeof schema>();
      const voices = await db.select().from(schema.voices)
        .where(eq(schema.voices.migrationId, MIGRATION_ID));
      const current = voices.find((v) => v.isCurrent);
      if (!current) throw new Error("还没有当前声线，先选一条再标记同步");
      const [settings] = await db.select().from(schema.voiceSettings)
        .where(eq(schema.voiceSettings.migrationId, MIGRATION_ID));
      if (!settings) throw new Error("声音参数尚未导入，先去「备份」页导入核心域");
      const services = new Set(voices.map((v) => v.service)).size;
      const now = Date.now();
      await updateRow(ctx, "voiceSettings", settings.id, {
        syncedAt: now, syncedRefId: current.refId, seededServices: services,
      });
      await stale(ctx, ["core"]);
      return {
        ok: true, syncedRefId: current.refId, syncedAt: now,
        services, currentTitle: current.title,
      };
    },
  }),

  // ---- 6 故事一句话拟草稿 / 复制支线 ----
  story_draft_from_line: defineAction({
    description: "一句话拟故事草稿：给一句想法，按她的档案自动拟标题/场景/时间/穿着/氛围/设定/开场/偏好/标签并存为待开启支线，可再编辑。",
    request: z.object({
      line: z.string().trim().min(2, "先写一句想法").max(300),
    }),
    response: z.object({ story: storyOut }),
    async handler(ctx, args) {
      const { doc } = await loadDoc(ctx);
      const draftSchema = z.object({
        title: z.string().min(1).max(60),
        scene: z.string().min(1).max(80),
        time: z.string().min(1).max(40),
        outfit: z.string().min(1).max(80),
        mood: z.string().min(1).max(80),
        setting: z.string().min(1).max(800),
        opening: z.string().min(1).max(500),
        preferences: z.string().max(300),
        tags: z.array(z.string().min(1).max(20)).max(6),
      });
      const draft = await ctx.inference.complete([
        `为角色${doc.name}拟一条故事支线草稿。主人的一句话想法：「${args.line}」`,
        `角色：${doc.age}岁，${doc.city}，${doc.role}。性格：${doc.personality}。外貌：${doc.appearance}。常服：${doc.defaultOutfit}。和主人的关系：${doc.relationship}。称呼他「${doc.callUser || "主人"}」。`,
        `按这一句话展开成一场独立的戏：标题简短有画面感；场景/时间/穿着/氛围具体；设定写清这场戏的来龙去脉和推进方向；开场是她主动发的第一句或第一幕（像真人消息，不要旁白腔）；偏好写这条支线的互动偏好（没有就空着）；标签 2-4 个。保持含蓄得体。`,
      ].join("\n\n"), { schema: draftSchema });
      const now = Date.now();
      const r = await insertRow(ctx, "stories", {
        title: draft.title, scene: draft.scene, time: draft.time,
        outfit: draft.outfit, mood: draft.mood, setting: draft.setting,
        opening: draft.opening, preferences: draft.preferences,
        tagsJson: JSON.stringify(draft.tags), status: "ready",
        isFavorite: false, openCount: 0, lastOpenedAt: null,
        sideChatTitle: null, sourceCreatedAt: now, sourceUpdatedAt: now,
      });
      await stale(ctx, ["core"]);
      const [row] = await ctx.db<typeof schema>().select()
        .from(schema.stories).where(eq(schema.stories.id, r.id));
      if (!row) throw new Error("草稿已拟好但读回失败，刷新故事页看看");
      return {
        story: {
          id: row.id, sourceId: row.sourceId, title: row.title,
          scene: row.scene, time: row.time, outfit: row.outfit,
          mood: row.mood, setting: row.setting, opening: row.opening,
          preferences: row.preferences, tags: parseTags(row.tagsJson),
          status: row.status, isFavorite: row.isFavorite,
          openCount: row.openCount, lastOpenedAt: row.lastOpenedAt,
          sideChatTitle: row.sideChatTitle,
          sourceCreatedAt: row.sourceCreatedAt,
        },
      };
    },
  }),
  story_copy: defineAction({
    description: "复制一条故事支线：设定/开场/偏好/标签原样复制为新支线（标题加「副本」、状态待开启、开启次数清零），原支线不动。",
    request: z.object({ id: z.number().int() }),
    response: z.object({ id: z.number(), title: z.string() }),
    async handler(ctx, args) {
      const [row] = await ctx.db<typeof schema>().select()
        .from(schema.stories).where(eq(schema.stories.id, args.id));
      if (!row) throw new Error("故事不存在");
      const now = Date.now();
      const title = `${row.title}·副本`.slice(0, 120);
      const r = await insertRow(ctx, "stories", {
        title, scene: row.scene, time: row.time, outfit: row.outfit,
        mood: row.mood, setting: row.setting, opening: row.opening,
        preferences: row.preferences, tagsJson: row.tagsJson,
        status: "ready", isFavorite: false, openCount: 0,
        lastOpenedAt: null, sideChatTitle: null,
        sourceCreatedAt: now, sourceUpdatedAt: now,
      });
      await stale(ctx, ["core"]);
      return { id: r.id, title };
    },
  }),
};
