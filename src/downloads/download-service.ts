import { RELEASE_STATUS } from "../db/schema.ts";
import { cancelDownloads, type CancelResult } from "./cancel-downloads.ts";
import type { DownloadDeps } from "./deps.ts";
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

export type DownloadService = {
  queue: (releaseId: number, input: QueueInput) => Promise<QueueResult>;
  retry: (releaseId: number) => Promise<QueueResult>;
  cancel: (releaseId: number) => Promise<CancelResult>;
  pollOnce: () => Promise<void>;
  // Call once on startup, before polling. Returns how many downloads were marked failed.
  recover: () => number;
};

export const createDownloadService = (deps: DownloadDeps): DownloadService => ({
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
    if (requireReleaseStatus(deps, releaseId).status === RELEASE_STATUS.failed) {
      await resendFailedDownloads(deps, releaseId);
    }
    return summarize(deps, releaseId);
  },
  cancel: (releaseId) => cancelDownloads(deps, releaseId),
  pollOnce: () => pollDownloads(deps),
  recover: () => markInterruptedDownloads(deps),
});

// Polls slskd on an interval. A tick is skipped while the previous poll is still running.
export const startDownloadPolling = (service: DownloadService, intervalMs: number, onError: (error: unknown) => void): (() => void) => {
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
