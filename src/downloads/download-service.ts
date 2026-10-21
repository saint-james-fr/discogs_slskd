import { RELEASE_STATUS } from "../db/schema.ts";
import { cancelDownloads, type CancelResult } from "./cancel-downloads.ts";
import type { DownloadDeps } from "./deps.ts";
import { createLinkMonitor } from "./link-check.ts";
import { skippedPeersAmong } from "./offline-peers.ts";
import { markInterruptedDownloads, pollDownloads } from "./poll-downloads.ts";
import {
  adoptFailedDownloads,
  queueCandidate,
  requireReleaseStatus,
  resendFailedDownloads,
  summarize,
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

  return {
    skippedPeers: (usernames) => skippedPeersAmong(deps.clock, usernames),
    // A source that fails at once (offline, refused by slskd) hands its files to the next source right away.
    queue: async (releaseId, input) => {
      await queueCandidate(deps, releaseId, input);
      await failOverRelease(deps, releaseId);
      return summarize(deps, releaseId);
    },
    // Other sources first. The failed source is tried again only when no other source has the files.
    retry: async (releaseId) => {
      await adoptFailedDownloads(deps, releaseId);
      await failOverRelease(deps, releaseId);
      let heldForSkippedPeers = 0;
      if (requireReleaseStatus(deps, releaseId).status === RELEASE_STATUS.failed) {
        heldForSkippedPeers = await resendFailedDownloads(deps, releaseId);
      }
      return { ...summarize(deps, releaseId), heldForSkippedPeers };
    },
    cancel: (releaseId) => cancelDownloads(deps, releaseId),
    // The link is checked first, so a return from an outage clears the skips before the downloads are polled.
    pollOnce: async () => {
      await linkMonitor.check();
      await pollDownloads(deps);
    },
    recover: () => markInterruptedDownloads(deps),
  };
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
