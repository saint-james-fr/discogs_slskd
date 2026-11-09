import { RELEASE_STATUS } from "../db/schema.ts";
import { FAILURE_REASON } from "../releases/failure-reason.ts";
import { autoRetryFailedReleases, resetAutoRetryAttempts } from "./auto-retry.ts";
import { reconcileCompletedCopies } from "./reconcile-completed.ts";
import { settleRelease } from "./settle-release.ts";
import { cancelDownloads, type CancelResult } from "./cancel-downloads.ts";
import type { DownloadDeps } from "./deps.ts";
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
  type QueueResult,
} from "./queue-downloads.ts";
import { failOverRelease } from "./switch-candidate.ts";

export type RetryOutcome = QueueResult & {
  // Failed files left failed because their peer is skipped as offline.
  heldForSkippedPeers: number;
};

export type DownloadService = {
  queue: (releaseId: number, input: QueueInput) => Promise<QueueResult>;
  // One track from each of several candidates, as the resolution dialog's plan proposes.
  mix: (releaseId: number, picks: readonly MixPickInput[]) => Promise<QueueResult>;
  retry: (releaseId: number) => Promise<RetryOutcome>;
  cancel: (releaseId: number) => Promise<CancelResult>;
  pollOnce: () => Promise<void>;
  // Call once on startup, before polling. Returns how many downloads were marked failed.
  recover: () => number;
  // Remaining offline skip time for each of these peers that is skipped now.
  skippedPeers: (usernames: string[]) => Promise<Map<string, number>>;
};

export const createDownloadService = (deps: DownloadDeps): DownloadService => {
  const linkMonitor = createLinkMonitor({ db: deps.db, client: deps.client, clock: deps.clock });

  // Other sources first. The failed source is tried again only when no other source has the files.
  // `freshBudget` is set by a user action: their click starts the attempts over. The timer must not pass it.
  const retryRelease = async (releaseId: number, freshBudget: boolean): Promise<RetryOutcome> => {
    await adoptFailedDownloads(deps, releaseId);
    if (freshBudget) resetAutoRetryAttempts(deps.db, releaseId);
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
      await queueCandidate(deps, releaseId, input);
      // After the call, so a rejected queue leaves the budget of an exhausted release alone.
      resetAutoRetryAttempts(deps.db, releaseId);
      await failOverRelease(deps, releaseId);
      return summarize(deps, releaseId);
    },
    // Pressed by the user, so the release gets a fresh budget of automatic attempts.
    mix: async (releaseId, picks) => {
      await queueMix(deps, releaseId, picks);
      resetAutoRetryAttempts(deps.db, releaseId);
      await failOverRelease(deps, releaseId);
      return summarize(deps, releaseId);
    },
    retry: (releaseId) => retryRelease(releaseId, true),
    cancel: (releaseId) => cancelDownloads(deps, releaseId),
    // The link is checked first, so a return from an outage clears the skips before the downloads are polled.
    pollOnce: async () => {
      await linkMonitor.check();
      await pollDownloads(deps);
      // After the poll, so a release that just failed is settled and in the list of candidates for a retry.
      await autoRetryFailedReleases(deps.db, (releaseId) => retryRelease(releaseId, false));
    },
    recover: () => {
      const interrupted = markInterruptedDownloads(deps);
      const stuck = deps.db
        .prepare("SELECT release_id FROM releases WHERE status = 'failed' AND failure_reason = ?")
        .all(FAILURE_REASON.library_move) as { release_id: number }[];
      for (const { release_id } of stuck) {
        reconcileCompletedCopies(deps, release_id);
        settleRelease(deps, release_id);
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
      });
  }, intervalMs);
  return () => clearInterval(timer);
};
