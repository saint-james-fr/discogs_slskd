import type { DatabaseSync } from "node:sqlite";

import type { BatchRunner } from "../batches/batch-runner.ts";
import { RELEASE_STATUS, type ReleaseStatus } from "../db/schema.ts";
import type { DownloadService } from "../downloads/download-service.ts";
import { queueBestCandidates } from "../downloads/bulk-downloads.ts";
import { readDiskSpace, type DiskGuardDirs, type FreeSpaceReader } from "../downloads/disk-guard.ts";
import { logActivity } from "../monitor/activity-log.ts";
import { loadAutoHuntSettings, type AutoHuntSettings } from "../settings/auto-hunt-settings.ts";
import { loadDiskSpaceSettings } from "../settings/disk-space-settings.ts";
import {
  autoHuntCounts,
  releaseMatchesFilter,
  selectIdsForDownloadStatuses,
  selectIdsForHuntStatuses,
} from "./eligibility.ts";

const MAX_AUTO_TOP_UP = 2000;

export type AutoHuntCounts = {
  needSearch: number;
  searching: number;
  needDownload: number;
  diskBlocking: boolean;
};

export type AutoHuntOrchestrator = {
  snapshot: () => AutoHuntSettings & { counts: AutoHuntCounts; pausedReason: string | null };
  onBoot: () => void;
  onEnabledTurnedOn: () => void;
  onReleaseSearchSettled: (releaseId: number, status: ReleaseStatus) => void;
  maybeTopUpHunts: () => void;
};

type AutoHuntDeps = {
  db: DatabaseSync;
  getRunner: () => BatchRunner | null;
  getDownloads: () => DownloadService | null;
  dirs: DiskGuardDirs;
  freeSpace?: FreeSpaceReader;
};

export const createAutoHuntOrchestrator = (deps: AutoHuntDeps): AutoHuntOrchestrator => {
  let topUpBusy = false;

  const settings = (): AutoHuntSettings => loadAutoHuntSettings(deps.db);

  const isDiskBlocking = (): boolean => {
    const report = readDiskSpace(deps.db, deps.dirs, deps.freeSpace);
    const guard = loadDiskSpaceSettings(deps.db);
    return guard.enabled && !report.ok;
  };

  const pausedReason = (): string | null => {
    if (!settings().enabled) return null;
    if (isDiskBlocking()) return "Disk space guard: not enough free space for auto hunts and downloads.";
    return null;
  };

  const runTopUp = (): void => {
    if (topUpBusy) return;
    const current = settings();
    if (!current.enabled || isDiskBlocking()) return;
    const runner = deps.getRunner();
    if (runner === null) return;
    const { ids } = selectIdsForHuntStatuses(deps.db, current.filter, MAX_AUTO_TOP_UP);
    if (ids.length === 0) return;
    topUpBusy = true;
    try {
      const result = runner.start(ids);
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
    const current = settings();
    if (!current.enabled || isDiskBlocking()) return;
    const downloads = deps.getDownloads();
    if (downloads === null) return;
    const ids = selectIdsForDownloadStatuses(deps.db, current.filter, MAX_AUTO_TOP_UP);
    if (ids.length === 0) return;
    void queueBestCandidates(deps.db, downloads, ids).then((result) => {
      if (result.queued > 0) {
        logActivity(deps.db, {
          level: "info",
          scope: "download",
          releaseId: null,
          message: `Auto: download best for ${result.queued} releases.`,
        });
      }
      runTopUp();
    });
  };

  const tryDownloadOne = (releaseId: number): void => {
    if (!settings().enabled || isDiskBlocking()) return;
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
      return {
        ...current,
        counts: { ...autoHuntCounts(deps.db, current.filter), diskBlocking: isDiskBlocking() },
        pausedReason: pausedReason(),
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

    onReleaseSearchSettled: (releaseId, status) => {
      const current = settings();
      if (!current.enabled || !releaseMatchesFilter(deps.db, releaseId, current.filter)) return;
      if (status === RELEASE_STATUS.candidates_found) {
        tryDownloadOne(releaseId);
        return;
      }
      runTopUp();
    },

    maybeTopUpHunts: () => {
      runTopUp();
    },
  };
};
