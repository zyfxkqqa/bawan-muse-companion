import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { fmtTime } from "../types";
import { btnGhost, btnPrimary, h2, h3 } from "../ui";
import { EmptyState, PlayButton, Skeleton } from "../shared-ui";
import { ConfirmButton, SaveBar, SwitchRow, TextField, errMsg, inputCls, labelCls } from "../edit-ui";

const SERVICE_LABEL: Record<string, string> = {
  fish: "Fish Audio",
  speechify: "Speechify",
  inworld: "Inworld",
  gemini: "Gemini",
  edge: "edge-tts",
};
const SERVICE_ORDER = ["fish", "speechify", "inworld", "gemini", "edge"];
const PARAM_LABEL: Record<string, string> = {
  model: "模型", speed: "语速", volume: "音量", temperature: "温度",
  format: "格式", top_p: "top_p", repetition_penalty: "重复惩罚",
  mp3_bitrate: "MP3 码率", chunk_length: "分块长度",
  min_chunk_length: "最小分块", max_new_tokens: "最大 token",
  sendMode: "发送模式", emotion: "情绪",
};
type Params = Record<string, string | number | boolean>;

function ParamsEditor({ params }: { params: Params }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState<Params>({ ...params });
  const [feedback, setFeedback] = useState("");
  const dirty = JSON.stringify(form) !== JSON.stringify(params);
  const save = useMutation({
    mutationFn: () => api.voice_params_save({ params: form }),
    onSuccess: () => setFeedback("已保存声音参数"),
    onError: (e) => setFeedback(errMsg(e, "保存失败")),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ["voice-state"] }),
  });
  const keys = Object.keys(params).filter((k) => PARAM_LABEL[k]);
  return (
    <div className="mt-4 border-t border-[var(--border)] pt-3">
      <p className="text-sm text-[var(--dim)]">
        参数逐项可改，保存后下次生成按新参数走（试听台和对话语音都用这套参数）。
      </p>
      <div className="mt-3 grid gap-3.5 sm:grid-cols-2">
        {keys.map((k) => {
          const v = form[k];
          if (typeof v === "boolean") {
            return (
              <SwitchRow key={k} label={PARAM_LABEL[k] ?? k} checked={v}
                onChange={(next) => { setForm({ ...form, [k]: next }); setFeedback(""); }} />
            );
          }
          return (
            <div key={k} className="min-w-0">
              <label className={labelCls} htmlFor={`param-${k}`}>{PARAM_LABEL[k] ?? k}</label>
              <input id={`param-${k}`}
                type={typeof params[k] === "number" ? "number" : "text"}
                step="any" value={String(v ?? "")}
                onChange={(e) => {
                  const raw = e.target.value;
                  setForm({
                    ...form,
                    [k]: typeof params[k] === "number"
                      ? (raw === "" ? 0 : Number(raw)) : raw,
                  });
                  setFeedback("");
                }}
                className={`${inputCls} mt-1`} />
            </div>
          );
        })}
      </div>
      <SaveBar dirty={dirty} saving={save.isPending} feedback={feedback}
        saveLabel="保存声音参数" onSave={() => save.mutate()} />
    </div>
  );
}

export default function VoiceTab({ onGoBackup }: { onGoBackup: () => void }) {
  const queryClient = useQueryClient();
  const [notice, setNotice] = useState("");
  const [showParams, setShowParams] = useState(false);
  const [serviceFilter, setServiceFilter] = useState("all");
  const [presetName, setPresetName] = useState("");
  const [presetText, setPresetText] = useState("");
  const [genText, setGenText] = useState("");
  const [genResult, setGenResult] = useState<{
    clipId: number; audioUrl: string | null; voiceTitle: string; service: string;
  } | null>(null);
  const [genJobId, setGenJobId] = useState<string | null>(null);
  const [editingPresetId, setEditingPresetId] = useState<number | null>(null);
  const [fishQuery, setFishQuery] = useState("");
  const [fishTag, setFishTag] = useState("");
  const [fishJobId, setFishJobId] = useState<string | null>(null);
  const [fishItems, setFishItems] = useState<{
    refId: string; title: string; author: string; description: string;
    tags: string[]; likeCount: number; taskCount: number; added: boolean;
  }[]>([]);
  const [manualTitle, setManualTitle] = useState("");
  const [manualRefId, setManualRefId] = useState("");
  const [editPresetName, setEditPresetName] = useState("");
  const [editPresetText, setEditPresetText] = useState("");
  const q = useQuery({ queryKey: ["voice-state"], queryFn: () => api.voice_get_state({}) });
  const invalidate = () => {
    for (const key of ["voice-state", "home-summary", "character-get", "backup-detail"]) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
  };
  const setCurrent = useMutation({
    mutationFn: (id: number) => api.voice_set_current({ id }),
    onSuccess: (r) => setNotice(`当前声线已换成「${r.title}」`),
    onError: (e) => setNotice(errMsg(e, "切换失败")),
    onSettled: invalidate,
  });
  const savePreset = useMutation({
    mutationFn: (args: Parameters<typeof api.voice_preset_save>[0]) => api.voice_preset_save(args),
    onSuccess: () => setNotice("已保存声音预设"),
    onError: (e) => setNotice(errMsg(e, "预设保存失败")),
    onSettled: invalidate,
  });
  const deletePreset = useMutation({
    mutationFn: (id: number) => api.voice_preset_delete({ id }),
    onSuccess: () => setNotice("已删除声音预设"),
    onError: (e) => setNotice(errMsg(e, "预设删除失败")),
    onSettled: invalidate,
  });
  const setVoiceReply = useMutation({
    mutationFn: (enabled: boolean) => api.voice_reply_setting_set({ enabled }),
    onSuccess: (r) => setNotice(r.voiceReplyEnabled
      ? "已开对话语音：支线里她回复会附语音播放条"
      : "已关对话语音：支线只出文字，不生成语音"),
    onError: (e) => setNotice(errMsg(e, "开关保存失败")),
    onSettled: () => {
      invalidate();
      void queryClient.invalidateQueries({ queryKey: ["story-list"] });
    },
  });
  const generate = useMutation({
    mutationFn: (text: string) => api.voice_generate({ text }),
    onSuccess: (r) => {
      setGenResult(null);
      setGenJobId(r.jobId);
      setNotice(`语音生成中（${r.voiceTitle} · ${SERVICE_LABEL[r.service] ?? r.service}），生成完这里会出现播放条`);
    },
    onError: (e) => setNotice(`语音没生成出来：${errMsg(e, "生成失败")}，可重试`),
  });
  useEffect(() => {
    if (!genJobId) return;
    const t = setInterval(() => {
      void api.voice_job_status({ jobId: genJobId })
        .then((r) => {
          if (r.status === "done") {
            setGenJobId(null);
            setGenResult({
              clipId: r.clipId ?? 0, audioUrl: r.audioUrl,
              voiceTitle: r.voiceTitle, service: r.service,
            });
            setNotice(`已生成语音（${r.voiceTitle} · ${SERVICE_LABEL[r.service] ?? r.service}），点播放就能听，已存生成记录`);
            invalidate();
          } else if (r.status === "failed") {
            setGenJobId(null);
            setNotice(`语音没生成出来：${r.error}，可重试`);
          }
        })
        .catch(() => {});
    }, 4000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [genJobId]);
  const deleteClip = useMutation({
    mutationFn: (id: number) => api.voice_clip_delete({ id }),
    onSuccess: () => setNotice("已删除生成记录"),
    onError: (e) => setNotice(errMsg(e, "删除失败")),
    onSettled: invalidate,
  });

  const fishSearch = useMutation({
    mutationFn: () => api.voice_search_fish({
      query: fishQuery.trim(), tag: fishTag.trim(),
    }),
    onSuccess: (r) => {
      setFishItems([]);
      setFishJobId(r.jobId);
      setNotice("正在 Fish Audio 在线搜声线，搜到后这里列出来可添加");
    },
    onError: (e) => setNotice(errMsg(e, "在线搜声线没启动起来，可重试")),
  });
  useEffect(() => {
    if (!fishJobId) return;
    const t = setInterval(() => {
      void api.voice_search_status({ jobId: fishJobId })
        .then((r) => {
          if (r.status === "done") {
            setFishJobId(null);
            setFishItems(r.items);
            setNotice(r.items.length
              ? `已在 Fish 搜到 ${r.items.length} 条声线，点「添加」收进列表`
              : "Fish 没搜到符合的声线，换个关键词再搜");
          } else if (r.status === "failed") {
            setFishJobId(null);
            setNotice(`Fish 在线搜声线失败：${r.error}，可重试`);
          }
        })
        .catch(() => {});
    }, 4000);
    return () => clearInterval(t);
  }, [fishJobId]);
  const addVoice = useMutation({
    mutationFn: (args: Parameters<typeof api.voice_add>[0]) => api.voice_add(args),
    onSuccess: (r) => {
      setNotice(`已添加声线「${r.title}」进列表`);
      setFishItems((items) => items.map((i) =>
        i.title === r.title ? { ...i, added: true } : i));
    },
    onError: (e) => setNotice(errMsg(e, "添加声线失败")),
    onSettled: invalidate,
  });
  const deleteVoice = useMutation({
    mutationFn: (id: number) => api.voice_delete({ id }),
    onSuccess: (r) => setNotice(r.promoted
      ? `已删除这条声线，当前声线自动换成「${r.promoted}」`
      : "已删除这条声线"),
    onError: (e) => setNotice(errMsg(e, "删除声线失败")),
    onSettled: invalidate,
  });
  const markSync = useMutation({
    mutationFn: () => api.voice_mark_sync({}),
    onSuccess: (r) => setNotice(
      `已标记同步：当前声线「${r.currentTitle}」，共 ${r.services} 家服务`),
    onError: (e) => setNotice(errMsg(e, "标记同步失败")),
    onSettled: invalidate,
  });

  const voices = q.data?.voices ?? [];
  const current = voices.find((v) => v.isCurrent);
  const params = q.data?.params ?? null;
  const clips = q.data?.clips ?? [];
  const presets = q.data?.presets ?? [];
  const services = SERVICE_ORDER.filter((s) => voices.some((v) => v.service === s));
  const shownServices = serviceFilter === "all" ? services : services.filter((s) => s === serviceFilter);

  return (
    <section aria-label="声音" className="min-w-0 px-5 pt-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className={h2}>声音</h2>
        <span className="text-xs text-[var(--dim)]">
          {voices.length} 条声线 · {services.length} 家服务 · 生成记录 {clips.length} 条
        </span>
      </div>
      {q.isPending && <Skeleton label="加载声音" />}
      {q.error && (
        <p role="alert" className="pt-4 text-sm" style={{ color: "var(--bad)" }}>
          加载失败：{errMsg(q.error, "未知错误")}
        </p>
      )}
      {!q.isPending && voices.length === 0 && (
        <EmptyState text="声线尚未导入，去「备份」页导入核心域。"
          actionLabel="去备份页导入" onAction={onGoBackup} />
      )}
      {notice && (
        <p role="status" className="pt-3 text-sm"
          style={{ color: notice.startsWith("已") || notice.startsWith("当前") ? "var(--ok)" : "var(--bad)" }}>
          {notice}
        </p>
      )}

      {current && (
        <article className="mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-5">
          <p className="text-xs font-medium tracking-wide" style={{ color: "var(--accent)" }}>
            当前声线
          </p>
          <h3 className="font-serif-d mt-1 text-xl font-semibold leading-snug">
            {current.title}
            <span className="ml-2 align-middle text-sm font-normal text-[var(--dim)]">
              {SERVICE_LABEL[current.service] ?? current.service}
              {current.author ? ` · ${current.author}` : ""}
            </span>
          </h3>
          <p className="mt-1.5 text-sm leading-relaxed text-[var(--dim)]">{current.description}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {current.sampleUrl && (
              <PlayButton label={`试听当前声线${current.title}`}
                track={{
                  id: `voice-${current.id}`, title: current.title,
                  subtitle: SERVICE_LABEL[current.service] ?? current.service,
                  src: current.sampleUrl,
                }} />
            )}
            <button type="button" disabled={markSync.isPending}
              onClick={() => markSync.mutate()}
              className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-sm disabled:opacity-40">
              {markSync.isPending ? "标记中…"
                : q.data?.syncedRefId && q.data.syncedRefId === current.refId
                  ? "已标记同步 ✓" : "标记同步"}
            </button>
            <button type="button" aria-expanded={showParams}
              onClick={() => setShowParams((v) => !v)}
              className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-sm">
              {showParams ? "收起声音参数" : "编辑声音参数"}
            </button>
          </div>
          {showParams && params && <ParamsEditor key={JSON.stringify(params)} params={params} />}
          {showParams && !params && (
            <p className="mt-3 text-sm text-[var(--dim)]">声音参数尚未导入，去「备份」页导入核心域。</p>
          )}
        </article>
      )}

      {voices.length > 0 && (
        <div className="mt-5 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-1">
          <SwitchRow label="对话语音"
            desc={q.data?.voiceReplyEnabled
              ? `开着：支线旁聊里她回复先出文字，再附${current ? `「${current.title}」（${SERVICE_LABEL[current.service] ?? current.service}）` : "当前声线"}的语音`
              : "关着：支线旁聊只出文字，不生成语音、不耗额度。默认关，你打开才生成"}
            checked={q.data?.voiceReplyEnabled ?? false}
            disabled={setVoiceReply.isPending}
            onChange={(v) => setVoiceReply.mutate(v)} />
        </div>
      )}

      {voices.length > 0 && current && (
        <div className="mt-5 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
          <h3 className="text-sm font-semibold">
            试听台 · 生成新语音
            <span className="ml-2 text-xs font-normal text-[var(--dim)]">
              用当前声线「{current.title}」（{SERVICE_LABEL[current.service] ?? current.service}）真生成，存进生成记录
            </span>
          </h3>
          <div className="mt-3">
            <TextField label="要她说的话" value={genText} onChange={setGenText}
              textarea rows={2} placeholder="比如：主人，我到家啦，听见我的声音了吗？" />
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button type="button" disabled={generate.isPending || Boolean(genJobId)} className={btnPrimary}
              onClick={() => {
                if (!genText.trim()) { setNotice("先填要她说的话"); return; }
                generate.mutate(genText.trim());
              }}>
              {generate.isPending || genJobId ? "生成中…（真生成，稍等）" : "生成语音"}
            </button>
            {genResult?.audioUrl && (
              <PlayButton label="播放刚生成的语音" playLabel="播放刚生成的语音"
                track={{
                  id: `clip-${genResult.clipId}`,
                  title: `${genResult.voiceTitle} · 刚生成的语音`,
                  subtitle: SERVICE_LABEL[genResult.service] ?? genResult.service,
                  src: genResult.audioUrl,
                }} />
            )}
          </div>
          <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
            换声线后按新声线所属的服务生成（五家都已接通）；生成失败会明说原因，可重试，不会假装生成了。
          </p>
        </div>
      )}

      {voices.length > 0 && (
        <div className="mt-5 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
          <h3 className="text-sm font-semibold">
            Fish Audio 在线搜声线
            <span className="ml-2 text-xs font-normal text-[var(--dim)]">
              真查 Fish 公开声线库，搜到的可一键添加进列表
            </span>
          </h3>
          <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
            <TextField label="声线关键词" value={fishQuery} onChange={setFishQuery}
              placeholder="如：沉稳 / 温柔 / 元气" />
            <TextField label="标签（可选）" value={fishTag} onChange={setFishTag}
              placeholder="如：female" />
          </div>
          <button type="button" disabled={fishSearch.isPending || Boolean(fishJobId)}
            className={`${btnPrimary} mt-3`}
            onClick={() => fishSearch.mutate()}>
            {fishSearch.isPending || fishJobId ? "在线搜索中…" : "在线搜声线"}
          </button>
          {fishItems.length > 0 && (
            <ul className="mt-3 divide-y divide-[var(--border)]" aria-label="Fish 搜到的声线">
              {fishItems.map((i) => (
                <li key={i.refId} className="flex items-start justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium">{i.title}</p>
                    {i.description && (
                      <p className="mt-0.5 line-clamp-2 text-sm text-[var(--dim)]">{i.description}</p>
                    )}
                    <p className="mt-1 text-xs text-[var(--dim)]">
                      {[i.author, i.likeCount > 0 ? `♥ ${i.likeCount}` : "",
                        i.taskCount > 0 ? `用过 ${i.taskCount} 次` : "",
                        i.tags.join(" / ")].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                  <button type="button" disabled={i.added || addVoice.isPending}
                    aria-label={`添加声线${i.title}进列表`}
                    onClick={() => addVoice.mutate({
                      title: i.title, author: i.author,
                      description: i.description, refId: i.refId,
                      service: "fish", tags: i.tags,
                      likeCount: i.likeCount, taskCount: i.taskCount,
                    })}
                    className="shrink-0 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm disabled:opacity-40">
                    {i.added ? "已在列表" : "添加"}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-4 border-t border-[var(--border)] pt-3">
            <h4 className="text-sm font-semibold">手动添加声线</h4>
            <div className="mt-2 grid gap-2.5 sm:grid-cols-2">
              <TextField label="声线名称" value={manualTitle} onChange={setManualTitle} />
              <TextField label="Fish 音色编号" value={manualRefId} onChange={setManualRefId} />
            </div>
            <button type="button" disabled={addVoice.isPending} className={`${btnGhost} mt-3`}
              onClick={() => {
                if (!manualTitle.trim() || !manualRefId.trim()) {
                  setNotice("声线名称和音色编号都要填");
                  return;
                }
                addVoice.mutate(
                  { title: manualTitle.trim(), refId: manualRefId.trim(), service: "fish" },
                  { onSuccess: () => { setManualTitle(""); setManualRefId(""); } },
                );
              }}>
              添加声线
            </button>
          </div>
        </div>
      )}

      {voices.length > 0 && (
        <div className="mt-7">
          <h3 className={h3}>
            声音预设
            <span className="ml-2 text-xs font-normal text-[var(--dim)]">{presets.length} 个</span>
          </h3>
          <div className="mt-3 rounded-[var(--radius)] border border-dashed border-[var(--border)] p-4">
            <h4 className="text-sm font-semibold">新增预设（绑定当前声线，参数取当前快照）</h4>
            <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
              <TextField label="预设名称" value={presetName} onChange={setPresetName} />
              <TextField label="试听文本" value={presetText} onChange={setPresetText} />
            </div>
            <button type="button" disabled={savePreset.isPending} className={`${btnPrimary} mt-3`}
              onClick={() => {
                if (!presetName.trim()) { setNotice("先填预设名称"); return; }
                savePreset.mutate(
                  { name: presetName.trim(), text: presetText.trim(), voiceId: current?.id },
                  { onSuccess: () => { setPresetName(""); setPresetText(""); } },
                );
              }}>
              新增预设
            </button>
          </div>
          {presets.length === 0 ? (
            <p className="mt-2 text-sm text-[var(--dim)]">暂无预设，用上面表单新增一个。</p>
          ) : (
            <ul className="mt-2 divide-y divide-[var(--border)]">
              {presets.map((p) => (
                <li key={p.id} className="py-3">
                  {editingPresetId === p.id ? (
                    <div className="grid gap-2.5">
                      <TextField label="预设名称" value={editPresetName} onChange={setEditPresetName} />
                      <TextField label="试听文本" value={editPresetText} onChange={setEditPresetText} textarea rows={2} />
                      <div className="flex flex-wrap gap-2">
                        <button type="button" disabled={savePreset.isPending} className={btnPrimary}
                          onClick={() => savePreset.mutate(
                            { id: p.id, name: editPresetName.trim(), text: editPresetText.trim() },
                            { onSuccess: () => setEditingPresetId(null) },
                          )}>
                          保存预设
                        </button>
                        <button type="button" className={btnGhost}
                          onClick={() => setEditingPresetId(null)}>取消</button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <p className="text-sm font-medium">
                        {p.name}
                        <span className="ml-2 text-xs font-normal text-[var(--dim)]">
                          {p.voiceTitle || "未绑定声线"} · {fmtTime(p.sourceCreatedAt)}
                        </span>
                      </p>
                      {p.text && <p className="mt-0.5 text-sm text-[var(--dim)]">{p.text}</p>}
                      <div className="mt-2 flex flex-wrap gap-2">
                        <button type="button" className={btnGhost}
                          onClick={() => {
                            setEditingPresetId(p.id);
                            setEditPresetName(p.name);
                            setEditPresetText(p.text);
                          }}>
                          编辑
                        </button>
                        <ConfirmButton label="删除预设" confirmLabel="确认删除这个预设"
                          disabled={deletePreset.isPending}
                          onConfirm={() => deletePreset.mutate(p.id)} />
                      </div>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {voices.length > 0 && (
        <div className="mt-7">
          <h3 className={h3}>
            生成记录
            <span className="ml-2 text-xs font-normal text-[var(--dim)]">{clips.length} 条</span>
          </h3>
          {clips.length === 0 ? (
            <p className="mt-2 text-sm text-[var(--dim)]">暂无生成记录。</p>
          ) : (
            <ul className="mt-2 divide-y divide-[var(--border)]">
              {clips.map((c) => (
                <li key={c.id} className="py-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-medium">
                      {c.voiceTitle}
                      <span className="ml-2 text-xs font-normal text-[var(--dim)]">
                        {SERVICE_LABEL[c.service] ?? c.service}
                        {c.sizeBytes ? ` · ${(c.sizeBytes / 1024 / 1024).toFixed(2)} MB` : ""}
                        {" · "}{fmtTime(c.sourceCreatedAt)}
                      </span>
                    </p>
                    <span className="flex flex-wrap items-center gap-2">
                      {c.audioUrl && (
                        <PlayButton label={`播放生成记录${c.voiceTitle}`}
                          track={{
                            id: `clip-${c.id}`, title: `${c.voiceTitle} · 生成记录`,
                            subtitle: SERVICE_LABEL[c.service] ?? c.service,
                            src: c.audioUrl,
                          }} />
                      )}
                      <ConfirmButton label="删除记录" confirmLabel="确认删除这条生成记录"
                        disabled={deleteClip.isPending}
                        onConfirm={() => deleteClip.mutate(c.id)} />
                    </span>
                  </div>
                  <details className="mt-2">
                    <summary className="cursor-pointer text-sm text-[var(--dim)]">
                      生成文本（{c.text.length} 字）
                    </summary>
                    <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed">{c.text}</p>
                  </details>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {voices.length > 0 && (
        <div className="mt-7">
          <h3 className={h3}>全部声线（按服务选）</h3>
          <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="按服务筛选声线">
            {[["all", `全部 ${voices.length}`],
              ...services.map((s) => [s, `${SERVICE_LABEL[s] ?? s} ${voices.filter((v) => v.service === s).length}`] as const),
            ].map(([key, label]) => (
              <button key={key} type="button" aria-pressed={serviceFilter === key}
                onClick={() => setServiceFilter(key)}
                className={`rounded-full px-3.5 py-1.5 text-sm transition-colors ${serviceFilter === key
                  ? "bg-[var(--accent)] font-medium text-[var(--on-accent)]"
                  : "border border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"}`}>
                {label}
              </button>
            ))}
          </div>
        </div>
      )}

      {shownServices.map((service) => {
        const group = voices.filter((v) => v.service === service);
        return (
          <div key={service} className="mt-7">
            <h3 className={h3}>
              {SERVICE_LABEL[service] ?? service}
              <span className="ml-2 text-xs font-normal text-[var(--dim)]">{group.length} 条</span>
            </h3>
            <ul className="mt-2 divide-y divide-[var(--border)]">
              {group.map((v) => (
                <li key={v.id} className="py-3.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium">
                        {v.title}
                        {v.isCurrent && (
                          <span className="ml-2 rounded-full bg-[var(--accent)] px-2 py-0.5 text-[11px] text-[var(--on-accent)]">当前</span>
                        )}
                      </p>
                      <p className="mt-0.5 text-sm leading-relaxed text-[var(--dim)]">{v.description}</p>
                      <p className="mt-1 text-xs text-[var(--dim)]">
                        {[v.author, v.likeCount > 0 ? `♥ ${v.likeCount}` : "",
                          v.taskCount > 0 ? `用过 ${v.taskCount} 次` : "",
                          v.tags.join(" / ")].filter(Boolean).join(" · ")}
                      </p>
                    </div>
                    <span className="flex shrink-0 flex-col items-end gap-1.5">
                      {!v.isCurrent && (
                        <button type="button" disabled={setCurrent.isPending}
                          aria-label={`把声线${v.title}（${SERVICE_LABEL[v.service] ?? v.service}）设为当前`}
                          onClick={() => setCurrent.mutate(v.id)}
                          className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm disabled:opacity-40">
                          {setCurrent.isPending ? "切换中…" : "设为当前"}
                        </button>
                      )}
                      <ConfirmButton label="删除声线" confirmLabel="确认删除这条声线"
                        disabled={deleteVoice.isPending}
                        onConfirm={() => deleteVoice.mutate(v.id)} />
                    </span>
                  </div>
                  {v.sampleUrl && (
                    <div className="mt-2">
                      <PlayButton label={`试听声线${v.title}`}
                        track={{
                          id: `voice-${v.id}`, title: v.title,
                          subtitle: SERVICE_LABEL[v.service] ?? v.service,
                          src: v.sampleUrl,
                        }} />
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      <p className="mt-6 text-xs text-[var(--dim)]">
        播放器在页面底部常驻，切到其它页签不会断播。
      </p>
    </section>
  );
}
