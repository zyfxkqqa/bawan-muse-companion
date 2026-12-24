import {
  createContext, useCallback, useContext, useEffect, useRef, useState,
  type ReactNode,
} from "react";

// 全站共享 UI：完整图（不裁主体）、全屏查看器（捏合缩放/平移/左右滑动）、
// App 级常驻播放器（切页签不断播）、骨架与空状态。

export function FitImage({
  src, alt, className = "", imgClassName = "",
}: {
  src: string; alt: string; className?: string; imgClassName?: string;
}) {
  return (
    <span className={`relative block overflow-hidden bg-[#e9e2d6] dark:bg-[#2a2723] ${className}`}>
      <img src={src} alt="" aria-hidden loading="lazy"
        className="absolute inset-0 h-full w-full scale-110 object-cover opacity-45 blur-xl" />
      <img src={src} alt={alt} loading="lazy"
        className={`relative h-full w-full object-contain ${imgClassName}`} />
    </span>
  );
}

export function Skeleton({ label = "加载中" }: { label?: string }) {
  return (
    <div role="status" aria-label={label} className="pt-4">
      <div className="h-44 animate-pulse rounded-[var(--radius)] bg-[var(--border)]/60" />
      <div className="mt-3 h-4 w-2/3 animate-pulse rounded bg-[var(--border)]/60" />
      <div className="mt-2 h-4 w-1/2 animate-pulse rounded bg-[var(--border)]/60" />
      <span className="sr-only">{label}…</span>
    </div>
  );
}

export function EmptyState({ text, actionLabel, onAction }: {
  text: string; actionLabel?: string; onAction?: () => void;
}) {
  return (
    <div className="mt-6 rounded-[var(--radius)] border border-dashed border-[var(--border)] px-5 py-8 text-center">
      <p className="text-sm text-[var(--dim)]">{text}</p>
      {actionLabel && onAction && (
        <button type="button" onClick={onAction}
          className="mt-3 rounded-full bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--on-accent)]">
          {actionLabel}
        </button>
      )}
    </div>
  );
}

export type LightboxItem = { src: string; title: string; note?: string };

export function Lightbox({
  items, index, onIndex, onClose, footer,
}: {
  items: LightboxItem[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
  footer?: (item: LightboxItem, i: number) => ReactNode;
}) {
  const [scale, setScale] = useState(1);
  const [tx, setTx] = useState(0);
  const [ty, setTy] = useState(0);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{
    startDist: number; startScale: number; startX: number; startY: number;
    startTx: number; startTy: number; moved: boolean;
  } | null>(null);
  const item = items[index];

  const reset = useCallback(() => { setScale(1); setTx(0); setTy(0); }, []);
  useEffect(() => { reset(); }, [index, reset]);

  const step = useCallback((d: number) => {
    const next = index + d;
    if (next >= 0 && next < items.length) onIndex(next);
  }, [index, items.length, onIndex]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowLeft") step(-1);
      if (e.key === "ArrowRight") step(1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, step]);

  if (!item) return null;

  const dist = () => {
    const pts = [...pointers.current.values()];
    if (pts.length < 2) return 0;
    const [a, b] = pts as [{ x: number; y: number }, { x: number; y: number }];
    return Math.hypot(a.x - b.x, a.y - b.y);
  };

  return (
    <div role="dialog" aria-modal="true" aria-label={`全屏查看${item.title}`}
      className="fixed inset-0 z-40 flex flex-col bg-black/95 text-white">
      <div className="flex items-center justify-between gap-3 px-4 pb-2 pt-safe">
        <p className="min-w-0 truncate text-sm font-medium">{item.title}</p>
        <span className="shrink-0 text-xs text-white/70">{index + 1} / {items.length}</span>
        <button type="button" aria-label="关闭全屏查看" onClick={onClose}
          className="shrink-0 rounded-full bg-white/10 px-3 py-1.5 text-sm">关闭 ✕</button>
      </div>

      <div className="relative min-h-0 flex-1 touch-none overflow-hidden"
        onPointerDown={(e) => {
          (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
          pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          gesture.current = {
            startDist: dist(), startScale: scale,
            startX: e.clientX, startY: e.clientY,
            startTx: tx, startTy: ty, moved: false,
          };
        }}
        onPointerMove={(e) => {
          if (!pointers.current.has(e.pointerId) || !gesture.current) return;
          pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          const g = gesture.current;
          if (pointers.current.size >= 2 && g.startDist > 0) {
            const next = Math.min(4, Math.max(1, g.startScale * dist() / g.startDist));
            setScale(next);
            if (next === 1) { setTx(0); setTy(0); }
            g.moved = true;
          } else if (scale > 1) {
            setTx(g.startTx + e.clientX - g.startX);
            setTy(g.startTy + e.clientY - g.startY);
            g.moved = true;
          }
        }}
        onPointerUp={(e) => {
          const g = gesture.current;
          pointers.current.delete(e.pointerId);
          if (g && scale === 1 && pointers.current.size === 0) {
            const dx = e.clientX - g.startX;
            if (Math.abs(dx) > 56) step(dx < 0 ? 1 : -1);
          }
          if (pointers.current.size === 0) gesture.current = null;
        }}
        onPointerCancel={(e) => {
          pointers.current.delete(e.pointerId);
          if (pointers.current.size === 0) gesture.current = null;
        }}
        onDoubleClick={() => {
          if (scale > 1) reset(); else setScale(2);
        }}
        onWheel={(e) => {
          const next = Math.min(4, Math.max(1, scale - e.deltaY * 0.002));
          setScale(next);
          if (next === 1) { setTx(0); setTy(0); }
        }}>
        <img src={item.src} alt={item.title} draggable={false}
          className="h-full w-full select-none object-contain"
          style={{
            transform: `translate(${tx}px, ${ty}px) scale(${scale})`,
            transition: pointers.current.size ? "none" : "transform .18s ease",
          }} />
        {items.length > 1 && (
          <>
            <button type="button" aria-label="上一张" disabled={index <= 0}
              onClick={() => step(-1)}
              className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-white/12 px-3 py-2 text-lg disabled:opacity-30">‹</button>
            <button type="button" aria-label="下一张" disabled={index + 1 >= items.length}
              onClick={() => step(1)}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-white/12 px-3 py-2 text-lg disabled:opacity-30">›</button>
          </>
        )}
      </div>

      <div className="px-4 pb-safe">
        {item.note && (
          <p className="max-h-20 overflow-y-auto pb-2 text-sm leading-relaxed text-white/85">{item.note}</p>
        )}
        {footer?.(item, index)}
        <div className="flex items-center justify-center gap-2 py-3">
          <button type="button" aria-label="缩小图片"
            onClick={() => { const n = Math.max(1, scale - 0.5); setScale(n); if (n === 1) { setTx(0); setTy(0); } }}
            className="rounded-full bg-white/10 px-3.5 py-1.5 text-sm">− 缩小</button>
          <span className="min-w-14 text-center text-xs text-white/70">{Math.round(scale * 100)}%</span>
          <button type="button" aria-label="放大图片"
            onClick={() => setScale(Math.min(4, scale + 0.5))}
            className="rounded-full bg-white/10 px-3.5 py-1.5 text-sm">＋ 放大</button>
          <button type="button" aria-label="还原图片大小" onClick={reset}
            className="rounded-full bg-white/10 px-3.5 py-1.5 text-sm">还原</button>
        </div>
        <p className="pb-2 text-center text-[11px] text-white/45">
          原图比例完整显示 · 捏合缩放 · 放大后拖动平移 · 左右滑动翻页
        </p>
      </div>
    </div>
  );
}

// ---- App 级常驻播放器 ----
export type Track = { id: string; title: string; subtitle?: string; src: string };
type PlayerCtx = {
  track: Track | null;
  playing: boolean;
  play: (t: Track) => void;
  toggle: (t: Track) => void;
};
const PlayerContext = createContext<PlayerCtx>({
  track: null, playing: false, play: () => {}, toggle: () => {},
});
export const usePlayer = () => useContext(PlayerContext);

function fmtSec(s: number): string {
  if (!Number.isFinite(s) || s < 0) return "0:00";
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
}

export function PlayerProvider({ children }: { children: ReactNode }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [track, setTrack] = useState<Track | null>(null);
  const [playing, setPlaying] = useState(false);
  const [cur, setCur] = useState(0);
  const [dur, setDur] = useState(0);

  const play = useCallback((t: Track) => {
    setTrack(t);
    requestAnimationFrame(() => {
      const a = audioRef.current;
      if (!a) return;
      if (a.src !== t.src) a.src = t.src;
      void a.play().catch(() => setPlaying(false));
    });
  }, []);
  const toggle = useCallback((t: Track) => {
    const a = audioRef.current;
    if (track?.id === t.id && a) {
      if (a.paused) void a.play().catch(() => {});
      else a.pause();
    } else {
      play(t);
    }
  }, [track, play]);

  return (
    <PlayerContext.Provider value={{ track, playing, play, toggle }}>
      {children}
      <audio ref={audioRef} preload="metadata"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onTimeUpdate={(e) => setCur(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => setDur(e.currentTarget.duration || 0)} />
      {track && (
        <>
          <div aria-hidden className="h-[76px]" />
          <div role="region" aria-label="常驻播放器"
            className="fixed inset-x-0 bottom-0 z-30 border-t border-[var(--border)] bg-[var(--surface)]/97 pb-safe backdrop-blur">
            <div className="mx-auto flex w-full max-w-3xl items-center gap-3 px-4 py-2.5">
              <button type="button"
                aria-label={playing ? `暂停${track.title}` : `播放${track.title}`}
                aria-pressed={playing}
                onClick={() => toggle(track)}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-base text-[var(--on-accent)]">
                {playing ? "❚❚" : "▶"}
              </button>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">
                  {track.title}
                  {track.subtitle && (
                    <span className="ml-2 text-xs font-normal text-[var(--dim)]">{track.subtitle}</span>
                  )}
                  <span className="ml-2 text-xs font-normal" style={{ color: "var(--accent)" }}>
                    {playing ? "播放中" : "已暂停"}
                  </span>
                </p>
                <div className="mt-1 flex items-center gap-2">
                  <span className="text-[11px] tabular-nums text-[var(--dim)]">{fmtSec(cur)}</span>
                  <input type="range" aria-label="播放进度" min={0}
                    max={dur > 0 ? dur : 0} step={0.1} value={Math.min(cur, dur || 0)}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (audioRef.current) audioRef.current.currentTime = v;
                      setCur(v);
                    }}
                    className="h-1 min-w-0 flex-1 accent-[var(--accent)]" />
                  <span className="text-[11px] tabular-nums text-[var(--dim)]">{fmtSec(dur)}</span>
                </div>
              </div>
              <button type="button" aria-label="关闭播放器"
                onClick={() => { audioRef.current?.pause(); setTrack(null); setPlaying(false); }}
                className="shrink-0 rounded-full px-2 py-1 text-[var(--dim)]">✕</button>
            </div>
          </div>
        </>
      )}
    </PlayerContext.Provider>
  );
}

export function PlayButton({ track, label, playLabel = "试听" }: {
  track: Track; label: string; playLabel?: string;
}) {
  const player = usePlayer();
  const active = player.track?.id === track.id;
  return (
    <button type="button" aria-label={label} aria-pressed={active && player.playing}
      onClick={() => player.toggle(track)}
      className={`rounded-full px-3.5 py-1.5 text-sm ${active
        ? "bg-[var(--accent)] font-medium text-[var(--on-accent)]"
        : "border border-[var(--border)] bg-[var(--surface)]"}`}>
      {active && player.playing ? "❚❚ 暂停" : `▶ ${playLabel}`}
    </button>
  );
}
