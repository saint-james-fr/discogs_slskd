import type { CandidateDto, PlanDto, ReleaseRow, TrackRow } from "@/shared/ipc";
import { tierLabel } from "@/shared/quality-tier";

type CoverageTone = "neutral" | "warn";
export type CoverageSummary = { line: string; tone: CoverageTone };

type Input = {
  release: Pick<ReleaseRow, "hunting">;
  tracks: readonly TrackRow[];
  candidates: readonly CandidateDto[];
  plan: PlanDto;
};

/** How a peer's copy reads in the strip: the folder's tier, not one file's. */
const peerTier = (candidates: readonly CandidateDto[], peer: string, directory: string) => {
  const candidate =
    candidates.find((each) => each.peer === peer && each.directory === directory) ??
    candidates.find((each) => each.peer === peer);
  return candidate ? tierLabel[candidate.tier] : "unknown format";
};

/** `10 from vinyl-keeper (FLAC), 2 from mp3-sharer (MP3 320)`, capped at two peers. */
const composition = (candidates: readonly CandidateDto[], plan: PlanDto) => {
  const groups = new Map<string, { peer: string; tier: string; count: number }>();
  for (const pick of plan.picks) {
    const tier = peerTier(candidates, pick.peer, pick.directory);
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
 * The strip's one sentence: how many folders, how much of the album they hold, and where the plan takes it from.
 * It counts wanted tracks only — an unticked row must not make a release look incomplete.
 */
export const coverageSummary = ({ release, tracks, candidates, plan }: Input): CoverageSummary => {
  const wanted = tracks.map((track, index) => ({ track, index })).filter(({ track }) => track.wanted);
  if (wanted.length === 0) {
    return { line: "Nothing wanted", tone: "neutral" };
  }
  if (candidates.length === 0) {
    return { line: "No sources yet", tone: "neutral" };
  }

  const covered = wanted.filter(({ index }) =>
    candidates.some((candidate) => (candidate.tracks[index] ?? null) !== null),
  ).length;
  const total = wanted.length;
  const missing = total - covered;
  const belowFloor = plan.leftOut.filter((left) => left.why === "below_floor").length;
  const head = candidates.length === 1 ? "1 source" : `${String(candidates.length)} sources`;
  const suffix = release.hunting ? " · hunting" : "";
  const took = composition(candidates, plan);

  if (covered === 0) {
    return { line: `${head} · 0/${String(total)} · no source${suffix}`, tone: "warn" };
  }
  if (plan.picks.length === 0 && belowFloor > 0) {
    return { line: `${head} · 0/${String(total)} above your floor${suffix}`, tone: "warn" };
  }
  if (candidates.length === 1 && missing === 0 && belowFloor === 0) {
    const only = candidates[0];
    if (only) {
      return {
        line: `${head} · ${String(total)}/${String(total)} · ${only.peer} · ${tierLabel[only.tier]}${suffix}`,
        tone: "neutral",
      };
    }
  }

  const facts: string[] = [];
  if (missing > 0) {
    facts.push(`${String(missing)} ${missing === 1 ? "has" : "have"} no source`);
  }
  if (belowFloor > 0) {
    facts.push(`${String(belowFloor)} only below your floor`);
  }
  const line = [`${head} · ${String(covered)}/${String(total)}`];
  if (took !== "" && candidates.length > 1) {
    line.push(took);
  }
  line.push(...facts);
  return {
    line: `${line.join(" · ")}${suffix}`,
    tone: missing > 0 || belowFloor > 0 ? "warn" : "neutral",
  };
};
