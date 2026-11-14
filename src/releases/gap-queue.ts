import type { DatabaseSync } from "node:sqlite";

import type { DownloadDeps } from "../downloads/deps.ts";
import { DownloadError, queueMix } from "../downloads/queue-downloads.ts";

import { coverTracklist, type TracklistEntry } from "../discogs/tracklist.ts";
import { readStoredTracklist } from "../discogs/tracklist-cache.ts";
import { albumTrackCoverage } from "../library/album-coverage.ts";
import { isBelowFloor, type QualityTier } from "../search/audio.ts";
import { latestCompletedSearchId } from "../search/latest-search.ts";
import { planMixForPositions } from "../search/mix-plan.ts";
import { trackPlansOf } from "../search/resolution.ts";
import { rankedCandidateRows } from "../search/ranked-candidates.ts";
import { fileRowsOf, toResolutionFile } from "../search/resolution.ts";
import { loadMatchSettings } from "../settings/match-settings.ts";

export type GapQueuePick = {
  position: string;
  title: string;
  candidateId: number;
  fileId: number;
  username: string;
  tier: QualityTier;
  belowFloor: boolean;
  bitRate: number | null;
};

export type GapQueuePlan = {
  picks: GapQueuePick[];
  missingOnNetwork: { position: string; title: string }[];
  wantedPositions: string[];
  belowFloorAny: boolean;
};

const wantedGapPositions = (db: DatabaseSync, releaseId: number, tracklist: readonly TracklistEntry[]): string[] => {
  const coverage = albumTrackCoverage(db, releaseId);
  if (coverage === null) return [];
  const paths = (
    db.prepare("SELECT path FROM library_files WHERE release_id = ? ORDER BY path").all(releaseId) as { path: string }[]
  ).map((row) => row.path);
  const covered = new Set(
    coverTracklist(
      tracklist,
      paths.map((path) => ({ remoteFilename: path })),
    )
      .filter((track) => track.covered)
      .map((track) => track.position),
  );
  const wanted = db.prepare("SELECT partial_mix_wanted_positions FROM releases WHERE release_id = ?").get(releaseId) as
    | { partial_mix_wanted_positions: string | null }
    | undefined;
  let wantedSet: Set<string> | null = null;
  if (wanted?.partial_mix_wanted_positions !== null && wanted?.partial_mix_wanted_positions !== undefined) {
    try {
      const parsed = JSON.parse(wanted.partial_mix_wanted_positions) as unknown;
      if (Array.isArray(parsed) && parsed.every((entry) => typeof entry === "string")) {
        wantedSet = new Set(parsed);
      }
    } catch {
      wantedSet = null;
    }
  }
  return tracklist
    .filter((entry) => (wantedSet === null || wantedSet.has(entry.position)) && !covered.has(entry.position))
    .map((entry) => entry.position);
};

export const gapQueuePlanOf = (db: DatabaseSync, releaseId: number): GapQueuePlan | null => {
  const row = db.prepare("SELECT tracklist FROM releases WHERE release_id = ?").get(releaseId) as
    | { tracklist: string | null }
    | undefined;
  const tracklist = readStoredTracklist(row?.tracklist ?? null);
  if (tracklist === null || tracklist.length === 0) return null;

  const positions = wantedGapPositions(db, releaseId, tracklist);
  if (positions.length === 0) {
    return { picks: [], missingOnNetwork: [], wantedPositions: [], belowFloorAny: false };
  }

  const searchId = latestCompletedSearchId(db, releaseId);
  if (searchId === null) return null;
  const ranked = rankedCandidateRows(db, releaseId, searchId);
  const rowsByCandidate = fileRowsOf(db, releaseId, searchId);
  const { tierOrder, floorTier } = loadMatchSettings(db);

  const planInputs = ranked.map((candidateRow, index) => {
    const files = (rowsByCandidate.get(candidateRow.id) ?? []).map(toResolutionFile);
    const covered = coverTracklist(
      tracklist,
      files.map((file) => ({ remoteFilename: file.remoteFilename })),
    );
    const fileByRemoteName = new Map(files.map((file) => [file.remoteFilename, file]));
    return {
      row: candidateRow,
      rank: index + 1,
      files,
      tracks: covered.map((track) => ({
        ...track,
        file: track.remoteFilename === null ? null : (fileByRemoteName.get(track.remoteFilename) ?? null),
      })),
    };
  });

  const trackPlans = trackPlansOf(planInputs, tracklist);
  const mix = planMixForPositions(trackPlans, tierOrder, new Set(positions));

  const picks: GapQueuePick[] = mix.picks.map((pick) => ({
    position: pick.position,
    title: pick.title,
    candidateId: pick.candidateId,
    fileId: pick.file.id,
    username: pick.username,
    tier: pick.tier as QualityTier,
    belowFloor: isBelowFloor(tierOrder, pick.tier as QualityTier, floorTier),
    bitRate: pick.file.bitRate,
  }));

  return {
    picks,
    missingOnNetwork: mix.missing,
    wantedPositions: positions,
    belowFloorAny: picks.some((pick) => pick.belowFloor),
  };
};

// Best copy of each missing track (same rule as the resolution modal), then queue as a partial mix.
export const queueGapTracks = async (
  deps: DownloadDeps,
  releaseId: number,
  positions?: readonly string[],
): Promise<void> => {
  const plan = gapQueuePlanOf(deps.db, releaseId);
  if (plan === null) {
    throw new DownloadError("This release has no tracklist to match against.", 400);
  }
  const queueable = new Set(plan.picks.map((pick) => pick.position));
  const selected =
    positions === undefined || positions.length === 0
      ? plan.picks
      : plan.picks.filter((pick) => positions.includes(pick.position));
  if (selected.length === 0) {
    throw new DownloadError("No missing tracks can be queued from the latest hunt.", 409);
  }
  if (positions !== undefined && positions.length > 0) {
    const unknown = positions.filter((position) => !queueable.has(position));
    if (unknown.length > 0) {
      throw new DownloadError("One or more tracks cannot be queued from the latest hunt.", 409);
    }
  }
  await queueMix(
    deps,
    releaseId,
    selected.map((pick) => ({ candidateId: pick.candidateId, fileId: pick.fileId })),
    { partial: true, wantedPositions: selected.map((pick) => pick.position) },
  );
};
