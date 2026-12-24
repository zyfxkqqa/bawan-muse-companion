import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import { api, type ApiResponse } from "../api";
import type { Actions } from "../../../server/src/actions";

const FIELDS = actionFields<typeof Actions>();
import { fmtDate } from "../types";
import { btnGhost, btnPrimary, h2 } from "../ui";
import { EmptyState, FitImage, Lightbox, PlayButton, Skeleton } from "../shared-ui";
import {
  ConfirmButton, FormShell, SwitchRow, TextField, errMsg, inputCls, labelCls,
} from "../edit-ui";

const SERVICE_LABEL: Record<string, string> = {
  fish: "Fish Audio", speechify: "Speechify", inworld: "Inworld",
  gemini: "Gemini", edge: "edge-tts",
};

type Story = ApiResponse<typeof api, "story_list">["stories"][number];

function StoryForm({ story, onClose, onDone }: {
  story: Story | null; onClose: () => void; onDone: (msg: string) => void;
}) {
  const queryClient = useQueryClient();
  const [title, setTitle] = useState(story?.title ?? "");
  const [scene, setScene] = useState(story?.scene ?? "");
  const [time, setTime] = useState(story?.time ?? "");
  const [outfit, setOutfit] = useState(story?.outfit ?? "");
  const [mood, setMood] = useState(story?.mood ?? "");
  const [setting, setSetting] = useState(story?.setting ?? "");
  const [opening, setOpening] = useState(story?.opening ?? "");
  const [preferences, setPreferences] = useState(story?.preferences ?? "");
  const [tags, setTags] = useState((story?.tags ?? []).join("、"));
  const [status, setStatus] = useState<"ready" | "ongoing" | "done">(
    (story?.status as "ready" | "ongoing" | "done") ?? "ready");
  const [feedback, setFeedback] = useState("");
  const save = useMutation({
    mutationFn: () => api.story_save({
      ...(story ? { id: story.id } : {}),
      title: title.trim(), scene: scene.trim(), time: time.trim(),
      outfit: outfit.trim(), mood: mood.trim(), setting: setting.trim(),
      opening: opening.trim(), preferences: preferences.trim(),
      tags: tags.split(/[、,，/]/).map((t) => t.trim()).filter(Boolean),
      status,
    }),
    onSuccess: () => {
      onDone(story ? `已保存故事《${title.trim()}》` : `已新增故事《${title.trim()}》`);
      onClose();
    },
    onError: (e) => setFeedback(errMsg(e, "保存失败")),
    onSettled: () => {
      for (const key of ["story-list", "home-summary", "backup-detail"]) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
    },
  });
  return (
    <FormShell title={story ? `编辑故事${story.title}` : "新增一条故事支线"} onClose={onClose}>
      <TextField label="标题" value={title} onChange={setTitle} />
      <div className="grid gap-3.5 sm:grid-cols-2">
        <TextField label="场景" value={scene} onChange={setScene} />
        <TextField label="时间" value={time} onChange={setTime} />
        <TextField label="穿着" value={outfit} onChange={setOutfit} />
        <TextField label="氛围" value={mood} onChange={setMood} />
      </div>
      <TextField label="设定" value={setting} onChange={setSetting} textarea rows={3} />
      <TextField label="开场" value={opening} onChange={setOpening} textarea rows={2} />
      <TextField label="偏好" value={preferences} onChange={setPreferences} textarea rows={2} />
      <TextField label="标签（用、分隔）" value={tags} onChange={setTags} />
      <div>
        <label className={labelCls} htmlFor="story-status">状态</label>
        <select id="story-status" value={status}
          onChange={(e) => setStatus(e.target.value as "ready" | "ongoing" | "done")}
          className={`${inputCls} mt-1`}>
          <option value="ready">待开启</option>
          <option value="ongoing">进行中</option>
          <option value="done">已完结</option>
        </select>
      </div>
      {feedback && <p role="alert" className="text-sm" style={{ color: "var(--bad)" }}>{feedback}</p>}
      <button type="button" disabled={save.isPending} className={btnPrimary}
        onClick={() => {
          if (!title.trim()) { setFeedback("先填故事标题"); return; }
          save.mutate();
        }}>
        {save.isPending ? "保存中…" : story ? "保存故事" : "新增故事"}
      </button>
    </FormShell>
  );
}

const STATUS_LABEL: Record<string, string> = {
  ongoing: "进行中",
  ready: "待开启",
  done: "已完结",
};

type Branch = Story["branch"];

function branchLine(branch: Branch): string | null {
  if (branch.status === "pending") {
    return `正在为你开旁聊「${branch.sideChatTitle ?? ""}」：她马上会在新旁聊主动跟你打招呼，不用你去主聊说。开好后这里会显示已开好。`;
  }
  if (branch.status === "opened") {
    return `旁聊已开好：去旁聊「${branch.sideChatTitle ?? ""}」聊，她已经在那边主动打招呼了。`;
  }
  if (branch.status === "failed") {
    return `旁聊没开成：${branch.error ?? "原因未回报"}。可以再点一次重试。`;
  }
  return null;
}

type ChatMsg = ApiResponse<typeof api, "story_chat_get">["messages"][number];

// 空间内聊：就在空间里聊，由空间内大模型按她的设定回复（明说）。
// 发送立刻上屏不等回复；照片真生成进气泡；语音开关开时附语音条。
function ChatPanel({ story, voiceOn, currentVoice, onToggleVoice, togglingVoice,
  onOpenBranch, openingBranch }: {
  story: Story;
  voiceOn: boolean;
  currentVoice: { title: string; service: string } | null;
  onToggleVoice: (v: boolean) => void;
  togglingVoice: boolean;
  onOpenBranch: () => void;
  openingBranch: boolean;
}) {
  const queryClient = useQueryClient();
  const [input, setInput] = useState("");
  const [pendingUser, setPendingUser] = useState<{ id: string; text: string } | null>(null);
  const [failed, setFailed] = useState<{ id: string; text: string; error: string } | null>(null);
  const [lightbox, setLightbox] = useState<number | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const q = useQuery({
    queryKey: ["story-chat", story.id],
    queryFn: () => api.story_chat_get({ id: story.id }),
  });
  const messages: ChatMsg[] = q.data?.messages ?? [];
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["story-chat", story.id] });
    void queryClient.invalidateQueries({ queryKey: ["story-list"] });
    void queryClient.invalidateQueries({ queryKey: ["home-summary"] });
    void queryClient.invalidateQueries({ queryKey: ["album-list"] });
  };
  const send = useMutation({
    mutationFn: (args: { id: string; text: string }) =>
      api.story_reply({ id: story.id, text: args.text, clientMsgId: args.id }),
    onSuccess: () => { setFailed(null); },
    onError: (e, args) => setFailed({
      id: args.id, text: args.text, error: errMsg(e, "她没回上来，再发一次"),
    }),
    onSettled: () => { setPendingUser(null); invalidate(); },
  });
  const sendPhoto = useMutation({
    mutationFn: () => api.story_send_photo({ id: story.id }),
    onError: (e) => setFailed({
      id: "", text: "", error: errMsg(e, "照片没生成成功，再点一次重试"),
    }),
    onSettled: invalidate,
  });
  const voiceRetry = useMutation({
    mutationFn: (messageId: string) =>
      api.story_voice_retry({ id: story.id, messageId }),
    onError: (e) => setFailed({ id: "", text: "", error: errMsg(e, "语音没启动起来") }),
    onSettled: invalidate,
  });
  const clearChat = useMutation({
    mutationFn: () => api.story_chat_clear({ id: story.id }),
    onSettled: invalidate,
  });

  const voicePending = messages.some((m) => m.voicePending);
  useEffect(() => {
    if (!voicePending) return;
    const t = setInterval(invalidate, 4000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voicePending]);
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, pendingUser]);

  const doSend = (id: string, text: string) => {
    setFailed(null);
    setPendingUser({ id, text });
    send.mutate({ id, text });
  };
  const photos = messages.filter((m) => m.imageUrl);
  const busy = send.isPending || sendPhoto.isPending;

  return (
    <div>
      <div ref={scrollRef} aria-label={`空间内聊对话${story.title}`}
        className="max-h-[46vh] space-y-2.5 overflow-y-auto rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] p-3">
        {q.isPending && <p className="text-sm text-[var(--dim)]">加载对话…</p>}
        {!q.isPending && messages.length === 0 && !pendingUser && (
          <p className="text-sm leading-relaxed text-[var(--dim)]">
            还没在空间里聊过这条。开场是：{story.opening || story.setting}
            <br />发一句话，她就按这条支线的设定接话。
          </p>
        )}
        {messages.map((m) => (
          <div key={m.id} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
            <div className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed ${
              m.role === "user"
                ? "bg-[var(--accent)] text-[var(--on-accent)]"
                : "border border-[var(--border)] bg-[var(--surface)]"}`}>
              {m.imageUrl && (
                <button type="button" aria-label="全屏看她发的照片"
                  onClick={() => setLightbox(photos.findIndex((p) => p.id === m.id))}
                  className="mb-2 block w-52 max-w-full">
                  <FitImage src={m.imageUrl} alt={`支线《${story.title}》里她发的照片`}
                    className="aspect-[3/4] w-full rounded-xl" />
                </button>
              )}
              {m.text && <p className="whitespace-pre-wrap">{m.text}</p>}
              {m.audioUrl && (
                <p className="mt-2">
                  <PlayButton label="播放她这条回复的语音" playLabel="语音"
                    track={{ id: `story-${m.id}`, title: "她的语音", src: m.audioUrl }} />
                </p>
              )}
              {m.voicePending && (
                <p className="mt-1.5 text-xs text-[var(--dim)]">语音生成中，好了附在这条下面…</p>
              )}
              {m.voiceError && (
                <p className="mt-1.5 text-xs" style={{ color: "var(--bad)" }}>
                  语音没生成：{m.voiceError}
                  <button type="button" disabled={voiceRetry.isPending}
                    onClick={() => voiceRetry.mutate(m.id)}
                    className="ml-2 underline">重新生成语音</button>
                </p>
              )}
            </div>
          </div>
        ))}
        {pendingUser && !messages.some((m) => m.id === pendingUser.id) && (
          <div className="flex justify-end">
            <div className="max-w-[85%] rounded-2xl bg-[var(--accent)] px-3.5 py-2.5 text-sm leading-relaxed text-[var(--on-accent)]">
              {pendingUser.text}
            </div>
          </div>
        )}
        {send.isPending && (
          <p role="status" className="text-xs text-[var(--dim)]">她正在回…</p>
        )}
        {sendPhoto.isPending && (
          <p role="status" className="text-xs text-[var(--dim)]">她正在拍照片…</p>
        )}
      </div>

      {failed && (
        <p role="alert" className="mt-2 text-sm" style={{ color: "var(--bad)" }}>
          {failed.error}
          {failed.text && (
            <button type="button" className="ml-2 underline"
              onClick={() => doSend(failed.id, failed.text)}>重发这句</button>
          )}
        </p>
      )}

      <form className="mt-3 flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const text = input.trim();
          if (!text || busy) return;
          setInput("");
          doSend(`user-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, text);
        }}>
        <label className="sr-only" htmlFor={`story-chat-input-${story.id}`}>
          在空间里跟她说一句话
        </label>
        <textarea id={`story-chat-input-${story.id}`} value={input} rows={2}
          {...FIELDS.story_reply.text}
          onChange={(e) => setInput(e.target.value)}
          placeholder="在空间里跟她说…"
          className="min-w-0 flex-1 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5 text-sm" />
        <button type="submit" disabled={busy || !input.trim()} className={btnPrimary}>
          发送
        </button>
      </form>

      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" disabled={busy} onClick={() => sendPhoto.mutate()}
          className={btnGhost}>
          {sendPhoto.isPending ? "她正在拍…" : "让她发张照片"}
        </button>
        <button type="button" disabled={openingBranch} onClick={onOpenBranch}
          className={btnGhost}>
          {messages.length > 0
            ? "在已聊基础上开旁聊（接着聊）"
            : "另开旁聊，她主动打招呼"}
        </button>
        {messages.length > 0 && (
          <ConfirmButton label="清空空间内聊" confirmLabel="确认清空对话"
            disabled={clearChat.isPending}
            onConfirm={() => clearChat.mutate()} />
        )}
      </div>

      <div className="mt-2 rounded-[var(--radius)] border border-[var(--border)] px-3.5">
        <SwitchRow label="对话语音"
          desc={voiceOn
            ? `开着：她回复先出文字，再附${currentVoice ? `「${currentVoice.title}」（${SERVICE_LABEL[currentVoice.service] ?? currentVoice.service}）` : "当前声线"}的语音（旁聊里也一样）`
            : "关着：只出文字，不生成语音、不耗额度（旁聊里也一样）"}
          checked={voiceOn} disabled={togglingVoice}
          onChange={onToggleVoice} />
      </div>

      {lightbox != null && photos[lightbox]?.imageUrl && (
        <Lightbox
          items={photos.map((p) => ({
            src: p.imageUrl ?? "", title: `支线《${story.title}》的照片`, note: p.text,
          }))}
          index={lightbox} onIndex={setLightbox} onClose={() => setLightbox(null)} />
      )}
    </div>
  );
}

export default function StoryTab({ onGoBackup }: { onGoBackup: () => void }) {
  const queryClient = useQueryClient();
  const [notice, setNotice] = useState("");
  const [detailId, setDetailId] = useState<number | null>(null);
  const [storyForm, setStoryForm] = useState<{ story: Story | null } | null>(null);
  const [draftLine, setDraftLine] = useState("");
  const q = useQuery({ queryKey: ["story-list"], queryFn: () => api.story_list({}) });
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["story-list"] });
    void queryClient.invalidateQueries({ queryKey: ["home-summary"] });
  };
  const toggleFavorite = useMutation({
    mutationFn: (id: number) => api.story_toggle_favorite({ id }),
    onSuccess: (r) => setNotice(r.isFavorite ? "已收藏这条支线" : "已取消收藏"),
    onError: (e) => setNotice(e instanceof Error ? e.message : "收藏切换失败"),
    onSettled: invalidate,
  });
  // 开启支线·另开旁聊：自动开好专属私密旁聊，由 Muse 本人亲自聊
  // 并主动打招呼（只带支线设定和角色本身，去掉全局设定；空间内已聊
  // 的上下文一并带上接着聊）。主人不用去主聊说一声。
  const openBranch = useMutation({
    mutationFn: (id: number) => api.story_branch_open({ id }),
    onSuccess: (r) => {
      setNotice(branchLine(r.branch)
        ?? `正在为你开旁聊《${r.story.title}》，她马上主动跟你打招呼`);
    },
    onError: (e) => setNotice(errMsg(e, "开启失败，旁聊还没开，再点一次重试")),
    onSettled: invalidate,
  });
  const setVoiceReply = useMutation({
    mutationFn: (enabled: boolean) => api.voice_reply_setting_set({ enabled }),
    onSuccess: (r) => setNotice(r.voiceReplyEnabled
      ? "对话语音已开：旁聊里她回复会附语音"
      : "对话语音已关：旁聊里只出文字，不生成语音"),
    onError: (e) => setNotice(errMsg(e, "开关保存失败")),
    onSettled: () => {
      invalidate();
      void queryClient.invalidateQueries({ queryKey: ["voice-state"] });
    },
  });
  const deleteStory = useMutation({
    mutationFn: (id: number) => api.story_delete({ id }),
    onSuccess: () => { setDetailId(null); setNotice("已删除这条故事支线（已开的旁聊不删）"); },
    onError: (e) => setNotice(errMsg(e, "删除失败")),
    onSettled: invalidate,
  });
  const setStatus = useMutation({
    mutationFn: (args: { story: Story; status: "ready" | "ongoing" | "done" }) =>
      api.story_save({
        id: args.story.id, title: args.story.title, scene: args.story.scene,
        time: args.story.time, outfit: args.story.outfit, mood: args.story.mood,
        setting: args.story.setting, opening: args.story.opening,
        preferences: args.story.preferences, tags: args.story.tags,
        status: args.status,
      }),
    onSuccess: (_r, args) => setNotice(
      `已把《${args.story.title}》状态改为${STATUS_LABEL[args.status]}`),
    onError: (e) => setNotice(errMsg(e, "状态切换失败")),
    onSettled: invalidate,
  });

  const draftFromLine = useMutation({
    mutationFn: (line: string) => api.story_draft_from_line({ line }),
    onSuccess: (r) => {
      setNotice(`已拟好草稿《${r.story.title}》，存为待开启支线，点开可编辑`);
      setDraftLine("");
      setDetailId(r.story.id);
    },
    onError: (e) => setNotice(errMsg(e, "拟草稿失败，再试一次")),
    onSettled: invalidate,
  });
  const copyStory = useMutation({
    mutationFn: (id: number) => api.story_copy({ id }),
    onSuccess: (r) => setNotice(`已复制支线《${r.title}》，原支线不动`),
    onError: (e) => setNotice(errMsg(e, "复制失败")),
    onSettled: invalidate,
  });

  const stories = q.data?.stories ?? [];
  const detail: Story | undefined = stories.find((s) => s.id === detailId);

  // 旁聊开启中时轮询状态，开好/没开成及时如实显示
  const branchPending = detail?.branch.status === "pending";
  useEffect(() => {
    if (!branchPending) return;
    const t = setInterval(invalidate, 5000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [branchPending]);

  return (
    <section aria-label="故事" className="min-w-0 px-5 pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className={h2}>故事</h2>
        <span className="flex items-center gap-3">
          <span className="text-xs text-[var(--dim)]">{stories.length} 条支线</span>
          <button type="button" className={btnPrimary}
            onClick={() => setStoryForm({ story: null })}>
            ＋ 新增故事
          </button>
        </span>
      </div>
      <p className="pt-2 text-sm leading-relaxed text-[var(--dim)]">
        支线是独立的一场戏，两种聊法选一个：点「开启旁聊」会自动另开一个
        专属私密旁聊，只带这条支线的设定和她本身，不带全局设定，由 Muse
        本人亲自跟你聊、主动打招呼；也可以就在空间里聊。空间里聊到中场
        想转旁聊，点「在已聊基础上开旁聊」接着聊不从头。主线不受影响。
      </p>
      <div className="mt-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
        <h3 className="text-sm font-semibold">一句话拟草稿</h3>
        <p className="mt-1 text-sm text-[var(--dim)]">
          给一句想法，自动拟标题/场景/穿着/氛围/设定/开场，存为待开启支线再编辑。
        </p>
        <div className="mt-2.5 flex flex-wrap items-end gap-2">
          <div className="min-w-[220px] flex-1">
            <TextField label="一句话想法" value={draftLine} onChange={setDraftLine}
              placeholder="如：雨夜她在便利店门口等我，伞只够遮一个人" />
          </div>
          <button type="button" disabled={draftFromLine.isPending} className={btnPrimary}
            onClick={() => {
              if (draftLine.trim().length < 2) { setNotice("先写一句想法再拟草稿"); return; }
              draftFromLine.mutate(draftLine.trim());
            }}>
            {draftFromLine.isPending ? "拟草稿中…" : "拟草稿"}
          </button>
        </div>
      </div>
      {q.isPending && <Skeleton label="加载故事" />}
      {q.error && (
        <p role="alert" className="pt-4 text-sm" style={{ color: "var(--bad)" }}>
          加载失败：{q.error instanceof Error ? q.error.message : "未知错误"}
        </p>
      )}
      {!q.isPending && stories.length === 0 && (
        <EmptyState text="故事尚未导入，去「备份」页导入核心域。"
          actionLabel="去备份页导入" onAction={onGoBackup} />
      )}
      {notice && <p role="status" className="pt-3 text-sm" style={{ color: "var(--ok)" }}>{notice}</p>}

      <div className="mt-4 space-y-4">
        {stories.map((s) => (
          <article key={s.id}
            className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
            <div className="flex items-start justify-between gap-2">
              <button type="button" onClick={() => setDetailId(s.id)}
                aria-label={`查看故事详情${s.title}`} className="min-w-0 text-left">
                <h3 className="font-serif-d text-lg font-semibold leading-snug">{s.title}</h3>
              </button>
              <button type="button"
                aria-label={`${s.isFavorite ? "取消收藏" : "收藏"}故事${s.title}`}
                aria-pressed={s.isFavorite}
                disabled={toggleFavorite.isPending}
                onClick={() => toggleFavorite.mutate(s.id)}
                className="shrink-0 rounded-full px-2 py-1 text-lg leading-none disabled:opacity-40"
                style={{ color: s.isFavorite ? "var(--accent)" : "var(--dim)" }}>
                {s.isFavorite ? "♥" : "♡"}
              </button>
            </div>
            <p className="mt-2 flex flex-wrap gap-1.5 text-xs">
              <span className="rounded-full bg-[var(--accent)] px-2 py-0.5 text-[var(--on-accent)]">
                {STATUS_LABEL[s.status] ?? s.status}
              </span>
              {[s.scene, s.time, s.outfit, ...s.tags].filter(Boolean).map((t) => (
                <span key={t}
                  className="rounded-full border border-[var(--border)] px-2 py-0.5 text-[var(--dim)]">
                  {t}
                </span>
              ))}
            </p>
            <p className="mt-2.5 line-clamp-3 text-sm leading-relaxed">{s.setting}</p>
            {branchLine(s.branch) && (
              <p role="status" className="mt-2 text-sm leading-relaxed"
                style={{ color: s.branch.status === "failed" ? "var(--bad)" : "var(--ok)" }}>
                {branchLine(s.branch)}
              </p>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button type="button" disabled={openBranch.isPending}
                onClick={() => openBranch.mutate(s.id)} className={btnPrimary}>
                {s.branch.status === "pending"
                  ? "正在为你开旁聊…"
                  : s.chatCount > 0
                    ? "在已聊基础上开旁聊"
                    : "开启支线·另开旁聊"}
              </button>
              <button type="button" onClick={() => setDetailId(s.id)}
                className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm">
                空间内聊{s.chatCount > 0 ? `（已聊 ${s.chatCount} 条）` : ""}
              </button>
              <button type="button" onClick={() => setDetailId(s.id)}
                className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm">
                查看详情
              </button>
              <button type="button" disabled={copyStory.isPending}
                aria-label={`复制支线${s.title}`}
                onClick={() => copyStory.mutate(s.id)}
                className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm disabled:opacity-40">
                复制支线
              </button>
              <span className="text-xs text-[var(--dim)]">
                已开启 {s.openCount} 次
                {s.lastOpenedAt ? ` · 上次 ${fmtDate(Date.parse(s.lastOpenedAt))}` : ""}
              </span>
            </div>
          </article>
        ))}
      </div>

      {detail && (
        <div role="dialog" aria-modal="true" aria-label={`故事详情${detail.title}`}
          className="fixed inset-0 z-30 flex items-end justify-center bg-black/55 sm:items-center sm:p-6"
          onClick={() => setDetailId(null)}>
          <article
            className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-[var(--radius)] bg-[var(--surface)] pb-safe sm:rounded-[var(--radius)]"
            onClick={(e) => e.stopPropagation()}>
            <div className="p-5">
              <div className="flex items-start justify-between gap-2">
                <h3 className="font-serif-d text-lg font-semibold leading-snug">{detail.title}</h3>
                <button type="button" aria-label="关闭故事详情" onClick={() => setDetailId(null)}
                  className="shrink-0 rounded-full px-2 py-1 text-[var(--dim)]">✕</button>
              </div>
              <p className="mt-2 flex flex-wrap gap-1.5 text-xs">
                <span className="rounded-full bg-[var(--accent)] px-2 py-0.5 text-[var(--on-accent)]">
                  {STATUS_LABEL[detail.status] ?? detail.status}
                </span>
                {[detail.scene, detail.time, detail.outfit, ...detail.tags].filter(Boolean).map((t) => (
                  <span key={t}
                    className="rounded-full border border-[var(--border)] px-2 py-0.5 text-[var(--dim)]">
                    {t}
                  </span>
                ))}
              </p>
              <dl className="mt-4 space-y-3 text-sm leading-relaxed">
                <div><dt className="text-xs text-[var(--dim)]">设定</dt><dd className="mt-0.5">{detail.setting}</dd></div>
                <div><dt className="text-xs text-[var(--dim)]">开场</dt><dd className="mt-0.5 text-[var(--dim)]">{detail.opening}</dd></div>
                <div><dt className="text-xs text-[var(--dim)]">氛围</dt><dd className="mt-0.5">{detail.mood}</dd></div>
                {detail.preferences && (
                  <div><dt className="text-xs text-[var(--dim)]">偏好</dt><dd className="mt-0.5">{detail.preferences}</dd></div>
                )}
              </dl>

              <div className="mt-5 border-t border-[var(--border)] pt-4">
                <h4 className="text-sm font-semibold">① 开启支线·另开旁聊（她主动打招呼）</h4>
                <p className="mt-1.5 text-sm leading-relaxed text-[var(--dim)]">
                  点开启就自动为你另开一个专属私密旁聊——去掉全局设定，
                  只带这条支线的设定和她本身，由 Muse 本人亲自跟你聊，
                  她会在新旁聊主动开场打招呼，不用你去主聊说。
                  {detail.chatCount > 0
                    ? "空间里已聊的记录和当前情节会一并带过去，接着聊不从头。"
                    : ""}
                  照片和语音也都在旁聊里真发。开好前这里如实显示正在开，不会假装已开。
                </p>
                {branchLine(detail.branch) && (
                  <p role="status" className="mt-2.5 text-sm leading-relaxed"
                    style={{ color: detail.branch.status === "failed" ? "var(--bad)" : "var(--ok)" }}>
                    {branchLine(detail.branch)}
                    {detail.branch.status === "opened" && detail.branch.openedAt
                      ? `（${fmtDate(detail.branch.openedAt)}开好）` : ""}
                  </p>
                )}
                <button type="button" disabled={openBranch.isPending}
                  onClick={() => openBranch.mutate(detail.id)}
                  className={`${btnPrimary} mt-3`}>
                  {openBranch.isPending
                    ? "正在为你开旁聊…"
                    : detail.branch.status === "pending"
                      ? "正在为你开旁聊（再点一次带上最新进度）"
                      : detail.branch.status === "opened"
                        ? "再开一条新旁聊"
                        : detail.branch.status === "failed"
                          ? "重新开启这条支线"
                          : detail.chatCount > 0
                            ? "在已聊基础上开旁聊"
                            : "开启这条支线·另开旁聊"}
                </button>
              </div>

              <div className="mt-5 border-t border-[var(--border)] pt-4">
                <h4 className="text-sm font-semibold">② 空间内聊</h4>
                <p className="mt-1.5 text-sm leading-relaxed text-[var(--dim)]">
                  就在这个空间里聊：由空间内的大模型按她的档案、记忆和这条
                  支线的设定回复。聊到中场想转旁聊，点对话区下面的
                  「在已聊基础上开旁聊」，带着已聊记录和当前情节接着聊。
                </p>
                <div className="mt-3">
                  <ChatPanel story={detail}
                    voiceOn={q.data?.voiceReplyEnabled ?? false}
                    currentVoice={q.data?.currentVoice ?? null}
                    onToggleVoice={(v) => setVoiceReply.mutate(v)}
                    togglingVoice={setVoiceReply.isPending}
                    onOpenBranch={() => openBranch.mutate(detail.id)}
                    openingBranch={openBranch.isPending} />
                </div>
              </div>

              <div className="mt-5 flex flex-wrap gap-2">
                <button type="button" disabled={toggleFavorite.isPending}
                  aria-pressed={detail.isFavorite}
                  onClick={() => toggleFavorite.mutate(detail.id)}
                  className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm">
                  {detail.isFavorite ? "♥ 已收藏" : "♡ 收藏"}
                </button>
                <button type="button" className={btnGhost}
                  onClick={() => setStoryForm({ story: detail })}>
                  编辑故事
                </button>
                <button type="button" disabled={copyStory.isPending} className={btnGhost}
                  aria-label={`复制支线${detail.title}`}
                  onClick={() => copyStory.mutate(detail.id)}>
                  复制支线
                </button>
                <label className="flex items-center gap-1.5 text-sm text-[var(--dim)]">
                  状态
                  <select aria-label={`切换故事${detail.title}状态`}
                    value={detail.status} disabled={setStatus.isPending}
                    onChange={(e) => setStatus.mutate({
                      story: detail,
                      status: e.target.value as "ready" | "ongoing" | "done",
                    })}
                    className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-sm text-[var(--text)]">
                    <option value="ready">待开启</option>
                    <option value="ongoing">进行中</option>
                    <option value="done">已完结</option>
                  </select>
                </label>
                <ConfirmButton label="删除故事" confirmLabel="确认删除这条故事"
                  disabled={deleteStory.isPending}
                  onConfirm={() => deleteStory.mutate(detail.id)} />
              </div>
            </div>
          </article>
        </div>
      )}

      {storyForm && (
        <StoryForm story={storyForm.story}
          onClose={() => setStoryForm(null)} onDone={setNotice} />
      )}
    </section>
  );
}
