import { RELEASE_STATUS } from "../db/schema.ts";
import { emitChange } from "../live/events.ts";
import { logActivity } from "../monitor/activity-log.ts";
import { classifyDownloadFailure, FAILURE_REASON } from "../releases/failure-reason.ts";
import { isSlskdLinkUp } from "../slskd/link.ts";
import { autoRetryFailedReleases, resetAutoRetryAttempts } from "./auto-retry.ts";
import { reconcileCompletedCopies } from "./reconcile-completed.ts";
import { settleRelease } from "./settle-release.ts";
import { cancelDownloads, type CancelResult } from "./cancel-downloads.ts";
import type { DownloadDeps } from "./deps.ts";
import { defaultPathExists, diskSpaceMessage, readDiskSpace, requireFreeSpace, type DiskSpaceReport } from "./disk-guard.ts";
import { healVolumeOutage } from "./heal-volume-outage.ts";
import {
  readVolumeReachability,
  requireReachableVolumes,
  volumeOutageMessage,
  type VolumePaths,
} from "./volume-reachability.ts";
import { createLinkMonitor } from "./link-check.ts";
import { skippedPeersAmong } from "./offline-peers.ts";
import { markInterruptedDownloads, pollDownloads } from "./poll-downloads.ts";
import {
  adoptFailedDownloads,
  queueCandidate,
  queueMix,
  requireReleaseStatus,
  resendFailedDownloads,
  summarize,
  type MixPickInput,
  type QueueInput,
  type QueueMixOptions,
  type QueueResult,
} from "./queue-downloads.ts";
import { failOverRelease } from "./switch-candidate.ts";
import { queueGapTracks, type GapQueueRequest } from "../releases/gap-queue.ts";

export type RetryOutcome = QueueResult & {
  // Failed files left failed because their peer is skipped as offline.
  heldForSkippedPeers: number;
};

export type DownloadServiceHooks = {
  onAutoRetryExhausted?: (releaseId: number) => void | Promise<void>;
};

export type DownloadService = {
  queue: (releaseId: number, input: QueueInput) => Promise<QueueResult>;
  // One track from each of several candidates, as the resolution dialog's plan proposes.
  mix: (releaseId: number, picks: readonly MixPickInput[], options?: QueueMixOptions) => Promise<QueueResult>;
  queueGap: (releaseId: number, request?: GapQueueRequest) => Promise<QueueResult>;
  retry: (releaseId: number) => Promise<RetryOutcome>;
  cancel: (releaseId: number) => Promise<CancelResult>;
  pollOnce: () => Promise<void>;
  // Call once on startup, before polling. Returns how many downloads were marked failed.
  recover: () => Promise<number>;
  // Remaining offline skip time for each of these peers that is skipped now.
  skippedPeers: (usernames: string[]) => Promise<Map<string, number>>;
  // Both guarded volumes, with how much room is left right now. Read on demand, never cached.
  diskSpace: () => DiskSpaceReport;
};

// Rows written before failure_reason existed only carry the message, so it stands in when the column is empty.
const isLibraryMoveFailure = (deps: DownloadDeps, releaseId: number): boolean => {
  const row = deps.db
    .prepare("SELECT status, failure_reason AS reason, status_message AS message FROM releases WHERE release_id = ?")
    .get(releaseId) as { status: string; reason: string | null; message: string | null } | undefined;
  if (row === undefined || row.status !== RELEASE_STATUS.failed) return false;
  return (row.reason ?? classifyDownloadFailure(row.message)) === FAILURE_REASON.library_move;
};

export const createDownloadService = (deps: DownloadDeps, hooks: DownloadServiceHooks = {}): DownloadService => {
  const linkMonitor = createLinkMonitor({ db: deps.db, client: deps.client, clock: deps.clock });
  // The disk guard reads both folders, so a release staged on one volume and moved to another is checked twice.
  const dirs = { downloadsDir: deps.downloadsDir, libraryDir: deps.libraryDir };
  const volumePaths = (): VolumePaths => ({
    downloadsDir: deps.downloadsDir,
    libraryDir: deps.libraryDir,
    incompleteDir: deps.incompleteDir,
  });
  const guard = async (): Promise<void> => {
    // Not probed: the queue path runs per release, and a readdir per release on a slow share costs more than the
    // stat it replaces. The poll tick probes instead, and its finding blocks this guard through pathsBlocking.
    await requireReachableVolumes(volumePaths(), deps.freeSpace);
    requireFreeSpace(deps.db, dirs, deps.freeSpace);
  };
  // One line per outage, not one per poll: auto-retry runs every few seconds and would otherwise repeat it.
  let diskFullLogged = false;
  let pathsOfflineLogged = false;
  let pathsWereOffline = false;
  const noteDiskFull = (): void => {
    if (diskFullLogged) return;
    diskFullLogged = true;
    logActivity(deps.db, { level: "warn", scope: "download", releaseId: null, message: diskSpaceMessage(readDiskSpace(deps.db, dirs, deps.freeSpace)) });
  };
  const clearDiskFull = (): void => {
    diskFullLogged = false;
  };

  // Other sources first. The failed source is tried again only when no other source has the files.
  // `freshBudget` is set by a user action: their click starts the attempts over. The timer must not pass it.
  const retryRelease = async (releaseId: number, freshBudget: boolean): Promise<RetryOutcome> => {
    // The tracks arrived; only the move into the library failed. Re-filing them is the retry — asking for them
    // again would send a second copy of files already on disk, and the source would refuse the finished transfer.
    if (isLibraryMoveFailure(deps, releaseId)) {
      if (freshBudget) resetAutoRetryAttempts(deps.db, releaseId);
      reconcileCompletedCopies(deps, releaseId);
      await settleRelease(deps, releaseId);
      return { ...summarize(deps, releaseId), heldForSkippedPeers: 0 };
    }
    await adoptFailedDownloads(deps, releaseId);
    if (freshBudget) resetAutoRetryAttempts(deps.db, releaseId);
    // A retry writes the same bytes back to the same volume, so it is gated exactly like a first queue.
    await guard();
    await failOverRelease(deps, releaseId);
    let heldForSkippedPeers = 0;
    if (requireReleaseStatus(deps, releaseId).status === RELEASE_STATUS.failed) {
      heldForSkippedPeers = await resendFailedDownloads(deps, releaseId);
    }
    return { ...summarize(deps, releaseId), heldForSkippedPeers };
  };

  const service: DownloadService = {
    skippedPeers: (usernames) => skippedPeersAmong(deps.clock, usernames),
    // A source that fails at once (offline, refused by slskd) hands its files to the next source right away.
    queue: async (releaseId, input) => {
      await guard();
      clearDiskFull();
      await queueCandidate(deps, releaseId, input);
      // After the call, so a rejected queue leaves the budget of an exhausted release alone.
      resetAutoRetryAttempts(deps.db, releaseId);
      await failOverRelease(deps, releaseId);
      return summarize(deps, releaseId);
    },
    // Pressed by the user, so the release gets a fresh budget of automatic attempts.
    mix: async (releaseId, picks, options = {}) => {
      await guard();
      clearDiskFull();
      await queueMix(deps, releaseId, picks, options);
      resetAutoRetryAttempts(deps.db, releaseId);
      await failOverRelease(deps, releaseId);
      return summarize(deps, releaseId);
    },
    queueGap: async (releaseId, request) => {
      await guard();
      clearDiskFull();
      await queueGapTracks(deps, releaseId, request);
      resetAutoRetryAttempts(deps.db, releaseId);
      await failOverRelease(deps, releaseId);
      return summarize(deps, releaseId);
    },
    retry: (releaseId) => retryRelease(releaseId, true),
    cancel: (releaseId) => cancelDownloads(deps, releaseId),
    // The link is checked first, so a return from an outage clears the skips before the downloads are polled.
    pollOnce: async () => {
      const reachability = await readVolumeReachability(volumePaths(), deps.freeSpace, {
        probeReadable: true,
        // A test or a caller that injected a reader owns the reachability answer; probing the real disk would
        // overrule the outage it is simulating.
        honourInjectedReader: deps.freeSpace !== undefined,
      });
      const pathsOffline = !reachability.ok;
      // Tell the shared existence cache whether the volume is answering. While it is not, a cold path answers from
      // the last known value instead of parking the event loop inside stat on a wedged share.
      defaultPathExists.markWedged?.(pathsOffline);

      if (pathsOffline) {
        if (!pathsOfflineLogged) {
          pathsOfflineLogged = true;
          const detail = volumeOutageMessage(reachability);
          logActivity(deps.db, {
            level: "warn",
            scope: "download",
            releaseId: null,
            message: detail,
          });
          // One event per transition, not per poll: the shell shows its banner from this and never stats the
          // volume itself, which is what kept the outage silent.
          emitChange({ kind: "paths", reachable: false, message: detail });
        }
        pathsWereOffline = true;
        await linkMonitor.check();
        await pollDownloads(deps, { pathsOffline: true });
        return;
      }

      if (pathsWereOffline) {
        pathsWereOffline = false;
        pathsOfflineLogged = false;
        emitChange({ kind: "paths", reachable: true, message: null });
        await healVolumeOutage(deps);
      }

      await linkMonitor.check();
      await pollDownloads(deps);
      // Auto-retry is a timer, so a full disk must pause it rather than make it fail loudly every few seconds.
      const space = readDiskSpace(deps.db, dirs, deps.freeSpace);
      if (!space.ok) {
        noteDiskFull();
      } else {
        clearDiskFull();
        // After the poll, so a release that just failed is settled and in the list of candidates for a retry.
        await autoRetryFailedReleases(
          deps.db,
          (releaseId) => retryRelease(releaseId, false),
          hooks.onAutoRetryExhausted,
          () => isSlskdLinkUp(deps.client),
        );
      }
    },
    diskSpace: () => readDiskSpace(deps.db, dirs, deps.freeSpace),
    recover: async () => {
      const interrupted = markInterruptedDownloads(deps);
      if ((await readVolumeReachability(volumePaths(), deps.freeSpace)).ok) {
        await healVolumeOutage(deps);
      }
      return interrupted;
    },
  };
  return service;
};

// Polls slskd on an interval. A tick is skipped while the previous poll is still running.
export const startDownloadPolling = (
  service: DownloadService,
  intervalMs: number,
  onError: (error: unknown) => void,
  onTick?: () => void,
): (() => void) => {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    service
      .pollOnce()
      .catch(onError)
      .finally(() => {
        running = false;
        onTick?.();
      });
  }, intervalMs);
  return () => clearInterval(timer);
};
