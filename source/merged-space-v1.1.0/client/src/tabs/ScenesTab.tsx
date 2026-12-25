import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "../api";
import { fmtDate } from "../types";
import { btnGhost, btnPrimary, h2 } from "../ui";
import { EmptyState, FitImage, Lightbox, Skeleton } from "../shared-ui";
import {
  ConfirmButton, FormShell, ImagePick, TextField, errMsg, inputCls, labelCls,
  type PickedImage,
} from "../edit-ui";

type Scene = ApiResponse<typeof api, "scenes_list">["scenes"][number];

function SceneForm({ scene, onClose, onDone }: {
  scene: Scene | null; onClose: () => void; onDone: (msg: string) => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(scene?.name ?? "");
  const [category, setCategory] = useState<"家里" | "办公室" | "外出">(
    (scene?.category as "家里" | "办公室" | "外出") ?? "家里");
  const [description, setDescription] = useState(scene?.description ?? "");
  const [picked, setPicked] = useState<PickedImage | null>(null);
  const [feedback, setFeedback] = useState("");
  const save = useMutation({
    mutationFn: () => api.scene_save({
      ...(scene ? { id: scene.id } : {}),
      name: name.trim(), category, description: description.trim(),
      ...(picked ? { image: { dataBase64: picked.dataBase64, mimeType: picked.mimeType } } : {}),
    }),
    onSuccess: () => {
      onDone(scene ? `已保存场景「${name.trim()}」` : `已新增场景「${name.trim()}」`);
      onClose();
    },
    onError: (e) => setFeedback(errMsg(e, "保存失败")),
    onSettled: () => {
      for (const key of ["scenes-list", "home-summary", "backup-detail", "pilot-state"]) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
    },
  });
  return (
    <FormShell title={scene ? `编辑场景${scene.name}` : "新增一个场景"} onClose={onClose}>
      <TextField label="场景名称" value={name} onChange={setName} />
      <div>
        <label className={labelCls} htmlFor="scene-category">分类</label>
        <select id="scene-category" value={category}
          onChange={(e) => setCategory(e.target.value as "家里" | "办公室" | "外出")}
          className={`${inputCls} mt-1`}>
          <option value="家里">家里</option>
          <option value="办公室">办公室</option>
          <option value="外出">外出</option>
        </select>
      </div>
      <TextField label="描述 / 氛围" value={description} onChange={setDescription} textarea rows={3} />
      <ImagePick label="场景图（完整显示不裁）" picked={picked} onPick={setPicked}
        currentUrl={scene?.imageUrl} />
      {feedback && <p role="alert" className="text-sm" style={{ color: "var(--bad)" }}>{feedback}</p>}
      <button type="button" disabled={save.isPending} className={btnPrimary}
        onClick={() => {
          if (!name.trim()) { setFeedback("先填场景名称"); return; }
          save.mutate();
        }}>
        {save.isPending ? "保存中…" : scene ? "保存场景" : "新增场景"}
      </button>
    </FormShell>
  );
}

export default function ScenesTab({
  onToggleFavorite, toggling, onGoBackup,
}: {
  onToggleFavorite: (id: number) => void;
  toggling: boolean;
  onGoBackup: () => void;
}) {
  const queryClient = useQueryClient();
  const [detailId, setDetailId] = useState<number | null>(null);
  const [lightboxId, setLightboxId] = useState<number | null>(null);
  const [notice, setNotice] = useState("");
  const [sceneForm, setSceneForm] = useState<{ scene: Scene | null } | null>(null);
  const invalidate = () => {
    for (const key of ["scenes-list", "home-summary", "backup-detail", "pilot-state"]) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
  };
  const deleteScene = useMutation({
    mutationFn: (id: number) => api.scene_delete({ id }),
    onSuccess: () => { setDetailId(null); setNotice("已删除这个场景"); },
    onError: (e) => setNotice(errMsg(e, "删除失败")),
    onSettled: invalidate,
  });
  const setLocation = useMutation({
    mutationFn: (id: number) => api.scene_set_location({ id }),
    onSuccess: (r) => setNotice(`已把她当前地点设为「${r.location}」，角色面板同步更新`),
    onError: (e) => setNotice(errMsg(e, "设置失败")),
    onSettled: invalidate,
  });
  const generateImage = useMutation({
    mutationFn: (id: number) => api.scene_generate_image({ id }),
    onSuccess: () => setNotice("已按场景描述生成场景图，完整显示不裁"),
    onError: (e) => setNotice(errMsg(e, "场景图生成失败，再点一次重试")),
    onSettled: invalidate,
  });
  const q = useQuery({ queryKey: ["scenes-list"], queryFn: () => api.scenes_list({}) });
  const scenes = q.data?.scenes ?? [];
  const detail = scenes.find((s) => s.id === detailId);
  const withImage = scenes.filter((s) => s.imageUrl);
  const lightboxIndex = withImage.findIndex((s) => s.id === lightboxId);

  return (
    <section aria-label="场景列表" className="min-w-0 px-5 pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className={h2}>场景</h2>
        <span className="flex items-center gap-3">
          <span className="text-xs text-[var(--dim)]">共 {scenes.length} 条 · 收藏优先</span>
          <button type="button" className={btnPrimary}
            onClick={() => setSceneForm({ scene: null })}>
            ＋ 新增场景
          </button>
        </span>
      </div>
      {notice && (
        <p role="status" className="pt-3 text-sm"
          style={{ color: notice.startsWith("已") ? "var(--ok)" : "var(--bad)" }}>
          {notice}
        </p>
      )}
      {q.isPending && <Skeleton label="加载场景" />}
      {q.error && (
        <p role="alert" className="pt-4 text-sm" style={{ color: "var(--bad)" }}>
          加载失败：{q.error instanceof Error ? q.error.message : "未知错误"}
        </p>
      )}
      {!q.isPending && scenes.length === 0 && (
        <EmptyState text="暂无场景，去「备份」页导入示例数据。"
          actionLabel="去备份页导入" onAction={onGoBackup} />
      )}
      <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
        {scenes.map((s) => (
          <article key={s.id}
            className="min-w-0 overflow-hidden rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)]">
            <button type="button" onClick={() => setDetailId(s.id)}
              aria-label={`查看场景详情${s.name}`} className="relative block w-full text-left">
              {s.imageUrl ? (
                <FitImage src={s.imageUrl} alt={`${s.name}场景图（完整）`}
                  className="aspect-[4/3] w-full" />
              ) : (
                <span className="flex aspect-[4/3] w-full items-center justify-center text-xs text-[var(--dim)]">暂无场景图</span>
              )}
              {s.isFavorite && (
                <span className="absolute right-2 top-2 rounded-full bg-black/55 px-2 py-0.5 text-[11px] text-white">♥ 已收藏</span>
              )}
            </button>
            <div className="p-4">
              <div className="flex items-start justify-between gap-2">
                <button type="button" onClick={() => setDetailId(s.id)}
                  aria-label={`打开场景${s.name}`}
                  className="min-w-0 text-left">
                  <h3 className="font-serif-d text-base font-semibold leading-snug">{s.name}</h3>
                </button>
                <button type="button"
                  aria-label={`${s.isFavorite ? "取消收藏" : "收藏"}场景${s.name}`}
                  aria-pressed={s.isFavorite}
                  disabled={toggling}
                  onClick={() => onToggleFavorite(s.id)}
                  className="shrink-0 rounded-full px-2 py-1 text-lg leading-none disabled:opacity-40"
                  style={{ color: s.isFavorite ? "var(--accent)" : "var(--dim)" }}>
                  {s.isFavorite ? "♥" : "♡"}
                </button>
              </div>
              <p className="mt-1 text-xs text-[var(--dim)]">
                {s.category} · {fmtDate(s.sourceCreatedAt)}
              </p>
              <p className="mt-2 line-clamp-3 text-sm leading-relaxed">{s.description}</p>
            </div>
          </article>
        ))}
      </div>

      {detail && (
        <div role="dialog" aria-modal="true" aria-label={`场景详情${detail.name}`}
          className="fixed inset-0 z-30 flex items-end justify-center bg-black/55 sm:items-center sm:p-6"
          onClick={() => setDetailId(null)}>
          <article
            className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-[var(--radius)] bg-[var(--surface)] pb-safe sm:rounded-[var(--radius)]"
            onClick={(e) => e.stopPropagation()}>
            {detail.imageUrl && (
              <button type="button" aria-label={`全屏查看场景${detail.name}`}
                onClick={() => setLightboxId(detail.id)} className="block w-full">
                <FitImage src={detail.imageUrl} alt={`${detail.name}场景图（完整）`}
                  className="aspect-[4/3] max-h-[52vh] w-full" />
              </button>
            )}
            <div className="p-5">
              <div className="flex items-start justify-between gap-2">
                <h3 className="font-serif-d text-lg font-semibold leading-snug">{detail.name}</h3>
                <button type="button" aria-label="关闭场景详情" onClick={() => setDetailId(null)}
                  className="shrink-0 rounded-full px-2 py-1 text-[var(--dim)]">✕</button>
              </div>
              <p className="mt-1 text-xs text-[var(--dim)]">
                {detail.category} · {fmtDate(detail.sourceCreatedAt)}
              </p>
              <p className="mt-3 text-sm leading-relaxed">{detail.description}</p>
              <div className="mt-5 flex flex-wrap gap-2">
                <button type="button" disabled={toggling} aria-pressed={detail.isFavorite}
                  onClick={() => onToggleFavorite(detail.id)}
                  className={`rounded-full px-4 py-2 text-sm disabled:opacity-50 ${detail.isFavorite
                    ? "bg-[var(--accent)] font-medium text-[var(--on-accent)]"
                    : "border border-[var(--border)] bg-[var(--surface)]"}`}>
                  {detail.isFavorite ? "♥ 已收藏" : "♡ 收藏场景"}
                </button>
                {detail.imageUrl && (
                  <button type="button" onClick={() => setLightboxId(detail.id)}
                    className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm">
                    全屏大图
                  </button>
                )}
                <button type="button" disabled={setLocation.isPending} className={btnGhost}
                  onClick={() => setLocation.mutate(detail.id)}>
                  设为她当前地点
                </button>
                <button type="button" disabled={generateImage.isPending} className={btnGhost}
                  aria-label={`${detail.imageUrl ? "重新生成" : "自动生成"}场景图${detail.name}`}
                  onClick={() => generateImage.mutate(detail.id)}>
                  {generateImage.isPending ? "生成场景图中…"
                    : detail.imageUrl ? "重新生成场景图" : "按描述自动生成场景图"}
                </button>
                <button type="button" className={btnGhost}
                  onClick={() => setSceneForm({ scene: detail })}>
                  编辑场景
                </button>
                <ConfirmButton label="删除场景" confirmLabel="确认删除这个场景"
                  disabled={deleteScene.isPending}
                  onConfirm={() => deleteScene.mutate(detail.id)} />
              </div>
            </div>
          </article>
        </div>
      )}

      {sceneForm && (
        <SceneForm scene={sceneForm.scene}
          onClose={() => setSceneForm(null)} onDone={setNotice} />
      )}

      {lightboxId != null && lightboxIndex >= 0 && (
        <Lightbox
          items={withImage.map((s) => ({
            src: s.imageUrl ?? "", title: s.name, note: s.description,
          }))}
          index={lightboxIndex}
          onIndex={(i) => {
            const next = withImage[i];
            if (next) setLightboxId(next.id);
          }}
          onClose={() => setLightboxId(null)} />
      )}
    </section>
  );
}
