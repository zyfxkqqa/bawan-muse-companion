import { useState } from "react";
import { fileToBase64 } from "@hatch/space-sdk/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "../api";
import { fmtDate } from "../types";
import { btnGhost, btnPrimary, h2 } from "../ui";
import { EmptyState, FitImage, Lightbox, Skeleton } from "../shared-ui";
import {
  ConfirmButton, FormShell, ImagePick, TextField, errMsg, inputCls, labelCls,
  type PickedImage,
} from "../edit-ui";

const PAGE_SIZE = 12;
type Filter = "all" | "work" | "daily" | "out" | "favorite" | "trash";
type Photo = ApiResponse<typeof api, "album_list">["photos"][number];
const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "work", label: "工作" },
  { key: "daily", label: "日常" },
  { key: "out", label: "外出" },
  { key: "favorite", label: "最爱" },
  { key: "trash", label: "回收站" },
];
const CATEGORY_LABEL: Record<string, string> = { work: "工作", daily: "日常", out: "外出" };

function PhotoForm({ photo, onClose, onDone }: {
  photo: Photo | null; onClose: () => void; onDone: (msg: string) => void;
}) {
  const queryClient = useQueryClient();
  const [title, setTitle] = useState(photo?.title ?? "");
  const [note, setNote] = useState(photo?.note ?? "");
  const [category, setCategory] = useState<"work" | "daily" | "out">(
    (photo?.category as "work" | "daily" | "out") ?? "daily");
  const [picked, setPicked] = useState<PickedImage | null>(null);
  const [feedback, setFeedback] = useState("");
  const save = useMutation({
    mutationFn: async () => {
      const r = await api.album_save({
        ...(photo ? { id: photo.id } : {}),
        title: title.trim(), note: note.trim(), category,
        ...(picked ? { image: { dataBase64: picked.dataBase64, mimeType: picked.mimeType } } : {}),
      });
      if (!photo) {
        // 新照片补 400px 缩略图（失败不挡保存，网格先用原图，首启还会自动补）
        await api.album_backfill_thumbnails({}).catch(() => null);
      }
      return r;
    },
    onSuccess: () => {
      onDone(photo ? `已保存照片「${title.trim()}」` : `已上传照片「${title.trim()}」到相册`);
      onClose();
    },
    onError: (e) => setFeedback(errMsg(e, "保存失败")),
    onSettled: () => {
      for (const key of ["album-list", "album-all", "album-trash", "home-summary", "backup-detail"]) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
    },
  });
  return (
    <FormShell title={photo ? `编辑照片${photo.title}` : "上传一张照片"} onClose={onClose}>
      {!photo && (
        <ImagePick label="照片图片（完整显示不裁）" picked={picked} onPick={setPicked} />
      )}
      <TextField label="标题" value={title} onChange={setTitle} />
      <TextField label="备注" value={note} onChange={setNote} textarea rows={2} />
      <div>
        <label className={labelCls} htmlFor="photo-category">分类</label>
        <select id="photo-category" value={category}
          onChange={(e) => setCategory(e.target.value as "work" | "daily" | "out")}
          className={`${inputCls} mt-1`}>
          <option value="daily">日常</option>
          <option value="work">工作</option>
          <option value="out">外出</option>
        </select>
      </div>
      {feedback && <p role="alert" className="text-sm" style={{ color: "var(--bad)" }}>{feedback}</p>}
      <button type="button" disabled={save.isPending} className={btnPrimary}
        onClick={() => {
          if (!photo && !picked) { setFeedback("先选一张图片"); return; }
          if (!title.trim()) { setFeedback("先填标题"); return; }
          save.mutate();
        }}>
        {save.isPending ? "保存中…" : photo ? "保存照片" : "上传到相册"}
      </button>
    </FormShell>
  );
}


function VideoForm({ onClose, onDone }: {
  onClose: () => void; onDone: (msg: string) => void;
}) {
  const queryClient = useQueryClient();
  const [title, setTitle] = useState("");
  const [note, setNote] = useState("");
  const [category, setCategory] = useState<"work" | "daily" | "out">("daily");
  const [file, setFile] = useState<File | null>(null);
  const [feedback, setFeedback] = useState("");
  const save = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error("先选一个视频");
      const vid = await fileToBase64(file);
      // 截一帧作封面缩略图（失败不挡保存，相册显示视频占位）
      let poster: { dataBase64: string; mimeType: string } | undefined;
      try {
        poster = await new Promise((resolve) => {
          const url = URL.createObjectURL(file);
          const v = document.createElement("video");
          v.muted = true; v.playsInline = true; v.src = url;
          const done = (r: { dataBase64: string; mimeType: string } | undefined) => {
            URL.revokeObjectURL(url); resolve(r);
          };
          v.onloadeddata = () => { v.currentTime = Math.min(0.5, (v.duration || 1) / 2); };
          v.onseeked = () => {
            const scale = Math.min(1, 400 / (v.videoWidth || 400));
            const canvas = document.createElement("canvas");
            canvas.width = Math.max(1, Math.round((v.videoWidth || 400) * scale));
            canvas.height = Math.max(1, Math.round((v.videoHeight || 300) * scale));
            canvas.getContext("2d")?.drawImage(v, 0, 0, canvas.width, canvas.height);
            const dataUrl = canvas.toDataURL("image/jpeg", 0.82);
            done({ dataBase64: dataUrl.split(",")[1] ?? "", mimeType: "image/jpeg" });
          };
          v.onerror = () => done(undefined);
          setTimeout(() => done(undefined), 6000);
        });
      } catch { poster = undefined; }
      return api.album_save_video({
        title: title.trim(), note: note.trim(), category,
        video: { dataBase64: vid.dataBase64, mimeType: file.type },
        ...(poster && poster.dataBase64.length > 100 ? { poster } : {}),
      });
    },
    onSuccess: () => { onDone(`已收视频「${title.trim()}」进相册，可直接播放`); onClose(); },
    onError: (e) => setFeedback(errMsg(e, "视频保存失败")),
    onSettled: () => {
      for (const key of ["album-list", "album-all", "album-trash", "home-summary", "backup-detail"]) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
    },
  });
  return (
    <FormShell title="上传一个视频" onClose={onClose}>
      <div>
        <span className={labelCls}>视频文件（MP4 / WebM / MOV，上限约 25MB）</span>
        <label className={`${btnGhost} mt-1.5 inline-block cursor-pointer`}>
          {file ? `已选：${file.name}` : "选择视频"}
          <input type="file" accept="video/mp4,video/webm,video/quicktime"
            aria-label="视频文件" className="sr-only"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (!f) return;
              if (f.size > 26_000_000) { setFeedback("视频太大（上限约 25MB），换一个小一点的"); return; }
              setFile(f); setFeedback("");
              if (!title.trim()) setTitle(f.name.replace(/\.[^.]+$/, ""));
            }} />
        </label>
      </div>
      <TextField label="标题" value={title} onChange={setTitle} />
      <TextField label="备注" value={note} onChange={setNote} textarea rows={2} />
      <div>
        <label className={labelCls} htmlFor="video-category">分类</label>
        <select id="video-category" value={category}
          onChange={(e) => setCategory(e.target.value as "work" | "daily" | "out")}
          className={`${inputCls} mt-1`}>
          <option value="daily">日常</option>
          <option value="work">工作</option>
          <option value="out">外出</option>
        </select>
      </div>
      {feedback && <p role="alert" className="text-sm" style={{ color: "var(--bad)" }}>{feedback}</p>}
      <button type="button" disabled={save.isPending} className={btnPrimary}
        onClick={() => {
          if (!file) { setFeedback("先选一个视频"); return; }
          if (!title.trim()) { setFeedback("先填标题"); return; }
          save.mutate();
        }}>
        {save.isPending ? "保存视频中…" : "收进相册"}
      </button>
    </FormShell>
  );
}

export default function AlbumTab({
  onToggleFavorite, toggling, onGoBackup,
}: {
  onToggleFavorite: (id: number) => void;
  toggling: boolean;
  onGoBackup: () => void;
}) {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState<Filter>("all");
  const [openId, setOpenId] = useState<number | null>(null);
  const [notice, setNotice] = useState("");
  const [photoForm, setPhotoForm] = useState<{ photo: Photo | null } | null>(null);
  const [videoForm, setVideoForm] = useState(false);
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const toggleSelect = (id: number) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const invalidate = () => {
    for (const key of ["album-list", "album-all", "album-trash", "home-summary", "backup-detail", "pilot-state"]) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
  };
  const setCover = useMutation({
    mutationFn: (id: number) => api.album_set_cover({ id }),
    onSuccess: () => setNotice("已设为相册封面，首屏同步更新"),
    onError: (e) => setNotice(errMsg(e, "设封面失败")),
    onSettled: invalidate,
  });
  const trashPhoto = useMutation({
    mutationFn: (id: number) => api.album_trash({ id }),
    onSuccess: (r) => {
      setOpenId(null);
      setNotice(r.promotedCover
        ? `已移入回收站，封面自动换成「${r.promotedCover}」`
        : "已移入回收站，可在回收站恢复");
    },
    onError: (e) => setNotice(errMsg(e, "移入回收站失败")),
    onSettled: invalidate,
  });
  const restorePhoto = useMutation({
    mutationFn: (id: number) => api.album_restore({ id }),
    onSuccess: () => setNotice("已恢复到相册"),
    onError: (e) => setNotice(errMsg(e, "恢复失败")),
    onSettled: invalidate,
  });
  const purgePhoto = useMutation({
    mutationFn: (id: number) => api.album_purge({ id }),
    onSuccess: (r) => setNotice(
      `已彻底删除「${r.title}」，图片文件真删 ${r.blobsDeleted} 个，不可恢复`),
    onError: (e) => setNotice(errMsg(e, "彻底删除失败")),
    onSettled: invalidate,
  });

  const batch = useMutation({
    mutationFn: (op: "favorite" | "unfavorite" | "trash" | "restore" | "purge") =>
      api.album_batch({ ids: [...selected], op }),
    onSuccess: (r, op) => {
      const label = { favorite: "标为最爱", unfavorite: "取消最爱", trash: "移入回收站", restore: "恢复", purge: "彻底删除" }[op];
      setNotice(`已批量${label} ${r.done} 张${r.skipped ? `，跳过 ${r.skipped} 张` : ""}${r.messages.length ? `；${r.messages.join("；")}` : ""}`);
      setSelected(new Set());
    },
    onError: (e) => setNotice(errMsg(e, "批量操作失败")),
    onSettled: invalidate,
  });
  const cleanup = useMutation({
    mutationFn: () => api.album_cleanup({}),
    onSuccess: (r) => setNotice(r.message),
    onError: (e) => setNotice(errMsg(e, "整理失败")),
    onSettled: invalidate,
  });

  const queryArgs = (offset: number, limit: number) => ({
    offset, limit,
    category: (filter === "favorite" || filter === "trash" ? "all" : filter) as "all" | "work" | "daily" | "out",
    favoriteOnly: filter === "favorite",
  });
  const q = useQuery({
    queryKey: ["album-list", page, filter],
    queryFn: () => api.album_list(queryArgs(page * PAGE_SIZE, PAGE_SIZE)),
    enabled: filter !== "trash",
  });
  const trashQ = useQuery({
    queryKey: ["album-trash"],
    queryFn: () => api.album_trash_list({}),
    enabled: filter === "trash",
  });
  const all = useQuery({
    queryKey: ["album-all", filter],
    queryFn: () => api.album_list(queryArgs(0, 60)),
    enabled: openId != null,
  });
  const photos = q.data?.photos ?? [];
  const total = q.data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const allPhotos = all.data?.photos ?? photos;
  const imagePhotos = allPhotos.filter((p) => p.mediaType !== "video" && p.imageUrl);
  const openIndex = openId == null ? -1 : imagePhotos.findIndex((p) => p.id === openId);
  const current = openId == null ? undefined : allPhotos.find((p) => p.id === openId);
  const trashPhotos = trashQ.data?.photos ?? [];

  const pickFilter = (f: Filter) => { setFilter(f); setPage(0); setOpenId(null); };

  return (
    <section aria-label="相册" className="min-w-0 px-5 pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className={h2}>相册</h2>
        <span className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-[var(--dim)]">
            {filter === "trash" ? `回收站 ${trashPhotos.length} 张`
              : filter === "all" ? `共 ${total} 张` : `筛选后 ${total} 张`}
          </span>
          <button type="button" className={`${btnPrimary} whitespace-nowrap`}
            onClick={() => setPhotoForm({ photo: null })}>
            ＋ 上传照片
          </button>
          <button type="button" className={`${btnGhost} whitespace-nowrap`}
            onClick={() => setVideoForm(true)}>
            ＋ 上传视频
          </button>
          <button type="button" className={`${btnGhost} whitespace-nowrap`} aria-pressed={selectMode}
            onClick={() => { setSelectMode((v) => !v); setSelected(new Set()); }}>
            {selectMode ? "退出批量" : "批量操作"}
          </button>
          <button type="button" className={`${btnGhost} whitespace-nowrap`} disabled={cleanup.isPending}
            onClick={() => cleanup.mutate()}>
            {cleanup.isPending ? "整理中…" : "整理相册"}
          </button>
        </span>
      </div>
      <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="相册筛选">
        {FILTERS.map(({ key, label }) => (
          <button key={key} type="button" aria-pressed={filter === key}
            onClick={() => pickFilter(key)}
            className={`rounded-full px-3.5 py-1.5 text-sm transition-colors ${filter === key
              ? "bg-[var(--accent)] font-medium text-[var(--on-accent)]"
              : "border border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"}`}>
            {label}
          </button>
        ))}
      </div>
      {notice && (
        <p role="status" className="pt-3 text-sm"
          style={{ color: notice.startsWith("已") ? "var(--ok)" : "var(--bad)" }}>
          {notice}
        </p>
      )}
      {selectMode && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3"
          aria-label="批量操作栏">
          <span className="text-sm">已选 {selected.size} 张，点照片勾选</span>
          {filter === "trash" ? (
            <>
              <button type="button" disabled={batch.isPending || selected.size === 0}
                className={btnGhost} onClick={() => batch.mutate("restore")}>批量恢复</button>
              <ConfirmButton label="批量彻底删除" confirmLabel="确认批量彻底删除·不可恢复"
                disabled={batch.isPending || selected.size === 0}
                onConfirm={() => batch.mutate("purge")} />
            </>
          ) : (
            <>
              <button type="button" disabled={batch.isPending || selected.size === 0}
                className={btnGhost} onClick={() => batch.mutate("favorite")}>批量标最爱</button>
              <button type="button" disabled={batch.isPending || selected.size === 0}
                className={btnGhost} onClick={() => batch.mutate("unfavorite")}>批量取消最爱</button>
              <button type="button" disabled={batch.isPending || selected.size === 0}
                className={btnGhost} onClick={() => batch.mutate("trash")}>批量移回收站</button>
            </>
          )}
          <button type="button" className={btnGhost}
            onClick={() => setSelected(new Set())}>清空选择</button>
        </div>
      )}
      {filter !== "trash" && q.isPending && <Skeleton label="加载相册" />}
      {filter === "trash" && trashQ.isPending && <Skeleton label="加载回收站" />}
      {q.error && filter !== "trash" && (
        <p role="alert" className="pt-4 text-sm" style={{ color: "var(--bad)" }}>
          加载失败：{errMsg(q.error, "未知错误")}
        </p>
      )}
      {filter !== "trash" && !q.isPending && total === 0 && (
        <EmptyState
          text={filter === "all" ? "暂无照片，点「上传照片」加第一张，或去「备份」页导入。" : "这个筛选下暂无照片，换个筛选看看。"}
          actionLabel={filter === "all" ? "去备份页导入" : undefined}
          onAction={filter === "all" ? onGoBackup : undefined} />
      )}

      {filter === "trash" && (
        <div className="mt-4">
          <p className="text-sm leading-relaxed text-[var(--dim)]">
            回收站里的照片可以恢复，也可以彻底删除。彻底删除会真删照片和图片文件，
            删后不可恢复，点之前想清楚。
          </p>
          {trashPhotos.length === 0 && !trashQ.isPending && (
            <EmptyState text="回收站是空的。" />
          )}
          <ul className="mt-4 space-y-3" aria-label="回收站照片">
            {trashPhotos.map((p) => (
              <li key={p.id}
                className="flex items-center gap-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3">
                {selectMode && (
                  <input type="checkbox" checked={selected.has(p.id)}
                    aria-label={`勾选回收站照片${p.title}`}
                    onChange={() => toggleSelect(p.id)}
                    className="h-5 w-5 shrink-0 accent-[var(--accent)]" />
                )}
                {p.mediaType === "video" && !p.thumbUrl ? (
                  <span className="flex h-16 w-14 shrink-0 items-center justify-center rounded-lg bg-[var(--bg)] text-xs text-[var(--dim)]">▶ 视频</span>
                ) : (p.thumbUrl || (p.mediaType !== "video" && p.imageUrl)) && (
                  <FitImage src={p.thumbUrl ?? p.imageUrl ?? ""} alt={`${p.title}（回收站）`}
                    className="h-16 w-14 shrink-0 rounded-lg" />
                )}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{p.title}</p>
                  <p className="mt-0.5 text-xs text-[var(--dim)]">
                    {CATEGORY_LABEL[p.category] ?? p.category} · {fmtDate(p.sourceCreatedAt)}
                  </p>
                </div>
                <button type="button" disabled={restorePhoto.isPending} className={btnGhost}
                  onClick={() => restorePhoto.mutate(p.id)}>
                  恢复
                </button>
                <ConfirmButton label="彻底删除" confirmLabel="确认彻底删除·不可恢复"
                  disabled={purgePhoto.isPending}
                  onConfirm={() => purgePhoto.mutate(p.id)} />
              </li>
            ))}
          </ul>
        </div>
      )}

      {filter !== "trash" && photos.length > 0 && (
        <ul className="mt-4 grid grid-cols-3 gap-2 sm:grid-cols-4" aria-label="照片缩略图">
          {photos.map((p) => (
            <li key={p.id} className="min-w-0">
              <button type="button"
                onClick={() => selectMode ? toggleSelect(p.id) : setOpenId(p.id)}
                aria-label={selectMode ? `勾选照片${p.title}` : p.mediaType === "video" ? `播放视频${p.title}` : `全屏查看照片${p.title}`}
                aria-pressed={selectMode ? selected.has(p.id) : undefined}
                className="relative block w-full overflow-hidden rounded-[10px] border border-[var(--border)] bg-[var(--surface)]"
                style={selectMode && selected.has(p.id)
                  ? { outline: "3px solid var(--accent)", outlineOffset: "-3px" } : undefined}>
                {p.thumbUrl || (p.mediaType !== "video" && p.imageUrl) ? (
                  <FitImage src={p.thumbUrl ?? p.imageUrl ?? ""} alt={`${p.title}（缩略图）`}
                    className="aspect-[4/5] w-full" />
                ) : (
                  <span className="flex aspect-[4/5] w-full items-center justify-center text-xs text-[var(--dim)]">
                    {p.mediaType === "video" ? "▶ 视频" : "无图"}
                  </span>
                )}
                {p.mediaType === "video" && (
                  <span className="absolute bottom-1 left-1 rounded-full bg-black/55 px-2 py-0.5 text-[11px] text-white">▶ 视频</span>
                )}
                {selectMode && (
                  <span aria-hidden className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-full text-xs text-white"
                    style={{ backgroundColor: selected.has(p.id) ? "var(--accent)" : "rgba(0,0,0,0.45)" }}>
                    {selected.has(p.id) ? "✓" : ""}
                  </span>
                )}
                {p.isCover && (
                  <span className="absolute left-1 top-1 rounded-full bg-black/55 px-2 py-0.5 text-[11px] text-white">封面</span>
                )}
                {p.isFavorite && (
                  <span aria-hidden className="absolute bottom-1 right-1.5 text-sm leading-none"
                    style={{ color: "var(--accent)" }}>♥</span>
                )}
              </button>
              <p className="mt-1 truncate text-xs text-[var(--dim)]">{p.title}</p>
            </li>
          ))}
        </ul>
      )}

      {filter !== "trash" && total > PAGE_SIZE && (
        <nav aria-label="相册分页" className="mt-5 flex items-center justify-between gap-3">
          <button type="button" disabled={page <= 0 || q.isFetching}
            onClick={() => setPage((v) => Math.max(0, v - 1))} className={btnGhost}>
            上一页
          </button>
          <span className="text-sm text-[var(--dim)]">
            第 {page + 1} / {pageCount} 页 · 共 {total} 张
          </span>
          <button type="button" disabled={page + 1 >= pageCount || q.isFetching}
            onClick={() => setPage((v) => Math.min(pageCount - 1, v + 1))} className={btnGhost}>
            下一页
          </button>
        </nav>
      )}

      {photoForm && (
        <PhotoForm photo={photoForm.photo}
          onClose={() => setPhotoForm(null)} onDone={setNotice} />
      )}
      {videoForm && (
        <VideoForm onClose={() => setVideoForm(false)} onDone={setNotice} />
      )}

      {openId != null && current?.mediaType === "video" && current.imageUrl && (
        <div role="dialog" aria-modal="true" aria-label={`播放视频${current.title}`}
          className="fixed inset-0 z-30 flex items-end justify-center bg-black/70 sm:items-center sm:p-6"
          onClick={() => setOpenId(null)}>
          <article className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-[var(--radius)] bg-[var(--surface)] p-5 pb-safe sm:rounded-[var(--radius)]"
            onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-2">
              <h3 className="font-serif-d text-lg font-semibold leading-snug">{current.title}</h3>
              <button type="button" aria-label="关闭视频" onClick={() => setOpenId(null)}
                className="shrink-0 rounded-full px-2 py-1 text-[var(--dim)]">✕</button>
            </div>
            <video src={current.imageUrl} controls playsInline
              aria-label={`视频${current.title}`}
              className="mt-3 max-h-[56vh] w-full rounded-[var(--radius)] bg-black" />
            {current.note && <p className="mt-2 text-sm text-[var(--dim)]">{current.note}</p>}
            <div className="mt-4 flex flex-wrap gap-2">
              <button type="button" disabled={toggling}
                aria-label={`${current.isFavorite ? "取消最爱" : "标为最爱"}视频${current.title}`}
                onClick={() => onToggleFavorite(current.id)} className={btnGhost}>
                {current.isFavorite ? "♥ 已是最爱" : "♡ 标为最爱"}
              </button>
              <button type="button" className={btnGhost}
                onClick={() => setPhotoForm({ photo: current })}>编辑标题备注</button>
              <ConfirmButton label="移入回收站" confirmLabel="确认移入回收站"
                disabled={trashPhoto.isPending}
                onConfirm={() => trashPhoto.mutate(current.id)} />
            </div>
          </article>
        </div>
      )}

      {openId != null && current?.mediaType !== "video" && current?.imageUrl && (
        <Lightbox
          items={imagePhotos.map((p) => ({
            src: p.imageUrl ?? "",
            title: p.title,
            note: `${p.note}${p.note ? " · " : ""}${CATEGORY_LABEL[p.category] ?? p.category} · ${fmtDate(p.sourceCreatedAt)}${p.isCover ? " · 相册封面" : ""}`,
          }))}
          index={Math.max(0, openIndex)}
          onIndex={(i) => {
            const next = imagePhotos[i];
            if (next) setOpenId(next.id);
          }}
          onClose={() => setOpenId(null)}
          footer={() => (
            <div className="flex flex-wrap justify-center gap-2 pb-1">
              <button type="button" disabled={toggling}
                aria-label={`${current.isFavorite ? "取消最爱" : "标为最爱"}照片${current.title}`}
                aria-pressed={current.isFavorite}
                onClick={() => onToggleFavorite(current.id)}
                className={`rounded-full px-4 py-1.5 text-sm disabled:opacity-50 ${current.isFavorite
                  ? "bg-[var(--accent)] font-medium text-white"
                  : "bg-white/10 text-white"}`}>
                {current.isFavorite ? "♥ 已是最爱" : "♡ 标为最爱"}
              </button>
              {!current.isCover && (
                <button type="button" disabled={setCover.isPending}
                  onClick={() => setCover.mutate(current.id)}
                  className="rounded-full bg-white/10 px-4 py-1.5 text-sm text-white disabled:opacity-50">
                  设为封面
                </button>
              )}
              <button type="button"
                onClick={() => setPhotoForm({ photo: current })}
                className="rounded-full bg-white/10 px-4 py-1.5 text-sm text-white">
                编辑标题备注
              </button>
              <ConfirmButton label="移入回收站" confirmLabel="确认移入回收站"
                disabled={trashPhoto.isPending}
                onConfirm={() => trashPhoto.mutate(current.id)} />
            </div>
          )} />
      )}
    </section>
  );
}
