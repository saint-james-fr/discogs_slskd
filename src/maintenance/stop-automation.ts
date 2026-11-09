import type { DatabaseSync } from "node:sqlite";

import type { BatchRunner, FlushSearchQueueResult } from "../batches/batch-runner.ts";
import type { AutoHuntOrchestrator } from "../auto-hunt/orchestrator.ts";
import { cancelAllActiveDownloads, type CancelAllDownloadsResult } from "../downloads/cancel-all-downloads.ts";
import type { DownloadService } from "../downloads/download-service.ts";
import { logActivity } from "../monitor/activity-log.ts";
import { loadAutoHuntSettings, saveAutoHuntSettings } from "../settings/auto-hunt-settings.ts";

export type StopAutomationResult = {
  autoHuntDisabled: boolean;
  flush: FlushSearchQueueResult;
  downloads: CancelAllDownloadsResult | null;
};

export const stopAutomation = async (input: {
  db: DatabaseSync;
  runner: BatchRunner;
  orchestrator: AutoHuntOrchestrator;
  downloads: DownloadService | null;
  cancelDownloads: boolean;
}): Promise<StopAutomationResult> => {
  const wasEnabled = loadAutoHuntSettings(input.db).enabled;
  const flush = wasEnabled
    ? (() => {
        saveAutoHuntSettings(input.db, { enabled: false });
        const result = input.orchestrator.onEnabledTurnedOff();
        logActivity(input.db, {
          level: "info",
          scope: "search",
          releaseId: null,
          message: "Auto hunt turned off from Danger zone.",
        });
        return result;
      })()
    : input.runner.flushSearchQueue();
  if (!wasEnabled && (flush.flushedReleases > 0 || flush.cancelledBatches > 0)) {
    logActivity(input.db, {
      level: "warn",
      scope: "search",
      releaseId: null,
      message: `Search queue cleared: ${flush.flushedReleases} ${flush.flushedReleases === 1 ? "release" : "releases"} returned to the collection${flush.cancelledBatches > 0 ? `, ${flush.cancelledBatches} waiting ${flush.cancelledBatches === 1 ? "batch" : "batches"} cancelled` : ""}.`,
    });
  }

  const downloads =
    input.cancelDownloads && input.downloads !== null
      ? await cancelAllActiveDownloads(input.db, input.downloads)
      : null;

  return {
    autoHuntDisabled: wasEnabled,
    flush,
    downloads,
  };
};
