import type { DatabaseSync } from "node:sqlite";

import type { BatchRunner, FlushSearchQueueResult } from "../batches/batch-runner.ts";
import { RELEASE_STATUS, type ReleaseStatus } from "../db/schema.ts";
import type { DownloadService } from "../downloads/download-service.ts";
import { queueBestCandidates } from "../downloads/bulk-downloads.ts";
import { readDiskSpace, type DiskGuardDirs, type FreeSpaceReader } from "../downloads/disk-guard.ts";
import { readVolumeReachability, volumeOutageMessage, type VolumePaths } from "../downloads/volume-reachability.ts";
import { logActivity } from "../monitor/activity-log.ts";
import { loadAutoHuntSettings, type AutoHuntSettings } from "../settings/auto-hunt-settings.ts";
import { loadDiskSpaceSettings } from "../settings/disk-space-settings.ts";
import { MAX_BATCH_CHUNK, startBatchesChunked } from "../batches/start-chunked.ts";
import type { SelectionFilter } from "../releases/list-releases.ts";
import { selectionWhere } from "../releases/list-releases.ts";
import {
  autoHuntCounts,
  effectiveAutoHuntFilter,
  releaseMatchesScope,
  selectIdsForDownloadStatuses,
  selectIdsForHuntStatuses,
} from "./eligibility.ts";

const downloadSweepRetryMs = 15_000;

// Detached sweeps outlive the caller that started them: `tryDownloadOne` waits for the bulk pace, and a shutdown can
// close the store inside that wait. Once it has, every later read throws `database is not open` (ERR_INVALID_STATE),
// and an unhandled rejection that no user will ever see is a crash on the way out. Nothing is left to write, so stop.
const isStoreClosed = (error: unknown): boolean =>
  error instanceof Error && "code" in error && (error as { code?: unknown }).code === "ERR_INVALID_STATE";

export type AutoHuntCounts = {
  needSearch: number;
  searching: number;
  needDownload: number;
  transferring: number;
  diskBlocking: boolean;
  pathsBlocking: boolean;
};

// What the badge should say: `done` means nothing left to search in scope and no scoped transfer
// still in flight (remaining candidates_found need a human call — below floor or contested — so they don't block it).
export type AutoHuntPhase = "off" | "running" | "paused" | "done";

export type AutoHuntOrchestrator = {
  snapshot: () => Promise<
    AutoHuntSettings & {
      counts: AutoHuntCounts;
      scopeTotal: number;
      pausedReason: string | null;
      phase: AutoHuntPhase;
    }
  >;
  onBoot: () => void;
  onEnabledTurnedOn: () => void;
  onEnabledTurnedOff: () => FlushSearchQueueResult;
  onReleaseSearchSettled: (releaseId: number, status: ReleaseStatus) => void;
  maybeTopUpHunts: () => void;
  maybeSweepDownloads: () => void;
  onDownloadPollTick: () => void;
};

type AutoHuntDeps = {
  db: DatabaseSync;
  getRunner: () => BatchRunner | null;
  getDownloads: () => DownloadService | null;
  dirs: DiskGuardDirs;
  incompleteDir?: string;
  freeSpace?: FreeSpaceReader;
};

export const createAutoHuntOrchestrator = (deps: AutoHuntDeps): AutoHuntOrchestrator => {
  let topUpBusy = false;
  let sweepBusy = false;
  let infrastructureWasBlocking = false;
  let lastDownloadSweepAt = 0;

  const settings = (): AutoHuntSettings => loadAutoHuntSettings(deps.db);

  // The scope every selection and count works in. One call site reads the setting, so "Include wantlist" cannot be
  // applied to the hunt and forgotten in the sweep, or vice versa (R23, KTD6).
  const scopeFilter = (current: AutoHuntSettings): SelectionFilter => effectiveAutoHuntFilter(current);

  const volumePaths = (): VolumePaths => ({
    downloadsDir: deps.dirs.downloadsDir,
    libraryDir: deps.dirs.libraryDir,
    incompleteDir: deps.incompleteDir,
  });

  // Cached disk-space read for the guard. statfs on a dead network share costs hundreds of ms per call, and
  // isInfrastructureBlocking runs before every top-up and sweep, so an uncached read here was the bulk of the
  // main-thread blocking measured in production. The value only needs to be fresh enough to block a queue.
  let diskSpaceCache: { at: number; report: ReturnType<typeof readDiskSpace> } | null = null;
  const DISK_SPACE_CACHE_MS = 10_000;
  const diskReportCached = (): ReturnType<typeof readDiskSpace> => {
    const now = Date.now();
    if (diskSpaceCache !== null && now - diskSpaceCache.at < DISK_SPACE_CACHE_MS) return diskSpaceCache.report;
    const report = readDiskSpace(deps.db, deps.dirs, deps.freeSpace);
    diskSpaceCache = { at: now, report };
    return report;
  };

  const volumeHealth = async () => {
    const volumeReport = await readVolumeReachability(volumePaths(), deps.freeSpace);
    const diskReport = diskReportCached();
    const guard = loadDiskSpaceSettings(deps.db);
    const pathsBlocking = !volumeReport.ok;
    const diskBlocking = guard.enabled && !diskReport.ok;
    return { volumeReport, pathsBlocking, diskBlocking };
  };

  const isInfrastructureBlocking = async (): Promise<boolean> => {
    const { pathsBlocking, diskBlocking } = await volumeHealth();
    return pathsBlocking || diskBlocking;
  };

  // How many releases auto may keep waiting for a search slot. Unbounded top-up is what killed the engine: the hunt
  // queued 1147 releases into batches 10 deep, and slskd — which holds every search's responses in memory — ran out
  // of memory and died. A shallow queue keeps the engine fed without growing past what it can hold.
  const MAX_WAITING_RELEASES = 100;

  const waitingReleases = (): number =>
    (
      deps.db
        .prepare("SELECT COUNT(*) AS n FROM releases WHERE status IN (?, ?)")
        .get(RELEASE_STATUS.search_queued, RELEASE_STATUS.searching) as { n: number }
    ).n;

  const runTopUp = async (): Promise<void> => {
    if (topUpBusy) return;
    const current = settings();
    if (!current.enabled || (await isInfrastructureBlocking())) return;
    const runner = deps.getRunner();
    if (runner === null) return;
    const waiting = waitingReleases();
    if (waiting >= MAX_WAITING_RELEASES) return;
    const { ids } = selectIdsForHuntStatuses(deps.db, scopeFilter(current), MAX_WAITING_RELEASES - waiting);
    if (ids.length === 0) return;
    topUpBusy = true;
    try {
      const result = startBatchesChunked(runner, ids);
      if (result.kind === "started" && result.accepted.length > 0) {
        logActivity(deps.db, {
          level: "info",
          scope: "search",
          releaseId: null,
          message: `Auto: queued hunt for ${result.accepted.length} releases.`,
        });
      }
    } finally {
      topUpBusy = false;
    }
  };

  const sweepDownloads = async (): Promise<void> => {
    if (sweepBusy) return;
    const current = settings();
    if (!current.enabled || (await isInfrastructureBlocking())) return;
    const downloads = deps.getDownloads();
    if (downloads === null) return;
    const ids = selectIdsForDownloadStatuses(deps.db, scopeFilter(current), MAX_BATCH_CHUNK);
    if (ids.length === 0) return;
    sweepBusy = true;
    lastDownloadSweepAt = Date.now();
    void queueBestCandidates(deps.db, downloads, ids)
      .then((result) => {
        if (result.queued > 0) {
          logActivity(deps.db, {
            level: "info",
            scope: "download",
            releaseId: null,
            message: `Auto: download best for ${result.queued} releases.`,
          });
        }
        runTopUp();
        if (ids.length === MAX_BATCH_CHUNK) {
          const remaining = selectIdsForDownloadStatuses(deps.db, scopeFilter(current), 1);
          if (remaining.length > 0) return true;
        }
        return false;
      })
      .finally(() => {
        sweepBusy = false;
      })
      .then((chain) => {
        if (chain === true) sweepDownloads();
      })
      .catch((error: unknown) => {
        // Same teardown race as tryDownloadOne: the recursion above can outlive the store it reads.
        if (!isStoreClosed(error)) console.error("Auto: download sweep failed", error);
      });
  };

  const tryDownloadOne = async (releaseId: number): Promise<void> => {
    if (!settings().enabled || (await isInfrastructureBlocking())) return;
    const downloads = deps.getDownloads();
    if (downloads === null) return;
    void queueBestCandidates(deps.db, downloads, [releaseId])
      .then((result) => {
        if (result.queued > 0) {
          logActivity(deps.db, {
            level: "info",
            scope: "download",
            releaseId,
            message: "Auto: download best queued.",
          });
        }
        runTopUp();
      })
      .catch((error: unknown) => {
        // A sweep that outlived the store has nothing left to do; anything else is worth hearing about.
        if (!isStoreClosed(error)) console.error("Auto: download best failed", error);
      });
  };

  return {
    snapshot: async () => {
      const current = settings();
      const { where, params } = selectionWhere(scopeFilter(current));
      const scopeTotal = (deps.db.prepare(`SELECT COUNT(*) AS n FROM releases ${where}`).get(...params) as { n: number }).n;
      const { volumeReport, pathsBlocking, diskBlocking } = await volumeHealth();
      const pausedReason =
        !current.enabled
          ? null
          : pathsBlocking
            ? volumeOutageMessage(volumeReport)
            : diskBlocking
              ? "Disk space guard: not enough free space for auto hunts and downloads."
              : null;
      const counts: AutoHuntCounts = {
        ...autoHuntCounts(deps.db, scopeFilter(current)),
        diskBlocking,
        pathsBlocking,
      };
      const phase: AutoHuntPhase = !current.enabled
        ? "off"
        : pausedReason !== null
          ? "paused"
          : counts.needSearch === 0 && counts.searching === 0 && counts.transferring === 0
            ? "done"
            : "running";
      return {
        ...current,
        counts,
        scopeTotal,
        pausedReason,
        phase,
      };
    },

    onBoot: () => {
      const current = settings();
      if (!current.enabled) return;
      sweepDownloads();
      runTopUp();
    },

    onEnabledTurnedOn: () => {
      sweepDownloads();
      runTopUp();
    },

    onEnabledTurnedOff: () => {
      const runner = deps.getRunner();
      if (runner === null) {
        return { cancelledBatches: 0, removedReleases: 0, flushedReleases: 0 };
      }
      const flush = runner.flushSearchQueue();
      if (flush.cancelledBatches > 0 || flush.flushedReleases > 0) {
        logActivity(deps.db, {
          level: "info",
          scope: "search",
          releaseId: null,
          message: `Auto off: flushed ${flush.flushedReleases} ${flush.flushedReleases === 1 ? "release" : "releases"} from the search queue${flush.cancelledBatches > 0 ? ` (${flush.cancelledBatches} waiting ${flush.cancelledBatches === 1 ? "batch" : "batches"} cancelled)` : ""}.`,
        });
      }
      return flush;
    },

    onReleaseSearchSettled: (releaseId, status) => {
      const current = settings();
      if (!current.enabled || !releaseMatchesScope(deps.db, releaseId, scopeFilter(current))) return;
      if (status === RELEASE_STATUS.candidates_found) {
        tryDownloadOne(releaseId);
        return;
      }
      runTopUp();
    },

    maybeTopUpHunts: () => {
      runTopUp();
    },

    maybeSweepDownloads: () => {
      sweepDownloads();
    },

    onDownloadPollTick: async () => {
      const blocking = await isInfrastructureBlocking();
      if (infrastructureWasBlocking && !blocking) {
        sweepDownloads();
        runTopUp();
      }
      infrastructureWasBlocking = blocking;
      const current = settings();
      if (!current.enabled || blocking || sweepBusy) return;
      const { needDownload } = autoHuntCounts(deps.db, scopeFilter(current));
      if (needDownload === 0) return;
      if (Date.now() - lastDownloadSweepAt < downloadSweepRetryMs) return;
      sweepDownloads();
    },
  };
};
