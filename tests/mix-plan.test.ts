import { describe, expect, it } from "vitest";

import { planMix, planMixForPositions, type TrackCandidates } from "../src/search/mix-plan.ts";
import { DEFAULT_TIER_ORDER } from "../src/search/audio.ts";

const option = (
  input: Partial<TrackCandidates["options"][number]> & Pick<TrackCandidates["options"][number], "candidateId" | "rank">,
): TrackCandidates["options"][number] => ({
  username: `peer-${input.candidateId}`,
  tier: "flac",
  verdict: "ok",
  file: { id: input.candidateId * 100, name: `${input.candidateId}.flac`, remoteFilename: `${input.candidateId}.flac`, size: 1, bitRate: null },
  ...input,
});

const track = (position: string, options: TrackCandidates["options"]): TrackCandidates => ({
  position,
  title: `Track ${position}`,
  options,
});

describe("planMix", () => {
  it("takes the best copy of each track, across candidates", () => {
    // Candidate 1 is the better folder but only holds track 1 and 2; candidate 2 holds all three.
    const plan = planMix(
      [
        track("1", [option({ candidateId: 1, rank: 1 }), option({ candidateId: 2, rank: 2, tier: "mp3_320" })]),
        track("2", [option({ candidateId: 1, rank: 1 }), option({ candidateId: 2, rank: 2, tier: "mp3_320" })]),
        track("3", [option({ candidateId: 2, rank: 2, tier: "mp3_320" })]),
      ],
      DEFAULT_TIER_ORDER,
    );
    expect(plan.picks.map((pick) => pick.candidateId)).toEqual([1, 1, 2]);
    expect(plan.candidateIds).toEqual([1, 2]);
    expect(plan.missing).toEqual([]);
  });

  it("prefers a checked copy over a possible transcode, whatever the tier", () => {
    const plan = planMix(
      [
        track("1", [
          option({ candidateId: 1, rank: 1, tier: "flac", verdict: "contradicted" }),
          option({ candidateId: 2, rank: 2, tier: "mp3_320", verdict: "ok" }),
        ]),
      ],
      DEFAULT_TIER_ORDER,
    );
    expect(plan.picks[0]?.candidateId).toBe(2);
  });

  it("follows the tier order from Settings, so WAV can outrank FLAC", () => {
    const options = [
      option({ candidateId: 1, rank: 1, tier: "flac" }),
      option({ candidateId: 2, rank: 2, tier: "wav" }),
    ];
    const wavFirst = ["wav", "flac", "alac", "mp3_320", "mp3_low", "other"] as const;
    expect(planMix([track("1", options)], [...wavFirst]).picks[0]?.candidateId).toBe(2);
    expect(planMix([track("1", options)], DEFAULT_TIER_ORDER).picks[0]?.candidateId).toBe(2);
  });

  it("planMixForPositions returns nothing when no positions are checked", () => {
    const tracks = [
      track("1", [option({ candidateId: 1, rank: 1 })]),
      track("2", [option({ candidateId: 1, rank: 1 })]),
    ];
    expect(planMixForPositions(tracks, DEFAULT_TIER_ORDER, new Set())).toEqual({
      picks: [],
      missing: [],
      candidateIds: [],
    });
  });

  it("planMixForPositions plans only checked tracks", () => {
    const tracks = [
      track("1", [option({ candidateId: 1, rank: 1 })]),
      track("2", []),
      track("3", [option({ candidateId: 2, rank: 2, tier: "mp3_320" })]),
    ];
    const plan = planMixForPositions(tracks, DEFAULT_TIER_ORDER, new Set(["1", "2"]));
    expect(plan.picks.map((pick) => pick.position)).toEqual(["1"]);
    expect(plan.missing.map((entry) => entry.position)).toEqual(["2"]);
    expect(plan.candidateIds).toEqual([1]);
  });

  it("reports a track no candidate holds, and a single folder needs no mix", () => {
    const plan = planMix(
      [track("1", [option({ candidateId: 1, rank: 1 })]), track("2", [])],
      DEFAULT_TIER_ORDER,
    );
    expect(plan.missing.map((entry) => entry.position)).toEqual(["2"]);
    expect(plan.candidateIds).toEqual([1]);
  });
});
