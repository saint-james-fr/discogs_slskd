import type { DatabaseSync } from "node:sqlite";

import type { BatchRecord, QueueDescription } from "../batches/batch-runner.ts";
import { readActiveDownloads, type ActiveDownload, type PeerInfo } from "../downloads/active-downloads.ts";
import type { Telemetry } from "../downloads/telemetry-store.ts";
import { RELEASE_STATUS, type ReleaseStatus } from "../db/schema.ts";
import { recentActivity, type ActivityEntry } from "./activity-log.ts";
import { buildMonitorSuggestions, isSearchQueueStuck, type MonitorSuggestion } from "./monitor-suggestions.ts";

const LOG_LIMIT = 300;
const SEARCHING_NOW_LIMIT = 20;

export type MonitorSearches = {
  // Batches with at least one search running. Several can run at once, sharing the search slots.
  running: BatchRecord[];
  // Batches still waiting for their first search slot.
  queued: BatchRecord[];
  // Releases being searched right now.
  searchingCount: number;
  // "Artist — Title" of the first releases being searched, capped.
  searchingNow: string[];
  // Releases whose search has not started yet.
  waitingReleases: number;
};

// Kept as the old name so the Monitor view and its tests read the same.
export type MonitorDownload = ActiveDownload;
export type { PeerInfo };

export type MonitorSnapshot = {
  generatedAt: string;
  // Null when slskd is not configured, so no search can run.
  searches: MonitorSearches | null;
  stuckSearches: boolean;
  suggestions: MonitorSuggestion[];
  // Releases waiting for a human to pick a candidate. Top level because it does not depend on slskd: the
  // releases are already stored, and the chip links to Waiting whether or not a search can run now.
  candidatesFound: number;
  // The active transfer rows. Monitor no longer lists them; Downloads does (see the plan, R33).
  downloads: MonitorDownload[];
  logs: ActivityEntry[];
};

export type { MonitorSuggestion, MonitorSuggestionAction } from "./monitor-suggestions.ts";

const countReleases = (db: DatabaseSync, status: ReleaseStatus): number =>
  (db.prepare("SELECT COUNT(*) AS n FROM releases WHERE status = ?").get(status) as { n: number }).n;

const searchesOf = (db: DatabaseSync, queue: QueueDescription): MonitorSearches => {
  const searchingNow = db
    .prepare("SELECT artist || ' — ' || title AS label FROM releases WHERE status = ? ORDER BY updated_at LIMIT ?")
    .all(RELEASE_STATUS.searching, SEARCHING_NOW_LIMIT) as { label: string }[];
  return {
    running: queue.running,
    queued: queue.queued,
    searchingCount: countReleases(db, RELEASE_STATUS.searching),
    searchingNow: searchingNow.map((row) => row.label),
    waitingReleases: countReleases(db, RELEASE_STATUS.search_queued),
  };
};

// Everything the Monitor view shows, read in one pass. queue is null when slskd is not configured.
// telemetry holds the live progress of the pending downloads (see readPendingTelemetry).
export const buildMonitorSnapshot = (
  db: DatabaseSync,
  queue: QueueDescription | null,
  telemetry: Map<number, Telemetry>,
): MonitorSnapshot => {
  const logs = recentActivity(db, LOG_LIMIT);
  const stuckSearches = isSearchQueueStuck(db, queue);
  const searches = queue === null ? null : searchesOf(db, queue);
  return {
    generatedAt: new Date().toISOString(),
    searches,
    stuckSearches,
    suggestions: buildMonitorSuggestions({ db, searches, queue, logs, stuckSearches }),
    candidatesFound: countReleases(db, RELEASE_STATUS.candidates_found),
    downloads: readActiveDownloads(db, telemetry),
    logs,
  };
};
