import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "../api";
import { btnGhost, btnPrimary, h2 } from "../ui";
import { EmptyState, FitImage, Lightbox, Skeleton } from "../shared-ui";
import {
  ConfirmButton, FormShell, ImagePick, SwitchRow, TextField, errMsg,
  type PickedImage,
} from "../edit-ui";

type Outfit = ApiResponse<typeof api, "wardrobe_list">["outfits"][number];
type LibraryItem = ApiResponse<typeof api, "wardrobe_list">["library"][number];

function Tags({ outfit, max = 4 }: { outfit: Outfit; max?: number }) {
  const tags = [
    ...(outfit.isCurrent ? ["当前穿着"] : []),
    ...(outfit.isDefault ? ["常服"] : []),
    ...(outfit.praised ? ["主人夸过"] : []),
    ...(outfit.occasion ? [outfit.occasion] : []),
  ].slice(0, max);
  return (
    <p className="flex flex-wrap gap-1.5 text-xs">
      {tags.map((t) => (
        <span key={t}
          className={t === "当前穿着"
            ? "rounded-full bg-[var(--accent)] px-2 py-0.5 text-[var(--on-accent)]"
            : "rounded-full border border-[var(--border)] px-2 py-0.5 text-[var(--dim)]"}>
          {t}
        </span>
      ))}
    </p>
  );
}

function FavButton({ active, label, disabled, onClick }: {
  active: boolean; label: string; disabled: boolean; onClick: () => void;
}) {
  return (
    <button type="button" aria-label={label} aria-pressed={active} disabled={disabled}
      onClick={(e) => { e.stopPropagation(); onClick(); }}
      className="shrink-0 rounded-full px-2 py-1 text-lg leading-none disabled:opacity-40"
      style={{ color: active ? "var(--accent)" : "var(--dim)" }}>
      {active ? "♥" : "♡"}
    </button>
  );
}


function OutfitForm({ outfit, onClose, onDone }: {
  outfit: Outfit | null; onClose: () => void; onDone: (msg: string) => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(outfit?.name ?? "");
  const [pieces, setPieces] = useState(outfit?.pieces ?? "");
  const [occasion, setOccasion] = useState(outfit?.occasion ?? "");
  const [note, setNote] = useState(outfit?.note ?? "");
  const [praised, setPraised] = useState(outfit?.praised ?? false);
  const [isDefault, setIsDefault] = useState(outfit?.isDefault ?? false);
  const [picked, setPicked] = useState<PickedImage | null>(null);
  const [feedback, setFeedback] = useState("");
  const save = useMutation({
    mutationFn: () => api.outfit_save({
      ...(outfit ? { id: outfit.id } : {}),
      name: name.trim(), pieces: pieces.trim(), occasion: occasion.trim(),
      note: note.trim(), praised, isDefault,
      ...(picked ? { image: { dataBase64: picked.dataBase64, mimeType: picked.mimeType } } : {}),
    }),
    onSuccess: () => {
      onDone(outfit ? `已保存服装「${name.trim()}」` : `已收录服装「${name.trim()}」`);
      onClose();
    },
    onError: (e) => setFeedback(errMsg(e, "保存失败")),
    onSettled: () => {
      for (const key of ["wardrobe-list", "home-summary", "backup-detail"]) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
    },
  });
  return (
    <FormShell title={outfit ? `编辑服装${outfit.name}` : "收录一套服装"} onClose={onClose}>
      <TextField label="服装名称" value={name} onChange={setName} />
      <TextField label="穿搭组成" value={pieces} onChange={setPieces} textarea rows={2} />
      <TextField label="适合场景 / 标签" value={occasion} onChange={setOccasion} placeholder="如：日常 / 约会 / 工作" />
      <TextField label="氛围备注" value={note} onChange={setNote} textarea rows={2} />
      <div className="divide-y divide-[var(--border)]">
        <SwitchRow label="主人夸过" checked={praised} onChange={setPraised} />
        <SwitchRow label="常服" desc="设为常服后原来的常服自动取消" checked={isDefault} onChange={setIsDefault} />
      </div>
      <ImagePick label="服装图片（完整显示不裁）" picked={picked} onPick={setPicked}
        currentUrl={outfit?.imageUrl} />
      {feedback && <p role="alert" className="text-sm" style={{ color: "var(--bad)" }}>{feedback}</p>}
      <button type="button" disabled={save.isPending} className={btnPrimary}
        onClick={() => {
          if (!name.trim()) { setFeedback("先填服装名称"); return; }
          save.mutate();
        }}>
        {save.isPending ? "保存中…" : outfit ? "保存服装" : "收录这套服装"}
      </button>
    </FormShell>
  );
}

function LibraryForm({ item, onClose, onDone }: {
  item: LibraryItem | null; onClose: () => void; onDone: (msg: string) => void;
}) {
  const queryClient = useQueryClient();
  const [type, setType] = useState(item?.type ?? "");
  const [name, setName] = useState(item?.name ?? "");
  const [note, setNote] = useState(item?.note ?? "");
  const [tags, setTags] = useState((item?.tags ?? []).join("、"));
  const [picked, setPicked] = useState<PickedImage | null>(null);
  const [feedback, setFeedback] = useState("");
  const save = useMutation({
    mutationFn: () => api.library_save({
      ...(item ? { id: item.id } : {}),
      type: type.trim(), name: name.trim(), note: note.trim(),
      tags: tags.split(/[、,，/]/).map((t) => t.trim()).filter(Boolean),
      ...(picked ? { image: { dataBase64: picked.dataBase64, mimeType: picked.mimeType } } : {}),
    }),
    onSuccess: () => {
      onDone(item ? `已保存单品「${name.trim()}」` : `已新增单品「${name.trim()}」`);
      onClose();
    },
    onError: (e) => setFeedback(errMsg(e, "保存失败")),
    onSettled: () => {
      for (const key of ["wardrobe-list", "home-summary", "backup-detail"]) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
    },
  });
  return (
    <FormShell title={item ? `编辑单品${item.name}` : "新增资产单品"} onClose={onClose}>
      <TextField label="类型" value={type} onChange={setType} placeholder="如：上衣 / 裙子 / 鞋" />
      <TextField label="名称" value={name} onChange={setName} />
      <TextField label="备注" value={note} onChange={setNote} textarea rows={2} />
      <TextField label="标签（用、分隔）" value={tags} onChange={setTags} />
      <ImagePick label="单品图片（完整显示不裁）" picked={picked} onPick={setPicked}
        currentUrl={item?.imageUrl} />
      {feedback && <p role="alert" className="text-sm" style={{ color: "var(--bad)" }}>{feedback}</p>}
      <button type="button" disabled={save.isPending} className={btnPrimary}
        onClick={() => {
          if (!type.trim() || !name.trim()) { setFeedback("类型和名称都要填"); return; }
          save.mutate();
        }}>
        {save.isPending ? "保存中…" : item ? "保存单品" : "新增单品"}
      </button>
    </FormShell>
  );
}

export default function WardrobeTab({ onGoBackup }: { onGoBackup: () => void }) {
  const queryClient = useQueryClient();
  const [notice, setNotice] = useState("");
  const [segment, setSegment] = useState<"outfits" | "library">("outfits");
  const [filter, setFilter] = useState("全部");
  const [detailId, setDetailId] = useState<number | null>(null);
  const [libraryDetailId, setLibraryDetailId] = useState<number | null>(null);
  const [lightbox, setLightbox] = useState<{ kind: "outfit" | "library"; id: number } | null>(null);
  const [outfitForm, setOutfitForm] = useState<{ outfit: Outfit | null } | null>(null);
  const [libraryForm, setLibraryForm] = useState<{ item: LibraryItem | null } | null>(null);
  const q = useQuery({ queryKey: ["wardrobe-list"], queryFn: () => api.wardrobe_list({}) });
  const invalidate = () => {
    for (const key of ["wardrobe-list", "home-summary", "character-get"]) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
  };
  const setCurrent = useMutation({
    mutationFn: (id: number) => api.wardrobe_set_current({ id }),
    onSuccess: (r) => setNotice(`当前穿着已换成「${r.name}」，首屏与网格徽标已同步`),
    onError: (e) => setNotice(e instanceof Error ? e.message : "切换失败"),
    onSettled: invalidate,
  });
  const toggleFavorite = useMutation({
    mutationFn: (id: number) => api.wardrobe_toggle_favorite({ id }),
    onSuccess: (r) => setNotice(r.isFavorite ? "已收藏这一套" : "已取消收藏"),
    onError: (e) => setNotice(e instanceof Error ? e.message : "收藏切换失败"),
    onSettled: invalidate,
  });

  const deleteOutfit = useMutation({
    mutationFn: (id: number) => api.outfit_delete({ id }),
    onSuccess: (r) => {
      setDetailId(null);
      setNotice(r.promoted
        ? `已删除这套服装，当前穿着自动换成「${r.promoted}」`
        : "已删除这套服装");
    },
    onError: (e) => setNotice(errMsg(e, "删除失败")),
    onSettled: invalidate,
  });
  const generateLibrary = useMutation({
    mutationFn: (id: number) => api.library_generate_image({ id }),
    onSuccess: () => setNotice("已生成白底图，单品完整显示"),
    onError: (e) => setNotice(errMsg(e, "白底图生成失败，再点一次重试")),
    onSettled: invalidate,
  });
  const deleteLibrary = useMutation({
    mutationFn: (id: number) => api.library_delete({ id }),
    onSuccess: () => { setLibraryDetailId(null); setNotice("已删除这件单品"); },
    onError: (e) => setNotice(errMsg(e, "删除失败")),
    onSettled: invalidate,
  });

  const outfits = q.data?.outfits ?? [];
  const library = q.data?.library ?? [];
  const current = outfits.find((o) => o.isCurrent) ?? outfits[0];
  const detail = outfits.find((o) => o.id === detailId);
  const libraryDetail = library.find((i) => i.id === libraryDetailId);
  const busy = setCurrent.isPending || toggleFavorite.isPending;

  const filters = useMemo(() => {
    const occasions = [...new Set(outfits.map((o) => o.occasion).filter(Boolean))];
    return ["全部", "收藏", "主人夸过", ...occasions];
  }, [outfits]);
  const shown = outfits.filter((o) =>
    filter === "全部" ? true
    : filter === "收藏" ? o.isFavorite
    : filter === "主人夸过" ? o.praised
    : o.occasion === filter);

  const lightboxItems = lightbox?.kind === "outfit"
    ? outfits.filter((o) => o.imageUrl).map((o) => ({
        src: o.imageUrl ?? "", title: o.name,
        note: `${o.pieces}${o.note ? ` · ${o.note}` : ""}`,
      }))
    : library.filter((i) => i.imageUrl).map((i) => ({
        src: i.imageUrl ?? "", title: i.name,
        note: `${i.type}${i.note ? ` · ${i.note}` : ""}`,
      }));
  const lightboxIndex = lightbox == null ? -1
    : lightbox.kind === "outfit"
      ? outfits.filter((o) => o.imageUrl).findIndex((o) => o.id === lightbox.id)
      : library.filter((i) => i.imageUrl).findIndex((i) => i.id === lightbox.id);

  return (
    <section aria-label="衣橱" className="min-w-0 px-5 pt-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className={h2}>衣橱</h2>
        <span className="text-xs text-[var(--dim)]">
          {outfits.length} 套 · 收藏 {outfits.filter((o) => o.isFavorite).length}
          {" "}· 夸过 {outfits.filter((o) => o.praised).length}
        </span>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
      <div className="inline-flex rounded-full border border-[var(--border)] bg-[var(--surface)] p-1"
        role="group" aria-label="衣橱分段">
        {([["outfits", `服装 ${outfits.length}`], ["library", `资产库 ${library.length}`]] as const)
          .map(([key, label]) => (
            <button key={key} type="button" aria-pressed={segment === key}
              onClick={() => setSegment(key)}
              className={`rounded-full px-4 py-1.5 text-sm transition-colors ${segment === key
                ? "bg-[var(--accent)] font-medium text-[var(--on-accent)]"
                : "text-[var(--dim)]"}`}>
              {label}
            </button>
          ))}
      </div>
      {segment === "outfits" ? (
        <button type="button" className={btnPrimary}
          onClick={() => setOutfitForm({ outfit: null })}>
          ＋ 收录服装
        </button>
      ) : (
        <button type="button" className={btnPrimary}
          onClick={() => setLibraryForm({ item: null })}>
          ＋ 新增单品
        </button>
      )}
      </div>

      {q.isPending && <Skeleton label="加载衣橱" />}
      {q.error && (
        <p role="alert" className="pt-4 text-sm" style={{ color: "var(--bad)" }}>
          加载失败：{q.error instanceof Error ? q.error.message : "未知错误"}
        </p>
      )}
      {notice && <p role="status" className="pt-3 text-sm" style={{ color: "var(--ok)" }}>{notice}</p>}

      {segment === "outfits" && (
        <>
          {!q.isPending && outfits.length === 0 && (
            <EmptyState text="衣橱尚未导入，去「备份」页导入核心域。"
              actionLabel="去备份页导入" onAction={onGoBackup} />
          )}

          {current && (
            <article aria-label="当前穿着"
              className="mt-4 grid overflow-hidden rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] md:grid-cols-[42%_58%]">
              <button type="button" aria-label={`全屏查看当前穿着${current.name}`}
                onClick={() => current.imageUrl && setLightbox({ kind: "outfit", id: current.id })}
                className="block min-w-0">
                {current.imageUrl ? (
                  <FitImage src={current.imageUrl} alt={`穿着${current.name}（头到脚完整）`}
                    className="aspect-[4/5] max-h-[52vh] w-full md:max-h-none" />
                ) : (
                  <span className="flex aspect-[4/5] w-full items-center justify-center text-sm text-[var(--dim)]">暂无图片</span>
                )}
              </button>
              <div className="flex min-w-0 flex-col p-5">
                <p className="text-xs font-medium tracking-wide" style={{ color: "var(--accent)" }}>
                  当前穿着
                </p>
                <div className="mt-1 flex items-start justify-between gap-2">
                  <h3 className="font-serif-d text-xl font-semibold leading-snug">{current.name}</h3>
                  <FavButton active={current.isFavorite} disabled={busy}
                    label={`${current.isFavorite ? "取消收藏" : "收藏"}服装${current.name}`}
                    onClick={() => toggleFavorite.mutate(current.id)} />
                </div>
                <div className="mt-2.5"><Tags outfit={current} /></div>
                <dl className="mt-4 space-y-3 text-sm leading-relaxed">
                  <div>
                    <dt className="text-xs text-[var(--dim)]">穿搭组成</dt>
                    <dd className="mt-0.5">{current.pieces || "—"}</dd>
                  </div>
                  {current.note && (
                    <div>
                      <dt className="text-xs text-[var(--dim)]">氛围备注</dt>
                      <dd className="mt-0.5 text-[var(--dim)]">{current.note}</dd>
                    </div>
                  )}
                  <div>
                    <dt className="text-xs text-[var(--dim)]">适合场景 / 状态</dt>
                    <dd className="mt-0.5">
                      {current.occasion || "日常"}
                      {current.isDefault ? " · 常服" : ""}
                      {current.praised ? " · 主人夸过" : ""}
                      {current.isFavorite ? " · 已收藏" : ""}
                    </dd>
                  </div>
                </dl>
                <div className="mt-auto flex flex-wrap gap-2 pt-5">
                  <button type="button"
                    onClick={() => current.imageUrl && setLightbox({ kind: "outfit", id: current.id })}
                    className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm">
                    查看大图
                  </button>
                  <button type="button" onClick={() => setDetailId(current.id)}
                    className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm">
                    查看详情
                  </button>
                </div>
              </div>
            </article>
          )}

          {outfits.length > 0 && (
            <>
              <div className="mt-7 flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-serif-d text-base font-semibold">全部服装</h3>
                <span className="text-xs text-[var(--dim)]">{shown.length} 套</span>
              </div>
              <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="服装筛选">
                {filters.map((f) => (
                  <button key={f} type="button" aria-pressed={filter === f}
                    onClick={() => setFilter(f)}
                    className={`rounded-full px-3.5 py-1.5 text-sm transition-colors ${filter === f
                      ? "bg-[var(--accent)] font-medium text-[var(--on-accent)]"
                      : "border border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"}`}>
                    {f}
                  </button>
                ))}
              </div>
              {shown.length === 0 ? (
                <EmptyState text="这个筛选下暂无服装，换个筛选看看。" />
              ) : (
                <ul className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-3" aria-label="全部服装">
                  {shown.map((o) => (
                    <li key={o.id} className="min-w-0">
                      <article
                        className="overflow-hidden rounded-[var(--radius)] border bg-[var(--surface)]"
                        style={{ borderColor: o.isCurrent ? "var(--accent)" : "var(--border)" }}>
                        <button type="button" onClick={() => setDetailId(o.id)}
                          aria-label={`查看服装详情${o.name}${o.isCurrent ? "（当前穿着）" : ""}`}
                          aria-pressed={detailId === o.id}
                          className="relative block w-full text-left">
                          {o.imageUrl ? (
                            <FitImage src={o.imageUrl} alt={`穿着${o.name}（完整）`}
                              className="aspect-[4/5] w-full" />
                          ) : (
                            <span className="flex aspect-[4/5] w-full items-center justify-center text-xs text-[var(--dim)]">无图</span>
                          )}
                          {o.isCurrent && (
                            <span className="absolute left-2 top-2 rounded-full bg-[var(--accent)] px-2 py-0.5 text-[11px] font-medium text-[var(--on-accent)]">
                              当前穿着
                            </span>
                          )}
                        </button>
                        <div className="p-3">
                          <div className="flex items-start justify-between gap-1">
                            <p className="min-w-0 truncate text-sm font-medium" title={o.name}>{o.name}</p>
                            <FavButton active={o.isFavorite} disabled={busy}
                              label={`${o.isFavorite ? "取消收藏" : "收藏"}服装${o.name}`}
                              onClick={() => toggleFavorite.mutate(o.id)} />
                          </div>
                          <div className="mt-1.5"><Tags outfit={o} max={2} /></div>
                        </div>
                      </article>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </>
      )}

      {segment === "library" && (
        <>
          {!q.isPending && library.length === 0 && (
            <EmptyState text="资产库暂无单品，去「备份」页导入核心域。"
              actionLabel="去备份页导入" onAction={onGoBackup} />
          )}
          {library.length > 0 && (
            <ul className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-3" aria-label="衣橱资产库">
              {library.map((item) => (
                <li key={item.id} className="min-w-0">
                  <article className="overflow-hidden rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)]">
                    <button type="button" onClick={() => setLibraryDetailId(item.id)}
                      aria-label={`查看资产详情${item.name}`}
                      className="block w-full text-left">
                      {item.imageUrl ? (
                        <FitImage src={item.imageUrl} alt={`${item.name}资产图（完整）`}
                          className="aspect-[4/5] w-full" />
                      ) : (
                        <span className="flex aspect-[4/5] w-full items-center justify-center px-3 text-center text-xs text-[var(--dim)]">
                          暂无资产图
                        </span>
                      )}
                    </button>
                    <div className="p-3">
                      <p className="truncate text-sm font-medium" title={item.name}>{item.name}</p>
                      <p className="mt-0.5 truncate text-xs text-[var(--dim)]">
                        {item.type}{item.tags.length ? ` · ${item.tags.join(" / ")}` : ""}
                      </p>
                    </div>
                  </article>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {/* 服装详情抽屉 */}
      {detail && (
        <div role="dialog" aria-modal="true" aria-label={`服装详情${detail.name}`}
          className="fixed inset-0 z-30 flex items-end justify-center bg-black/55 sm:items-stretch sm:justify-end"
          onClick={() => setDetailId(null)}>
          <article
            className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-[var(--radius)] bg-[var(--surface)] pb-safe sm:h-full sm:max-h-none sm:w-[440px] sm:rounded-none"
            onClick={(e) => e.stopPropagation()}>
            {detail.imageUrl && (
              <button type="button" aria-label={`全屏查看服装${detail.name}`}
                onClick={() => setLightbox({ kind: "outfit", id: detail.id })}
                className="block w-full">
                <FitImage src={detail.imageUrl} alt={`穿着${detail.name}（完整）`}
                  className="aspect-[4/5] max-h-[56vh] w-full" />
              </button>
            )}
            <div className="p-5">
              <div className="flex items-start justify-between gap-2">
                <h3 className="font-serif-d text-lg font-semibold leading-snug">{detail.name}</h3>
                <button type="button" aria-label="关闭服装详情" onClick={() => setDetailId(null)}
                  className="shrink-0 rounded-full px-2 py-1 text-[var(--dim)]">✕</button>
              </div>
              <div className="mt-2.5"><Tags outfit={detail} /></div>
              <dl className="mt-4 space-y-3 text-sm leading-relaxed">
                <div><dt className="text-xs text-[var(--dim)]">穿搭组成</dt><dd className="mt-0.5">{detail.pieces || "—"}</dd></div>
                {detail.note && (
                  <div><dt className="text-xs text-[var(--dim)]">氛围备注</dt><dd className="mt-0.5 text-[var(--dim)]">{detail.note}</dd></div>
                )}
                <div><dt className="text-xs text-[var(--dim)]">适合场景</dt><dd className="mt-0.5">{detail.occasion || "日常"}</dd></div>
              </dl>
              <div className="mt-5 flex flex-wrap gap-2">
                {!detail.isCurrent && (
                  <button type="button" disabled={busy}
                    onClick={() => setCurrent.mutate(detail.id)} className={btnPrimary}>
                    {setCurrent.isPending ? "换装中…" : "换上这一套"}
                  </button>
                )}
                {detail.isCurrent && (
                  <span className="rounded-full bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--on-accent)]">
                    正在穿着
                  </span>
                )}
                <button type="button" disabled={busy} aria-pressed={detail.isFavorite}
                  onClick={() => toggleFavorite.mutate(detail.id)}
                  className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm">
                  {detail.isFavorite ? "♥ 已收藏" : "♡ 收藏"}
                </button>
                {detail.imageUrl && (
                  <button type="button"
                    onClick={() => setLightbox({ kind: "outfit", id: detail.id })}
                    className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm">
                    全屏大图
                  </button>
                )}
                <button type="button" className={btnGhost}
                  onClick={() => setOutfitForm({ outfit: detail })}>
                  编辑服装
                </button>
                <ConfirmButton label="删除服装" confirmLabel="确认删除这套服装"
                  disabled={deleteOutfit.isPending}
                  onConfirm={() => deleteOutfit.mutate(detail.id)} />
              </div>
            </div>
          </article>
        </div>
      )}

      {/* 资产详情抽屉 */}
      {libraryDetail && (
        <LibraryDetail item={libraryDetail} onClose={() => setLibraryDetailId(null)}
          onZoom={() => setLightbox({ kind: "library", id: libraryDetail.id })}
          onEdit={() => setLibraryForm({ item: libraryDetail })}
          onDelete={() => deleteLibrary.mutate(libraryDetail.id)}
          deleting={deleteLibrary.isPending}
          onGenerate={() => generateLibrary.mutate(libraryDetail.id)}
          generating={generateLibrary.isPending} />
      )}

      {outfitForm && (
        <OutfitForm outfit={outfitForm.outfit}
          onClose={() => setOutfitForm(null)} onDone={setNotice} />
      )}
      {libraryForm && (
        <LibraryForm item={libraryForm.item}
          onClose={() => setLibraryForm(null)} onDone={setNotice} />
      )}

      {lightbox && lightboxIndex >= 0 && (
        <Lightbox items={lightboxItems} index={lightboxIndex}
          onIndex={(i) => {
            const pool = lightbox.kind === "outfit"
              ? outfits.filter((o) => o.imageUrl) : library.filter((x) => x.imageUrl);
            const next = pool[i];
            if (next) setLightbox({ kind: lightbox.kind, id: next.id });
          }}
          onClose={() => setLightbox(null)} />
      )}
    </section>
  );
}

function LibraryDetail({ item, onClose, onZoom, onEdit, onDelete, deleting, onGenerate, generating }: {
  item: LibraryItem; onClose: () => void; onZoom: () => void;
  onEdit: () => void; onDelete: () => void; deleting: boolean;
  onGenerate: () => void; generating: boolean;
}) {
  return (
    <div role="dialog" aria-modal="true" aria-label={`资产详情${item.name}`}
      className="fixed inset-0 z-30 flex items-end justify-center bg-black/55 sm:items-stretch sm:justify-end"
      onClick={onClose}>
      <article
        className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-[var(--radius)] bg-[var(--surface)] pb-safe sm:h-full sm:max-h-none sm:w-[440px] sm:rounded-none"
        onClick={(e) => e.stopPropagation()}>
        {item.imageUrl ? (
          <button type="button" aria-label={`全屏查看资产${item.name}`} onClick={onZoom}
            className="block w-full">
            <FitImage src={item.imageUrl} alt={`${item.name}资产图（完整）`}
              className="aspect-[4/5] max-h-[56vh] w-full" />
          </button>
        ) : (
          <div className="flex aspect-[4/5] max-h-[40vh] w-full items-center justify-center text-sm text-[var(--dim)]">
            暂无资产图
          </div>
        )}
        <div className="p-5">
          <div className="flex items-start justify-between gap-2">
            <h3 className="font-serif-d text-lg font-semibold leading-snug">{item.name}</h3>
            <button type="button" aria-label="关闭资产详情" onClick={onClose}
              className="shrink-0 rounded-full px-2 py-1 text-[var(--dim)]">✕</button>
          </div>
          <p className="mt-2 flex flex-wrap gap-1.5 text-xs">
            <span className="rounded-full border border-[var(--border)] px-2 py-0.5 text-[var(--dim)]">{item.type}</span>
            {item.tags.map((t) => (
              <span key={t} className="rounded-full border border-[var(--border)] px-2 py-0.5 text-[var(--dim)]">{t}</span>
            ))}
          </p>
          {item.note && <p className="mt-3 text-sm leading-relaxed text-[var(--dim)]">{item.note}</p>}
          <div className="mt-5 flex flex-wrap gap-2">
            {item.imageUrl && (
              <button type="button" onClick={onZoom}
                className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm">
                全屏大图
              </button>
            )}
            <button type="button" disabled={generating} className={btnGhost}
              aria-label={`${item.imageUrl ? "重新生成" : "自动生成"}白底图${item.name}`}
              onClick={onGenerate}>
              {generating ? "生成白底图中…" : item.imageUrl ? "重新生成白底图" : "自动生成白底图"}
            </button>
            <button type="button" className={btnGhost} onClick={onEdit}>编辑单品</button>
            <ConfirmButton label="删除单品" confirmLabel="确认删除这件单品"
              disabled={deleting} onConfirm={onDelete} />
          </div>
        </div>
      </article>
    </div>
  );
}
