import type { DatabaseSync } from "node:sqlite";

import { readStoredTracklist } from "../discogs/tracklist-cache.ts";
import { coverTracklist, type TracklistEntry } from "../discogs/tracklist.ts";
import { loadMatchSettings } from "../settings/match-settings.ts";
import { classifyAudio, isBelowFloor, type QualityTier } from "./audio.ts";
import { expectedFileCount, isIncomplete } from "./completeness.ts";
import { latestCompletedSearchId } from "./latest-search.ts";
import { planMix, type MixPlan, type TrackCandidates } from "./mix-plan.ts";

export type RecommendationScope = "complete" | "cherry";
import { rankedCandidateRows, type CandidateRow } from "./ranked-candidates.ts";
import { checkFile, type FileVerdict } from "./transcode-check.ts";

// How many candidates the resolution modal puts side by side. Enough to show the trade-off without a table
// of scrolling columns; the panel shows every candidate after.
const RESOLUTION_COLUMNS = 3;

const coverageSignature = (tracks: readonly { covered: boolean }[]): string =>
  tracks.map((track) => (track.covered ? "1" : "0")).join("");

// Skip the next ranked folder when it repeats the same tier, file count, and track coverage as a column already shown.
export const pickResolutionColumns = <T extends { row: { quality_tier: string; file_count: number }; tracks: readonly { covered: boolean }[] }>(
  planInputs: readonly T[],
): T[] => {
  const picked: T[] = [];
  for (const input of planInputs) {
    if (picked.length >= RESOLUTION_COLUMNS) break;
    const signature = coverageSignature(input.tracks);
    const duplicate = picked.some(
      (prior) =>
        prior.row.quality_tier === input.row.quality_tier &&
        prior.row.file_count === input.row.file_count &&
        coverageSignature(prior.tracks) === signature,
    );
    if (duplicate) continue;
    picked.push(input);
  }
  return picked;
};

// One file of a candidate folder, with what the modal shows about it.
export type ResolutionFile = {
  id: number;
  remoteFilename: string;
  name: string;
  size: number;
  bitRate: number | null;
  bitDepth: number | null;
  sampleRate: number | null;
  length: number | null;
  tier: QualityTier;
  check: FileVerdict;
};

export type ResolutionTrack = {
  position: string;
  title: string;
  covered: boolean;
  // The file of this candidate that holds the track, and its quality. Null when the folder lacks the track.
  file: ResolutionFile | null;
};

export type ResolutionCandidate = {
  id: number;
  rank: number;
  username: string;
  folderName: string;
  fileCount: number;
  totalBytes: number;
  tier: string;
  files: ResolutionFile[];
  // Per track of the Discogs tracklist, in order. Empty until the tracklist has been fetched.
  tracks: ResolutionTrack[];
  // Tracks the folder has, out of the tracklist length. Null without a tracklist.
  coveredCount: number | null;
  // Fewer files than a complete copy of this release holds, whatever the tracklist says.
  isIncomplete: boolean;
  // Below the quality floor from Settings; the tier pill uses warning, not neutral.
  isBelowFloor: boolean;
};

export type ResolutionRecommendationKind = "folder" | "full_mix" | "partial_mix";

export type ResolutionRecommendation = {
  kind: ResolutionRecommendationKind;
  candidateId: number | null;
  summary: string;
  belowFloor: boolean;
};

export type Resolution = {
  releaseId: number;
  artist: string;
  title: string;
  candidates: ResolutionCandidate[];
  // Null until the Discogs tracklist has been fetched for this release.
  tracklist: TracklistEntry[] | null;
  // Quality preferences, so mix picks can use the same floor semantics as candidate rows.
  tierOrder: QualityTier[];
  floorTier: QualityTier | null;
  // What a complete copy looks like, judged by the peers that answered. Null when nobody offered an album.
  expectedFiles: number | null;
  // True when the top candidate is short of files another candidate has, in another quality tier. The row shows
  // the dialog instead of sending, because the ranking alone cannot settle quality against completeness.
  isContested: boolean;
  // The best copy of each track across every candidate of the search, not just the columns shown. Null without a
  // tracklist: a plan needs to know what the tracks are.
  mix: MixPlan | null;
  // Every track's peer options so the modal can re-plan for cherry-pick without another request.
  trackPlans: TrackCandidates[] | null;
  recommendation: ResolutionRecommendation | null;
};

const lastSegment = (path: string): string => path.split(/[\\/]/).filter((part) => part !== "").pop() ?? path;

export const recommendationForPlan = (
  top: CandidateRow | undefined,
  planInputs: readonly PlanInput[],
  mix: MixPlan | null,
  tracklist: TracklistEntry[] | null,
  tierOrder: readonly QualityTier[],
  floorTier: QualityTier | null,
  contested: boolean,
  scope: RecommendationScope = "complete",
  selectedCount = tracklist?.length ?? 0,
  folderRefs: readonly { id: number; folderName: string; tier: string }[] = [],
): ResolutionRecommendation | null => {
  const folderLabel = (candidateId: number, fallback: string): string =>
    lastSegment(planInputs.find((input) => input.row.id === candidateId)?.row.directory ?? "") ||
    folderRefs.find((entry) => entry.id === candidateId)?.folderName ||
    fallback;
  if (scope === "cherry" && selectedCount === 0) return null;

  if (scope === "cherry" && mix !== null) {
    if (mix.picks.length === 0 && mix.missing.length === 0) return null;
    if (mix.candidateIds.length === 1 && mix.missing.length === 0) {
      const folderId = mix.candidateIds[0]!;
      const tier =
        planInputs.find((input) => input.row.id === folderId)?.row.quality_tier ??
        folderRefs.find((entry) => entry.id === folderId)?.tier ??
        "other";
      return {
        kind: "folder",
        candidateId: folderId,
        summary: `Download ${folderLabel(folderId, "this folder")} — your ${mix.picks.length} selected tracks are all in this folder.`,
        belowFloor: isBelowFloor(tierOrder, tier as QualityTier, floorTier),
      };
    }
    if (mix.missing.length === 0 && mix.picks.length > 0) {
      return {
        kind: "full_mix",
        candidateId: null,
        summary: `Download the best copy of each selected track (${mix.picks.length} from ${mix.candidateIds.length} sources).`,
        belowFloor: false,
      };
    }
    if (mix.picks.length > 0) {
      return {
        kind: "partial_mix",
        candidateId: null,
        summary: `Download ${mix.picks.length} of ${selectedCount} selected tracks; ${mix.missing.length} not on the network.`,
        belowFloor: false,
      };
    }
    return null;
  }
  if (top === undefined) return null;
  const topBelow = isBelowFloor(tierOrder, top.quality_tier as QualityTier, floorTier);
  const folderName = lastSegment(top.directory);
  const topInput = planInputs.find((input) => input.row.id === top.id);
  const total = tracklist?.length ?? 0;
  const coveredOnTop =
    topInput === undefined || total === 0 ? 0 : topInput.tracks.filter((track) => track.covered).length;
  const fullCoverage = total > 0 && coveredOnTop >= total;

  if (mix !== null && mix.candidateIds.length === 1 && mix.missing.length === 0) {
    const folderId = mix.candidateIds[0]!;
    const folderRow = planInputs.find((input) => input.row.id === folderId)?.row ?? top;
    return {
      kind: "folder",
      candidateId: folderId,
      summary: `Download ${lastSegment(folderRow.directory)} — every track is already in one folder.`,
      belowFloor: isBelowFloor(tierOrder, folderRow.quality_tier as QualityTier, floorTier),
    };
  }

  if (!contested && fullCoverage && !topBelow) {
    return {
      kind: "folder",
      candidateId: top.id,
      summary: `Download ${folderName} — full album on the network.`,
      belowFloor: false,
    };
  }

  if (mix !== null && mix.missing.length === 0 && mix.picks.length > 0 && (!contested || !fullCoverage)) {
    return {
      kind: "full_mix",
      candidateId: null,
      summary: contested
        ? `Download the best copy of each track (${mix.picks.length} from ${mix.candidateIds.length} sources) — no single folder has the full album.`
        : `Download the best copy of each track (${mix.picks.length} from ${mix.candidateIds.length} sources).`,
      belowFloor: false,
    };
  }

  if (topBelow && fullCoverage) {
    return {
      kind: "folder",
      candidateId: top.id,
      summary: `Download ${folderName} — below your quality floor, but the most complete source.`,
      belowFloor: true,
    };
  }

  if (mix !== null && mix.missing.length > 0 && mix.picks.length > 0) {
    return {
      kind: "partial_mix",
      candidateId: null,
      summary: `Download ${mix.picks.length} tracks now; ${mix.missing.length} still missing on the network.`,
      belowFloor: false,
    };
  }

  return {
    kind: "folder",
    candidateId: top.id,
    summary: contested
      ? `Download ${folderName} — pick the trade-off you want.`
      : `Download ${folderName}.`,
    belowFloor: topBelow,
  };
};

const recommendationOf = (
  top: CandidateRow | undefined,
  planInputs: readonly PlanInput[],
  mix: MixPlan | null,
  tracklist: TracklistEntry[] | null,
  tierOrder: readonly QualityTier[],
  floorTier: QualityTier | null,
  contested: boolean,
): ResolutionRecommendation | null =>
  recommendationForPlan(top, planInputs, mix, tracklist, tierOrder, floorTier, contested, "complete", tracklist?.length ?? 0);

type StoredFileRow = {
  id: number;
  candidate_id: number;
  remote_filename: string;
  size: number;
  extension: string;
  bit_rate: number | null;
  bit_depth: number | null;
  sample_rate: number | null;
  length: number | null;
};

export const toResolutionFile = (row: StoredFileRow): ResolutionFile => ({
  id: row.id,
  remoteFilename: row.remote_filename,
  name: lastSegment(row.remote_filename),
  size: row.size,
  bitRate: row.bit_rate,
  bitDepth: row.bit_depth,
  sampleRate: row.sample_rate,
  length: row.length,
  // Derived, not stored: a row written before a tier rule changed is classified by today's rule.
  tier: classifyAudio({ filename: row.remote_filename, extension: row.extension, bitRate: row.bit_rate }) ?? "other",
  check: checkFile({
    extension: row.extension,
    size: row.size,
    length: row.length,
    bitRate: row.bit_rate,
    bitDepth: row.bit_depth,
    sampleRate: row.sample_rate,
  }),
});

// Every file of the search's candidates, by candidate. The mix plan compares all of them, so this does not
// stop at the columns shown.
export const fileRowsOf = (db: DatabaseSync, releaseId: number, searchId: number): Map<number, StoredFileRow[]> => {
  const rows = db
    .prepare(
      `SELECT cf.id, cf.candidate_id, cf.remote_filename, cf.size, cf.extension, cf.bit_rate, cf.bit_depth,
              cf.sample_rate, cf.length
       FROM candidate_files cf
       JOIN candidates c ON c.id = cf.candidate_id
       WHERE c.release_id = ? AND c.search_id = ?
       ORDER BY cf.id`,
    )
    .all(releaseId, searchId) as StoredFileRow[];
  const byCandidate = new Map<number, StoredFileRow[]>();
  for (const row of rows) {
    const files = byCandidate.get(row.candidate_id) ?? [];
    files.push(row);
    byCandidate.set(row.candidate_id, files);
  }
  return byCandidate;
};

// A candidate in another quality tier holds meaningfully more files than the top one. Same tier is left out:
// two FLAC folders of the same album differing by one file is not a decision worth interrupting for.
const CONTESTED_MARGIN = 1.2;

type Contendable = { id: number; file_count: number; quality_tier: string };

// True when the top-ranked candidate is short of files a candidate in another quality tier holds, AND is genuinely
// missing tracks against what a complete copy holds: the Discogs track count when it was fetched, the other peers'
// folders otherwise.
// Both halves are needed. The tier half alone flags another edition that simply has more versions on it (a maxi
// single against a 2-track 7"), and holding those leaves the bulk send with nothing to do. The completeness half
// alone misses a full-looking folder that is missing the B-side. Together, they mark the releases where the ranking
// cannot answer: better quality, fewer tracks, and a peer that proves the tracks exist.
export const isContested = (
  top: Contendable | undefined,
  candidates: readonly Contendable[],
  trackCount: number | null = null,
): boolean => {
  if (top === undefined) return false;
  if (
    !isIncomplete(
      top.file_count,
      expectedFileCount(candidates.map((candidate) => candidate.file_count), trackCount),
    )
  ) {
    return false;
  }
  return candidates.some(
    (candidate) =>
      candidate.id !== top.id &&
      candidate.quality_tier !== top.quality_tier &&
      candidate.file_count >= top.file_count * CONTESTED_MARGIN,
  );
};

type PlanInput = {
  row: CandidateRow;
  rank: number;
  files: ResolutionFile[];
  tracks: ResolutionCandidate["tracks"];
};

// The tracklist entries with every candidate's copy of them. Candidates whose copy is a possible transcode are
// still offered: compareTrackOptions puts them last rather than hiding them, so a track only one bad copy has
// still shows as a (marked) option instead of disappearing from the plan.
export const trackPlansOf = (planInputs: readonly PlanInput[], tracklist: readonly TracklistEntry[]): TrackCandidates[] =>
  tracklist.map((entry) => ({
    position: entry.position,
    title: entry.title,
    options: planInputs.flatMap((input) => {
      const track = input.tracks.find((candidateTrack) => candidateTrack.position === entry.position);
      if (track === undefined || track.file === null) return [];
      return [
        {
          rank: input.rank,
          candidateId: input.row.id,
          username: input.row.peer_username,
          tier: track.file.tier,
          verdict: track.file.check,
          file: {
            id: track.file.id,
            name: track.file.name,
            remoteFilename: track.file.remoteFilename,
            size: track.file.size,
            bitRate: track.file.bitRate,
          },
        },
      ];
    }),
  }));

// What the resolution dialog shows for one release: the best candidates, each with the tracks it holds, and the
// best copy of every track across all of them. Files come from the latest completed search. The tracklist is read
// from the releases row and may be null, in which case the dialog offers to fetch it rather than blocking the download.
export const getResolution = (db: DatabaseSync, releaseId: number): Resolution | null => {
  const release = db.prepare("SELECT artist, title, tracklist FROM releases WHERE release_id = ?").get(releaseId) as
    | { artist: string; title: string; tracklist: string | null }
    | undefined;
  if (release === undefined) return null;

  const tracklist = readStoredTracklist(release.tracklist);
  const searchId = latestCompletedSearchId(db, releaseId);
  const ranked = searchId === null ? [] : rankedCandidateRows(db, releaseId, searchId);
  const rowsByCandidate =
    searchId === null ? new Map<number, StoredFileRow[]>() : fileRowsOf(db, releaseId, searchId);
  const expectedFiles = expectedFileCount(
    ranked.map((candidate) => candidate.file_count),
    tracklist === null ? null : tracklist.length,
  );

  const planInputs: PlanInput[] = ranked.map((row, index) => {
    const files = (rowsByCandidate.get(row.id) ?? []).map(toResolutionFile);
    const covered =
      tracklist === null
        ? []
        : coverTracklist(
            tracklist,
            files.map((file) => ({ remoteFilename: file.remoteFilename })),
          );
    const fileByRemoteName = new Map(files.map((file) => [file.remoteFilename, file]));
    return {
      row,
      rank: index + 1,
      files,
      tracks: covered.map((track) => ({
        ...track,
        file: track.remoteFilename === null ? null : (fileByRemoteName.get(track.remoteFilename) ?? null),
      })),
    };
  });

  const { tierOrder, floorTier } = loadMatchSettings(db);

  const trackPlans = tracklist === null ? null : trackPlansOf(planInputs, tracklist);
  const mix = trackPlans === null ? null : planMix(trackPlans, tierOrder);
  const contested = isContested(ranked[0], ranked, tracklist === null ? null : tracklist.length);

  const candidates = pickResolutionColumns(planInputs).map(
    (input): ResolutionCandidate => {
      const coveredCount = tracklist === null ? null : input.tracks.filter((track) => track.covered).length;
      const trackIncomplete =
        tracklist !== null && tracklist.length > 0 && coveredCount !== null && coveredCount < tracklist.length;
      return {
        id: input.row.id,
        rank: input.rank,
        username: input.row.peer_username,
        folderName: lastSegment(input.row.directory),
        fileCount: input.row.file_count,
        totalBytes: input.row.total_bytes,
        tier: input.row.quality_tier,
        files: input.files,
        tracks: input.tracks,
        coveredCount,
        isIncomplete: trackIncomplete || isIncomplete(input.row.file_count, expectedFiles),
        isBelowFloor: isBelowFloor(tierOrder, input.row.quality_tier as QualityTier, floorTier),
      };
    },
  );

  return {
    releaseId,
    artist: release.artist,
    title: release.title,
    candidates,
    tracklist,
    tierOrder: [...tierOrder],
    floorTier,
    expectedFiles,
    isContested: contested,
    mix,
    trackPlans,
    recommendation: recommendationOf(ranked[0], planInputs, mix, tracklist, tierOrder, floorTier, contested),
  };
};
