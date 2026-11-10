import type { DatabaseSync } from "node:sqlite";

import type { BatchRunner, SkippedRelease } from "../batches/batch-runner.ts";
import { startBatchesChunked } from "../batches/start-chunked.ts";
import { RELEASE_STATUS, type ReleaseStatus } from "../db/schema.ts";
import { storedTrackCount } from "../discogs/tracklist-cache.ts";
import { IS_DOWNLOAD_ERROR_SQL } from "../releases/failure-kind.ts";
import {
  releaseIdsInInboxLane,
  type RetryableInboxLane,
} from "../releases/inbox-lanes.ts";
import { isBelowFloor, type QualityTier } from "../search/audio.ts";
import { latestCompletedSearchId } from "../search/latest-search.ts";
import { rankedCandidateRows } from "../search/ranked-candidates.ts";
import { isContested } from "../search/resolution.ts";
import { loadMatchSettings } from "../settings/match-settings.ts";
import type { DownloadService } from "./download-service.ts";
import { formatMinutes } from "./offline-peers.ts";
import { sleep } from "./sleep.ts";

// Pause between releases sent in a bulk action. slskd answers enqueue slowly while searches run, so one send at a time, spaced out.
const BULK_PACE_MS = 1000;

export type BulkQueueResult = {
  // Releases whose best candidate was sent to slskd in full.
  queued: number;
  // Releases left alone: their best candidate sits below the quality floor, so they stay in the list for a manual pick.
  belowFloor: number;
  // Releases left alone: their best candidate is missing tracks a peer proves exist, so the choice is the user's.
  incomplete: number[];
  skipped: SkippedRelease[];
};

export type BulkQueueOptions = {
  // A single row's own "Take anyway": the floor is the user's to overrule, once they chose that row.
  // Bulk actions never set it, so "Download best" keeps holding below-floor releases back.
  allowBelowFloor?: boolean;
};

export type RetryResult = {
  // Download errors sent through retry: their failed files re-queued, or their library move tried again.
  redownloading: number;
  // Releases searched again: search errors and no good match releases.
  searching: number;
  skipped: SkippedRelease[];
};

type RetryRow = { status: ReleaseStatus; is_download_error: number };

const errorMessageOf = (error: unknown): string => (error instanceof Error ? error.message : "Unknown error");

// Bulk actions are collection actions: a manual search's tracking row is never downloaded unattended. The row stays
// out of in_collection, so "download best" cannot pick a release the library does not hold.
const releaseIdsWithStatus = (db: DatabaseSync, status: ReleaseStatus): number[] =>
  (
    db
      .prepare("SELECT release_id FROM releases WHERE status = ? AND in_collection = 1 ORDER BY release_id")
      .all(status) as { release_id: number }[]
  ).map((row) => row.release_id);

const waitingCandidateIds = (db: DatabaseSync, releaseIds?: number[]): Set<number> => {
  if (releaseIds === undefined) return new Set(releaseIdsWithStatus(db, RELEASE_STATUS.candidates_found));
  if (releaseIds.length === 0) return new Set();
  const marks = releaseIds.map(() => "?").join(", ");
  const rows = db
    .prepare(
      `SELECT release_id FROM releases
       WHERE in_collection = 1 AND status = ? AND release_id IN (${marks})`,
    )
    .all(RELEASE_STATUS.candidates_found, ...releaseIds) as { release_id: number }[];
  return new Set(rows.map((row) => row.release_id));
};

// Downloads the rank-1 candidate of the latest search for each release waiting with candidates: every such release,
// or only the given ones. Whole folders, one release after another.
export const queueBestCandidates = async (
  db: DatabaseSync,
  downloads: DownloadService,
  releaseIds?: number[],
  options: BulkQueueOptions = {},
): Promise<BulkQueueResult> => {
  const result: BulkQueueResult = { queued: 0, belowFloor: 0, incomplete: [], skipped: [] };
  const waiting = waitingCandidateIds(db, releaseIds);
  const { tierOrder, floorTier } = loadMatchSettings(db);
  const targets = releaseIds ?? [...waiting];
  for (const [index, releaseId] of targets.entries()) {
    if (!waiting.has(releaseId)) {
      result.skipped.push({ releaseId, reason: "Not waiting with candidates." });
      continue;
    }
    if (index > 0) await sleep(BULK_PACE_MS);
    const searchId = latestCompletedSearchId(db, releaseId);
    const ranked = searchId === null ? [] : rankedCandidateRows(db, releaseId, searchId);
    if (ranked.length === 0) {
      result.skipped.push({ releaseId, reason: "No candidates in the latest search." });
      continue;
    }
    // The best candidate whose peer is not skipped as offline (R1).
    const skippedNow = await downloads.skippedPeers(ranked.map((candidate) => candidate.peer_username));
    const best = ranked.find((candidate) => !skippedNow.has(candidate.peer_username));
    if (best === undefined) {
      const soonest = Math.min(...skippedNow.values());
      result.skipped.push({
        releaseId,
        reason: `Every source is skipped as offline. The first returns in ${formatMinutes(soonest)}.`,
      });
      continue;
    }
    // A release whose only sources are below the floor is not downloaded unattended. It stays waiting, so the user
    // listens to the fallback themselves or searches again.
    if (!options.allowBelowFloor && isBelowFloor(tierOrder, best.quality_tier as QualityTier, floorTier)) {
      result.belowFloor += 1;
      continue;
    }
    // The best candidate is missing tracks a peer proves exist. Left in the list, where the row's own button opens
    // the resolution dialog, so the user picks quality against completeness. Same rule the row uses, so a row that
    // offers the dialog is exactly the row the bulk holds back. A fetched Discogs tracklist overrules the peers.
    if (isContested(best, ranked, storedTrackCount(db, releaseId))) {
      result.incomplete.push(releaseId);
      continue;
    }
    try {
      const sent = await downloads.queue(releaseId, { candidateId: best.id });
      if (sent.failed > 0) {
        result.skipped.push({ releaseId, reason: `${sent.failed} files not accepted by slskd.` });
      } else {
        result.queued += 1;
      }
    } catch (error) {
      result.skipped.push({ releaseId, reason: errorMessageOf(error) });
    }
  }
  return result;
};

// Every release in a Needs-you lane that supports bulk retry, without the browser loading the list first.
export const retryInboxLane = async (
  db: DatabaseSync,
  downloads: DownloadService,
  runner: BatchRunner,
  lane: RetryableInboxLane,
): Promise<RetryResult> => retryReleases(db, downloads, runner, releaseIdsInInboxLane(db, lane));

// Retries the releases picked in the Failed view. Each one gets the retry for its own error: a download error
// re-queues its failed files, and a search error or no good match is searched again with its default query.
export const retryReleases = async (
  db: DatabaseSync,
  downloads: DownloadService,
  runner: BatchRunner,
  releaseIds: number[],
): Promise<RetryResult> => {
  const result: RetryResult = { redownloading: 0, searching: 0, skipped: [] };
  const searchAgain: number[] = [];
  for (const releaseId of new Set(releaseIds)) {
    const row = db
      .prepare(`SELECT status, ${IS_DOWNLOAD_ERROR_SQL} AS is_download_error FROM releases WHERE release_id = ?`)
      .get(releaseId) as RetryRow | undefined;
    if (row === undefined) {
      result.skipped.push({ releaseId, reason: "not in the collection" });
      continue;
    }
    if (row.status === RELEASE_STATUS.no_good_match) {
      searchAgain.push(releaseId);
      continue;
    }
    if (row.status !== RELEASE_STATUS.failed) {
      result.skipped.push({ releaseId, reason: `status is ${row.status}` });
      continue;
    }
    if (row.is_download_error === 0) {
      searchAgain.push(releaseId);
      continue;
    }
    try {
      const retried = await downloads.retry(releaseId);
      if (retried.failed > 0) {
        const notAccepted = retried.failed - retried.heldForSkippedPeers;
        const reasons: string[] = [];
        if (notAccepted > 0) reasons.push(`${notAccepted} files not accepted by slskd.`);
        if (retried.heldForSkippedPeers > 0) {
          reasons.push(`${retried.heldForSkippedPeers} files wait until a skipped peer returns.`);
        }
        result.skipped.push({ releaseId, reason: reasons.join(" ") });
      } else {
        result.redownloading += 1;
      }
    } catch (error) {
      result.skipped.push({ releaseId, reason: errorMessageOf(error) });
    }
    await sleep(BULK_PACE_MS);
  }
  if (searchAgain.length > 0) {
    const started = startBatchesChunked(runner, searchAgain);
    result.skipped.push(...started.skipped);
    if (started.kind === "started") result.searching = started.accepted.length;
  }
  return result;
};
