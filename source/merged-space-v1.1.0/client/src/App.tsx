import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api } from "./api";
import { backfillThumbnailsOnFirstLoad } from "./thumbs";
import { PlayerProvider, Skeleton } from "./shared-ui";
import type { TabKey } from "./tabs/ProfileTab";
import type { BackupOp, CoreOp, MediaOp, PerfInfo, PilotOp } from "./tabs/BackupTab";

// 页签懒加载（源码分模块；构建器当前内联为单 bundle，见备份页性能说明）
const ProfileTab = lazy(() => import("./tabs/ProfileTab"));
const VoiceTab = lazy(() => import("./tabs/VoiceTab"));
const WardrobeTab = lazy(() => import("./tabs/WardrobeTab"));
const AlbumTab = lazy(() => import("./tabs/AlbumTab"));
const ScenesTab = lazy(() => import("./tabs/ScenesTab"));
const StoryTab = lazy(() => import("./tabs/StoryTab"));
const BackupTab = lazy(() => import("./tabs/BackupTab"));

const TABS: { key: TabKey; label: string }[] = [
  { key: "profile", label: "角色面板" },
  { key: "voice", label: "声音" },
  { key: "wardrobe", label: "衣橱" },
  { key: "album", label: "相册" },
  { key: "scenes", label: "场景" },
  { key: "story", label: "故事" },
  { key: "backup", label: "备份" },
];
const TAB_LABEL: Record<TabKey, string> = {
  profile: "角色面板", voice: "声音", wardrobe: "衣橱", album: "相册",
  scenes: "场景", story: "故事", backup: "备份",
};

// 页签写 URL hash（#tab=album），刷新/重开回到原页签
function tabFromHash(): TabKey {
  const m = window.location.hash.match(/tab=([a-z]+)/);
  const key = m?.[1] as TabKey | undefined;
  return key && TABS.some((t) => t.key === key) ? key : "profile";
}

export function App() {
  return (
    <PlayerProvider>
      <Shell />
    </PlayerProvider>
  );
}

function Shell() {
  const queryClient = useQueryClient();
  // 首屏单请求：封面+概要+计数（home_summary）；详情各页签按需拉
  const fetchMs = useRef<number | null>(null);
  const state = useQuery({
    queryKey: ["home-summary"],
    queryFn: async () => {
      const t0 = performance.now();
      const data = await api.home_summary({});
      fetchMs.current = performance.now() - t0;
      return data;
    },
  });
  const [notice, setNotice] = useState("");
  const [tab, setTab] = useState<TabKey>(() => tabFromHash());
  const [perf, setPerf] = useState<PerfInfo>({ coldMs: null, switches: [] });
  const railRef = useRef<HTMLDivElement>(null);
  const switchStart = useRef<number | null>(null);
  const invalidate = () => {
    for (const key of ["home-summary", "pilot-state", "core-state", "media-state",
      "backup-detail", "scenes-list", "album-list", "album-all", "character-get",
      "character-section", "wardrobe-list", "story-list", "voice-state",
      "backup-settings", "album-trash", "proactive-status"]) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
  };

  useEffect(() => {
    const onHash = () => setTab(tabFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    if (state.data && perf.coldMs == null) {
      setPerf((p) => ({ ...p, coldMs: fetchMs.current }));
    }
  }, [state.data, perf.coldMs]);

  // 页签切换耗时：点击 → 新页签挂载后下一帧
  useEffect(() => {
    if (switchStart.current == null) return;
    const start = switchStart.current;
    switchStart.current = null;
    const raf = requestAnimationFrame(() => {
      const ms = performance.now() - start;
      setPerf((p) => ({
        ...p,
        switches: [
          ...p.switches.filter((s) => s.tab !== TAB_LABEL[tab]),
          { tab: TAB_LABEL[tab], ms },
        ],
      }));
    });
    return () => cancelAnimationFrame(raf);
  }, [tab]);

  // 缩略图齐全时首屏不发补齐请求；不齐全才幂等补齐
  const thumbBackfillTried = useRef(false);
  useEffect(() => {
    if (!state.data || state.data.thumbsComplete || thumbBackfillTried.current) return;
    thumbBackfillTried.current = true;
    void backfillThumbnailsOnFirstLoad()
      .then((changed) => { if (changed) invalidate(); })
      .catch(() => { /* 补齐失败不挡首屏，备份页核对会如实显示 */ });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.data]);

  const run = useMutation({
    mutationFn: async (kind: PilotOp) => {
      if (kind === "import") {
        const r = await api.pilot_import({});
        return `导入完成：本次新建场景 ${r.createdScenes} 条、试点照片 ${r.createdPhotos} 张（重跑不重复）；核对${r.verify.passed ? "全部通过" : "有未通过项"}`;
      }
      if (kind === "verify") {
        const r = await api.pilot_verify({});
        return `核对${r.verify.passed ? "全部通过" : "有未通过项"}：场景 ${r.verify.scenesCount} 条、试点照片 ${r.verify.photosCount} 张`;
      }
      if (kind === "snapshot") {
        const r = await api.pilot_snapshot({});
        return `试点快照已生成，哈希 ${r.canonicalSha256.slice(0, 16)}…`;
      }
      if (kind === "clear") {
        const r = await api.pilot_clear({});
        return `试点数据已删除（场景 ${r.deletedScenes} 条、试点照片 ${r.deletedPhotos} 张），可从快照恢复`;
      }
      const r = await api.pilot_restore({});
      return `已从快照恢复：场景 ${r.createdScenes} 条、试点照片 ${r.createdPhotos} 张；核对${r.verify.passed ? "全部通过" : "有未通过项"}`;
    },
    onSuccess: (msg) => setNotice(msg),
    onError: (e) => setNotice(e instanceof Error ? e.message : "操作失败"),
    onSettled: invalidate,
  });

  const runCore = useMutation({
    mutationFn: async (kind: CoreOp) => {
      if (kind === "core-import") {
        const r = await api.core_import({});
        const total = Object.values(r.created).reduce((a, b) => a + b, 0);
        return `核心域导入完成：本次新建 ${total} 条（重跑不重复）；逐域核对${r.verify.passed ? "全部通过" : "有未通过项"}`;
      }
      const r = await api.core_verify({});
      return `核心域核对${r.verify.passed ? "全部通过" : "有未通过项"}：衣橱 ${r.verify.counts.outfits} 套、故事 ${r.verify.counts.stories} 条、声线 ${r.verify.counts.voices} 条`;
    },
    onSuccess: (msg) => setNotice(msg),
    onError: (e) => setNotice(e instanceof Error ? e.message : "操作失败"),
    onSettled: invalidate,
  });

  const runMedia = useMutation({
    mutationFn: async (kind: MediaOp) => {
      if (kind === "media-import") {
        const r = await api.media_import({});
        return `相册媒体导入完成：本次新建照片 ${r.createdPhotos} 张、生成记录 ${r.createdClips} 条（重跑不重复），缩略图新建 ${r.thumbsCreated}/${r.thumbsTotal} 张${r.thumbsFailed ? `（${r.thumbsFailed} 张失败）` : ""}；逐项核对${r.verify.passed ? "全部通过" : "有未通过项"}`;
      }
      const r = await api.media_verify({});
      return `相册媒体核对${r.verify.passed ? "全部通过" : "有未通过项"}：相册总数 ${r.verify.counts.photos} 张、最爱 ${r.verify.counts.favorites} 张、生成记录 ${r.verify.counts.clips} 条`;
    },
    onSuccess: (msg) => setNotice(msg),
    onError: (e) => setNotice(e instanceof Error ? e.message : "操作失败"),
    onSettled: invalidate,
  });

  const runBackup = useMutation({
    mutationFn: async (kind: BackupOp) => {
      if (kind === "capture") {
        const r = await api.manifest_capture({});
        const total = Object.values(r.counts).reduce((a, b) => a + b, 0);
        return `清单已捕获：${total} 条行数据、媒体 ${r.mediaCount} 个（只存数据库，来源 ${r.origin}）`;
      }
      if (kind === "evidence") {
        const r = await api.backup_evidence({});
        const blobs = r.domains.reduce((a, d) => a + d.blobs.length, 0);
        const ok = r.domains.reduce((a, d) => a + d.blobs.filter((b) => b.ok).length, 0);
        return `证据已生成：${r.domains.length} 域计数/哈希、blob ${ok}/${blobs} 回读一致、ID 映射 ${r.idMap.length} 条`;
      }
      if (kind === "full-snapshot") {
        const r = await api.full_snapshot({});
        const total = Object.values(r.counts).reduce((a, b) => a + b, 0);
        return `全量快照已生成：${total} 行、blob ${r.blobs} 个、ID 映射 ${r.idMap} 条，哈希 ${r.sha256.slice(0, 16)}…`;
      }
      if (kind === "full-restore") {
        const r = await api.full_restore({});
        const total = Object.values(r.created).reduce((a, b) => a + b, 0);
        return `全量恢复完成：新建 ${total} 行、缩略图补 ${r.thumbsCreated} 张；三步核对${r.pilotPassed && r.corePassed && r.mediaPassed ? "全部通过" : "有未通过项"}`;
      }
      const r = await api.backup_selftest({});
      return `自测${r.passed ? "全部通过" : "有未通过项"}：${r.checks.map((c) => `${c.ok ? "✓" : "✗"}${c.label}`).join("；")}`;
    },
    onSuccess: (msg) => setNotice(msg),
    onError: (e) => setNotice(e instanceof Error ? e.message : "操作失败"),
    onSettled: invalidate,
  });

  const toggleScene = useMutation({
    mutationFn: (id: number) => api.scenes_toggle_favorite({ id }),
    onError: (e) => setNotice(e instanceof Error ? e.message : "收藏切换失败"),
    onSettled: invalidate,
  });
  const togglePhoto = useMutation({
    mutationFn: (id: number) => api.album_toggle_favorite({ id }),
    onError: (e) => setNotice(e instanceof Error ? e.message : "最爱切换失败"),
    onSettled: invalidate,
  });

  const goTab = (key: TabKey) => {
    if (key !== tab) switchStart.current = performance.now();
    setTab(key);
    window.history.replaceState(null, "", `#tab=${key}`);
    railRef.current
      ?.querySelector<HTMLElement>(`[data-tab="${key}"]`)
      ?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
    window.scrollTo({ top: 0 });
  };

  const data = state.data;
  const counts = data?.counts;
  const wide = tab === "wardrobe";

  return (
    <div className="min-h-screen overflow-x-clip bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />

      <header className="sticky top-0 z-20 border-b border-[var(--border)] bg-[var(--bg)]/95 backdrop-blur">
        <div ref={railRef}
          className={`rail-scroll mx-auto w-full overflow-x-auto ${wide ? "max-w-[1180px]" : "max-w-3xl"}`}>
          <nav aria-label="角色空间页签" role="tablist"
            className="flex w-max min-w-full flex-nowrap items-stretch gap-1 px-3">
            {TABS.map(({ key, label }) => {
              const active = tab === key;
              const badge =
                key === "scenes" ? counts?.scenes
                : key === "album" ? counts?.photos
                : key === "wardrobe" ? counts?.outfits
                : key === "story" ? counts?.stories
                : key === "voice" ? counts?.voices
                : undefined;
              return (
                <button key={key} type="button" role="tab" data-tab={key}
                  aria-selected={active} aria-pressed={active}
                  onClick={() => goTab(key)}
                  className={`shrink-0 whitespace-nowrap rounded-t-lg px-3 py-3 text-sm transition-colors ${
                    active ? "font-semibold" : "text-[var(--dim)]"}`}
                  style={active ? { boxShadow: "inset 0 -2px 0 var(--accent)" } : undefined}>
                  {label}
                  {badge != null && <span className="ml-1 text-xs text-[var(--dim)]">{badge}</span>}
                </button>
              );
            })}
          </nav>
        </div>
      </header>

      <main className={`mx-auto w-full min-w-0 pb-10 ${wide ? "max-w-[1180px]" : "max-w-3xl"}`}>
        {state.error && (
          <p role="alert" className="px-5 pt-4 text-sm" style={{ color: "var(--bad)" }}>
            加载失败：{state.error instanceof Error ? state.error.message : "未知错误"}
          </p>
        )}
        <div key={tab} className="tab-enter">
          <Suspense fallback={<div className="px-5"><Skeleton label="加载页签" /></div>}>
            {tab === "profile" && (
              <ProfileTab data={data} loading={state.isPending} onGoTab={goTab} />
            )}
            {tab === "voice" && <VoiceTab onGoBackup={() => goTab("backup")} />}
            {tab === "wardrobe" && <WardrobeTab onGoBackup={() => goTab("backup")} />}
            {tab === "album" && (
              <AlbumTab onToggleFavorite={(id) => togglePhoto.mutate(id)}
                toggling={togglePhoto.isPending} onGoBackup={() => goTab("backup")} />
            )}
            {tab === "scenes" && (
              <ScenesTab onToggleFavorite={(id) => toggleScene.mutate(id)}
                toggling={toggleScene.isPending} onGoBackup={() => goTab("backup")} />
            )}
            {tab === "story" && <StoryTab onGoBackup={() => goTab("backup")} />}
            {tab === "backup" && (
              <BackupTab
                busy={run.isPending || runCore.isPending || runMedia.isPending || runBackup.isPending}
                notice={notice} perf={perf}
                onRun={(k) => run.mutate(k)} onCoreRun={(k) => runCore.mutate(k)}
                onMediaRun={(k) => runMedia.mutate(k)} onBackupRun={(k) => runBackup.mutate(k)} />
            )}
          </Suspense>
        </div>
      </main>
    </div>
  );
}
