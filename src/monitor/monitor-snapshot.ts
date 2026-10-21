import type { DatabaseSync } from "node:sqlite";

import type { BatchRecord, QueueDescription } from "../batches/batch-runner.ts";
import { RELEASE_STATUS, type ReleaseStatus } from "../db/schema.ts";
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
  speed_bps: number;
  slskd_state: string | null;
  peer_username: string;
  free_upload_slots: number;
  queue_length: number | null;
};

// slskd's state flags say where a file waits. Checked in the order slskd reaches them.
const waitingReason = (slskdState: string | null): string => {
  const flags = (slskdState ?? "").split(",").map((flag) => flag.trim());
  if (flags.includes("Remotely")) return "Waiting in the peer's upload queue";
  if (flags.includes("Locally")) return "Waiting for a free download slot in slskd";
  if (flags.includes("Requested")) return "Request sent to the peer, waiting for an answer";
  return "Queued in slskd";
};

const downloadReason = (row: DownloadRow): string => {
  if (row.status === RELEASE_STATUS.failed) return row.status_message ?? "Failed";
  if (row.status === RELEASE_STATUS.downloading) return "Downloading from the peer";
  return waitingReason(row.slskd_state);
};

const toDownload = (row: DownloadRow): MonitorDownload => ({
  releaseId: row.release_id,
  label: `${row.artist} — ${row.title}`,
  status: row.status,
  filesDone: row.files_done,
  filesTotal: row.files_total,
  filesFailed: row.files_failed,
  speedBps: row.speed_bps,
  peer: {
    username: row.peer_username,
    hasFreeUploadSlot: row.free_upload_slots === 1,
    queueLength: row.queue_length,
  },
  slskdState: row.slskd_state,
  reason: downloadReason(row),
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

const downloadsOf = (db: DatabaseSync): MonitorDownload[] => {
  const marks = DOWNLOAD_STATUSES.map(() => "?").join(", ");
  const rows = db
    .prepare(
      `SELECT r.release_id, r.artist, r.title, r.status, r.status_message,
              COUNT(d.id) AS files_total,
              SUM(CASE WHEN d.state = 'completed' THEN 1 ELSE 0 END) AS files_done,
              SUM(CASE WHEN d.state = 'failed' THEN 1 ELSE 0 END) AS files_failed,
              SUM(CASE WHEN d.state = 'downloading' THEN COALESCE(d.speed_bps, 0) ELSE 0 END) AS speed_bps,
              MAX(CASE WHEN d.state IN ('queued', 'downloading') THEN d.slskd_state END) AS slskd_state,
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
  return rows.map(toDownload);
};

// Everything the Monitor view shows, read in one pass. queue is null when slskd is not configured.
export const buildMonitorSnapshot = (db: DatabaseSync, queue: QueueDescription | null): MonitorSnapshot => ({
  generatedAt: new Date().toISOString(),
  searches: queue === null ? null : searchesOf(db, queue),
  downloads: downloadsOf(db),
  logs: recentActivity(db, LOG_LIMIT),
});
