import type { CandidateDto, PlanDto, ReleaseRow, TrackRow } from "@/shared/ipc";

import { fileQuality } from "./file-quality";

type CoverageTone = "neutral" | "warn";
export type CoverageSummary = {
  /** The one sentence under the figure: how many folders, where they take it from, what is still missing. */
  line: string;
  tone: CoverageTone;
  /** Wanted tracks at least one source holds, out of the wanted ones. */
  covered: number;
  total: number;
  /** The positions no source holds, in tracklist order. */
  missing: string[];
};

type Input = {
  release: Pick<ReleaseRow, "hunting">;
  tracks: readonly TrackRow[];
  candidates: readonly CandidateDto[];
  plan: PlanDto;
};

/** A pick reads at the quality of the file it takes, so the sentence and the tracklist's badge cannot disagree. */
const pickQuality = (pick: PlanDto["picks"][number]) => fileQuality(pick.file);

/** `10 from vinyl-keeper (FLAC), 2 from mp3-sharer (MP3 320)`, capped at two peers. */
const composition = (plan: PlanDto) => {
  const groups = new Map<string, { peer: string; tier: string; count: number }>();
  for (const pick of plan.picks) {
    const tier = pickQuality(pick);
    const key = `${pick.peer}\u0000${tier}`;
    const group = groups.get(key);
    if (group) {
      group.count += 1;
    } else {
      groups.set(key, { peer: pick.peer, tier, count: 1 });
    }
  }
  const parts = [...groups.values()].sort((left, right) => right.count - left.count);
  const named = parts.slice(0, 2).map((group) => `${String(group.count)} from ${group.peer} (${group.tier})`);
  if (parts.length > 2) {
    named.push(`+${String(parts.length - 2)} more`);
  }
  return named.join(", ");
};

/**
 * The sources card's summary: how many folders a wanted track has, and where the plan takes it from. It counts
 * wanted tracks only — an unticked row must not make a release look incomplete.
 */
export const coverageSummary = ({ tracks, candidates, plan }: Input): CoverageSummary => {
  const wanted = tracks.map((track, index) => ({ track, index })).filter(({ track }) => track.wanted);
  const total = wanted.length;
  const covered = wanted.filter(({ index }) =>
    candidates.some((candidate) => (candidate.tracks[index] ?? null) !== null),
  ).length;
  const missing = wanted
    .filter(({ index }) => !candidates.some((candidate) => (candidate.tracks[index] ?? null) !== null))
    .map(({ track }) => track.position);

  if (total === 0) {
    return { line: "Nothing wanted", tone: "neutral", covered: 0, total: 0, missing: [] };
  }
  const head = candidates.length === 1 ? "1 source" : `${String(candidates.length)} sources`;
  if (candidates.length === 0) {
    return { line: "No sources yet", tone: "neutral", covered: 0, total, missing };
  }

  const belowFloor = plan.leftOut.filter((left) => left.why === "below_floor").length;
  const took = composition(plan);
  if (plan.picks.length === 0 && belowFloor > 0) {
    return {
      line: "No source above your floor",
      tone: "warn",
      covered,
      total,
      missing,
    };
  }
  if (candidates.length === 1 && missing.length === 0 && belowFloor === 0) {
    const only = candidates[0];
    const tiers = new Set(plan.picks.map(pickQuality));
    const tier = tiers.size === 1 ? [...tiers][0] : undefined;
    if (only && tier !== undefined) {
      return {
        line: `${head} · ${only.peer} · ${tier}`,
        tone: "neutral",
        covered,
        total,
        missing,
      };
    }
  }

  const facts: string[] = [];
  if (missing.length === 1) {
    facts.push(`${missing[0] ?? ""} has no source`);
  } else if (missing.length > 1) {
    facts.push(`${missing.join(", ")} have no source`);
  }
  if (belowFloor > 0) {
    facts.push(`${String(belowFloor)} only below your floor`);
  }
  const line = [head];
  if (took !== "" && candidates.length > 1) {
    line.push(took);
  }
  line.push(...facts);
  return {
    line: line.join(" · "),
    tone: missing.length > 0 || belowFloor > 0 ? "warn" : "neutral",
    covered,
    total,
    missing,
  };
};
