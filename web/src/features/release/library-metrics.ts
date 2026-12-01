import type { CandidateDto, TrackRow } from "@/shared/ipc";

/** Wanted tracks filed on disk — the first metric's main figure. */
export const libraryCounts = (tracks: readonly TrackRow[]) => {
  const wanted = tracks.filter((track) => track.wanted);
  const filed = wanted.filter((track) => track.filed).length;
  return { filed, wanted: wanted.length };
};

/** While tracks are still missing, how many of those missing have a Soulseek source (sub-line only). */
export const missingWithSources = (tracks: readonly TrackRow[], candidates: readonly CandidateDto[]) => {
  const missing = tracks
    .map((track, index) => ({ track, index }))
    .filter(({ track }) => track.wanted && !track.filed);
  if (missing.length === 0) {
    return undefined;
  }
  const withSource = missing.filter(({ index }) =>
    candidates.some((candidate) => (candidate.tracks[index] ?? null) !== null),
  ).length;
  if (withSource === 0) {
    const lone = missing.length === 1 ? "track has" : "tracks have";
    return `${String(missing.length)} missing ${lone} no source yet`;
  }
  const tail = missing.length === 1 ? "missing has a source" : "missing have sources";
  return `${String(withSource)} of ${String(missing.length)} ${tail}`;
};

/** One line for the Sources tile: top peers, capped. */
export const sourcesTeaser = (candidates: readonly CandidateDto[]) => {
  if (candidates.length === 0) {
    return undefined;
  }
  const peers = [...new Set(candidates.map((candidate) => candidate.peer))];
  const head = peers.slice(0, 2).join(" · ");
  const rest = peers.length - 2;
  return rest > 0 ? `${head} +${String(rest)}` : head;
};
