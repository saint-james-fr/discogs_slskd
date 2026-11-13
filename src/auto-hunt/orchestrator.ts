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
import { selectionWhere } from "../releases/list-releases.ts";
import {
  autoHuntCounts,
  releaseMatchesScope,
  selectIdsForDownloadStatuses,
  selectIdsForHuntStatuses,
} from "./eligibility.ts";

const downloadSweepRetryMs = 15_000;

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
  snapshot: () => AutoHuntSettings & {
    counts: AutoHuntCounts;
    scopeTotal: number;
    pausedReason: string | null;
    phase: AutoHuntPhase;
  };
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

  const volumePaths = (): VolumePaths => ({
    downloadsDir: deps.dirs.downloadsDir,
    libraryDir: deps.dirs.libraryDir,
    incompleteDir: deps.incompleteDir,
  });

  const volumeHealth = () => {
    const volumeReport = readVolumeReachability(volumePaths(), deps.freeSpace);
    const diskReport = readDiskSpace(deps.db, deps.dirs, deps.freeSpace);
    const guard = loadDiskSpaceSettings(deps.db);
    const pathsBlocking = !volumeReport.ok;
    const diskBlocking = guard.enabled && !diskReport.ok;
    return { volumeReport, pathsBlocking, diskBlocking };
  };

  const isInfrastructureBlocking = (): boolean => {
    const { pathsBlocking, diskBlocking } = volumeHealth();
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

  const runTopUp = (): void => {
    if (topUpBusy) return;
    const current = settings();
    if (!current.enabled || isInfrastructureBlocking()) return;
    const runner = deps.getRunner();
    if (runner === null) return;
    const waiting = waitingReleases();
    if (waiting >= MAX_WAITING_RELEASES) return;
    const { ids } = selectIdsForHuntStatuses(deps.db, current.filter, MAX_WAITING_RELEASES - waiting);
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

  const sweepDownloads = (): void => {
    if (sweepBusy) return;
    const current = settings();
    if (!current.enabled || isInfrastructureBlocking()) return;
    const downloads = deps.getDownloads();
    if (downloads === null) return;
    const ids = selectIdsForDownloadStatuses(deps.db, current.filter, MAX_BATCH_CHUNK);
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
          const remaining = selectIdsForDownloadStatuses(deps.db, current.filter, 1);
          if (remaining.length > 0) return true;
        }
        return false;
      })
      .finally(() => {
        sweepBusy = false;
      })
      .then((chain) => {
        if (chain === true) sweepDownloads();
      });
  };

  const tryDownloadOne = (releaseId: number): void => {
    if (!settings().enabled || isInfrastructureBlocking()) return;
    const downloads = deps.getDownloads();
    if (downloads === null) return;
    void queueBestCandidates(deps.db, downloads, [releaseId]).then((result) => {
      if (result.queued > 0) {
        logActivity(deps.db, {
          level: "info",
          scope: "download",
          releaseId,
          message: "Auto: download best queued.",
        });
      }
      runTopUp();
    });
  };

  return {
    snapshot: () => {
      const current = settings();
      const { where, params } = selectionWhere(current.filter);
      const scopeTotal = (deps.db.prepare(`SELECT COUNT(*) AS n FROM releases ${where}`).get(...params) as { n: number }).n;
      const { volumeReport, pathsBlocking, diskBlocking } = volumeHealth();
      const pausedReason =
        !current.enabled
          ? null
          : pathsBlocking
            ? volumeOutageMessage(volumeReport)
            : diskBlocking
              ? "Disk space guard: not enough free space for auto hunts and downloads."
              : null;
      const counts: AutoHuntCounts = {
        ...autoHuntCounts(deps.db, current.filter),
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
      if (!current.enabled || !releaseMatchesScope(deps.db, releaseId, current.filter)) return;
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

    onDownloadPollTick: () => {
      const blocking = isInfrastructureBlocking();
      if (infrastructureWasBlocking && !blocking) {
        sweepDownloads();
        runTopUp();
      }
      infrastructureWasBlocking = blocking;
      const current = settings();
      if (!current.enabled || blocking || sweepBusy) return;
      const { needDownload } = autoHuntCounts(deps.db, current.filter);
      if (needDownload === 0) return;
      if (Date.now() - lastDownloadSweepAt < downloadSweepRetryMs) return;
      sweepDownloads();
    },
  };
};
