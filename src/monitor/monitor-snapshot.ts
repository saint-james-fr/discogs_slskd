import type { DatabaseSync } from "node:sqlite";

import type { BatchRecord, QueueDescription } from "../batches/batch-runner.ts";
import { DOWNLOAD_STATE, RELEASE_STATUS, type DownloadState, type ReleaseStatus } from "../db/schema.ts";
import { telemetryFor, type Telemetry } from "../downloads/telemetry-store.ts";
import { recentActivity, type ActivityEntry } from "./activity-log.ts";

const LOG_LIMIT = 300;
const DOWNLOAD_LIMIT = 200;
const SEARCHING_NOW_LIMIT = 20;
const DOWNLOAD_STATUSES: readonly ReleaseStatus[] = [
  RELEASE_STATUS.downloading,
  RELEASE_STATUS.queued,
  RELEASE_STATUS.failed,
];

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

export type PeerInfo = {
  username: string;
  hasFreeUploadSlot: boolean;
  queueLength: number | null;
};

export type MonitorDownload = {
  releaseId: number;
  label: string;
  status: ReleaseStatus;
  filesDone: number;
  filesTotal: number;
  filesFailed: number;
  speedBps: number;
  peer: PeerInfo | null;
  // slskd's own state for the files still waiting, for example "Queued, Remotely". Null when none wait.
  slskdState: string | null;
  // Plain-language reason the release is where it is.
  reason: string;
};

export type MonitorSnapshot = {
  generatedAt: string;
  // Null when slskd is not configured, so no search can run.
  searches: MonitorSearches | null;
  downloads: MonitorDownload[];
  logs: ActivityEntry[];
};

type DownloadRow = {
  release_id: number;
  artist: string;
  title: string;
  status: ReleaseStatus;
  status_message: string | null;
  files_total: number;
  files_done: number;
  files_failed: number;
  peer_username: string;
  free_upload_slots: number;
  queue_length: number | null;
};

// Live numbers for one release, summed from the telemetry of its pending files.
type LiveTotals = {
  speedBps: number;
  slskdState: string | null;
};

// slskd's state flags say where a file waits. Checked in the order slskd reaches them.
const waitingReason = (slskdState: string | null): string => {
  const flags = (slskdState ?? "").split(",").map((flag) => flag.trim());
  if (flags.includes("Remotely")) return "Waiting in the peer's upload queue";
  if (flags.includes("Locally")) return "Waiting for a free download slot in slskd";
  if (flags.includes("Requested")) return "Request sent to the peer, waiting for an answer";
  return "Queued in slskd";
};

const downloadReason = (row: DownloadRow, slskdState: string | null): string => {
  if (row.status === RELEASE_STATUS.failed) return row.status_message ?? "Failed";
  if (row.status === RELEASE_STATUS.downloading) return "Downloading from the peer";
  return waitingReason(slskdState);
};

const toDownload = (row: DownloadRow, live: LiveTotals): MonitorDownload => ({
  releaseId: row.release_id,
  label: `${row.artist} — ${row.title}`,
  status: row.status,
  filesDone: row.files_done,
  filesTotal: row.files_total,
  filesFailed: row.files_failed,
  speedBps: live.speedBps,
  peer: {
    username: row.peer_username,
    hasFreeUploadSlot: row.free_upload_slots === 1,
    queueLength: row.queue_length,
  },
  slskdState: live.slskdState,
  reason: downloadReason(row, live.slskdState),
});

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

type PendingFileRow = {
  id: number;
  release_id: number;
  state: DownloadState;
  slskd_batch_id: string | null;
};

const latestState = (a: string | null, b: string | null): string | null => {
  if (a === null) return b;
  if (b === null) return a;
  return a > b ? a : b;
};

// Sums speed and slskd's state over the queued and downloading files of each release, like the SQL it replaces did.
const liveTotalsFor = (
  db: DatabaseSync,
  releaseIds: number[],
  telemetry: Map<number, Telemetry>,
): Map<number, LiveTotals> => {
  const totals = new Map<number, LiveTotals>();
  if (releaseIds.length === 0) return totals;
  const marks = releaseIds.map(() => "?").join(", ");
  const rows = db
    .prepare(
      `SELECT id, release_id, state, slskd_batch_id FROM downloads
       WHERE release_id IN (${marks}) AND state IN ('queued', 'downloading')`,
    )
    .all(...releaseIds) as PendingFileRow[];
  for (const row of rows) {
    const sum = totals.get(row.release_id) ?? { speedBps: 0, slskdState: null };
    const sample = telemetryFor(telemetry, row.id, row.slskd_batch_id);
    if (row.state === DOWNLOAD_STATE.downloading) sum.speedBps += sample?.speedBps ?? 0;
    sum.slskdState = latestState(sum.slskdState, sample?.slskdState ?? null);
    totals.set(row.release_id, sum);
  }
  return totals;
};

const downloadsOf = (db: DatabaseSync, telemetry: Map<number, Telemetry>): MonitorDownload[] => {
  const marks = DOWNLOAD_STATUSES.map(() => "?").join(", ");
  const rows = db
    .prepare(
      `SELECT r.release_id, r.artist, r.title, r.status, r.status_message,
              SUM(CASE WHEN d.state <> 'superseded' THEN 1 ELSE 0 END) AS files_total,
              SUM(CASE WHEN d.state = 'completed' THEN 1 ELSE 0 END) AS files_done,
              SUM(CASE WHEN d.state = 'failed' THEN 1 ELSE 0 END) AS files_failed,
              MAX(c.peer_username) AS peer_username,
              MAX(c.free_upload_slots) AS free_upload_slots,
              MAX(c.queue_length) AS queue_length
       FROM releases r
       JOIN downloads d ON d.release_id = r.release_id
       JOIN candidate_files cf ON cf.id = d.candidate_file_id
       JOIN candidates c ON c.id = cf.candidate_id
       WHERE r.status IN (${marks})
       GROUP BY r.release_id
       ORDER BY CASE r.status WHEN 'downloading' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END, r.updated_at DESC
       LIMIT ?`,
    )
    .all(...DOWNLOAD_STATUSES, DOWNLOAD_LIMIT) as DownloadRow[];
  const live = liveTotalsFor(db, rows.map((row) => row.release_id), telemetry);
  return rows.map((row) => toDownload(row, live.get(row.release_id) ?? { speedBps: 0, slskdState: null }));
};

// Everything the Monitor view shows, read in one pass. queue is null when slskd is not configured.
// telemetry holds the live progress of the pending downloads (see readPendingTelemetry).
export const buildMonitorSnapshot = (
  db: DatabaseSync,
  queue: QueueDescription | null,
  telemetry: Map<number, Telemetry>,
): MonitorSnapshot => ({
  generatedAt: new Date().toISOString(),
  searches: queue === null ? null : searchesOf(db, queue),
  downloads: downloadsOf(db, telemetry),
  logs: recentActivity(db, LOG_LIMIT),
});
