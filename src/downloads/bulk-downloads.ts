import type { DatabaseSync } from "node:sqlite";

import type { BatchRunner, SkippedRelease } from "../batches/batch-runner.ts";
import { RELEASE_STATUS, type ReleaseStatus } from "../db/schema.ts";
import type { DiscogsClient } from "../discogs/client.ts";
import { resolveTracklist, storedTrackCount } from "../discogs/tracklist-cache.ts";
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
export const BULK_PACE_MS = 1000;

export type BulkQueueResult = {
  // Releases whose best candidate was sent to slskd in full.
  queued: number;
  // Releases left alone: their best candidate sits below the quality floor, so they stay in the list for a manual pick.
  belowFloor: number;
  // Releases left alone: their best candidate is missing tracks a peer proves exist, so the choice is the user's.
  contested: number[];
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
// out of in_collection, so "download best" cannot pick a release the library does not hold. A want is reachable
// only when it is named explicitly (the Wanted list's selection, or Auto Hunt's include-wantlist scope resolved the
// ids itself), never through the no-ids sweep this function serves.
const releaseIdsWithStatus = (db: DatabaseSync, status: ReleaseStatus): number[] =>
  (
    db
      .prepare("SELECT release_id FROM releases WHERE status = ? AND in_collection = 1 ORDER BY release_id")
      .all(status) as { release_id: number }[]
  ).map((row) => row.release_id);

// Explicit ids are trusted: the caller resolved them through a scope (a page selection, or an Auto Hunt filter
// that may include the wantlist). The sweep without ids stays collection-only, which is what keeps a want out of
// an unattended run nobody asked for.
const waitingCandidateIds = (db: DatabaseSync, releaseIds?: number[]): Set<number> => {
  if (releaseIds === undefined) return new Set(releaseIdsWithStatus(db, RELEASE_STATUS.candidates_found));
  if (releaseIds.length === 0) return new Set();
  const marks = releaseIds.map(() => "?").join(", ");
  const rows = db
    .prepare(
      `SELECT release_id FROM releases
       WHERE status = ? AND (in_collection = 1 OR wantlist_added_at IS NOT NULL) AND release_id IN (${marks})`,
    )
    .all(RELEASE_STATUS.candidates_found, ...releaseIds) as { release_id: number }[];
  return new Set(rows.map((row) => row.release_id));
};

export type QueueOneOutcome =
  | { kind: "queued" }
  | { kind: "below_floor" }
  | { kind: "contested" }
  | { kind: "skipped"; reason: string };

export const queueBestOneRelease = async (
  db: DatabaseSync,
  downloads: DownloadService,
  releaseId: number,
  options: BulkQueueOptions = {},
): Promise<QueueOneOutcome> => {
  const waiting = waitingCandidateIds(db, [releaseId]);
  if (!waiting.has(releaseId)) {
    return { kind: "skipped", reason: "Not waiting with candidates." };
  }
  const searchId = latestCompletedSearchId(db, releaseId);
  const ranked = searchId === null ? [] : rankedCandidateRows(db, releaseId, searchId);
  if (ranked.length === 0) {
    return { kind: "skipped", reason: "No candidates in the latest search." };
  }
  const { tierOrder, floorTier } = loadMatchSettings(db);
  const skippedNow = await downloads.skippedPeers(ranked.map((candidate) => candidate.peer_username));
  const best = ranked.find((candidate) => !skippedNow.has(candidate.peer_username));
  if (best === undefined) {
    const soonest = Math.min(...skippedNow.values());
    return {
      kind: "skipped",
      reason: `Every source is skipped as offline. The first returns in ${formatMinutes(soonest)}.`,
    };
  }
  if (!options.allowBelowFloor && isBelowFloor(tierOrder, best.quality_tier as QualityTier, floorTier)) {
    return { kind: "below_floor" };
  }
  if (isContested(best, ranked, storedTrackCount(db, releaseId))) {
    return { kind: "contested" };
  }
  try {
    const sent = await downloads.queue(releaseId, { candidateId: best.id });
    if (sent.failed > 0) {
      return { kind: "skipped", reason: `${sent.failed} files not accepted by slskd.` };
    }
    return { kind: "queued" };
  } catch (error) {
    return { kind: "skipped", reason: errorMessageOf(error) };
  }
};

// Downloads the rank-1 candidate of the latest search for each release waiting with candidates: every such release,
// or only the given ones. Whole folders, one release after another.
export const queueBestCandidates = async (
  db: DatabaseSync,
  downloads: DownloadService,
  releaseIds?: number[],
  options: BulkQueueOptions = {},
): Promise<BulkQueueResult> => {
  const result: BulkQueueResult = { queued: 0, belowFloor: 0, contested: [], skipped: [] };
  const waiting = waitingCandidateIds(db, releaseIds);
  const targets = releaseIds ?? [...waiting];
  for (const [index, releaseId] of targets.entries()) {
    if (!waiting.has(releaseId)) {
      result.skipped.push({ releaseId, reason: "Not waiting with candidates." });
      continue;
    }
    if (index > 0) await sleep(BULK_PACE_MS);
    const outcome = await queueBestOneRelease(db, downloads, releaseId, options);
    switch (outcome.kind) {
      case "queued":
        result.queued += 1;
        break;
      case "below_floor":
        result.belowFloor += 1;
        break;
      case "contested":
        result.contested.push(releaseId);
        break;
      case "skipped":
        result.skipped.push({ releaseId, reason: outcome.reason });
        break;
      default: {
        const _exhaustive: never = outcome;
        throw new Error(`Unexpected queue outcome: ${JSON.stringify(_exhaustive)}`);
      }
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
  discogs?: DiscogsClient | null,
): Promise<RetryResult> =>
  retryReleases(db, downloads, runner, releaseIdsInInboxLane(db, lane), discogs);

export type RetryOneOutcome =
  | { kind: "redownloading" }
  | { kind: "searching" }
  | { kind: "skipped"; reason: string };

const ensureTracklistForSearch = async (
  db: DatabaseSync,
  discogs: DiscogsClient | null | undefined,
  releaseId: number,
): Promise<void> => {
  if (discogs === null || discogs === undefined) return;
  try {
    await resolveTracklist(db, discogs, releaseId);
  } catch {
    // The hunt still runs; ranking is weaker without a list, which is better than blocking the whole lane.
  }
};

export const retryOneRelease = async (
  db: DatabaseSync,
  downloads: DownloadService,
  runner: BatchRunner,
  releaseId: number,
  discogs?: DiscogsClient | null,
): Promise<RetryOneOutcome> => {
  const row = db
    .prepare(`SELECT status, ${IS_DOWNLOAD_ERROR_SQL} AS is_download_error FROM releases WHERE release_id = ?`)
    .get(releaseId) as RetryRow | undefined;
  if (row === undefined) {
    return { kind: "skipped", reason: "not in the collection" };
  }
  if (row.status === RELEASE_STATUS.no_good_match || (row.status === RELEASE_STATUS.failed && row.is_download_error === 0)) {
    await ensureTracklistForSearch(db, discogs, releaseId);
    const started = runner.start([releaseId]);
    if (started.kind === "started") return { kind: "searching" };
    const [skip] = started.skipped;
    return { kind: "skipped", reason: skip?.reason ?? "could not start search" };
  }
  if (row.status !== RELEASE_STATUS.failed) {
    return { kind: "skipped", reason: `status is ${row.status}` };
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
      return { kind: "skipped", reason: reasons.join(" ") };
    }
    return { kind: "redownloading" };
  } catch (error) {
    return { kind: "skipped", reason: errorMessageOf(error) };
  }
};

// Retries the releases picked in the Failed view. Each one gets the retry for its own error: a download error
// re-queues its failed files, and a search error or no good match is searched again with its default query.
export const retryReleases = async (
  db: DatabaseSync,
  downloads: DownloadService,
  runner: BatchRunner,
  releaseIds: number[],
  discogs?: DiscogsClient | null,
): Promise<RetryResult> => {
  const result: RetryResult = { redownloading: 0, searching: 0, skipped: [] };
  for (const [index, releaseId] of [...new Set(releaseIds)].entries()) {
    if (index > 0) await sleep(BULK_PACE_MS);
    const outcome = await retryOneRelease(db, downloads, runner, releaseId, discogs);
    switch (outcome.kind) {
      case "redownloading":
        result.redownloading += 1;
        break;
      case "searching":
        result.searching += 1;
        break;
      case "skipped":
        result.skipped.push({ releaseId, reason: outcome.reason });
        break;
      default: {
        const _exhaustive: never = outcome;
        throw new Error(`Unexpected retry outcome: ${JSON.stringify(_exhaustive)}`);
      }
    }
  }
  return result;
};
