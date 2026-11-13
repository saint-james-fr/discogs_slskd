import type { DatabaseSync } from "node:sqlite";

import type { BatchRunner } from "../batches/batch-runner.ts";
import { RELEASE_STATUS, type ReleaseStatus } from "../db/schema.ts";
import type { DiscogsClient } from "../discogs/client.ts";
import { resolveTracklist } from "../discogs/tracklist-cache.ts";
import { emitChange } from "../live/events.ts";
import { logActivity } from "../monitor/activity-log.ts";
import { FAILURE_REASON } from "../releases/failure-reason.ts";
import { isBelowFloor } from "../search/audio.ts";
import { latestCompletedSearchId } from "../search/latest-search.ts";
import { getResolution } from "../search/resolution.ts";
import { trackKeyOf } from "../search/track-key.ts";
import { loadAutoRetrySettings } from "../settings/auto-retry-settings.ts";
import { loadMatchSettings } from "../settings/match-settings.ts";
import type { DownloadDeps } from "./deps.ts";
import { startDownload, summarize } from "./queue-downloads.ts";
import { settleRelease } from "./settle-release.ts";
import { artistOf, ownedTracksOf } from "./switch-candidate.ts";

type FailedRow = { id: number; remote_filename: string };

const nowIso = (): string => new Date().toISOString();

export const clearEscalationMarkers = (db: DatabaseSync, releaseId: number): void => {
  db.prepare("UPDATE releases SET escalation_pending = 0, escalation_at = NULL WHERE release_id = ?").run(releaseId);
};

const escalationRow = (
  db: DatabaseSync,
  releaseId: number,
): { escalation_pending: number; escalation_at: string | null } | undefined =>
  db
    .prepare("SELECT escalation_pending, escalation_at FROM releases WHERE release_id = ?")
    .get(releaseId) as { escalation_pending: number; escalation_at: string | null } | undefined;

const markEscalationFinished = (db: DatabaseSync, releaseId: number): void => {
  db.prepare("UPDATE releases SET escalation_pending = 0, escalation_at = ? WHERE release_id = ?").run(nowIso(), releaseId);
  emitChange({ kind: "release", releaseId });
};

const missingFailedRows = (db: DatabaseSync, releaseId: number): FailedRow[] => {
  const artist = artistOf(db, releaseId);
  const owned = ownedTracksOf(db, releaseId, artist);
  return (
    db
      .prepare(
        `SELECT d.id, cf.remote_filename
         FROM downloads d
         JOIN candidate_files cf ON cf.id = d.candidate_file_id
         WHERE d.release_id = ? AND d.state = 'failed'`,
      )
      .all(releaseId) as FailedRow[]
  ).filter((row) => !owned.has(trackKeyOf(row.remote_filename, artist)));
};

// Older escalations stamped `escalation_at` before the hunt finished, so a failed hunt blocked another try forever.
export const repairEscalationBlockers = (db: DatabaseSync): number => {
  const result = db
    .prepare(
      `UPDATE releases SET escalation_at = NULL, escalation_pending = 0
       WHERE escalation_at IS NOT NULL
         AND status IN (?, ?, ?)
         AND EXISTS (
           SELECT 1 FROM downloads d
           WHERE d.release_id = releases.release_id AND d.state = 'failed'
         )`,
    )
    .run(RELEASE_STATUS.no_good_match, RELEASE_STATUS.candidates_found, RELEASE_STATUS.failed);
  return Number(result.changes);
};

export const queueEscalationSearch = async (
  db: DatabaseSync,
  runner: BatchRunner,
  releaseId: number,
  discogs?: DiscogsClient | null,
): Promise<boolean> => {
  const settings = loadAutoRetrySettings(db);
  if (!settings.escalateOnExhaust) return false;
  const row = escalationRow(db, releaseId);
  if (row?.escalation_at !== null && row?.escalation_at !== undefined) return false;
  if (row?.escalation_pending === 1) return false;

  if (discogs !== null && discogs !== undefined) {
    try {
      await resolveTracklist(db, discogs, releaseId);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Discogs request failed";
      logActivity(db, {
        level: "warn",
        scope: "download",
        releaseId,
        message: `After auto-retry gave up, the Discogs tracklist could not be loaded (${detail}). Hunting anyway.`,
      });
    }
  }

  db.prepare("UPDATE releases SET escalation_pending = 1 WHERE release_id = ?").run(releaseId);
  emitChange({ kind: "release", releaseId });

  const started = runner.start([releaseId]);
  if (started.kind === "nothing_eligible") {
    db.prepare("UPDATE releases SET escalation_pending = 0 WHERE release_id = ?").run(releaseId);
    emitChange({ kind: "release", releaseId });
    const reason = started.skipped[0]?.reason ?? "could not queue a search";
    logActivity(db, {
      level: "warn",
      scope: "download",
      releaseId,
      message: `After auto-retry gave up, another hunt was not started: ${reason}.`,
    });
    return false;
  }

  logActivity(db, {
    level: "info",
    scope: "download",
    releaseId,
    message: "Auto-retry gave up: hunting again for the tracks still missing, at or above your quality floor.",
  });
  return true;
};

// The row's second line is one line wide: a cause that runs past it gets ellipsed exactly where the reader needs
// it. So the short cause is stored, and the sentence with the advice goes to the activity log instead.
const failWithEscalationMessage = (deps: DownloadDeps, releaseId: number, detail: string): void => {
  const failedAt = nowIso();
  clearEscalationMarkers(deps.db, releaseId);
  deps.db
    .prepare(
      "UPDATE releases SET status = ?, status_message = ?, failure_reason = ?, updated_at = ? WHERE release_id = ?",
    )
    .run(RELEASE_STATUS.failed, detail, FAILURE_REASON.other_download, failedAt, releaseId);
  emitChange({ kind: "release", releaseId });
  logActivity(deps.db, {
    level: "error",
    scope: "download",
    releaseId,
    message: `Still missing tracks after another hunt (${detail}). Retry by hand or lower the floor.`,
  });
};

export const finishEscalationAfterSearch = async (
  deps: DownloadDeps,
  releaseId: number,
  status: ReleaseStatus,
): Promise<void> => {
  const row = escalationRow(deps.db, releaseId);
  if (row?.escalation_pending !== 1) return;

  deps.db.prepare("UPDATE releases SET escalation_pending = 0 WHERE release_id = ?").run(releaseId);
  emitChange({ kind: "release", releaseId });

  const missingRows = missingFailedRows(deps.db, releaseId);
  if (missingRows.length === 0) {
    markEscalationFinished(deps.db, releaseId);
    settleRelease(deps, releaseId);
    return;
  }

  if (status !== RELEASE_STATUS.candidates_found) {
    failWithEscalationMessage(
      deps,
      releaseId,
      status === RELEASE_STATUS.no_good_match ? "no source matched" : "the search failed",
    );
    return;
  }

  const resolution = getResolution(deps.db, releaseId);
  if (resolution === null || resolution.mix === null || resolution.tracklist === null) {
    failWithEscalationMessage(deps, releaseId, "track list missing");
    return;
  }

  const artist = artistOf(deps.db, releaseId);
  const missingKeys = new Set(
    missingRows.map((failed) => trackKeyOf(failed.remote_filename, artist)).filter((key) => key !== ""),
  );
  const { tierOrder, floorTier } = loadMatchSettings(deps.db);
  const picks = resolution.mix.picks.filter(
    (pick) =>
      !isBelowFloor(tierOrder, pick.tier, floorTier) &&
      missingKeys.has(trackKeyOf(pick.file.remoteFilename, artist)),
  );

  if (picks.length === 0) {
    failWithEscalationMessage(deps, releaseId, "nothing at or above your floor");
    return;
  }

  const failedByKey = new Map(
    missingRows.map((failed) => [trackKeyOf(failed.remote_filename, artist), failed.id] as const),
  );

  const searchId = latestCompletedSearchId(deps.db, releaseId);
  const byCandidate = new Map<number, { fileId: number; remote_filename: string; size: number; supersedeId: number }[]>();
  for (const pick of picks) {
    const key = trackKeyOf(pick.file.remoteFilename, artist);
    const supersedeId = failedByKey.get(key);
    if (supersedeId === undefined) continue;
    const fileRow = deps.db
      .prepare("SELECT remote_filename, size FROM candidate_files WHERE id = ?")
      .get(pick.file.id) as { remote_filename: string; size: number } | undefined;
    if (fileRow === undefined) continue;
    const list = byCandidate.get(pick.candidateId) ?? [];
    list.push({
      fileId: pick.file.id,
      remote_filename: fileRow.remote_filename,
      size: fileRow.size,
      supersedeId,
    });
    byCandidate.set(pick.candidateId, list);
  }

  if (byCandidate.size === 0) {
    failWithEscalationMessage(deps, releaseId, "could not match the missing files");
    return;
  }

  for (const [candidateId, files] of byCandidate) {
    const candidate = deps.db
      .prepare("SELECT id, peer_username FROM candidates WHERE id = ? AND release_id = ? AND search_id = ?")
      .get(candidateId, releaseId, searchId ?? -1) as { id: number; peer_username: string } | undefined;
    if (candidate === undefined) continue;
    await startDownload(
      deps,
      releaseId,
      candidate,
      files.map((file) => ({ id: file.fileId, remote_filename: file.remote_filename, size: file.size })),
      files.map((file) => file.supersedeId),
    );
  }

  summarize(deps, releaseId);
  markEscalationFinished(deps.db, releaseId);
  logActivity(deps.db, {
    level: "info",
    scope: "download",
    releaseId,
    message: `Sent ${picks.length} still-missing ${picks.length === 1 ? "track" : "tracks"} from sources at or above your floor.`,
  });
};
