import { defineAction, z, type Ctx } from "@hatch/space-sdk";
import { getState, setState } from "./shared";
import { buildFullSnapshot, loadFullSnapshot } from "./fullsnapshot";
import { backupSettingsOut, loadBackupSettings } from "./manage";

// 自动备份真执行：生成全量快照（13 分区完整行+映射+blob 清单）并把快照
// JSON 真落盘为 blob、回读 head 验哈希，记录进备份历史；超保留天数的
// 旧备份真删 blob。Drive 未接通：目的地选 Drive 也先本地备份并明说。
// 自动开关默认关、主人自己开；定时任务每 30 分钟调 backup_auto_tick，
// 到设定时间（Asia/Shanghai）且当天未自动备份才真跑。

const backupRecordOut = z.object({
  id: z.string(),
  at: z.number(),
  trigger: z.enum(["manual", "auto"]),
  destinationRequested: z.enum(["drive", "local"]),
  destinationActual: z.literal("local"),
  folder: z.string(),
  rows: z.number(),
  blobs: z.number(),
  sha256: z.string(),
  blobKey: z.string(),
  sizeBytes: z.number(),
  verified: z.boolean(),
  note: z.string(),
  // 记录管理：手动补录（无快照文件）/ 移回收站（可恢复，彻底删才真删文件）
  trashed: z.boolean().default(false),
  manualEntry: z.boolean().default(false),
});
type BackupRecord = z.infer<typeof backupRecordOut>;

async function loadHistory(ctx: Ctx): Promise<BackupRecord[]> {
  const raw = await getState(ctx, "backup_history");
  if (!raw) return [];
  try {
    const parsed = z.array(backupRecordOut).safeParse(JSON.parse(raw) as unknown);
    return parsed.success ? parsed.data : [];
  } catch { return []; }
}

async function runBackup(ctx: Ctx, trigger: "manual" | "auto"): Promise<{
  record: BackupRecord; pruned: number;
}> {
  const settings = await loadBackupSettings(ctx);
  const { snapshot, hash, counts } = await buildFullSnapshot(ctx);
  const json = await getState(ctx, "full_snapshot_json");
  if (!json) throw new Error("全量快照生成失败，未落盘");
  const bytes = new TextEncoder().encode(json);
  const id = `backup-${snapshot.createdAt}`;
  const blobKey = `backups/${id}.json`;
  await ctx.blobs.put(blobKey, bytes, { contentType: "application/json" });
  const head = await ctx.blobs.head(blobKey).catch(() => null);
  // 落盘核实：blob 回读 etag 与快照哈希一致，且快照本身可解析校验
  let snapshotOk = false;
  try { snapshotOk = (await loadFullSnapshot(ctx)).hash === hash; } catch { snapshotOk = false; }
  const verified = !!head && head.etag === hash && snapshotOk;
  if (!verified) {
    throw new Error("备份落盘后核实不一致，已保留现场、未记为成功备份");
  }
  const record: BackupRecord = {
    id, at: snapshot.createdAt, trigger,
    destinationRequested: settings.destination,
    destinationActual: "local",
    folder: settings.folder,
    rows: Object.values(counts).reduce((a, b) => a + b, 0),
    blobs: snapshot.blobs.length,
    sha256: hash, blobKey,
    sizeBytes: head.sizeBytes ?? bytes.length,
    verified,
    note: settings.destination === "drive"
      ? "Drive 未接通，已本地备份（本空间内快照文件）"
      : "本地备份（本空间内快照文件）",
    trashed: false, manualEntry: false,
  };
  const history = [record, ...await loadHistory(ctx)];
  // 保留期清理：超保留天数的旧备份真删 blob；最新一份永远保留
  const cutoff = Date.now() - settings.retentionDays * 24 * 3600 * 1000;
  const keep = history.filter((r, i) => i === 0 || r.at >= cutoff || r.manualEntry || r.trashed);
  const prunedRecords = history.filter((r) => !keep.includes(r));
  for (const r of prunedRecords) {
    await ctx.blobs.delete(r.blobKey).catch(() => null);
  }
  await setState(ctx, "backup_history", JSON.stringify(keep.slice(0, 60)));
  ctx.invalidateQueries();
  return { record, pruned: prunedRecords.length };
}

// Asia/Shanghai 当地日期与分钟数（备份时间按主人时区）
function shanghaiNow(): { date: string; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit",
    day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    minutes: Number(get("hour")) % 24 * 60 + Number(get("minute")),
  };
}
function shanghaiDateOf(at: number): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date(at));
}

const settingsStateOut = z.object({
  settings: backupSettingsOut,
  executionConnected: z.boolean(),
  driveConnected: z.boolean(),
  history: z.array(backupRecordOut),
  trash: z.array(backupRecordOut),
  lastRun: backupRecordOut.nullable(),
});

async function settingsState(ctx: Ctx): Promise<z.infer<typeof settingsStateOut>> {
  const history = await loadHistory(ctx);
  return {
    settings: await loadBackupSettings(ctx),
    executionConnected: true,
    driveConnected: false,
    history: history.filter((r) => !r.trashed).slice(0, 20),
    trash: history.filter((r) => r.trashed).slice(0, 20),
    lastRun: history.find((r) => !r.trashed && !r.manualEntry) ?? null,
  };
}

export const autoBackupActions = {
  backup_settings_get: defineAction({
    description: "返回自动备份设置（开关默认关/目的地/文件夹/时间/保留天数）、执行接通状态与备份历史（本地真执行，Drive 未接通）。",
    request: z.object({}),
    response: settingsStateOut,
    async handler(ctx) {
      return settingsState(ctx);
    },
  }),
  backup_settings_save: defineAction({
    description: "保存自动备份设置；开关打开后到设定时间自动真备份（本地落盘），Drive 未接通时明说本地备份。",
    request: backupSettingsOut,
    response: settingsStateOut,
    async handler(ctx, args) {
      await setState(ctx, "backup_settings", JSON.stringify(args));
      ctx.invalidateQueries();
      return settingsState(ctx);
    },
  }),
  backup_run_now: defineAction({
    description: "立刻手动备份一次：生成全量快照真落盘为 blob 并回读验哈希，记入备份历史，超保留天数的旧备份真删。",
    request: z.object({}),
    response: z.object({ record: backupRecordOut, pruned: z.number() }),
    async handler(ctx) {
      return runBackup(ctx, "manual");
    },
  }),
  backup_auto_tick: defineAction({
    description: "自动备份定时检查：开关开、到设定时间（Asia/Shanghai）且当天未自动备份才真跑；否则如实返回未执行原因。",
    request: z.object({}),
    response: z.object({
      ran: z.boolean(), reason: z.string(),
      record: backupRecordOut.nullable(),
    }),
    async handler(ctx) {
      const settings = await loadBackupSettings(ctx);
      if (!settings.autoEnabled) {
        return { ran: false, reason: "自动备份开关关着，未执行", record: null };
      }
      const now = shanghaiNow();
      const [h = 0, m = 0] = settings.time.split(":").map(Number);
      if (now.minutes < h * 60 + m) {
        return { ran: false, reason: `还没到今天 ${settings.time} 的备份时间`, record: null };
      }
      const history = await loadHistory(ctx);
      if (history.some((r) => r.trigger === "auto" && shanghaiDateOf(r.at) === now.date)) {
        return { ran: false, reason: "今天已经自动备份过了", record: null };
      }
      const { record } = await runBackup(ctx, "auto");
      return { ran: true, reason: "已自动备份并落盘核实", record };
    },
  }),

  backup_record_add_manual: defineAction({
    description: "手动补录一条备份记录（补记空间外/旧备份，备注必填；只补记录不生成快照文件，明说未核实）。",
    request: z.object({
      note: z.string().trim().min(1, "补录备注不能为空").max(300),
      at: z.number().int().min(0).optional(),
      rows: z.number().int().min(0).max(1000000).default(0),
      blobs: z.number().int().min(0).max(1000000).default(0),
      sizeBytes: z.number().int().min(0).default(0),
      folder: z.string().trim().max(160).default(""),
    }),
    response: z.object({ record: backupRecordOut }),
    async handler(ctx, args) {
      const settings = await loadBackupSettings(ctx);
      const record: BackupRecord = {
        id: `manual-${Date.now()}`,
        at: args.at && args.at > 0 ? args.at : Date.now(),
        trigger: "manual",
        destinationRequested: "local", destinationActual: "local",
        folder: args.folder || settings.folder,
        rows: args.rows, blobs: args.blobs,
        sha256: "", blobKey: "", sizeBytes: args.sizeBytes,
        verified: false, note: args.note,
        trashed: false, manualEntry: true,
      };
      const history = [record, ...await loadHistory(ctx)];
      await setState(ctx, "backup_history", JSON.stringify(history.slice(0, 80)));
      ctx.invalidateQueries();
      return { record };
    },
  }),
  backup_record_update_note: defineAction({
    description: "修改一条备份记录的备注。",
    request: z.object({
      id: z.string().min(1).max(80),
      note: z.string().trim().min(1, "备注不能为空").max(300),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const history = await loadHistory(ctx);
      const record = history.find((r) => r.id === args.id);
      if (!record) throw new Error("备份记录不存在");
      record.note = args.note;
      await setState(ctx, "backup_history", JSON.stringify(history));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
  backup_record_trash: defineAction({
    description: "把一条备份记录移入回收站或从回收站恢复（文件保留，彻底删除才真删）。",
    request: z.object({ id: z.string().min(1).max(80), trashed: z.boolean() }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const history = await loadHistory(ctx);
      const record = history.find((r) => r.id === args.id);
      if (!record) throw new Error("备份记录不存在");
      record.trashed = args.trashed;
      await setState(ctx, "backup_history", JSON.stringify(history));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
  backup_record_delete: defineAction({
    description: "彻底删除一条备份记录：记录移除，快照文件真删（仍被其它记录引用的文件保留）。",
    request: z.object({ id: z.string().min(1).max(80) }),
    response: z.object({ ok: z.literal(true), fileDeleted: z.boolean() }),
    async handler(ctx, args): Promise<{ ok: true; fileDeleted: boolean }> {
      const history = await loadHistory(ctx);
      const record = history.find((r) => r.id === args.id);
      if (!record) throw new Error("备份记录不存在");
      const rest = history.filter((r) => r.id !== args.id);
      let fileDeleted = false;
      if (record.blobKey && !rest.some((r) => r.blobKey === record.blobKey)) {
        await ctx.blobs.delete(record.blobKey).catch(() => null);
        const head = await ctx.blobs.head(record.blobKey).catch(() => null);
        if (head) throw new Error("记录未删：快照文件删除后仍在，请重试");
        fileDeleted = true;
      }
      await setState(ctx, "backup_history", JSON.stringify(rest));
      ctx.invalidateQueries();
      return { ok: true, fileDeleted };
    },
  }),
};
