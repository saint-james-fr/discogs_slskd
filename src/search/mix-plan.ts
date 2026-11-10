import { tierRank, type QualityTier } from "./audio.ts";
import { FILE_CHECK_ORDER, type FileVerdict } from "./transcode-check.ts";

// One candidate's copy of one track: everything the mixed-source plan compares.
export type PlanFile = {
  id: number;
  name: string;
  remoteFilename: string;
  size: number;
  bitRate: number | null;
};

export type TrackOption = {
  // Which candidate the ranking puts first, 1 being the best. Breaks a tie between two equal copies.
  rank: number;
  candidateId: number;
  username: string;
  tier: QualityTier;
  verdict: FileVerdict;
  file: PlanFile;
};

export type TrackCandidates = {
  position: string;
  title: string;
  options: TrackOption[];
};

export type MixPick = {
  position: string;
  title: string;
} & TrackOption;

export type MixPlan = {
  picks: MixPick[];
  // Tracklist entries no candidate holds. The plan cannot produce a complete album on its own.
  missing: { position: string; title: string }[];
  // Candidates the picks come from, best-ranked first. One entry means the best folder already wins every track.
  candidateIds: number[];
};

// The best copy of one track. This is the ranking's own rule, minus the parts that compare whole folders:
// a possible transcode never wins, then the tier order from Settings (WAV can outrank FLAC), then the search rank.
// Taking the best copy of each track is what makes the plan a patchwork rather than a second ranking.
export const compareTrackOptions = (
  a: TrackOption,
  b: TrackOption,
  tierOrder: readonly QualityTier[],
): number =>
  FILE_CHECK_ORDER[a.verdict] - FILE_CHECK_ORDER[b.verdict] ||
  tierRank(tierOrder, a.tier) - tierRank(tierOrder, b.tier) ||
  a.rank - b.rank;

export const planMixForPositions = (
  tracks: readonly TrackCandidates[],
  tierOrder: readonly QualityTier[],
  positions: ReadonlySet<string>,
): MixPlan => {
  if (positions.size === 0) return { picks: [], missing: [], candidateIds: [] };
  return planMix(
    tracks.filter((track) => positions.has(track.position)),
    tierOrder,
  );
};

export const planMix = (tracks: readonly TrackCandidates[], tierOrder: readonly QualityTier[]): MixPlan => {
  const picks: MixPick[] = [];
  const missing: { position: string; title: string }[] = [];
  for (const track of tracks) {
    const options = [...track.options].sort((a, b) => compareTrackOptions(a, b, tierOrder));
    const best = options[0];
    if (best === undefined) {
      missing.push({ position: track.position, title: track.title });
      continue;
    }
    picks.push({ position: track.position, title: track.title, ...best });
  }
  const candidateIds = [...new Set(picks.map((pick) => pick.candidateId))];
  const rankOf = new Map(picks.map((pick) => [pick.candidateId, pick.rank]));
  candidateIds.sort((a, b) => (rankOf.get(a) ?? 0) - (rankOf.get(b) ?? 0));
  return { picks, missing, candidateIds };
};
