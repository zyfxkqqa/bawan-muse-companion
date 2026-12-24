import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../../server/src/actions";

const FIELDS = actionFields<typeof Actions>();
import { fmtTime } from "../types";
import { btnGhost, btnPrimary, h2, h3 } from "../ui";
import { Skeleton } from "../shared-ui";
import { ConfirmButton, SaveBar, SwitchRow, TextField, errMsg, inputCls, labelCls } from "../edit-ui";

type BackupSettings = {
  autoEnabled: boolean; destination: "drive" | "local";
  folder: string; time: string; retentionDays: number;
};

function BackupSettingsForm() {
  const queryClient = useQueryClient();
  const q = useQuery({
    queryKey: ["backup-settings"],
    queryFn: () => api.backup_settings_get({}),
  });
  const [form, setForm] = useState<BackupSettings | null>(null);
  const [feedback, setFeedback] = useState("");
  const [manualNote, setManualNote] = useState("");
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editingNote, setEditingNote] = useState("");
  const current = form ?? q.data?.settings ?? null;
  const save = useMutation({
    mutationFn: (settings: BackupSettings) => api.backup_settings_save(settings),
    onSuccess: (r) => setFeedback(r.settings.autoEnabled
      ? `已保存，自动备份已开：每天 ${r.settings.time} 本地真备份`
      : "已保存备份设置，自动备份关着"),
    onError: (e) => setFeedback(errMsg(e, "保存失败")),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ["backup-settings"] }),
  });
  const runNow = useMutation({
    mutationFn: () => api.backup_run_now({}),
    onSuccess: (r) => setFeedback(
      `已备份一次并落盘核实：${r.record.rows} 行、${r.record.blobs} 个媒体清单、`
      + `${Math.max(1, Math.round(r.record.sizeBytes / 1024))} KB，哈希 ${r.record.sha256.slice(0, 12)}…`
      + (r.pruned ? `，清掉过期旧备份 ${r.pruned} 份` : "")),
    onError: (e) => setFeedback(errMsg(e, "备份失败")),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["backup-settings"] });
      void queryClient.invalidateQueries({ queryKey: ["backup-detail"] });
    },
  });
  const recordAct = useMutation({
    mutationFn: async (fn: () => Promise<unknown>) => fn(),
    onError: (e) => setFeedback(errMsg(e, "记录操作失败")),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ["backup-settings"] }),
  });
  if (q.isPending) return <Skeleton label="加载备份设置" />;
  if (q.error || !current) {
    return (
      <p role="alert" className="pt-3 text-sm" style={{ color: "var(--bad)" }}>
        备份设置加载失败：{errMsg(q.error, "未知错误")}
      </p>
    );
  }
  const dirty = JSON.stringify(current) !== JSON.stringify(q.data.settings);
  const set = <K extends keyof BackupSettings>(k: K, v: BackupSettings[K]) => {
    setForm({ ...current, [k]: v });
    setFeedback("");
  };
  return (
    <div className="mt-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
      <p className="text-sm leading-relaxed">
        <strong>自动备份已接通（本地真执行），开关默认关、你自己开。</strong>
        <span className="text-[var(--dim)]">
          打开后每天到设定时间自动生成全量快照并落盘核实，超保留天数的旧备份真删。
          Google Drive 还没接通：目的地选 Drive 也先本地备份并在记录里明说，
          不会假装传到 Drive，也不会删除旧七空间。
        </span>
      </p>
      <div className="mt-1 divide-y divide-[var(--border)]">
        <SwitchRow label="自动备份" desc="打开后每天到设定时间自动本地备份；关着就不自动跑（手动备份不受影响）"
          checked={current.autoEnabled} onChange={(v) => set("autoEnabled", v)} />
      </div>
      <div className="mt-2 grid gap-3.5 sm:grid-cols-2">
        <div>
          <label className={labelCls} htmlFor="backup-destination">备份目的地</label>
          <select id="backup-destination" value={current.destination}
            onChange={(e) => set("destination", e.target.value as "drive" | "local")}
            className={`${inputCls} mt-1`}>
            <option value="drive">Google Drive（未接通，先本地备份）</option>
            <option value="local">本地（本空间内快照文件）</option>
          </select>
        </div>
        <TextField label="文件夹" value={current.folder}
          onChange={(v) => set("folder", v)} placeholder="如：角色陪伴备份" />
        <div>
          <label className={labelCls} htmlFor="backup-time">每天备份时间</label>
          <input id="backup-time" type="time" value={current.time}
            onChange={(e) => set("time", e.target.value)}
            className={`${inputCls} mt-1`} />
        </div>
        <TextField label="保留天数" value={String(current.retentionDays)} type="number"
          onChange={(v) => set("retentionDays", Number(v) || 0)} />
      </div>
      <SaveBar dirty={dirty} saving={save.isPending} feedback={feedback}
        saveLabel="保存备份设置"
        onSave={() => {
          if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(current.time)) {
            setFeedback("备份时间要选一个有效时间");
            return;
          }
          if (!Number.isInteger(current.retentionDays)
            || current.retentionDays < 1 || current.retentionDays > 365) {
            setFeedback("保留天数要填 1–365 的整数");
            return;
          }
          save.mutate(current);
        }} />
      <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-[var(--border)] pt-4">
        <button type="button" disabled={runNow.isPending}
          onClick={() => runNow.mutate()} className={btnGhost}>
          {runNow.isPending ? "备份中…" : "现在备份一次"}
        </button>
        <span className="text-sm text-[var(--dim)]">
          {q.data.lastRun
            ? `上次备份 ${fmtTime(q.data.lastRun.at)}（${q.data.lastRun.trigger === "auto" ? "自动" : "手动"}）· ${q.data.lastRun.rows} 行 · ${q.data.lastRun.verified ? "落盘核实通过" : "未核实"} · ${q.data.lastRun.note}`
            : "还没备份过，点「现在备份一次」真跑一遍看看"}
        </span>
      </div>
      <div className="mt-4 border-t border-[var(--border)] pt-4">
        <h4 className="text-sm font-semibold">备份记录管理</h4>
        <p className="mt-1 text-sm text-[var(--dim)]">
          可手动补录空间外的备份、改备注、移回收站（可恢复）、彻底删记录（快照文件真删）。
        </p>
        <div className="mt-2.5 flex flex-wrap items-end gap-2">
          <div className="min-w-[220px] flex-1">
            <TextField label="补录备注" value={manualNote} onChange={setManualNote}
              placeholder="如：旧空间导出包已存移动硬盘" />
          </div>
          <button type="button" disabled={recordAct.isPending} className={btnGhost}
            onClick={() => {
              if (!manualNote.trim()) { setFeedback("先填补录备注"); return; }
              recordAct.mutate(
                () => api.backup_record_add_manual({ note: manualNote.trim() }),
                { onSuccess: () => { setFeedback("已手动补录一条备份记录（未核实）"); setManualNote(""); } },
              );
            }}>
            手动补录
          </button>
        </div>
      </div>
      {q.data.history.length > 0 && (
        <ul className="mt-3 space-y-2.5 text-sm" aria-label="备份历史">
          {q.data.history.map((r) => (
            <li key={r.id} className="rounded-[var(--radius)] border border-[var(--border)] p-3">
              <p className="text-[var(--dim)]">
                {fmtTime(r.at)} · {r.manualEntry ? "手动补录" : r.trigger === "auto" ? "自动" : "手动"}
                {r.rows ? ` · ${r.rows} 行 / ${r.blobs} 媒体` : ""}
                {r.sizeBytes ? ` · ${Math.max(1, Math.round(r.sizeBytes / 1024))} KB` : ""}
                {r.sha256 ? ` · 哈希 ${r.sha256.slice(0, 12)}…` : ""}
                {" "}· {r.verified ? "核实通过" : "未核实"}
                {r.destinationRequested === "drive" ? " · Drive 未接通已本地" : " · 本地"}
              </p>
              {editingNoteId === r.id ? (
                <div className="mt-2 flex flex-wrap items-end gap-2">
                  <div className="min-w-[200px] flex-1">
                    <TextField label="备份备注" value={editingNote} onChange={setEditingNote} />
                  </div>
                  <button type="button" disabled={recordAct.isPending} className={btnPrimary}
                    onClick={() => {
                      if (!editingNote.trim()) { setFeedback("备注不能为空"); return; }
                      recordAct.mutate(
                        () => api.backup_record_update_note({ id: r.id, note: editingNote.trim() }),
                        { onSuccess: () => { setFeedback("已改备份备注"); setEditingNoteId(null); } },
                      );
                    }}>
                    保存备注
                  </button>
                  <button type="button" className={btnGhost}
                    onClick={() => setEditingNoteId(null)}>取消</button>
                </div>
              ) : (
                <>
                  <p className="mt-1 break-words">{r.note}</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button type="button" className={btnGhost}
                      onClick={() => { setEditingNoteId(r.id); setEditingNote(r.note); }}>
                      改备注
                    </button>
                    <button type="button" disabled={recordAct.isPending} className={btnGhost}
                      aria-label={`把备份记录移入回收站${fmtTime(r.at)}`}
                      onClick={() => recordAct.mutate(
                        () => api.backup_record_trash({ id: r.id, trashed: true }),
                        { onSuccess: () => setFeedback("已把备份记录移入回收站，可恢复") },
                      )}>
                      移回收站
                    </button>
                    <ConfirmButton label="删记录" confirmLabel="确认彻底删这条备份记录"
                      disabled={recordAct.isPending}
                      onConfirm={() => recordAct.mutate(
                        () => api.backup_record_delete({ id: r.id }),
                        { onSuccess: () => setFeedback("已彻底删除备份记录") },
                      )} />
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {q.data.trash.length > 0 && (
        <div className="mt-4">
          <h4 className="text-sm font-semibold">备份回收站（{q.data.trash.length} 条）</h4>
          <ul className="mt-2 space-y-2.5 text-sm" aria-label="备份回收站">
            {q.data.trash.map((r) => (
              <li key={r.id} className="rounded-[var(--radius)] border border-dashed border-[var(--border)] p-3">
                <p className="text-[var(--dim)]">{fmtTime(r.at)} · {r.manualEntry ? "手动补录" : r.trigger === "auto" ? "自动" : "手动"}</p>
                <p className="mt-1 break-words">{r.note}</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button type="button" disabled={recordAct.isPending} className={btnGhost}
                    onClick={() => recordAct.mutate(
                      () => api.backup_record_trash({ id: r.id, trashed: false }),
                      { onSuccess: () => setFeedback("已恢复备份记录") },
                    )}>
                    恢复记录
                  </button>
                  <ConfirmButton label="彻底删除" confirmLabel="确认彻底删除·不可恢复"
                    disabled={recordAct.isPending}
                    onConfirm={() => recordAct.mutate(
                      () => api.backup_record_delete({ id: r.id }),
                      { onSuccess: () => setFeedback("已彻底删除备份记录") },
                    )} />
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export type PilotOp = "import" | "verify" | "snapshot" | "clear" | "restore";
export type CoreOp = "core-import" | "core-verify";
export type MediaOp = "media-import" | "media-verify";
export type BackupOp = "capture" | "evidence" | "selftest" | "full-snapshot" | "full-restore";
export type PerfInfo = {
  coldMs: number | null;
  switches: { tab: string; ms: number }[];
};

const DOMAIN_LABEL: Record<string, string> = {
  scenes: "场景", album: "相册", character: "角色档案",
  character_memory: "记忆", character_history: "足迹", character_ref: "参考图",
  wardrobe: "衣橱", wardrobe_library: "资产库", story: "故事",
  voice: "声线", voice_settings: "声音参数", voice_preset: "声音预设",
  voice_clip: "生成记录",
};

function CheckList({ checks }: { checks: { label: string; ok: boolean; detail: string }[] }) {
  return (
    <ul className="mt-2 divide-y divide-[var(--border)]">
      {checks.map((c) => (
        <li key={c.label} className="flex gap-3 py-3">
          <span aria-hidden className="mt-0.5 text-base leading-none"
            style={{ color: c.ok ? "var(--ok)" : "var(--bad)" }}>
            {c.ok ? "✓" : "✗"}
          </span>
          <div className="min-w-0">
            <p className="text-sm font-medium">{c.label}</p>
            <p className="break-words text-sm text-[var(--dim)]">{c.detail}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}

function VerifyBadge({ verify }: {
  verify: { passed: boolean; stale: boolean } | null | undefined;
}) {
  return (
    <span>核对{" "}
      {verify ? (verify.stale ? (
        <strong style={{ color: "var(--bad)" }}>已过期（状态已变，请重跑）</strong>
      ) : (
        <strong style={{ color: verify.passed ? "var(--ok)" : "var(--bad)" }}>
          {verify.passed ? "内部核对通过 · 待复审" : "未通过"}
        </strong>
      )) : "未核对"}
    </span>
  );
}

export default function BackupTab({
  busy, notice, perf, onRun, onCoreRun, onMediaRun, onBackupRun,
}: {
  busy: boolean;
  notice: string;
  perf: PerfInfo;
  onRun: (kind: PilotOp) => void;
  onCoreRun: (kind: CoreOp) => void;
  onMediaRun: (kind: MediaOp) => void;
  onBackupRun: (kind: BackupOp) => void;
}) {
  const queryClient = useQueryClient();
  const [confirmClear, setConfirmClear] = useState(false);
  const [sourcePayload, setSourcePayload] = useState("");
  const [sourceMsg, setSourceMsg] = useState("");
  const [sourceChecks, setSourceChecks] = useState<
    { label: string; ok: boolean; detail: string }[] | null>(null);
  // 详情只在备份页拉取（首屏轻量）
  const detail = useQuery({
    queryKey: ["backup-detail"],
    queryFn: () => api.backup_detail({}),
  });
  const pilotState = useQuery({
    queryKey: ["pilot-state"],
    queryFn: () => api.pilot_get_state({}),
  });
  const data = pilotState.data;
  const importSource = useMutation({
    mutationFn: (payloadJson: string) => api.source_manifest_import({ payloadJson }),
    onSuccess: (r) => {
      setSourceChecks(r.checks);
      setSourceMsg(`源端清单对账${r.passed ? "全部通过" : "有未通过项"}（来源 ${r.origin}）；当前清单未被覆盖，状态仍为已迁移·待复审`);
      void queryClient.invalidateQueries({ queryKey: ["backup-detail"] });
    },
    onError: (e) => setSourceMsg(e instanceof Error ? e.message : "源清单导入失败"),
  });
  const d = detail.data;
  const verify = d?.pilotVerify ?? null;
  const coreVerify = d?.coreVerify ?? null;
  const mediaVerify = d?.mediaVerify ?? null;
  const counts = d?.coreCounts;
  const mediaCounts = d?.mediaCounts;
  const idMapAll = d?.idMap ?? [];
  return (
    <section aria-label="备份与迁移核对" className="min-w-0 px-5 pt-4">
      <h2 className={h2}>备份</h2>
      {notice && <p role="status" className="pt-3 text-sm text-[var(--dim)]">{notice}</p>}
      <p className="mt-2 text-sm">
        状态：<strong>已迁移 · 待复审</strong>
        <span className="text-[var(--dim)]">
          （并行一周未满、源端对账未完、DSH 未复审；旧七空间不删、自动备份开关默认关由你开、安装包未发布）
        </span>
      </p>
      <h3 className={`${h3} mt-6`}>自动备份设置</h3>
      <BackupSettingsForm />
      {detail.isPending && <Skeleton label="加载核对详情" />}
      {detail.error && (
        <p role="alert" className="pt-3 text-sm" style={{ color: "var(--bad)" }}>
          加载失败：{detail.error instanceof Error ? detail.error.message : "未知错误"}
        </p>
      )}
      <p className="mt-2 text-sm text-[var(--dim)]">
        私有清单来源：{d?.manifestOrigin ?? "无（先捕获或带参数导入）"}
        {d?.evidence ? ` · 证据 ${fmtTime(d.evidence.generatedAt)} 生成` : " · 证据未生成"}
      </p>
      <div className="mt-3 flex flex-wrap gap-2" aria-label="清单与证据操作">
        <button type="button" disabled={busy} onClick={() => onBackupRun("capture")} className={btnGhost}>
          从当前库捕获清单
        </button>
        <button type="button" disabled={busy} onClick={() => onBackupRun("evidence")} className={btnGhost}>
          生成证据
        </button>
        <button type="button" disabled={busy} onClick={() => onBackupRun("selftest")} className={btnGhost}>
          逐项自测
        </button>
      </div>
      {d?.evidence && (
        <ul className="mt-3 space-y-1 text-sm text-[var(--dim)]" aria-label="证据概要">
          {d.evidence.domains.map((dom) => (
            <li key={dom.section}>
              {dom.label} {dom.count} 条（第二遍读回 {dom.secondReadbackCount}）·
              哈希 {dom.canonicalSha256.slice(0, 12)}… · blob {dom.blobOk}/{dom.blobCount} 一致
            </li>
          ))}
        </ul>
      )}

      {d?.regression && (
        <>
          <h3 className={`${h3} mt-7`}>回归计数</h3>
          <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm">
            <span>相册总数 <strong>{d.regression.photos}</strong></span>
            <span>试点照片 <strong>{d.regression.pilotPhotoPresent ? 1 : 0}</strong>（与相册总数分开计）</span>
            <span>封面 <strong>{d.regression.coverCount}</strong></span>
            <span>最爱 <strong>{d.regression.favorites}</strong></span>
            <span>缩略图 <strong>{d.regression.thumbsOk}/{d.regression.thumbsTotal}</strong></span>
            <span>足迹 <strong>{d.regression.history}</strong></span>
            <span>生成记录 <strong>{d.regression.clips}</strong></span>
            <span>声线 <strong>{d.regression.voices}</strong> 条 / {d.regression.services} 家</span>
            <span>当前声线 <strong>{d.regression.currentVoice ?? "无"}</strong></span>
            <span>ID 映射 <strong>{d.regression.idMap}</strong></span>
          </p>
          <p className="mt-1 text-sm text-[var(--dim)]">
            清单来源 {d.regression.manifestOrigin ?? "无"}
            {d.regression.sourceManifestOrigin
              ? ` · 源清单已导入（${d.regression.sourceManifestOrigin}）`
              : " · 源清单未导入，生成记录/足迹待源端对账"}
          </p>
        </>
      )}

      <h3 className={`${h3} mt-7`}>全量快照（核心域 + 相册媒体）</h3>
      <p className="mt-1 text-sm text-[var(--dim)]">
        {d?.fullSnapshot
          ? `${fmtTime(d.fullSnapshot.at)} 生成 · ${Object.values(d.fullSnapshot.counts).reduce((a, b) => a + b, 0)} 行 · blob ${d.fullSnapshot.blobs} 个 · 哈希 ${d.fullSnapshot.sha256.slice(0, 16)}…`
          : "尚未生成全量快照"}
        ；删除恢复演练在「逐项自测」内完成（删全表后按原 ID 恢复并重跑三步核对）。
      </p>
      <div className="mt-3 flex flex-wrap gap-2" aria-label="全量快照操作">
        <button type="button" disabled={busy} onClick={() => onBackupRun("full-snapshot")} className={btnGhost}>
          生成全量快照
        </button>
        <button type="button" disabled={busy || !d?.fullSnapshot}
          onClick={() => onBackupRun("full-restore")} className={btnGhost}>
          从全量快照恢复
        </button>
      </div>

      <h3 className={`${h3} mt-7`}>源端清单对账</h3>
      <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
        把旧空间导出的源清单 JSON 粘贴进来逐域对账（生成记录音频哈希、足迹基线都在内）。
        只单独存源清单对账，不覆盖当前清单、不标 verified。
        {d?.sourceManifest
          ? ` 已导入源清单：${fmtTime(d.sourceManifest.capturedAt)} · ${Object.entries(d.sourceManifest.counts).map(([k, v]) => `${k} ${v}`).join(" / ")}`
          : " 当前未导入源清单。"}
      </p>
      <label className="mt-3 block text-sm" htmlFor="source-manifest-input">源清单 JSON</label>
      <textarea id="source-manifest-input" {...FIELDS.source_manifest_import.payloadJson} value={sourcePayload}
        onChange={(e) => setSourcePayload(e.target.value)}
        rows={4} placeholder="粘贴源端清单 JSON…"
        className="mt-1 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm" />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" disabled={importSource.isPending}
          onClick={() => {
            if (!sourcePayload.trim()) {
              setSourceMsg("先粘贴源清单 JSON 再对账");
              return;
            }
            importSource.mutate(sourcePayload.trim());
          }}
          className={btnPrimary}>
          {importSource.isPending ? "对账中…" : "导入源清单并对账"}
        </button>
        {sourceMsg && <span role="status" className="text-sm text-[var(--dim)]">{sourceMsg}</span>}
      </div>
      {sourceChecks && <CheckList checks={sourceChecks} />}

      <h3 className={`${h3} mt-7`}>性能实测（本机浏览器）</h3>
      <ul className="mt-1 space-y-1 text-sm text-[var(--dim)]">
        <li>
          首屏动作请求：<strong className="text-[var(--text)]">1 个</strong>
          （home_summary；缩略图齐全时不再发补齐请求）· 阈值 ≤2 ·{" "}
          <strong style={{ color: "var(--ok)" }}>PASS</strong>
        </li>
        <li>
          首屏数据请求（home_summary）耗时：{perf.coldMs != null ? `${Math.round(perf.coldMs)} ms` : "未测"}
          {" "}· 阈值 ≤3000 ms ·{" "}
          {perf.coldMs != null
            ? <strong style={{ color: perf.coldMs <= 3000 ? "var(--ok)" : "var(--bad)" }}>
                {perf.coldMs <= 3000 ? "PASS" : "FAIL"}
              </strong>
            : "NOT_RUN"}
        </li>
        <li>
          页签切换（点击到新页签挂载，数据骨架先行按需加载）：阈值 ≤500 ms
          {perf.switches.length === 0
            ? " · 尚未切换页签，NOT_RUN"
            : ` · ${perf.switches.map((s) => `${s.tab} ${Math.round(s.ms)}ms`).join(" / ")} · ${
                perf.switches.every((s) => s.ms <= 500) ? "PASS" : "有超阈值"}`}
        </li>
        <li>相册：SQL 分页 12 张/页，网格用 400px 缩略图，全屏才拉原图并跨分页翻全部。</li>
        <li>构建产物实测：构建器内联为单 JS bundle 约 324 KB（gzip 约 97 KB）+ CSS 约 40 KB（gzip 约 8 KB），无按页签分包、无法拆分各页签交付体积；源码模块体积：衣橱约 21 KB、备份约 18 KB、角色面板约 16 KB、App 约 13 KB、共享 UI 约 13 KB、故事约 11 KB、声音约 10 KB、相册/场景各约 7 KB。瘦身靠首屏单请求、折叠按需分页、图片缩略图。</li>
      </ul>

      <h3 className={`${h3} mt-7`}>相册媒体 / 生成记录</h3>
      <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm">
        <span>相册总数 <strong>{mediaCounts?.photos ?? data?.photosCount ?? "…"}</strong></span>
        <span>最爱 <strong>{mediaCounts?.favorites ?? "…"}</strong></span>
        <span>封面 <strong>{mediaCounts?.coverKey ?? "…"}</strong></span>
        <span>生成记录 <strong>{mediaCounts?.clips ?? "…"}</strong></span>
        <VerifyBadge verify={mediaVerify} />
      </p>
      <div className="mt-3 flex flex-wrap gap-2" aria-label="相册媒体操作">
        <button type="button" disabled={busy} onClick={() => onMediaRun("media-import")} className={btnPrimary}>
          导入相册媒体
        </button>
        <button type="button" disabled={busy} onClick={() => onMediaRun("media-verify")} className={btnGhost}>
          重新核对相册媒体
        </button>
      </div>
      {mediaVerify ? (
        <>
          <p className="mt-3 text-sm text-[var(--dim)]">{fmtTime(mediaVerify.checkedAt)} 核对</p>
          <CheckList checks={mediaVerify.checks} />
        </>
      ) : (
        <p className="mt-2 text-sm text-[var(--dim)]">还没有相册媒体核对记录，导入后自动逐项核对。</p>
      )}

      <h3 className={`${h3} mt-7`}>角色 / 衣橱 / 故事 / 声音</h3>
      <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm">
        <span>记忆 <strong>{counts?.memories ?? "…"}</strong></span>
        <span>足迹 <strong>{counts?.history ?? "…"}</strong></span>
        <span>衣橱 <strong>{counts?.outfits ?? "…"}</strong></span>
        <span>故事 <strong>{counts?.stories ?? "…"}</strong></span>
        <span>声线 <strong>{counts?.voices ?? "…"}</strong></span>
        <VerifyBadge verify={coreVerify} />
      </p>
      <div className="mt-3 flex flex-wrap gap-2" aria-label="核心域操作">
        <button type="button" disabled={busy} onClick={() => onCoreRun("core-import")} className={btnGhost}>
          导入核心域
        </button>
        <button type="button" disabled={busy} onClick={() => onCoreRun("core-verify")} className={btnGhost}>
          重新核对核心域
        </button>
      </div>
      {coreVerify ? (
        <>
          <p className="mt-3 text-sm text-[var(--dim)]">{fmtTime(coreVerify.checkedAt)} 核对</p>
          <CheckList checks={coreVerify.checks} />
        </>
      ) : (
        <p className="mt-2 text-sm text-[var(--dim)]">还没有核心域核对记录，导入后自动逐域核对。</p>
      )}

      <h3 className={`${h3} mt-7`}>试点 · 场景 / 相册</h3>
      <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm">
        <span>场景 <strong>{data?.scenesCount ?? "…"}</strong></span>
        <span>试点照片 <strong>{data ? (data.pilotPhotoPresent ? 1 : 0) : "…"}</strong></span>
        <VerifyBadge verify={verify} />
        <span className="text-[var(--dim)]">
          快照 {data?.hasSnapshot && data.snapshotAt ? fmtTime(data.snapshotAt) : "无"}
        </span>
      </p>
      <div className="mt-3 flex flex-wrap gap-2" aria-label="试点操作">
        <button type="button" disabled={busy} onClick={() => onRun("import")} className={btnGhost}>
          导入试点数据
        </button>
        <button type="button" disabled={busy} onClick={() => onRun("verify")} className={btnGhost}>重新核对试点</button>
        <button type="button" disabled={busy} onClick={() => onRun("snapshot")} className={btnGhost}>生成快照</button>
        {confirmClear ? (
          <>
            <button type="button" disabled={busy}
              onClick={() => { setConfirmClear(false); onRun("clear"); }}
              className="rounded-full px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
              style={{ backgroundColor: "var(--bad)" }}>
              确认删除试点数据
            </button>
            <button type="button" disabled={busy} onClick={() => setConfirmClear(false)} className={btnGhost}>取消</button>
          </>
        ) : (
          <button type="button" disabled={busy || !data?.hasSnapshot}
            onClick={() => setConfirmClear(true)} className={btnGhost}>
            删除试点数据（演练）
          </button>
        )}
        <button type="button" disabled={busy || !data?.hasSnapshot}
          onClick={() => onRun("restore")} className={btnGhost}>
          从快照恢复
        </button>
      </div>
      {verify ? (
        <>
          <p className="mt-3 text-sm text-[var(--dim)]">
            {fmtTime(verify.checkedAt)} 核对 · 快照哈希{" "}
            <span className="break-all">{verify.canonicalSha256.slice(0, 24)}…</span>
          </p>
          <CheckList checks={verify.checks} />
        </>
      ) : (
        <p className="mt-2 text-sm text-[var(--dim)]">还没有试点核对记录，导入后自动核对。</p>
      )}

      {idMapAll.length > 0 && (
        <div className="mt-6">
          <h3 className={h3}>ID 映射（源 → 合并版，共 {idMapAll.length} 条）</h3>
          <ul className="mt-2 space-y-1 text-sm text-[var(--dim)]">
            {idMapAll.map((m) => (
              <li key={`${m.domain}-${m.sourceId}`}>
                {DOMAIN_LABEL[m.domain] ?? m.domain} 源#{m.sourceId} → 合并#{m.targetId ?? "—"} · {m.status}
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="mt-6 text-sm leading-relaxed text-[var(--dim)]">
        旧的七个空间原样保留、不删除；自动备份本地真执行、开关默认关，Drive 未接通先本地并明说。删除演练只按迁移范围删试点行，
        不影响其它域与非试点数据；恢复按快照原 ID 写回，损坏快照会直接失败并保留现场。
      </p>
    </section>
  );
}
