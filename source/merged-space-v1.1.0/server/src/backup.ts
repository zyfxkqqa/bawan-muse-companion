import { defineAction, z, type Ctx } from "@hatch/space-sdk";
import { eq, sql } from "drizzle-orm";
import * as schema from "./schema";
import {
  MIGRATION_ID, checkOut, getState, idMapOut, isStale, setStates, type Check,
} from "./shared";
import {
  SPECS, allRows, captureManifest, generateEvidence, importSections,
  listSectionRows, loadManifest, markMapsVerified, parsePayload, specBySection,
  verifySection, type Manifest,
} from "./manifest";
import {
  buildFullSnapshot, clearFull, loadFullSnapshot, restoreFull,
} from "./fullsnapshot";
import {
  buildSnapshot, loadSnapshot, pilotActions, resolveManifest, runPilotVerify,
  verifyOut, type PilotVerify,
} from "./pilot";
import {
  CORE_SECTIONS, MEDIA_SECTIONS, coreCounts, coreCountsOut, coreVerifyOut,
  getCoreVerify, verifyCore,
} from "./core";
import { ensureThumbnails, thumbPrivileged } from "./thumbs";

// 备份域：核心/媒体导入核对、清单捕获、证据生成、首启 bootstrap、逐项自测。
export const mediaCountsOut = z.object({
  photos: z.number(), favorites: z.number(),
  coverKey: z.string().nullable(), clips: z.number(),
});
export const mediaVerifyOut = z.object({
  passed: z.boolean(), checkedAt: z.number(), stale: z.boolean(),
  counts: mediaCountsOut, checks: z.array(checkOut),
});
export type MediaVerify = z.infer<typeof mediaVerifyOut>;

export async function mediaCounts(ctx: Ctx): Promise<z.infer<typeof mediaCountsOut>> {
  const all = await listSectionRows(ctx, specBySection("photos"));
  const photos = all.filter((p) => Number(p.trashed ?? 0) === 0);
  const clips = await listSectionRows(ctx, specBySection("clips"));
  const cover = photos.find((p) => p.isCover === true);
  return {
    photos: photos.length,
    favorites: photos.filter((p) => p.isFavorite === true).length,
    coverKey: typeof cover?.sourcePhotoKey === "string" ? cover.sourcePhotoKey : null,
    clips: clips.length,
  };
}

export async function verifyMedia(ctx: Ctx): Promise<MediaVerify> {
  const manifest = await loadManifest(ctx);
  const checks: Check[] = [];
  if (!manifest) {
    checks.push({
      label: "私有清单在位", ok: false,
      detail: "还没有清单：先经导入参数导入，或在备份页从当前库捕获清单",
    });
  } else {
    for (const section of MEDIA_SECTIONS) {
      checks.push(...await verifySection(ctx, manifest, section));
    }
  }
  const db = ctx.db<typeof schema>();
  const photos = await db.select().from(schema.photos)
    .where(eq(schema.photos.migrationId, MIGRATION_ID));
  const clips = await db.select().from(schema.voiceClips)
    .where(eq(schema.voiceClips.migrationId, MIGRATION_ID));
  const voices = await db.select().from(schema.voices)
    .where(eq(schema.voices.migrationId, MIGRATION_ID));
  const [settings] = await db.select().from(schema.voiceSettings)
    .where(eq(schema.voiceSettings.migrationId, MIGRATION_ID));
  const liveForCover = photos.filter((p) => p.trashed === 0);
  const covers = liveForCover.filter((p) => p.isCover);
  checks.push({
    label: "封面唯一/最爱清单/回收站",
    // 回收站是主人正常操作：只要求在册封面唯一（无在册照片时为 0），回收站张数如实报
    ok: covers.length === (liveForCover.length > 0 ? 1 : 0)
      && photos.filter((p) => p.trashed !== 0).every((p) => !p.isCover),
    detail: `封面 ${covers.map((p) => p.sourcePhotoKey).join("/") || "无"} · 最爱 ${liveForCover.filter((p) => p.isFavorite).length} 张 · 回收站 ${photos.filter((p) => p.trashed !== 0).length} 张（可恢复）`,
  });
  // 缩略图硬核对：每张在册照片都要有 thumb blob（回读在位）且宽度 ≤400
  const livePhotos = photos.filter((p) => p.trashed === 0 && p.mediaType !== "video");
  const thumbBad: string[] = [];
  for (const p of livePhotos) {
    if (!p.thumbBlobKey || !p.thumbWidth || p.thumbWidth > 400) {
      thumbBad.push(`#${p.id} 缺缩略图`);
      continue;
    }
    const head = await ctx.blobs.head(p.thumbBlobKey).catch(() => null);
    if (!head) thumbBad.push(`#${p.id} 缩略图 blob 缺失`);
  }
  checks.push({
    label: `400px 缩略图齐全 ${livePhotos.length - thumbBad.length}/${livePhotos.length}`,
    ok: thumbBad.length === 0,
    detail: thumbBad.length === 0
      ? `每张都有缩略图 blob 回读在位，宽度 ${[...new Set(livePhotos.map((p) => p.thumbWidth))].join("/")}px`
      : thumbBad.join("、"),
  });
  const clip = clips[0];
  const clipVoice = clip ? voices.find((v) => v.sourceId === clip.voiceSourceId) : undefined;
  checks.push({
    label: "引用回填：生成记录 → 单空间版声线",
    ok: clips.length === 0 || (!!clip && !!clipVoice
      && clip.voiceTargetId === clipVoice.id
      && clip.refId === clipVoice.refId
      && settings?.syncedRefId === clip.refId),
    detail: clip && clipVoice
      ? `声线源#${clip.voiceSourceId}「${clipVoice.title}」→ 合并#${clipVoice.id} · 参数同步 refId ${settings?.syncedRefId ?? "?"}`
      : "无生成记录或声线未导入",
  });
  const passed = checks.every((c) => c.ok);
  if (passed) await markMapsVerified(ctx, MEDIA_SECTIONS.map((s) => specBySection(s).domain));
  const result: MediaVerify = {
    passed, checkedAt: Date.now(), stale: false,
    counts: await mediaCounts(ctx), checks,
  };
  await setStates(ctx, [
    ["media_last_verify", JSON.stringify(result)], ["verify_stale:media", "0"],
  ]);
  return result;
}

async function getMediaVerify(ctx: Ctx): Promise<MediaVerify | null> {
  const raw = await getState(ctx, "media_last_verify");
  if (!raw) return null;
  const v = JSON.parse(raw) as MediaVerify;
  return { ...v, stale: await isStale(ctx, "media", v.checkedAt) };
}
async function getPilotVerify(ctx: Ctx): Promise<PilotVerify | null> {
  const raw = await getState(ctx, "last_verify");
  if (!raw) return null;
  const v = JSON.parse(raw) as PilotVerify;
  return { ...v, stale: await isStale(ctx, "pilot", v.checkedAt) };
}

const summaryOut = z.object({
  passed: z.boolean(), checkedAt: z.number(), stale: z.boolean(),
}).nullable();

// 源端清单（第 4/6 项）：单独存 source_manifest，只做对账不覆盖当前清单；
// 未导入源清单前状态保持 captured-from-target / 已迁移·待复审，不标 verified。
async function loadSourceManifest(ctx: Ctx): Promise<Manifest | null> {
  const raw = await getState(ctx, "source_manifest");
  if (!raw) return null;
  try { return parsePayload(raw); } catch { return null; }
}

export const regressionOut = z.object({
  photos: z.number(), coverCount: z.number(), favorites: z.number(),
  thumbsOk: z.number(), thumbsTotal: z.number(), pilotPhotoPresent: z.boolean(),
  history: z.number(), clips: z.number(), voices: z.number(),
  services: z.number(), currentVoice: z.string().nullable(),
  idMap: z.number(), manifestOrigin: z.string().nullable(),
  sourceManifestOrigin: z.string().nullable(),
});

async function regressionCounts(ctx: Ctx): Promise<z.infer<typeof regressionOut>> {
  const db = ctx.db<typeof schema>();
  const photos = await db.select().from(schema.photos)
    .where(eq(schema.photos.migrationId, MIGRATION_ID));
  const live = photos.filter((p) => p.trashed === 0);
  const liveImages = live.filter((p) => p.mediaType !== "video");
  let thumbsOk = 0;
  for (const p of liveImages) {
    if (p.thumbBlobKey && p.thumbWidth && p.thumbWidth <= 400) {
      const head = await ctx.blobs.head(p.thumbBlobKey).catch(() => null);
      if (head) thumbsOk += 1;
    }
  }
  const manifest = await loadManifest(ctx);
  const source = await loadSourceManifest(ctx);
  const voices = await db.select().from(schema.voices)
    .where(eq(schema.voices.migrationId, MIGRATION_ID));
  const mapRows = await allRows(ctx, sql`SELECT id FROM id_map
    WHERE migration_id = ${MIGRATION_ID}`);
  return {
    photos: live.length,
    coverCount: live.filter((p) => p.isCover).length,
    favorites: live.filter((p) => p.isFavorite).length,
    thumbsOk, thumbsTotal: liveImages.length,
    pilotPhotoPresent: manifest?.pilotPhotoSourceId != null
      ? live.some((p) => p.sourceId === manifest.pilotPhotoSourceId) : false,
    history: (await listSectionRows(ctx, specBySection("history"))).length,
    clips: (await listSectionRows(ctx, specBySection("clips"))).length,
    voices: voices.length,
    services: new Set(voices.map((v) => v.service)).size,
    currentVoice: voices.find((v) => v.isCurrent)?.title ?? null,
    idMap: mapRows.length,
    manifestOrigin: manifest?.origin ?? null,
    sourceManifestOrigin: source?.origin ?? null,
  };
}

export const backupActions = {
  core_import: defineAction({
    description: "幂等导入核心域（角色/衣橱/故事/声音）：媒体字节验哈希落盘、batch 写行与映射；可带 payloadJson 私有清单，重跑不重复。",
    request: z.object({ payloadJson: z.string().max(30_000_000).optional() }),
    response: z.object({
      created: z.record(z.string(), z.number()), verify: coreVerifyOut,
    }),
    async handler(ctx, args) {
      const manifest = await resolveManifest(ctx, args.payloadJson);
      const created = await importSections(ctx, manifest, CORE_SECTIONS);
      const verify = await verifyCore(ctx);
      ctx.invalidateQueries();
      return { created, verify };
    },
  }),

  core_verify: defineAction({
    description: "第二遍读回核对核心域：逐字段、行内媒体哈希、ID 映射反查、当前穿着/声线唯一。",
    request: z.object({}),
    response: z.object({ verify: coreVerifyOut }),
    async handler(ctx) {
      const verify = await verifyCore(ctx);
      ctx.invalidateQueries();
      return { verify };
    },
  }),

  core_get_state: defineAction({
    description: "返回核心域计数与最近核对概要（首屏轻量，不塞核对详情与映射）。",
    request: z.object({}),
    response: z.object({ counts: coreCountsOut, lastVerify: summaryOut }),
    async handler(ctx) {
      const v = await getCoreVerify(ctx);
      return {
        counts: await coreCounts(ctx),
        lastVerify: v ? { passed: v.passed, checkedAt: v.checkedAt, stale: v.stale } : null,
      };
    },
  }),

  media_import: defineAction({
    description: "幂等导入相册媒体与生成记录：字节验哈希落盘、batch 写行与映射、引用回填核对；可带 payloadJson 私有清单。",
    privileged: thumbPrivileged,
    request: z.object({ payloadJson: z.string().max(30_000_000).optional() }),
    response: z.object({
      createdPhotos: z.number(), createdClips: z.number(), verify: mediaVerifyOut,
      thumbsCreated: z.number(), thumbsTotal: z.number(), thumbsFailed: z.number(),
    }),
    async handler(ctx, args) {
      const manifest = await resolveManifest(ctx, args.payloadJson);
      const created = await importSections(ctx, manifest, MEDIA_SECTIONS);
      // 引用回填：clip.voice_target_id 按 voice_source_id 对到单空间版声线 id
      const db = ctx.db<typeof schema>();
      await db.run(sql`UPDATE voice_clips SET voice_target_id = (
          SELECT id FROM voices WHERE voices.migration_id = ${MIGRATION_ID}
            AND voices.source_id = voice_clips.voice_source_id)
        WHERE migration_id = ${MIGRATION_ID} AND voice_source_id IS NOT NULL`);
      // 导入后服务端自动补齐 400px 缩略图（幂等，已有不重复），再核对
      const thumbs = await ensureThumbnails(ctx);
      const verify = await verifyMedia(ctx);
      ctx.invalidateQueries();
      return {
        createdPhotos: created.photos ?? 0,
        createdClips: created.clips ?? 0,
        verify,
        thumbsCreated: thumbs.created, thumbsTotal: thumbs.total,
        thumbsFailed: thumbs.failed.length,
      };
    },
  }),

  media_verify: defineAction({
    description: "第二遍读回核对相册媒体与生成记录：逐字段、行内哈希、封面/最爱/回收站、引用回填、映射反查。",
    request: z.object({}),
    response: z.object({ verify: mediaVerifyOut }),
    async handler(ctx) {
      const verify = await verifyMedia(ctx);
      ctx.invalidateQueries();
      return { verify };
    },
  }),

  media_get_state: defineAction({
    description: "返回相册媒体计数与最近核对概要（轻量）。",
    request: z.object({}),
    response: z.object({ counts: mediaCountsOut, lastVerify: summaryOut }),
    async handler(ctx) {
      const v = await getMediaVerify(ctx);
      return {
        counts: await mediaCounts(ctx),
        lastVerify: v ? { passed: v.passed, checkedAt: v.checkedAt, stale: v.stale } : null,
      };
    },
  }),

  backup_detail: defineAction({
    description: "备份页详情：三步核对全量 checks、全部 ID 映射、清单来源与证据概要（只在备份页拉取）。",
    request: z.object({}),
    response: z.object({
      pilotVerify: verifyOut.nullable(),
      coreVerify: coreVerifyOut.nullable(),
      mediaVerify: mediaVerifyOut.nullable(),
      coreCounts: coreCountsOut,
      mediaCounts: mediaCountsOut,
      idMap: z.array(idMapOut),
      manifestOrigin: z.string().nullable(),
      regression: regressionOut,
      fullSnapshot: z.object({
        at: z.number(), sha256: z.string(),
        counts: z.record(z.string(), z.number()), blobs: z.number(),
      }).nullable(),
      sourceManifest: z.object({
        origin: z.string(), capturedAt: z.number(),
        counts: z.record(z.string(), z.number()),
      }).nullable(),
      evidence: z.object({
        generatedAt: z.number(),
        domains: z.array(z.object({
          section: z.string(), label: z.string(), count: z.number(),
          secondReadbackCount: z.number(), canonicalSha256: z.string(),
          blobCount: z.number(), blobOk: z.number(),
        })),
      }).nullable(),
    }),
    async handler(ctx) {
      const manifest = await loadManifest(ctx);
      const mapRows = await allRows(ctx, sql`SELECT domain, source_id, target_id, status
        FROM id_map WHERE migration_id = ${MIGRATION_ID} ORDER BY domain, source_id`);
      const evidenceRaw = await getState(ctx, "evidence_json");
      const evidence = evidenceRaw ? JSON.parse(evidenceRaw) as {
        generatedAt: number;
        domains: { section: string; label: string; count: number; secondReadbackCount: number; canonicalSha256: string; blobs: { ok: boolean }[] }[];
      } : null;
      return {
        pilotVerify: await getPilotVerify(ctx),
        coreVerify: await getCoreVerify(ctx),
        mediaVerify: await getMediaVerify(ctx),
        coreCounts: await coreCounts(ctx),
        mediaCounts: await mediaCounts(ctx),
        idMap: mapRows.map((r) => ({
          domain: String(r.domain), sourceId: Number(r.sourceId),
          targetId: r.targetId == null ? null : Number(r.targetId), status: String(r.status),
        })),
        manifestOrigin: manifest?.origin ?? null,
        regression: await regressionCounts(ctx),
        fullSnapshot: await (async () => {
          try {
            const { snapshot, hash } = await loadFullSnapshot(ctx);
            return {
              at: snapshot.createdAt, sha256: hash,
              counts: Object.fromEntries(Object.entries(snapshot.sections)
                .map(([k, v]) => [k, v.length])),
              blobs: snapshot.blobs.length,
            };
          } catch { return null; }
        })(),
        sourceManifest: await (async () => {
          const s = await loadSourceManifest(ctx);
          return s ? {
            origin: s.origin, capturedAt: s.capturedAt,
            counts: Object.fromEntries(Object.entries(s.sections)
              .map(([k, v]) => [k, v.length])),
          } : null;
        })(),
        evidence: evidence ? {
          generatedAt: evidence.generatedAt,
          domains: evidence.domains.map((d) => ({
            section: d.section, label: d.label, count: d.count,
            secondReadbackCount: d.secondReadbackCount,
            canonicalSha256: d.canonicalSha256,
            blobCount: d.blobs.length,
            blobOk: d.blobs.filter((b) => b.ok).length,
          })),
        } : null,
      };
    },
  }),

  manifest_capture: defineAction({
    description: "从当前库第二遍读回捕获私有清单（行字段+行内 blob 清单，只存数据库），供逐字段核对与证据生成。",
    request: z.object({}),
    response: z.object({
      origin: z.string(), capturedAt: z.number(),
      counts: z.record(z.string(), z.number()), mediaCount: z.number(),
    }),
    async handler(ctx) {
      const m = await captureManifest(ctx);
      ctx.invalidateQueries();
      return {
        origin: m.origin, capturedAt: m.capturedAt,
        counts: Object.fromEntries(
          Object.entries(m.sections).map(([k, v]) => [k, v.length])),
        mediaCount: m.media.length,
      };
    },
  }),

  backup_evidence: defineAction({
    description: "生成真实证据：每域计数/canonical 哈希/blob 清单（行内 key 回读）/第二遍读回/ID 映射，存入数据库并返回。",
    request: z.object({}),
    response: z.object({
      generatedAt: z.number(), manifestOrigin: z.string(),
      domains: z.array(z.object({
        section: z.string(), label: z.string(), count: z.number(),
        secondReadbackCount: z.number(), canonicalSha256: z.string(),
        blobs: z.array(z.object({
          key: z.string(), rowSha256: z.string().nullable(),
          etag: z.string().nullable(), sizeBytes: z.number().nullable(), ok: z.boolean(),
        })),
      })),
      idMap: z.array(idMapOut),
    }),
    async handler(ctx) {
      const evidence = await generateEvidence(ctx);
      ctx.invalidateQueries();
      return {
        generatedAt: evidence.generatedAt,
        manifestOrigin: evidence.manifestOrigin,
        domains: evidence.domains,
        idMap: evidence.idMap,
      };
    },
  }),

  backup_bootstrap: defineAction({
    description: "首启引导（幂等）：无清单则从当前库捕获、无 v2 快照则生成、服务端补齐 400px 缩略图，然后三步核对并生成证据；已有清单/快照/缩略图不覆盖不重复。",
    privileged: thumbPrivileged,
    request: z.object({}),
    response: z.object({
      capturedManifest: z.boolean(), createdSnapshot: z.boolean(),
      pilotPassed: z.boolean(), corePassed: z.boolean(), mediaPassed: z.boolean(),
      thumbsTotal: z.number(), thumbsAlready: z.number(),
      thumbsCreated: z.number(), thumbsFailed: z.number(),
    }),
    async handler(ctx) {
      let capturedManifest = false;
      if (!(await loadManifest(ctx))) {
        await captureManifest(ctx);
        capturedManifest = true;
      }
      let createdSnapshot = false;
      try {
        await loadSnapshot(ctx);
      } catch {
        await buildSnapshot(ctx);
        createdSnapshot = true;
      }
      try {
        await loadFullSnapshot(ctx);
      } catch {
        await buildFullSnapshot(ctx).catch(() => null);
      }
      const thumbs = await ensureThumbnails(ctx);
      const pilot = await runPilotVerify(ctx);
      const core = await verifyCore(ctx);
      const media = await verifyMedia(ctx);
      await generateEvidence(ctx);
      ctx.invalidateQueries();
      return {
        capturedManifest, createdSnapshot,
        pilotPassed: pilot.passed, corePassed: core.passed, mediaPassed: media.passed,
        thumbsTotal: thumbs.total, thumbsAlready: thumbs.already,
        thumbsCreated: thumbs.created, thumbsFailed: thumbs.failed.length,
      };
    },
  }),

  full_snapshot: defineAction({
    description: "生成全量快照（核心域+相册媒体全部 13 分区完整行含原 ID、全部 ID 映射、blob 清单与缩略图字段 + SHA-256）。",
    request: z.object({}),
    response: z.object({
      snapshotAt: z.number(), sha256: z.string(),
      counts: z.record(z.string(), z.number()), blobs: z.number(),
      idMap: z.number(),
    }),
    async handler(ctx) {
      const { snapshot, hash, counts } = await buildFullSnapshot(ctx);
      ctx.invalidateQueries();
      return {
        snapshotAt: snapshot.createdAt, sha256: hash, counts,
        blobs: snapshot.blobs.length, idMap: snapshot.idMap.length,
      };
    },
  }),

  full_restore: defineAction({
    description: "从全量快照按原 ID 恢复全部域（校验哈希与 blob、缩略图自动补回）；损坏快照失败并保留现场，不删现有数据。",
    privileged: thumbPrivileged,
    request: z.object({}),
    response: z.object({
      created: z.record(z.string(), z.number()), thumbsCreated: z.number(),
      pilotPassed: z.boolean(), corePassed: z.boolean(), mediaPassed: z.boolean(),
    }),
    async handler(ctx) {
      const { created, thumbsCreated } = await restoreFull(ctx);
      const pilot = await runPilotVerify(ctx);
      const core = await verifyCore(ctx);
      const media = await verifyMedia(ctx);
      ctx.invalidateQueries();
      return {
        created, thumbsCreated,
        pilotPassed: pilot.passed, corePassed: core.passed, mediaPassed: media.passed,
      };
    },
  }),

  source_manifest_import: defineAction({
    description: "导入源端清单并与当前库逐域对账（生成记录音频哈希、足迹基线等）；只存源清单单独对账，不覆盖当前清单、不标 verified。",
    request: z.object({ payloadJson: z.string().min(2).max(30_000_000) }),
    response: z.object({
      origin: z.string(), passed: z.boolean(),
      counts: z.record(z.string(), z.number()),
      checks: z.array(checkOut),
    }),
    async handler(ctx, args) {
      const source = parsePayload(args.payloadJson);
      if (source.migrationId !== MIGRATION_ID) {
        throw new Error("源清单 migrationId 与本空间不一致，已拒绝");
      }
      const slim: Manifest = {
        ...source, media: source.media.map(({ dataBase64: _b, ...rest }) => rest),
      };
      await setStates(ctx, [["source_manifest", JSON.stringify(slim)]]);
      const checks: Check[] = [];
      for (const spec of SPECS) {
        if ((source.sections[spec.section] ?? []).length === 0
          && (await listSectionRows(ctx, spec)).length === 0) continue;
        checks.push(...await verifySection(ctx, source, spec.section));
      }
      ctx.invalidateQueries();
      return {
        origin: source.origin,
        passed: checks.every((c) => c.ok),
        counts: Object.fromEntries(Object.entries(source.sections)
          .map(([k, v]) => [k, v.length])),
        checks,
      };
    },
  }),

  backup_selftest: defineAction({
    description: "逐项自测：损坏快照失败保留现场、clear 不误删非示例数据、恢复原 ID 不变、行内媒体哈希篡改可检出、重跑导入幂等；结束恢复原状并重跑核对。",
    privileged: thumbPrivileged,
    request: z.object({}),
    response: z.object({
      passed: z.boolean(), checks: z.array(checkOut),
    }),
    async handler(ctx) {
      const checks: Check[] = [];
      const db = ctx.db<typeof schema>();
      const sceneSpec = specBySection("scenes");
      // 前置：清单与快照就位
      if (!(await loadManifest(ctx))) await captureManifest(ctx);
      try { await loadSnapshot(ctx); } catch { await buildSnapshot(ctx); }
      const { snapshot } = await loadSnapshot(ctx);
      const origSnapshotJson = await getState(ctx, "snapshot_json");
      const origSnapshotHash = await getState(ctx, "snapshot_sha256");
      const origSnapshotAt = await getState(ctx, "snapshot_at");
      const sceneIdsBefore = (await allRows(ctx, sql`SELECT id, source_id FROM scenes
        WHERE migration_id = ${MIGRATION_ID} ORDER BY source_id`))
        .map((r) => `${String(r.sourceId)}->${String(r.id)}`).join(",");
      try {
        // 1) 损坏快照：restore 必须失败且行不变
        await setStates(ctx, [["snapshot_json", "{corrupted"]]);
        let corruptFailed = false;
        try {
          await pilotActions.pilot_restore.handler(ctx, {});
        } catch { corruptFailed = true; }
        const sceneIdsAfterCorrupt = (await allRows(ctx, sql`SELECT id, source_id FROM scenes
          WHERE migration_id = ${MIGRATION_ID} ORDER BY source_id`))
          .map((r) => `${String(r.sourceId)}->${String(r.id)}`).join(",");
        checks.push({
          label: "损坏快照 restore 失败且保留现场",
          ok: corruptFailed && sceneIdsAfterCorrupt === sceneIdsBefore,
          detail: corruptFailed ? "已抛错、行 ID 未变" : "损坏快照未被拒绝",
        });
        await setStates(ctx, [
          ["snapshot_json", origSnapshotJson ?? ""],
          ["snapshot_sha256", origSnapshotHash ?? ""],
          ["snapshot_at", origSnapshotAt ?? ""],
        ]);
        // 2) clear 不误删非示例数据 + 3) 恢复原 ID 不变
        await db.run(sql`INSERT OR IGNORE INTO scenes
          (migration_id, source_id, idempotency_key, name, category, description,
           is_favorite, source_created_at)
          VALUES ('selftest', 999001, 'selftest:scenes:999001', '合成自测场景', '外出', '', 0, 1)`);
        const cleared = await pilotActions.pilot_clear.handler(ctx, {});
        const syntheticAfterClear = await allRows(ctx, sql`SELECT id FROM scenes
          WHERE migration_id = 'selftest' AND source_id = 999001`);
        checks.push({
          label: "clear 只删示例范围、不误删非示例数据",
          ok: syntheticAfterClear.length === 1 && cleared.deletedScenes === snapshot.scenes.length,
          detail: `删示例场景 ${cleared.deletedScenes} 条 · 合成非示例行${syntheticAfterClear.length === 1 ? "仍在" : "被误删"}`,
        });
        const restored = await pilotActions.pilot_restore.handler(ctx, {});
        const sceneIdsAfterRestore = (await allRows(ctx, sql`SELECT id, source_id FROM scenes
          WHERE migration_id = ${MIGRATION_ID} ORDER BY source_id`))
          .map((r) => `${String(r.sourceId)}->${String(r.id)}`).join(",");
        checks.push({
          label: "快照恢复原 target ID 不变",
          ok: sceneIdsAfterRestore === sceneIdsBefore && restored.verify.passed,
          detail: `恢复场景 ${restored.createdScenes} 条 · ID ${sceneIdsAfterRestore === sceneIdsBefore ? "与删除前逐一相同" : "发生变化"} · 核对${restored.verify.passed ? "通过" : "未过"}`,
        });
        await db.run(sql`DELETE FROM scenes WHERE migration_id = 'selftest'`);
        // 4) 行内媒体哈希篡改可检出
        const [sceneRow] = await db.select().from(schema.scenes)
          .where(eq(schema.scenes.migrationId, MIGRATION_ID)).limit(1);
        let tamperDetected = false;
        if (sceneRow?.imageSha256) {
          await db.update(schema.scenes).set({ imageSha256: "0".repeat(64) })
            .where(eq(schema.scenes.id, sceneRow.id));
          const v = await runPilotVerify(ctx);
          tamperDetected = !v.passed;
          await db.update(schema.scenes).set({ imageSha256: sceneRow.imageSha256 })
            .where(eq(schema.scenes.id, sceneRow.id));
        }
        checks.push({
          label: "行内媒体哈希篡改可检出",
          ok: tamperDetected,
          detail: tamperDetected ? "篡改后核对失败（按行内 key 回读）" : "篡改未被检出或无场景图",
        });
        // 5) 重跑导入幂等
        const rerun = await pilotActions.pilot_import.handler(ctx, {});
        checks.push({
          label: "重跑导入幂等（新建 0）",
          ok: rerun.createdScenes === 0 && rerun.createdPhotos === 0 && rerun.verify.passed,
          detail: `新建场景 ${rerun.createdScenes} · 照片 ${rerun.createdPhotos} · 核对${rerun.verify.passed ? "通过" : "未过"}`,
        });
        // 6) 回归计数：封面唯一、缩略图齐全、足迹/生成记录与清单一致、声线全量
        const reg = await regressionCounts(ctx);
        const manifestNow = await loadManifest(ctx);
        const histWant = manifestNow?.sections.history?.length ?? -1;
        const clipsWant = manifestNow?.sections.clips?.length ?? -1;
        checks.push({
          label: "回归计数（封面/缩略图/足迹/生成记录/声线）",
          ok: reg.coverCount === 1 && reg.thumbsOk === reg.thumbsTotal
            && reg.thumbsTotal > 0 && reg.history === histWant
            && reg.clips === clipsWant && reg.pilotPhotoPresent
            && reg.currentVoice != null,
          detail: `相册 ${reg.photos} · 封面 ${reg.coverCount} · 最爱 ${reg.favorites} · 缩略图 ${reg.thumbsOk}/${reg.thumbsTotal} · 示例照片 ${reg.pilotPhotoPresent ? 1 : 0}（与相册总数分开计）· 足迹 ${reg.history}/${histWant} · 生成记录 ${reg.clips}/${clipsWant} · 声线 ${reg.voices} 条/${reg.services} 家 · 当前「${reg.currentVoice ?? "无"}」· 映射 ${reg.idMap} · 清单 ${reg.manifestOrigin ?? "无"}${reg.sourceManifestOrigin ? ` · 源清单 ${reg.sourceManifestOrigin}` : " · 源清单未导入（待源清单核对）"}`,
        });
        // 7) 全量快照删除恢复演练：核心域+相册媒体全表删后按原 ID 恢复
        const full = await buildFullSnapshot(ctx);
        const idsBefore: Record<string, string> = {};
        for (const spec of SPECS) {
          const rows = await allRows(ctx, sql`SELECT id, source_id
            FROM ${sql.raw(spec.table)} WHERE migration_id = ${MIGRATION_ID}
            ORDER BY source_id`);
          idsBefore[spec.section] = rows
            .map((r) => `${String(r.sourceId)}->${String(r.id)}`).join(",");
        }
        // 7a) 损坏全量快照恢复失败保留现场
        const origFullJson = await getState(ctx, "full_snapshot_json");
        const origFullHash = await getState(ctx, "full_snapshot_sha256");
        const origFullAt = await getState(ctx, "full_snapshot_at");
        await setStates(ctx, [["full_snapshot_json", "{corrupted"]]);
        let fullCorruptFailed = false;
        try { await restoreFull(ctx); } catch { fullCorruptFailed = true; }
        const regAfterCorrupt = await regressionCounts(ctx);
        checks.push({
          label: "损坏全量快照恢复失败且保留现场",
          ok: fullCorruptFailed && regAfterCorrupt.photos === reg.photos
            && regAfterCorrupt.history === reg.history,
          detail: fullCorruptFailed
            ? `已抛错、相册仍 ${regAfterCorrupt.photos} 张 · 足迹仍 ${regAfterCorrupt.history} 条`
            : "损坏全量快照未被拒绝",
        });
        await setStates(ctx, [
          ["full_snapshot_json", origFullJson ?? ""],
          ["full_snapshot_sha256", origFullHash ?? ""],
          ["full_snapshot_at", origFullAt ?? ""],
        ]);
        // 7b) 全量删除→恢复：原 ID、映射、媒体哈希、缩略图
        const deletedFull = await clearFull(ctx);
        const restoredFull = await restoreFull(ctx);
        const idsAfter: Record<string, string> = {};
        for (const spec of SPECS) {
          const rows = await allRows(ctx, sql`SELECT id, source_id
            FROM ${sql.raw(spec.table)} WHERE migration_id = ${MIGRATION_ID}
            ORDER BY source_id`);
          idsAfter[spec.section] = rows
            .map((r) => `${String(r.sourceId)}->${String(r.id)}`).join(",");
        }
        const idsSame = SPECS.every((s) => idsAfter[s.section] === idsBefore[s.section]);
        const regAfter = await regressionCounts(ctx);
        const pilotAfter = await runPilotVerify(ctx);
        const coreAfter = await verifyCore(ctx);
        const mediaAfter = await verifyMedia(ctx);
        const deletedTotal = Object.values(deletedFull).reduce((a, b) => a + b, 0);
        const createdTotal = Object.values(restoredFull.created).reduce((a, b) => a + b, 0);
        checks.push({
          label: "全量快照删除恢复演练（核心域+相册媒体）",
          ok: idsSame && deletedTotal === createdTotal && deletedTotal > 0
            && regAfter.thumbsOk === regAfter.thumbsTotal
            && regAfter.idMap === reg.idMap
            && pilotAfter.passed && coreAfter.passed && mediaAfter.passed,
          detail: `快照 ${Object.values(full.counts).reduce((a, b) => a + b, 0)} 行/${full.snapshot.blobs.length} blob · 删 ${deletedTotal} 行 → 恢复 ${createdTotal} 行 · 原 ID ${idsSame ? "逐一相同" : "有变化"} · 映射 ${regAfter.idMap} 条 · 缩略图 ${regAfter.thumbsOk}/${regAfter.thumbsTotal} · 三步核对 ${pilotAfter.passed && coreAfter.passed && mediaAfter.passed ? "全过" : "有未过"}`,
        });
      } finally {
        // 恢复原状：快照原值、删合成行、三步核对+证据重跑
        await setStates(ctx, [
          ["snapshot_json", origSnapshotJson ?? ""],
          ["snapshot_sha256", origSnapshotHash ?? ""],
          ["snapshot_at", origSnapshotAt ?? ""],
        ]);
        await db.run(sql`DELETE FROM scenes WHERE migration_id = 'selftest'`);
        const scenesNow = await listSectionRows(ctx, sceneSpec);
        if (scenesNow.length === 0) {
          await pilotActions.pilot_restore.handler(ctx, {}).catch(() => null);
        }
        // 全量演练中断兜底：任一核心分区为空则从全量快照恢复
        const photosNow = await listSectionRows(ctx, specBySection("photos"));
        const profileNow = await listSectionRows(ctx, specBySection("profile"));
        if (photosNow.length === 0 || profileNow.length === 0) {
          await restoreFull(ctx).catch(() => null);
        }
        await runPilotVerify(ctx).catch(() => null);
        await verifyCore(ctx).catch(() => null);
        await verifyMedia(ctx).catch(() => null);
        await generateEvidence(ctx).catch(() => null);
      }
      ctx.invalidateQueries();
      return { passed: checks.every((c) => c.ok), checks };
    },
  }),
};
