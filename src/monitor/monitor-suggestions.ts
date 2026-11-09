import type { DatabaseSync } from "node:sqlite";

import type { QueueDescription } from "../batches/batch-runner.ts";
import { countSearchingReleases } from "../batches/recover-stuck-searches.ts";
import type { ActivityEntry } from "./activity-log.ts";
import type { MonitorSearches } from "./monitor-snapshot.ts";

export type MonitorSuggestionAction = "open_connections" | "recover_stuck" | "cancel_batch";

export type MonitorSuggestion = {
  id: string;
  tone: "info" | "warn";
  message: string;
  actionLabel: string;
  action: MonitorSuggestionAction;
  batchId?: string;
};

const STALE_QUEUED_BATCH_MS = 30 * 60 * 1000;

const logLooksLikeSlskdDown = (entries: ActivityEntry[]): boolean => {
  const tail = entries.slice(0, 40);
  for (const entry of tail) {
    if (entry.level === "error" || entry.level === "warn") {
      const text = entry.message.toLowerCase();
      if (
        text.includes("could not reach") ||
        text.includes("fetch failed") ||
        text.includes("econnrefused") ||
        text.includes("slskd") ||
        text.includes("soulseek")
      ) {
        return true;
      }
    }
  }
  return false;
};

export const isSearchQueueStuck = (db: DatabaseSync, queue: QueueDescription | null): boolean => {
  if (queue === null) return false;
  return countSearchingReleases(db) > 0 && queue.running.length === 0;
};

export const buildMonitorSuggestions = (input: {
  db: DatabaseSync;
  searches: MonitorSearches | null;
  queue: QueueDescription | null;
  logs: ActivityEntry[];
  stuckSearches: boolean;
}): MonitorSuggestion[] => {
  const out: MonitorSuggestion[] = [];
  const { searches, queue, logs, stuckSearches } = input;

  if (searches === null) {
    out.push({
      id: "configure-slskd",
      tone: "warn",
      message: "Soulseek is not connected, so hunts and downloads cannot run.",
      actionLabel: "Open Connections",
      action: "open_connections",
    });
    return out;
  }

  if (stuckSearches) {
    out.push({
      id: "stuck-searching",
      tone: "warn",
      message: `${searches.searchingCount} ${searches.searchingCount === 1 ? "release is" : "releases are"} marked as searching, but no batch is running.`,
      actionLabel: "Clear stuck searches",
      action: "recover_stuck",
    });
  }

  const now = Date.now();
  for (const batch of searches.queued) {
    const age = now - Date.parse(batch.createdAt);
    if (age >= STALE_QUEUED_BATCH_MS && batch.completed === 0 && batch.failed === 0) {
      out.push({
        id: `stale-batch-${batch.id}`,
        tone: "info",
        message: `Batch ${batch.id.slice(0, 8)} has waited a long time for a search slot.`,
        actionLabel: "Cancel batch",
        action: "cancel_batch",
        batchId: batch.id,
      });
      break;
    }
  }

  if (logLooksLikeSlskdDown(logs) && queue !== null) {
    out.push({
      id: "slskd-errors",
      tone: "warn",
      message: "Recent log lines mention Soulseek not answering. Confirm it is running.",
      actionLabel: "Check Connections",
      action: "open_connections",
    });
  }

  return out;
};
