import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { fileToBase64 } from "@hatch/space-sdk/client";
import { api } from "../api";
import { fmtDate, fmtTime, type HomeSummary } from "../types";
import { btnGhost, btnPrimary, h3 } from "../ui";
import { FitImage, Lightbox, Skeleton } from "../shared-ui";
import {
  ConfirmButton, ImagePick, SaveBar, SwitchRow, TextField,
  errMsg, inputCls, labelCls, type PickedImage,
} from "../edit-ui";
import currentOat from "../assets/current-oat.webp";
import defaultSuit from "../assets/default-suit.webp";

export type TabKey = "profile" | "voice" | "wardrobe" | "album" | "scenes" | "story" | "backup";
type Doc = NonNullable<HomeSummary["doc"]>;
type Rule = { id: string; label: string; detail: string; enabled: boolean };

const REF_ASSETS: Record<string, string> = {
  "current-oat": currentOat,
  "default-suit": defaultSuit,
};
const SERVICE_LABEL: Record<string, string> = {
  fish: "Fish Audio", speechify: "Speechify", inworld: "Inworld",
  gemini: "Gemini", edge: "edge-tts",
};

function useInvalidateProfile() {
  const queryClient = useQueryClient();
  return () => {
    for (const key of ["home-summary", "character-section", "character-get", "backup-detail"]) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
  };
}

// 保存角色 doc 字段（资料/开关/状态/规则都走 character_update_settings）
function useSaveDoc() {
  const invalidate = useInvalidateProfile();
  return useMutation({
    mutationFn: (patch: Parameters<typeof api.character_update_settings>[0]) =>
      api.character_update_settings(patch),
    onSettled: invalidate,
  });
}

function Fold({ title, hint, children, defaultOpen = false, keepMounted = false }: {
  title: string; hint?: string; children: ReactNode;
  defaultOpen?: boolean; keepMounted?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="border-t border-[var(--border)] px-5">
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-3 py-4 text-left">
        <span className={h3}>{title}</span>
        <span className="flex shrink-0 items-center gap-2 text-xs text-[var(--dim)]">
          {hint && <span>{hint}</span>}
          <span aria-hidden className="text-base leading-none">{open ? "−" : "＋"}</span>
        </span>
      </button>
      {(open || keepMounted) && (
        <div className={open ? "pb-5" : "hidden"}>{children}</div>
      )}
    </div>
  );
}

function SectionLoader({ section, children }: {
  section: "rules" | "memories" | "history" | "refs";
  children: (data: Awaited<ReturnType<typeof api.character_section>>) => ReactNode;
}) {
  const [limit, setLimit] = useState(5);
  const q = useQuery({
    queryKey: ["character-section", section, limit],
    queryFn: () => api.character_section({ section, offset: 0, limit }),
  });
  if (q.isPending) return <Skeleton label="加载中" />;
  if (q.error) {
    return (
      <p role="alert" className="text-sm" style={{ color: "var(--bad)" }}>
        加载失败：{errMsg(q.error, "未知错误")}
      </p>
    );
  }
  return (
    <>
      {children(q.data)}
      {q.data.total > limit && (
        <button type="button" onClick={() => setLimit((v) => v + 10)}
          className="mt-3 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm">
          显示更多（已显示 {Math.min(limit, q.data.total)} / {q.data.total}）
        </button>
      )}
    </>
  );
}

// ---- 她此刻 + 性格条编辑 ----
function StatusEditor({ doc }: { doc: Doc }) {
  const save = useSaveDoc();
  const [form, setForm] = useState({
    location: doc.location, mood: doc.mood, expression: doc.expression,
    activity: doc.activity, statusNote: doc.statusNote,
  });
  const [traits, setTraits] = useState(doc.traits.map((t) => ({ ...t })));
  const [feedback, setFeedback] = useState("");
  const dirty = JSON.stringify({ form, traits }) !== JSON.stringify({
    form: {
      location: doc.location, mood: doc.mood, expression: doc.expression,
      activity: doc.activity, statusNote: doc.statusNote,
    },
    traits: doc.traits,
  });
  const set = (k: keyof typeof form) => (v: string) => { setForm({ ...form, [k]: v }); setFeedback(""); };
  return (
    <div className="mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
      <p className="text-sm text-[var(--dim)]">改她现在在哪、什么心情、在做什么，保存后首屏立刻同步。</p>
      <div className="mt-3 grid gap-3.5 sm:grid-cols-2">
        <TextField label="位置" value={form.location} onChange={set("location")} />
        <TextField label="心情" value={form.mood} onChange={set("mood")} />
        <TextField label="表情" value={form.expression} onChange={set("expression")} />
        <TextField label="状态备注" value={form.statusNote} onChange={set("statusNote")} />
      </div>
      <div className="mt-3.5">
        <TextField label="正在做什么" value={form.activity} onChange={set("activity")} textarea rows={2} />
      </div>
      <h4 className="mt-5 text-sm font-semibold">性格条（拖动调整 0–100）</h4>
      <div className="mt-2 space-y-3">
        {traits.map((t, i) => (
          <div key={i} className="flex items-center gap-3">
            <input aria-label={`性格条${i + 1}名称`} value={t.label}
              onChange={(e) => {
                const next = [...traits];
                next[i] = { ...t, label: e.target.value };
                setTraits(next); setFeedback("");
              }}
              className="w-20 shrink-0 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-sm" />
            <input type="range" aria-label={`${t.label}程度`} min={0} max={100} value={t.value}
              onChange={(e) => {
                const next = [...traits];
                next[i] = { ...t, value: Number(e.target.value) };
                setTraits(next); setFeedback("");
              }}
              className="min-w-0 flex-1 accent-[var(--accent)]" />
            <span className="w-8 shrink-0 text-right text-sm tabular-nums text-[var(--dim)]">{t.value}</span>
            <button type="button" aria-label={`删除性格条${t.label}`}
              onClick={() => { setTraits(traits.filter((_, j) => j !== i)); setFeedback(""); }}
              className="shrink-0 rounded-full px-2 py-1 text-[var(--dim)]">✕</button>
          </div>
        ))}
      </div>
      {traits.length < 12 && (
        <button type="button" className={`${btnGhost} mt-3`}
          onClick={() => { setTraits([...traits, { label: "新性格", value: 50 }]); setFeedback(""); }}>
          ＋ 加一条性格
        </button>
      )}
      <SaveBar dirty={dirty} saving={save.isPending} feedback={feedback}
        saveLabel="保存她此刻"
        onSave={async () => {
          try {
            await save.mutateAsync({ ...form, traits });
            setFeedback("已保存，刷新后仍在");
          } catch (e) { setFeedback(errMsg(e, "保存失败")); }
        }} />
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className={btnGhost}
          onClick={async () => {
            try {
              await api.character_sync_current({ ...form });
              setFeedback("已同步她此刻状态到面板");
            } catch (e) { setFeedback(errMsg(e, "同步失败")); }
          }}>
          同步此刻状态
        </button>
        <button type="button" className={btnGhost}
          onClick={async () => {
            try {
              await api.character_update_state_history({
                location: form.location, mood: form.mood,
                activity: form.activity, outfit: doc.outfit,
                note: form.statusNote, expression: form.expression,
              });
              setFeedback("已更新状态并加一条足迹");
            } catch (e) { setFeedback(errMsg(e, "更新失败")); }
          }}>
          更新状态并加足迹
        </button>
      </div>
    </div>
  );
}

// ---- 主动找你执行链面板 ----
function ProactivePanel() {
  const queryClient = useQueryClient();
  const [feedback, setFeedback] = useState("");
  const q = useQuery({
    queryKey: ["proactive-status"],
    queryFn: () => api.proactive_status({}),
    refetchInterval: 30000,
  });
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["proactive-status"] });
    void queryClient.invalidateQueries({ queryKey: ["home-summary"] });
  };
  const act = useMutation({
    mutationFn: async (fn: () => Promise<{ message: string }>) => fn(),
    onSuccess: (r) => setFeedback(r.message),
    onError: (e) => setFeedback(errMsg(e, "操作失败")),
    onSettled: invalidate,
  });
  const d = q.data;
  const fmt = (ms: number | null) => ms
    ? new Date(ms).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })
    : "—";
  return (
    <div className="mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
      <h4 className="text-sm font-semibold">主动找你执行链</h4>
      <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
        定时每 5 分钟检查：安静时段（主动时段外）不打扰，按程度冷却、
        每天有上限，同一条去重不重复发。到点她会在陪伴旁聊主动找你，
        送达后这里记联系记录。
      </p>
      {q.isPending && <p className="mt-2 text-sm text-[var(--dim)]">查状态中…</p>}
      {q.error && (
        <p role="alert" className="mt-2 text-sm" style={{ color: "var(--bad)" }}>
          查状态失败：{errMsg(q.error, "未知错误")}
        </p>
      )}
      {d && (
        <>
          <p role="status" className="mt-2 text-sm leading-relaxed">
            {d.stopped ? "已一键停。" : d.pending ? "已触发，正在等她来找你。" : d.reason}
            <span className="text-[var(--dim)]">
              {" "}开关{d.enabled ? "开" : "关"} · 程度 {d.level} · 时段 {d.startHour}:00–{d.endHour}:00
              {d.quiet ? " · 现在安静时段" : " · 现在在主动时段"}
              {" "}· 冷却约 {Math.round(d.cooldownMinutes / 60 * 10) / 10} 小时
              {" "}· 今天已找你 {d.todayCount}/{d.dailyCap} 次
            </span>
          </p>
          <p className="mt-1 text-sm text-[var(--dim)]">
            上次送达 {fmt(d.lastDeliveredAt)} · 下次不早于 {fmt(d.nextAt)}
            {d.snoozeUntil && d.snoozeUntil > Date.now()
              ? ` · 顺延到 ${fmt(d.snoozeUntil)}` : ""}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" disabled={act.isPending || d.stopped} className={btnPrimary}
              onClick={() => act.mutate(() => api.proactive_now({}))}>
              现在主动找我
            </button>
            <button type="button" disabled={act.isPending} className={btnGhost}
              onClick={() => act.mutate(() => api.proactive_snooze({ minutes: 120 }))}>
              顺延 2 小时
            </button>
            {d.stopped ? (
              <button type="button" disabled={act.isPending} className={btnGhost}
                onClick={() => act.mutate(() => api.proactive_stop({ stopped: false }))}>
                恢复主动找你
              </button>
            ) : (
              <ConfirmButton label="一键停" confirmLabel="确认一键停主动找你"
                disabled={act.isPending}
                onConfirm={() => act.mutate(() => api.proactive_stop({ stopped: true }))} />
            )}
            <button type="button" disabled={q.isFetching} className={btnGhost}
              onClick={() => void q.refetch()}>
              查状态
            </button>
          </div>
          {feedback && (
            <p role="status" className="mt-2 text-sm"
              style={{ color: feedback.startsWith("已") ? "var(--ok)" : "var(--bad)" }}>
              {feedback}
            </p>
          )}
          {d.history.length > 0 && (
            <ul className="mt-3 space-y-1.5 text-sm text-[var(--dim)]" aria-label="主动联系记录">
              {d.history.slice(0, 6).map((h) => (
                <li key={h.id} className="break-words">
                  {fmt(h.at)} · {h.status === "delivered" ? "已送达"
                    : h.status === "pending" ? "待送达"
                    : h.status === "snoozed" ? "已顺延"
                    : h.status === "stopped" ? "已停"
                    : h.status === "resumed" ? "已恢复"
                    : h.status === "expired" ? "已失效"
                    : h.status === "failed" ? "失败" : "已联系"}
                  {h.text ? `：${h.text}` : h.note ? `（${h.note}）` : ""}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

// ---- 角色资料编辑 ----
function ProfileEditor({ doc }: { doc: Doc }) {
  const save = useSaveDoc();
  const initial = {
    name: doc.name, role: doc.role, city: doc.city, age: String(doc.age),
    height: doc.height, callUser: doc.callUser, personality: doc.personality,
    appearance: doc.appearance, relationship: doc.relationship,
    speakingStyle: doc.speakingStyle, likes: doc.likes,
    dislikes: doc.dislikes, defaultOutfit: doc.defaultOutfit,
  };
  const [form, setForm] = useState(initial);
  const [feedback, setFeedback] = useState("");
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);
  const set = (k: keyof typeof form) => (v: string) => { setForm({ ...form, [k]: v }); setFeedback(""); };
  return (
    <div>
      <p className="text-sm text-[var(--dim)]">这些都是你能改的：逐项填好点保存，首屏姓名/身份/城市立刻同步。</p>
      <div className="mt-3 grid gap-3.5 sm:grid-cols-2">
        <TextField label="姓名" value={form.name} onChange={set("name")} />
        <TextField label="身份 / 角色" value={form.role} onChange={set("role")} />
        <TextField label="城市" value={form.city} onChange={set("city")} />
        <TextField label="称呼主人" value={form.callUser} onChange={set("callUser")} />
        <TextField label="年龄" value={form.age} onChange={set("age")} type="number" />
        <TextField label="身高" value={form.height} onChange={set("height")} />
        <TextField label="性格" value={form.personality} onChange={set("personality")} />
        <TextField label="关系" value={form.relationship} onChange={set("relationship")} />
        <TextField label="喜欢" value={form.likes} onChange={set("likes")} />
        <TextField label="不喜欢 / 忌口" value={form.dislikes} onChange={set("dislikes")} />
        <TextField label="常服" value={form.defaultOutfit} onChange={set("defaultOutfit")} />
        <TextField label="说话风格" value={form.speakingStyle} onChange={set("speakingStyle")} />
      </div>
      <div className="mt-3.5">
        <TextField label="外貌" value={form.appearance} onChange={set("appearance")} textarea rows={3} />
      </div>
      <SaveBar dirty={dirty} saving={save.isPending} feedback={feedback}
        saveLabel="保存角色资料"
        onSave={async () => {
          const age = Number(form.age);
          if (!Number.isInteger(age) || age < 1 || age > 150) {
            setFeedback("年龄要填 1–150 的整数");
            return;
          }
          try {
            const { age: _age, ...rest } = form;
            await save.mutateAsync({ ...rest, age });
            setFeedback("已保存，刷新后仍在");
          } catch (e) { setFeedback(errMsg(e, "保存失败")); }
        }} />
    </div>
  );
}

// ---- 开关与主动找你编辑 ----
function SwitchesEditor({ doc }: { doc: Doc }) {
  const save = useSaveDoc();
  const initial = {
    proactiveEnabled: doc.proactiveEnabled,
    proactiveLevel: doc.proactiveLevel,
    proactiveStartHour: doc.proactiveStartHour,
    proactiveEndHour: doc.proactiveEndHour,
    proactiveVoice: doc.proactiveVoice,
    proactiveSelfie: doc.proactiveSelfie,
    proactiveDailyShare: doc.proactiveDailyShare,
    proactiveAffection: doc.proactiveAffection,
    proactiveNote: doc.proactiveNote,
    firstPersonView: doc.firstPersonView,
    nsfwMode: doc.nsfwMode,
    autoSync: doc.autoSync,
  };
  const [form, setForm] = useState(initial);
  const [feedback, setFeedback] = useState("");
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);
  const timeBad = form.proactiveStartHour >= form.proactiveEndHour;
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => {
    setForm({ ...form, [k]: v }); setFeedback("");
  };
  const hourOptions = Array.from({ length: 24 }, (_, h) => h);
  return (
    <div>
      <p className="text-sm text-[var(--dim)]">
        这些开关都是你能改的：拨动开关、拖程度、选时段，点保存后生效，刷新/重开仍在。
      </p>
      <div className="mt-1 divide-y divide-[var(--border)]">
        <SwitchRow label="主动找你" desc="她会不会主动来找你说话"
          checked={form.proactiveEnabled} onChange={(v) => set("proactiveEnabled", v)} />
        <div className="py-3">
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm font-medium">主动程度</p>
            <span className="text-sm tabular-nums text-[var(--dim)]">{form.proactiveLevel} / 100</span>
          </div>
          <p className="mt-0.5 text-xs text-[var(--dim)]">越高找你越勤、越黏人</p>
          <input type="range" aria-label="主动程度" min={0} max={100}
            value={form.proactiveLevel}
            onChange={(e) => set("proactiveLevel", Number(e.target.value))}
            className="mt-2 w-full accent-[var(--accent)]" />
        </div>
        <div className="py-3">
          <p className="text-sm font-medium">主动时段</p>
          <p className="mt-0.5 text-xs text-[var(--dim)]">只在这个时间段里主动找你，时段外不打扰</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <label className="text-sm text-[var(--dim)]" htmlFor="proactive-start">开始</label>
            <select id="proactive-start" aria-label="主动时段开始时间"
              value={form.proactiveStartHour}
              onChange={(e) => set("proactiveStartHour", Number(e.target.value))}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-sm">
              {hourOptions.map((h) => <option key={h} value={h}>{h}:00</option>)}
            </select>
            <span aria-hidden className="text-[var(--dim)]">–</span>
            <label className="text-sm text-[var(--dim)]" htmlFor="proactive-end">结束</label>
            <select id="proactive-end" aria-label="主动时段结束时间"
              value={form.proactiveEndHour}
              onChange={(e) => set("proactiveEndHour", Number(e.target.value))}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-sm">
              {hourOptions.map((h) => <option key={h} value={h}>{h}:00</option>)}
            </select>
            <span className="text-sm text-[var(--dim)]">
              当前 {form.proactiveStartHour}:00–{form.proactiveEndHour}:00
            </span>
          </div>
          {timeBad && (
            <p role="alert" className="mt-1.5 text-xs" style={{ color: "var(--bad)" }}>
              开始时间要早于结束时间（暂不支持跨夜时段）
            </p>
          )}
        </div>
        <SwitchRow label="主动语音" desc="主动找你时可以发语音"
          checked={form.proactiveVoice} onChange={(v) => set("proactiveVoice", v)} />
        <SwitchRow label="主动自拍" desc="主动找你时可以发自拍照片"
          checked={form.proactiveSelfie} onChange={(v) => set("proactiveSelfie", v)} />
        <SwitchRow label="主动日常分享" desc="主动分享她当天的日常小事"
          checked={form.proactiveDailyShare} onChange={(v) => set("proactiveDailyShare", v)} />
        <SwitchRow label="主动亲昵" desc="主动表达想念和亲昵"
          checked={form.proactiveAffection} onChange={(v) => set("proactiveAffection", v)} />
        <SwitchRow label="NSFW" desc="成人向内容开关，关着时保持含蓄"
          checked={form.nsfwMode} onChange={(v) => set("nsfwMode", v)} />
        <SwitchRow label="一人称视角" desc="她用“我”的视角说话，而不是旁白叙述"
          checked={form.firstPersonView} onChange={(v) => set("firstPersonView", v)} />
        <SwitchRow label="自动联动" desc="穿着/场景/状态变化时自动同步到各面板"
          checked={form.autoSync} onChange={(v) => set("autoSync", v)} />
      </div>
      <div className="mt-2">
        <TextField label="主动找你备注" value={form.proactiveNote}
          onChange={(v) => set("proactiveNote", v)} textarea rows={2}
          placeholder="比如：忙的时候先发文字，别连环找；深夜不打扰" />
      </div>
      <SaveBar dirty={dirty && !timeBad} saving={save.isPending} feedback={feedback}
        saveLabel="保存开关"
        onSave={async () => {
          try {
            await save.mutateAsync(form);
            setFeedback("已保存，刷新后仍在");
          } catch (e) { setFeedback(errMsg(e, "保存失败")); }
        }} />
    </div>
  );
}

// ---- 附加规则逐条开关/编辑/增删 ----
function RuleRow({ rule, busy, onToggle, onSave, onDelete }: {
  rule: Rule; busy: boolean;
  onToggle: (enabled: boolean) => void;
  onSave: (label: string, detail: string) => void;
  onDelete: () => void;
}) {
  const [label, setLabel] = useState(rule.label);
  const [detail, setDetail] = useState(rule.detail);
  const dirty = label !== rule.label || detail !== rule.detail;
  return (
    <li className="py-3">
      <SwitchRow label={rule.label} checked={rule.enabled} disabled={busy}
        desc={rule.enabled ? "启用中" : "已停用"}
        onChange={onToggle} />
      <div className="grid gap-2.5">
        <TextField label="规则名称" value={label} onChange={setLabel} />
        <TextField label="规则内容" value={detail} onChange={setDetail} textarea rows={2} />
      </div>
      {/备份/.test(rule.label + rule.detail) && (
        <p className="mt-1.5 text-xs" style={{ color: "var(--bad)" }}>
          实况标注：自动备份执行已接通（本地真备份，Drive 未接通先本地），开关默认关、以备份页开关为准。
        </p>
      )}
      <div className="mt-2.5 flex flex-wrap gap-2">
        <button type="button" disabled={!dirty || busy}
          onClick={() => onSave(label, detail)} className={`${btnPrimary} disabled:opacity-40`}>
          保存此条
        </button>
        <ConfirmButton label="删除规则" confirmLabel="确认删除这条规则"
          disabled={busy} onConfirm={onDelete} />
      </div>
    </li>
  );
}

function RulesEditor() {
  const save = useSaveDoc();
  const [feedback, setFeedback] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [newDetail, setNewDetail] = useState("");
  const q = useQuery({
    queryKey: ["character-section", "rules", 50],
    queryFn: () => api.character_section({ section: "rules", offset: 0, limit: 50 }),
  });
  if (q.isPending) return <Skeleton label="加载规则" />;
  if (q.error) {
    return <p role="alert" className="text-sm" style={{ color: "var(--bad)" }}>
      加载失败：{errMsg(q.error, "未知错误")}</p>;
  }
  const rules = q.data.rules;
  const saveRules = async (next: Rule[], okText: string) => {
    try {
      await save.mutateAsync({ rules: next });
      setFeedback(okText);
    } catch (e) { setFeedback(errMsg(e, "保存失败")); }
  };
  return (
    <div>
      <p className="text-sm text-[var(--dim)]">
        每条规则都能开关、改文字、删除，也能新增；改完立刻保存。
        {q.data.total > 50 ? `（共 ${q.data.total} 条，这里显示前 50 条）` : ""}
      </p>
      {feedback && (
        <p role="status" className="mt-2 text-sm"
          style={{ color: feedback.startsWith("已") ? "var(--ok)" : "var(--bad)" }}>
          {feedback}
        </p>
      )}
      <ul className="divide-y divide-[var(--border)]">
        {rules.map((r) => (
          <RuleRow key={`${r.id}-${r.label}-${r.detail}`} rule={r} busy={save.isPending}
            onToggle={(enabled) => void saveRules(
              rules.map((x) => x.id === r.id ? { ...x, enabled } : x),
              `已${enabled ? "启用" : "停用"}「${r.label}」`)}
            onSave={(label, detail) => void saveRules(
              rules.map((x) => x.id === r.id ? { ...x, label, detail } : x),
              `已保存规则「${label}」`)}
            onDelete={() => void saveRules(
              rules.filter((x) => x.id !== r.id), `已删除规则「${r.label}」`)} />
        ))}
      </ul>
      <div className="mt-4 rounded-[var(--radius)] border border-dashed border-[var(--border)] p-4">
        <h4 className="text-sm font-semibold">新增一条规则</h4>
        <div className="mt-3 grid gap-2.5">
          <TextField label="新规则名称" value={newLabel} onChange={setNewLabel} />
          <TextField label="新规则内容" value={newDetail} onChange={setNewDetail} textarea rows={2} />
        </div>
        <button type="button" disabled={save.isPending} className={`${btnPrimary} mt-3`}
          onClick={() => {
            if (!newLabel.trim()) { setFeedback("先填新规则名称"); return; }
            void saveRules(
              [...rules, {
                id: `rule-${Date.now()}`, label: newLabel.trim(),
                detail: newDetail.trim(), enabled: true,
              }],
              `已新增规则「${newLabel.trim()}」`,
            ).then(() => { setNewLabel(""); setNewDetail(""); });
          }}>
          新增规则
        </button>
      </div>
    </div>
  );
}

// ---- 关联记忆增删改 ----
function MemoriesEditor() {
  const invalidate = useInvalidateProfile();
  const [limit, setLimit] = useState(10);
  const [feedback, setFeedback] = useState("");
  const [newCategory, setNewCategory] = useState("");
  const [newText, setNewText] = useState("");
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editCategory, setEditCategory] = useState("");
  const [editText, setEditText] = useState("");
  const q = useQuery({
    queryKey: ["character-section", "memories", limit],
    queryFn: () => api.character_section({ section: "memories", offset: 0, limit }),
  });
  const saveMemory = useMutation({
    mutationFn: (args: Parameters<typeof api.memory_save>[0]) => api.memory_save(args),
    onSuccess: () => setFeedback("已保存记忆"),
    onError: (e) => setFeedback(errMsg(e, "保存失败")),
    onSettled: invalidate,
  });
  const deleteMemory = useMutation({
    mutationFn: (id: number) => api.memory_delete({ id }),
    onSuccess: () => setFeedback("已删除这条记忆"),
    onError: (e) => setFeedback(errMsg(e, "删除失败")),
    onSettled: invalidate,
  });
  if (q.isPending) return <Skeleton label="加载记忆" />;
  if (q.error) {
    return <p role="alert" className="text-sm" style={{ color: "var(--bad)" }}>
      加载失败：{errMsg(q.error, "未知错误")}</p>;
  }
  const busy = saveMemory.isPending || deleteMemory.isPending;
  return (
    <div>
      <p className="text-sm text-[var(--dim)]">她记住的事，你可以新增、改、删。</p>
      {feedback && (
        <p role="status" className="mt-2 text-sm"
          style={{ color: feedback.startsWith("已") ? "var(--ok)" : "var(--bad)" }}>
          {feedback}
        </p>
      )}
      <div className="mt-3 rounded-[var(--radius)] border border-dashed border-[var(--border)] p-4">
        <h4 className="text-sm font-semibold">新增一条记忆</h4>
        <div className="mt-3 grid gap-2.5 sm:grid-cols-[140px_1fr]">
          <TextField label="分类" value={newCategory} onChange={setNewCategory} placeholder="如：喜好" />
          <TextField label="记忆内容" value={newText} onChange={setNewText} />
        </div>
        <button type="button" disabled={busy} className={`${btnPrimary} mt-3`}
          onClick={() => {
            if (!newCategory.trim() || !newText.trim()) {
              setFeedback("分类和记忆内容都要填");
              return;
            }
            saveMemory.mutate(
              { category: newCategory.trim(), text: newText.trim() },
              { onSuccess: () => { setNewCategory(""); setNewText(""); } },
            );
          }}>
          新增记忆
        </button>
      </div>
      <ul className="divide-y divide-[var(--border)]">
        {q.data.memories.map((m) => (
          <li key={m.id} className="py-3">
            {editingId === m.id ? (
              <div className="grid gap-2.5">
                <TextField label="分类" value={editCategory} onChange={setEditCategory} />
                <TextField label="记忆内容" value={editText} onChange={setEditText} textarea rows={2} />
                <div className="flex flex-wrap gap-2">
                  <button type="button" disabled={busy} className={btnPrimary}
                    onClick={() => saveMemory.mutate(
                      { id: m.id, category: editCategory.trim(), text: editText.trim() },
                      { onSuccess: () => setEditingId(null) },
                    )}>
                    保存记忆
                  </button>
                  <button type="button" className={btnGhost} onClick={() => setEditingId(null)}>
                    取消
                  </button>
                </div>
              </div>
            ) : (
              <>
                <p className="text-sm leading-relaxed">
                  <span className="mr-2 rounded-full border border-[var(--border)] px-2 py-0.5 text-xs text-[var(--dim)]">
                    {m.category}
                  </span>
                  {m.text}
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button type="button" className={btnGhost}
                    onClick={() => {
                      setEditingId(m.id); setEditCategory(m.category); setEditText(m.text);
                    }}>
                    编辑
                  </button>
                  <ConfirmButton label="删除" confirmLabel="确认删除这条记忆"
                    disabled={busy} onConfirm={() => deleteMemory.mutate(m.id)} />
                </div>
              </>
            )}
          </li>
        ))}
      </ul>
      {q.data.total > limit && (
        <button type="button" onClick={() => setLimit((v) => v + 10)}
          className="mt-3 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm">
          显示更多（已显示 {Math.min(limit, q.data.total)} / {q.data.total}）
        </button>
      )}
    </div>
  );
}

// ---- 状态足迹查看/删除/清理 ----
function HistoryEditor() {
  const invalidate = useInvalidateProfile();
  const [feedback, setFeedback] = useState("");
  const deleteOne = useMutation({
    mutationFn: (id: number) => api.history_delete({ id }),
    onSuccess: () => setFeedback("已删除这条足迹"),
    onError: (e) => setFeedback(errMsg(e, "删除失败")),
    onSettled: invalidate,
  });
  const clearAll = useMutation({
    mutationFn: () => api.history_clear({}),
    onSuccess: (r) => setFeedback(`已清空 ${r.deleted} 条足迹`),
    onError: (e) => setFeedback(errMsg(e, "清空失败")),
    onSettled: invalidate,
  });
  const busy = deleteOne.isPending || clearAll.isPending;
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-[var(--dim)]">她状态变化的记录，可逐条删，也可清空。</p>
        <ConfirmButton label="清空足迹" confirmLabel="确认清空全部足迹"
          disabled={busy} onConfirm={() => clearAll.mutate()} />
      </div>
      {feedback && (
        <p role="status" className="mt-2 text-sm"
          style={{ color: feedback.startsWith("已") ? "var(--ok)" : "var(--bad)" }}>
          {feedback}
        </p>
      )}
      <SectionLoader section="history">
        {(d) => (
          <ol className="divide-y divide-[var(--border)]">
            {d.history.map((h) => (
              <li key={h.id} className="py-2.5">
                <p className="text-sm">
                  <span className="font-medium">{h.location}</span>
                  <span className="text-[var(--dim)]">
                    {" "}· {h.mood} · {h.outfit} · {fmtTime(h.sourceCreatedAt)}
                  </span>
                </p>
                <p className="mt-0.5 break-words text-sm leading-relaxed text-[var(--dim)]">
                  {h.activity}
                </p>
                {h.note && (
                  <p className="mt-0.5 text-xs text-[var(--dim)]">
                    {h.note} · {fmtDate(h.sourceCreatedAt)}
                  </p>
                )}
                <div className="mt-1.5">
                  <ConfirmButton label="删除这条" confirmLabel="确认删除这条足迹"
                    disabled={busy} onConfirm={() => deleteOne.mutate(h.id)} />
                </div>
              </li>
            ))}
          </ol>
        )}
      </SectionLoader>
    </div>
  );
}

// ---- 参考图查看/设当前/替换/删除/新增 ----
function RefsEditor() {
  const invalidate = useInvalidateProfile();
  const [refIndex, setRefIndex] = useState<number | null>(null);
  const [feedback, setFeedback] = useState("");
  const [showAdd, setShowAdd] = useState(false);
  const [caption, setCaption] = useState("");
  const [scope, setScope] = useState<"current" | "default">("default");
  const [picked, setPicked] = useState<PickedImage | null>(null);
  const [syncState, setSyncState] = useState(false);
  const act = useMutation({
    mutationFn: async (fn: () => Promise<unknown>) => fn(),
    onError: (e) => setFeedback(errMsg(e, "操作失败")),
    onSettled: invalidate,
  });
  const run = (fn: () => Promise<unknown>, okText: string) =>
    act.mutate(fn, { onSuccess: () => setFeedback(okText) });
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-[var(--dim)]">点图全屏看；可设为当前参考、替换、删除、新增。</p>
        <button type="button" className={btnGhost} aria-expanded={showAdd}
          onClick={() => setShowAdd((v) => !v)}>
          {showAdd ? "收起新增" : "＋ 新增参考图"}
        </button>
      </div>
      {feedback && (
        <p role="status" className="mt-2 text-sm"
          style={{ color: feedback.startsWith("已") ? "var(--ok)" : "var(--bad)" }}>
          {feedback}
        </p>
      )}
      {showAdd && (
        <div className="mt-3 space-y-3.5 rounded-[var(--radius)] border border-dashed border-[var(--border)] p-4">
          <TextField label="参考图说明" value={caption} onChange={setCaption} />
          <div>
            <label className={labelCls} htmlFor="ref-scope">用途</label>
            <select id="ref-scope" value={scope}
              onChange={(e) => setScope(e.target.value as "current" | "default")}
              className={`${inputCls} mt-1`}>
              <option value="default">常服参考</option>
              <option value="current">当前服装参考</option>
            </select>
          </div>
          <ImagePick label="参考图图片" picked={picked} onPick={setPicked} />
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={syncState}
              onChange={(e) => setSyncState(e.target.checked)}
              className="h-4 w-4 accent-[var(--accent)]" />
            同步她此刻状态并设为当前参考图
          </label>
          <button type="button" disabled={act.isPending} className={btnPrimary}
            onClick={() => {
              if (!caption.trim()) { setFeedback("先填参考图说明"); return; }
              if (!picked) { setFeedback("先选一张图片"); return; }
              run(
                () => syncState
                  ? api.character_sync_state_ref({
                      caption: caption.trim(),
                      image: { dataBase64: picked.dataBase64, mimeType: picked.mimeType },
                    })
                  : api.ref_add({
                      caption: caption.trim(), scope,
                      image: { dataBase64: picked.dataBase64, mimeType: picked.mimeType },
                    }),
                syncState ? "已同步状态并新增当前参考图" : "已新增参考图",
              );
              setCaption(""); setPicked(null); setShowAdd(false);
            }}>
            保存参考图
          </button>
        </div>
      )}
      <SectionLoader section="refs">
        {(d) => (
          <>
            <div className="mt-3 grid grid-cols-2 gap-3">
              {d.refs.map((r, i) => {
                const src = r.imageUrl ?? (r.assetKey ? REF_ASSETS[r.assetKey] : undefined);
                return (
                  <figure key={r.id}
                    className="min-w-0 overflow-hidden rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)]">
                    {src ? (
                      <button type="button" aria-label={`全屏查看参考图${r.caption}`}
                        onClick={() => setRefIndex(i)} className="block w-full">
                        <FitImage src={src} alt={r.caption} className="aspect-[3/4] w-full" />
                      </button>
                    ) : (
                      <div className="flex aspect-[3/4] w-full items-center justify-center px-3 text-center text-xs text-[var(--dim)]">
                        暂无参考图
                      </div>
                    )}
                    <figcaption className="px-3 py-2 text-xs text-[var(--dim)]">
                      {r.scope === "current" ? "当前服装" : "常服"} · {r.caption}
                    </figcaption>
                    <div className="flex flex-wrap gap-1.5 px-3 pb-3">
                      {r.scope !== "current" && (
                        <button type="button" disabled={act.isPending}
                          className="rounded-full border border-[var(--border)] px-2.5 py-1 text-xs"
                          onClick={() => run(() => api.ref_set_current({ id: r.id }),
                            `已把「${r.caption}」设为当前参考`)}>
                          设为当前
                        </button>
                      )}
                      <label className="cursor-pointer rounded-full border border-[var(--border)] px-2.5 py-1 text-xs">
                        替换图片
                        <input type="file" accept="image/jpeg,image/png,image/webp,image/gif"
                          aria-label={`替换参考图${r.caption}`} className="sr-only"
                          onChange={async (e) => {
                            const file = e.target.files?.[0];
                            e.target.value = "";
                            if (!file) return;
                            const img = await fileToBase64(file);
                            run(() => api.ref_replace_image({
                              id: r.id,
                              image: { dataBase64: img.dataBase64, mimeType: img.mimeType },
                            }), `已替换参考图「${r.caption}」`);
                          }} />
                      </label>
                      <ConfirmButton label="删除" confirmLabel="确认删除"
                        disabled={act.isPending}
                        onConfirm={() => run(() => api.ref_delete({ id: r.id }),
                          `已删除参考图「${r.caption}」`)} />
                    </div>
                  </figure>
                );
              })}
            </div>
            {refIndex != null && (
              <Lightbox
                items={d.refs.map((r) => ({
                  src: r.imageUrl ?? (r.assetKey ? REF_ASSETS[r.assetKey] ?? "" : ""),
                  title: r.caption,
                  note: r.scope === "current" ? "当前服装参考图" : "常服参考图",
                })).filter((x) => x.src)}
                index={Math.min(refIndex, d.refs.length - 1)}
                onIndex={setRefIndex}
                onClose={() => setRefIndex(null)} />
            )}
          </>
        )}
      </SectionLoader>
    </div>
  );
}

export default function ProfileTab({
  data, loading, onGoTab,
}: {
  data: HomeSummary | undefined;
  loading: boolean;
  onGoTab: (tab: TabKey) => void;
}) {
  const [coverOpen, setCoverOpen] = useState(false);
  const [editingStatus, setEditingStatus] = useState(false);
  const doc = data?.doc ?? null;
  const cover = data?.cover ?? null;
  const counts = data?.counts;

  return (
    <section aria-label="角色面板" className="min-w-0">
      <div className="relative">
        {cover?.imageUrl ? (
          <button type="button" aria-label={`全屏查看封面${cover.title}`}
            onClick={() => setCoverOpen(true)} className="block w-full">
            <FitImage src={cover.imageUrl} alt={cover.title}
              className="h-[46vh] max-h-[460px] min-h-[280px] w-full" />
          </button>
        ) : (
          <div className="flex h-[30vh] min-h-[200px] w-full items-center justify-center bg-[var(--surface)] px-6 text-center text-sm text-[var(--dim)]">
            {loading ? "加载中…" : "相册封面尚未导入，去「备份」页导入"}
          </div>
        )}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/60 to-transparent px-5 pb-4 pt-16 text-white">
          <h1 className="font-serif-d text-2xl font-semibold">{doc?.name ?? "角色面板"}</h1>
          <p className="mt-1 text-sm text-white/85">
            {doc
              ? `${doc.age} 岁 · ${doc.height} · ${doc.city} · ${doc.role}`
              : loading ? "加载角色档案…" : "角色档案尚未导入，去「备份」页导入"}
          </p>
        </div>
      </div>
      {coverOpen && cover?.imageUrl && (
        <Lightbox
          items={[{ src: cover.imageUrl, title: cover.title, note: cover.note }]}
          index={0} onIndex={() => {}} onClose={() => setCoverOpen(false)} />
      )}

      <div className="grid grid-cols-2 gap-3 px-5 pt-4 sm:grid-cols-3">
        <button type="button" onClick={() => onGoTab("wardrobe")}
          className="min-w-0 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3.5 py-3 text-left">
          <span className="block break-words text-sm font-semibold leading-snug">
            {data?.currentOutfit?.name ?? doc?.outfit ?? "—"}
          </span>
          <span className="mt-0.5 block text-xs text-[var(--dim)]">当前穿着 · 去衣橱</span>
        </button>
        <button type="button" onClick={() => onGoTab("voice")}
          className="min-w-0 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3.5 py-3 text-left">
          <span className="block break-words text-sm font-semibold leading-snug">
            {data?.currentVoice
              ? `${data.currentVoice.title} · ${SERVICE_LABEL[data.currentVoice.service] ?? data.currentVoice.service}`
              : "—"}
          </span>
          <span className="mt-0.5 block text-xs text-[var(--dim)]">当前声线 · 去声音</span>
        </button>
        <button type="button" onClick={() => onGoTab("album")}
          className="col-span-2 min-w-0 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3.5 py-3 text-left sm:col-span-1">
          <span className="block text-sm font-semibold leading-snug">
            {counts ? `${counts.photos} 张 · 最爱 ${counts.favorites}` : "—"}
          </span>
          <span className="mt-0.5 block text-xs text-[var(--dim)]">她的相册 · 去看看</span>
        </button>
      </div>

      {loading && !doc && <div className="px-5"><Skeleton label="加载角色档案" /></div>}

      {doc && (
        <>
          <div className="px-5 pb-2 pt-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className={h3}>她此刻</h2>
              <button type="button" className={btnGhost} aria-expanded={editingStatus}
                onClick={() => setEditingStatus((v) => !v)}>
                {editingStatus ? "收起编辑" : "编辑她此刻"}
              </button>
            </div>
            <p className="mt-2 text-[15px] leading-relaxed">
              {doc.location} · {doc.mood}（{doc.expression}）
            </p>
            <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">{doc.activity}</p>
            {doc.statusNote && (
              <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">{doc.statusNote}</p>
            )}
            <div className="mt-4 space-y-2">
              {doc.traits.map((t) => (
                <div key={t.label} className="flex items-center gap-3 text-sm">
                  <span className="w-10 shrink-0">{t.label}</span>
                  <span className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-[var(--border)]">
                    <span className="block h-full rounded-full bg-[var(--accent)]"
                      style={{ width: `${Math.min(100, Math.max(0, t.value))}%` }} />
                  </span>
                  <span className="w-8 shrink-0 text-right tabular-nums text-[var(--dim)]">{t.value}</span>
                </div>
              ))}
            </div>
            {editingStatus && <StatusEditor key={doc.updatedAt} doc={doc} />}
          </div>

          <div className="mt-4">
            <Fold title="角色资料" hint={doc.personality} keepMounted>
              <ProfileEditor key={doc.updatedAt} doc={doc} />
            </Fold>

            <Fold title="开关与主动找你" keepMounted
              hint={`主动找你${doc.proactiveEnabled ? "开" : "关"} · 程度 ${doc.proactiveLevel}`}>
              <SwitchesEditor key={doc.updatedAt} doc={doc} />
              <ProactivePanel />
            </Fold>

            <Fold title="附加规则"
              hint={counts ? `${counts.rulesEnabled}/${counts.rules} 启用` : undefined}>
              <RulesEditor />
            </Fold>

            <Fold title="参考图" hint={counts ? `${counts.refImages} 张` : undefined}>
              <RefsEditor />
            </Fold>

            <Fold title="关联记忆" hint={counts ? `${counts.memories} 条` : undefined}>
              <MemoriesEditor />
            </Fold>

            <Fold title="状态足迹" hint={counts ? `${counts.history} 条` : undefined}>
              <HistoryEditor />
            </Fold>
          </div>
        </>
      )}
    </section>
  );
}
