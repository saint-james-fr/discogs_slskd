import type { DatabaseSync } from "node:sqlite";

import type { DownloadDeps } from "../downloads/deps.ts";
import { DownloadError, queueMix } from "../downloads/queue-downloads.ts";

import { coverTracklist, type TracklistEntry } from "../discogs/tracklist.ts";
import { readStoredTracklist } from "../discogs/tracklist-cache.ts";
import { albumTrackCoverage } from "../library/album-coverage.ts";
import { isBelowFloor, type QualityTier } from "../search/audio.ts";
import { recentCompletedSearchIds } from "../search/latest-search.ts";
import { compareTrackOptions, planMixForPositions, type TrackOption } from "../search/mix-plan.ts";
import { trackPlansOf } from "../search/resolution.ts";
import type { FileVerdict } from "../search/transcode-check.ts";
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

export type GapSourceOption = {
  fileId: number;
  candidateId: number;
  username: string;
  tier: QualityTier;
  belowFloor: boolean;
  bitRate: number | null;
  verdict: FileVerdict;
  fileName: string;
  candidateRank: number;
};

export type GapQueuePlan = {
  picks: GapQueuePick[];
  missingOnNetwork: { position: string; title: string }[];
  wantedPositions: string[];
  belowFloorAny: boolean;
  optionsByPosition: Record<string, GapSourceOption[]>;
  optionTotalsByPosition: Record<string, number>;
};

export type GapQueueFilePick = {
  position: string;
  fileId: number;
};

export type GapQueueRequest = {
  positions?: readonly string[];
  picks?: readonly GapQueueFilePick[];
};

// ponytail: cap is UI-only; validation uses the full option list from the latest hunt.
export const GAP_SOURCE_OPTIONS_CAP = 15;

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

const toGapSourceOption = (
  option: TrackOption,
  tierOrder: readonly QualityTier[],
  floorTier: QualityTier | null,
): GapSourceOption => ({
  fileId: option.file.id,
  candidateId: option.candidateId,
  username: option.username,
  tier: option.tier,
  belowFloor: isBelowFloor(tierOrder, option.tier, floorTier),
  bitRate: option.file.bitRate,
  verdict: option.verdict,
  fileName: option.file.name,
  candidateRank: option.rank,
});

const sortedSourceOptions = (
  options: readonly TrackOption[],
  tierOrder: readonly QualityTier[],
  floorTier: QualityTier | null,
): GapSourceOption[] =>
  [...options]
    .sort((a, b) => compareTrackOptions(a, b, tierOrder))
    .map((option) => toGapSourceOption(option, tierOrder, floorTier));

type GapMixContext = {
  tracklist: readonly TracklistEntry[];
  gapPositions: string[];
  trackPlans: ReturnType<typeof trackPlansOf>;
  tierOrder: QualityTier[];
  floorTier: QualityTier | null;
};

export const gapMixContextOf = (db: DatabaseSync, releaseId: number): GapMixContext | null => {
  const row = db.prepare("SELECT tracklist FROM releases WHERE release_id = ?").get(releaseId) as
    | { tracklist: string | null }
    | undefined;
  const tracklist = readStoredTracklist(row?.tracklist ?? null);
  if (tracklist === null || tracklist.length === 0) return null;

  const gapPositions = wantedGapPositions(db, releaseId, tracklist);
  if (gapPositions.length === 0) {
    return { tracklist, gapPositions: [], trackPlans: [], tierOrder: [], floorTier: null };
  }

  const searchIds = recentCompletedSearchIds(db, releaseId);
  if (searchIds.length === 0) return null;
  const { tierOrder, floorTier } = loadMatchSettings(db);

  let rank = 0;
  const planInputs: {
    row: (ReturnType<typeof rankedCandidateRows>)[number];
    rank: number;
    files: ReturnType<typeof toResolutionFile>[];
    tracks: { position: string; title: string; covered: boolean; file: ReturnType<typeof toResolutionFile> | null }[];
  }[] = [];
  for (const searchId of searchIds) {
    const ranked = rankedCandidateRows(db, releaseId, searchId);
    const rowsByCandidate = fileRowsOf(db, releaseId, searchId);
    for (const candidateRow of ranked) {
      rank += 1;
      const files = (rowsByCandidate.get(candidateRow.id) ?? []).map(toResolutionFile);
      const covered = coverTracklist(
        tracklist,
        files.map((file) => ({ remoteFilename: file.remoteFilename })),
      );
      const fileByRemoteName = new Map(files.map((file) => [file.remoteFilename, file]));
      planInputs.push({
        row: candidateRow,
        rank,
        files,
        tracks: covered.map((track) => ({
          ...track,
          file: track.remoteFilename === null ? null : (fileByRemoteName.get(track.remoteFilename) ?? null),
        })),
      });
    }
  }

  const trackPlans = trackPlansOf(planInputs, tracklist);
  return { tracklist, gapPositions, trackPlans, tierOrder, floorTier };
};

const allSourceOptionsForPosition = (context: GapMixContext, position: string): GapSourceOption[] => {
  const track = context.trackPlans.find((entry) => entry.position === position);
  if (track === undefined) return [];
  return sortedSourceOptions(track.options, context.tierOrder, context.floorTier);
};

export const gapQueuePlanOf = (db: DatabaseSync, releaseId: number): GapQueuePlan | null => {
  const context = gapMixContextOf(db, releaseId);
  if (context === null) return null;

  const { gapPositions: positions, trackPlans, tierOrder, floorTier } = context;
  if (positions.length === 0) {
    return {
      picks: [],
      missingOnNetwork: [],
      wantedPositions: [],
      belowFloorAny: false,
      optionsByPosition: {},
      optionTotalsByPosition: {},
    };
  }
  if (trackPlans.length === 0) return null;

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

  const optionsByPosition: Record<string, GapSourceOption[]> = {};
  const optionTotalsByPosition: Record<string, number> = {};
  for (const position of positions) {
    const sorted = allSourceOptionsForPosition(context, position);
    optionTotalsByPosition[position] = sorted.length;
    optionsByPosition[position] = sorted.slice(0, GAP_SOURCE_OPTIONS_CAP);
  }

  return {
    picks,
    missingOnNetwork: mix.missing,
    wantedPositions: positions,
    belowFloorAny: picks.some((pick) => pick.belowFloor),
    optionsByPosition,
    optionTotalsByPosition,
  };
};

// Best copy of each missing track (same rule as the resolution modal), then queue as a partial mix.
export const queueGapTracks = async (
  deps: DownloadDeps,
  releaseId: number,
  request?: GapQueueRequest,
): Promise<void> => {
  const plan = gapQueuePlanOf(deps.db, releaseId);
  if (plan === null) {
    throw new DownloadError("This release has no tracklist to match against.", 400);
  }

  const positions = request?.positions;
  const filePicks = request?.picks;

  if (filePicks !== undefined && filePicks.length > 0) {
    const context = gapMixContextOf(deps.db, releaseId);
    if (context === null) {
      throw new DownloadError("No missing tracks can be queued from the latest hunt.", 409);
    }
    const wanted = new Set(plan.wantedPositions);
    const mixPicks: { candidateId: number; fileId: number; position: string }[] = [];
    for (const pick of filePicks) {
      if (!wanted.has(pick.position)) {
        throw new DownloadError("One or more tracks cannot be queued from the latest hunt.", 409);
      }
      const option = allSourceOptionsForPosition(context, pick.position).find((entry) => entry.fileId === pick.fileId);
      if (option === undefined) {
        throw new DownloadError("One or more tracks cannot be queued from the latest hunt.", 409);
      }
      mixPicks.push({ candidateId: option.candidateId, fileId: option.fileId, position: pick.position });
    }
    if (positions !== undefined && positions.length > 0) {
      const allowed = new Set(mixPicks.map((pick) => pick.position));
      const unknown = positions.filter((position) => !allowed.has(position));
      if (unknown.length > 0) {
        throw new DownloadError("One or more tracks cannot be queued from the latest hunt.", 409);
      }
    }
    const filtered =
      positions === undefined || positions.length === 0
        ? mixPicks
        : mixPicks.filter((pick) => positions.includes(pick.position));
    if (filtered.length === 0) {
      throw new DownloadError("No missing tracks can be queued from the latest hunt.", 409);
    }
    await queueMix(
      deps,
      releaseId,
      filtered.map((pick) => ({ candidateId: pick.candidateId, fileId: pick.fileId })),
      { partial: true, wantedPositions: filtered.map((pick) => pick.position) },
    );
    return;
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