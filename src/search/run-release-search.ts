import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type { ClockStore } from "../downloads/clock-store.ts";
import { withTransaction } from "../db/transaction.ts";
import { RELEASE_STATUS, type ReleaseStatus } from "../db/schema.ts";
import { emitChange } from "../live/events.ts";
import { logActivity } from "../monitor/activity-log.ts";
import { classifySearchFailure, userFacingFailure } from "../releases/failure-reason.ts";
import { isLinkDownError } from "../slskd/link.ts";
import type { SlskdClient } from "../slskd/client.ts";
import type { SlskdSearchResponse } from "../slskd/types.ts";
import type { MatchSettings } from "../settings/match-settings.ts";
import { buildCandidates, buildTrackCandidates } from "./group-candidates.ts";
import { buildSearchText, matchBasisFromQuery, searchTextVariants } from "./build-query.ts";
import { evaluateCandidates, type ReleaseForMatch } from "./match.ts";
import { SEARCH_MODE, type SearchMode } from "./search-mode.ts";

export type SearchableRelease = ReleaseForMatch & {
  releaseId: number;
  title: string;
};

export type SearchDeps = {
  db: DatabaseSync;
  client: SlskdClient;
  searchTimeoutMs: number;
  responseLimit: number;
  fileLimit: number;
  // How often to ask slskd whether a search has finished.
  pollIntervalMs: number;
  // A peer that answers a search is reachable, so its offline skip ends (R3). Optional: without it nothing is skipped.
  clock?: ClockStore;
  afterReleaseSearch?: (releaseId: number, status: ReleaseStatus) => void | Promise<void>;
};

export type SearchOutcome = {
  releaseId: number;
  status: ReleaseStatus;
  candidateCount: number;
  message: string | null;
  // The engine itself was gone (slskd down, or not logged in to Soulseek). The release was never searched, so it is
  // not a failed release: the batch stops and puts it back, and the next run searches it properly.
  linkDown?: boolean;
};

// slskd keeps a search open a little past its own timeout. This margin covers that.
const COMPLETION_MARGIN_MS = 10_000;
// slskd queues a search for 5 to 15 s before its window starts, so the deadline allows one window of queue time.
// Past the deadline the search is stopped, and the responses it already has are kept.
const deadlineMs = (searchTimeoutMs: number): number => searchTimeoutMs * 2 + COMPLETION_MARGIN_MS;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const waitForCompletion = async (
  deps: SearchDeps,
  searchId: string,
  isCancelled: () => boolean,
): Promise<{ state: string; isComplete: boolean }> => {
  const deadline = Date.now() + deadlineMs(deps.searchTimeoutMs);
  for (;;) {
    if (isCancelled()) return { state: "cancelled", isComplete: false };
    const state = await deps.client.getSearch(searchId);
    if (state.isComplete || Date.now() >= deadline) {
      return { state: state.state, isComplete: state.isComplete };
    }
    await sleep(deps.pollIntervalMs);
  }
};

// After a stop, slskd finishes the search a moment later. Its responses are only complete then.
const STOP_SETTLE_MS = 5_000;
const waitUntilSettled = async (deps: SearchDeps, searchId: string): Promise<void> => {
  const deadline = Date.now() + STOP_SETTLE_MS;
  while (Date.now() < deadline) {
    const state = await deps.client.getSearch(searchId).catch(() => null);
    if (state === null || state.isComplete) return;
    await sleep(deps.pollIntervalMs);
  }
};

const nowIso = (): string => new Date().toISOString();

// Runs one search for one release, persists the candidates, and returns the new release status.
// overrideText replaces the default "artist title" query for a manual search. Matching still uses the release.
export const searchRelease = async (
  deps: SearchDeps,
  release: SearchableRelease,
  batchId: string,
  settings: MatchSettings,
  overrideText?: string,
  mode: SearchMode = SEARCH_MODE.release,
): Promise<SearchOutcome> => {
  const { db, client } = deps;
  let searchId = randomUUID();
  // A typed query is the user's words, sent as typed. A collection search asks for the full name first and keeps a
  // shorter one in reserve, for when nobody answers.
  const attemptTexts = overrideText === undefined ? searchTextVariants(release) : [overrideText];
  let searchText = attemptTexts[0] ?? buildSearchText(release);
  const startedAt = nowIso();

  const insertSearch = db.prepare(`
    INSERT INTO searches (release_id, slskd_search_id, query, state, response_count, started_at, batch_id)
    VALUES (?, ?, ?, 'running', 0, ?, ?)
  `);
  const searchRow = insertSearch.run(release.releaseId, searchId, searchText, startedAt, batchId);
  emitChange({ kind: "release", releaseId: release.releaseId });
  const localSearchId = Number(searchRow.lastInsertRowid);
  // The user removed this search from the list. Its outcome is dropped and the release stays out of the search.
  const isRemoved = (): boolean =>
    (db.prepare("SELECT state FROM searches WHERE id = ?").get(localSearchId) as { state: string }).state === "removed";
  const removedOutcome: SearchOutcome = {
    releaseId: release.releaseId,
    status: RELEASE_STATUS.not_searched,
    candidateCount: 0,
    message: null,
  };

  db.prepare(
    "UPDATE releases SET status = ?, status_message = NULL, updated_at = ? WHERE release_id = ?",
  ).run(RELEASE_STATUS.searching, startedAt, release.releaseId);
  emitChange({ kind: "release", releaseId: release.releaseId });

  try {
    // One slskd search, start to settled responses. slskd returns no responses while a search is still running, so a
    // search that did not finish on its own is stopped first, so the answers it already has can be read.
    const runOnce = async (text: string): Promise<SlskdSearchResponse[]> => {
      await client.startSearch({
        id: searchId,
        searchText: text,
        searchTimeoutMs: deps.searchTimeoutMs,
        responseLimit: deps.responseLimit,
        fileLimit: deps.fileLimit,
      });

      const finished = await waitForCompletion(deps, searchId, isRemoved);
      if (finished.state.includes("Errored")) {
        throw new Error("Soulseek could not finish this search");
      }
      if (!finished.isComplete) {
        await client.stopSearch(searchId).catch(() => undefined);
        await waitUntilSettled(deps, searchId);
      }
      return client.getResponses(searchId);
    };

    let responses = await runOnce(searchText);
    if (isRemoved()) return removedOutcome;

    const shorter = attemptTexts[1];
    // Nobody answered. A long "Artist, Featuring X & Y - A Side / B Side" is the usual cause: every extra word
    // narrows the peer set. Retrying the A side under the first artist turns up most of these, and one search row is
    // kept for the release, so the retry replaces the query rather than piling up beside it.
    if (responses.length === 0 && shorter !== undefined) {
      await client.deleteSearch(searchId).catch(() => undefined);
      searchId = randomUUID();
      searchText = shorter;
      db.prepare("UPDATE searches SET slskd_search_id = ?, query = ? WHERE id = ?").run(searchId, shorter, localSearchId);
      emitChange({ kind: "release", releaseId: release.releaseId });
      responses = await runOnce(shorter);
      if (isRemoved()) return removedOutcome;
    }

    await deps.clock?.clearSkips(responses.map((response) => response.username));
    // A track search returns files, so each file becomes its own candidate. A release search returns folders, and
    // keeps one candidate per peer so the same peer's other albums do not fill the list.
    const isTrack = mode === SEARCH_MODE.track;
    const drafts = isTrack ? buildTrackCandidates(responses) : buildCandidates(responses);
    // A manual search is judged by the typed words too. A collection batch sends "artist title" built from the row,
    // so the release name already is those words and a second basis would say nothing new.
    const typedBasis = overrideText === undefined ? undefined : matchBasisFromQuery(overrideText);
    const candidates = evaluateCandidates(drafts, release, settings, !isTrack, typedBasis);
    const status: ReleaseStatus =
      candidates.length > 0 ? RELEASE_STATUS.candidates_found : RELEASE_STATUS.no_good_match;
    const finishedAt = nowIso();

    withTransaction(db, () => {
      db.prepare(
        "UPDATE searches SET state = 'completed', response_count = ?, finished_at = ? WHERE id = ?",
      ).run(responses.length, finishedAt, localSearchId);

      const insertCandidate = db.prepare(`
        INSERT INTO candidates (search_id, release_id, peer_username, directory, file_count,
          total_bytes, quality_tier, upload_speed, free_upload_slots, queue_length, score, match_strength, is_chosen,
          check_verdict, check_checked_files, check_suspect_files)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
      `);
      const insertFile = db.prepare(`
        INSERT INTO candidate_files (candidate_id, remote_filename, size, extension, bit_rate, bit_depth, sample_rate, length, is_locked)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)
      `);

      for (const candidate of candidates) {
        const { draft } = candidate;
        const row = insertCandidate.run(
          localSearchId,
          release.releaseId,
          draft.username,
          draft.directory,
          draft.fileCount,
          draft.totalBytes,
          draft.tier,
          draft.uploadSpeed,
          draft.hasFreeUploadSlot ? 1 : 0,
          draft.queueLength,
          candidate.score,
          candidate.matchStrength,
          draft.check.verdict,
          draft.check.checkedFiles,
          draft.check.suspectFiles,
        );
        const candidateId = Number(row.lastInsertRowid);
        for (const file of draft.files) {
          insertFile.run(
            candidateId,
            file.remoteFilename,
            file.size,
            file.extension,
            file.bitRate,
            file.bitDepth,
            file.sampleRate,
            file.length,
          );
        }
      }

      db.prepare(
        "UPDATE releases SET status = ?, status_message = NULL, updated_at = ? WHERE release_id = ?",
      ).run(status, finishedAt, release.releaseId);
    });
    emitChange({ kind: "release", releaseId: release.releaseId });

    logActivity(db, {
      level: "info",
      scope: "search",
      releaseId: release.releaseId,
      message:
        status === RELEASE_STATUS.candidates_found
          ? `Search "${searchText}": ${candidates.length} candidates from ${responses.length} responses`
          : `Search "${searchText}": no candidate passed matching (${responses.length} responses)`,
    });

    await deps.afterReleaseSearch?.(release.releaseId, status);

    return {
      releaseId: release.releaseId,
      status,
      candidateCount: candidates.length,
      message: null,
    };
  } catch (error) {
    if (isRemoved()) return removedOutcome;
    const message = error instanceof Error ? error.message : "Unknown error";
    // A dead engine is not a verdict on the release. Marking it failed here is what turned one slskd crash into 772
    // failed releases overnight: every queued release was "failed" within 85 seconds without one search running.
    // The batch runner sees `linkDown` on the outcome and stops the whole batch instead.
    if (isLinkDownError(error)) {
      // Back to waiting, not `searching`: nothing is searching it, and the batch restore looks for this status.
      withTransaction(db, () => {
        db.prepare("UPDATE searches SET state = 'errored', finished_at = ? WHERE id = ?").run(nowIso(), localSearchId);
        db.prepare("UPDATE releases SET status = ?, updated_at = ? WHERE release_id = ?").run(
          RELEASE_STATUS.search_queued,
          nowIso(),
          release.releaseId,
        );
      });
      emitChange({ kind: "release", releaseId: release.releaseId });
      logActivity(db, {
        level: "warn",
        scope: "search",
        releaseId: release.releaseId,
        message: `Search "${searchText}" skipped, Soulseek is not reachable: ${message}`,
      });
      return {
        releaseId: release.releaseId,
        status: RELEASE_STATUS.search_queued,
        candidateCount: 0,
        message,
        linkDown: true,
      };
    }
    // The row says it in plain words; the raw message is kept for the activity log below.
    const shown = userFacingFailure(message);
    const failedAt = nowIso();
    withTransaction(db, () => {
      db.prepare("UPDATE searches SET state = 'errored', finished_at = ? WHERE id = ?").run(
        failedAt,
        localSearchId,
      );
      db.prepare(
        "UPDATE releases SET status = ?, status_message = ?, failure_reason = ?, updated_at = ? WHERE release_id = ?",
      ).run(RELEASE_STATUS.failed, shown, classifySearchFailure(message), failedAt, release.releaseId);
    });
    emitChange({ kind: "release", releaseId: release.releaseId });
    logActivity(db, {
      level: "error",
      scope: "search",
      releaseId: release.releaseId,
      message: `Search "${searchText}" failed: ${message}`,
    });
    await deps.afterReleaseSearch?.(release.releaseId, RELEASE_STATUS.failed);
    return {
      releaseId: release.releaseId,
      status: RELEASE_STATUS.failed,
      candidateCount: 0,
      message,
    };
  } finally {
    // Cleanup only. A failed delete must not change the outcome.
    await client.deleteSearch(searchId).catch(() => undefined);
  }
};
