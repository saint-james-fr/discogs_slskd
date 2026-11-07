import { foldText, normalizeForMatch } from "../import/normalize.ts";
import type { MatchSettings } from "../settings/match-settings.ts";
import { DEFAULT_TIER_ORDER, tierRank, type QualityTier } from "./audio.ts";
import type { CandidateDraft } from "./group-candidates.ts";
import { CHECK_VERDICT, type CheckVerdict } from "./transcode-check.ts";

export type ReleaseForMatch = {
  artistNormalized: string;
  title: string;
  catalogNumber: string;
};

export type ScoredCandidate = {
  draft: CandidateDraft;
  score: number;
  matchStrength: string;
};

export const LOOSE_THRESHOLD = 0.8;
export const CATALOG_BONUS = 0.25;
export const MAX_CANDIDATES_PER_RELEASE = 20;

const hasPhrase = (folderText: string, phrase: string): boolean =>
  phrase !== "" && ` ${folderText} `.includes(` ${phrase} `);

const tokensOf = (text: string): string[] => text.split(" ").filter((token) => token !== "");

type MatchResult = {
  passes: boolean;
  score: number;
  matchStrength: string;
};

// Strict: artist and title must both appear as whole phrases in the folder or file names.
// Loose: a fraction of the artist and title words must appear. Catalog number is a bonus in both modes,
// and never replaces the artist and title.
export const matchCandidate = (
  draft: CandidateDraft,
  release: ReleaseForMatch,
  settings: MatchSettings,
): MatchResult => {
  const artist = normalizeForMatch(release.artistNormalized);
  const title = normalizeForMatch(release.title);
  const isVarious = artist === "various";
  const catalogHit =
    settings.catalogSignal && hasPhrase(draft.folderText, foldText(release.catalogNumber));
  const bonus = catalogHit ? CATALOG_BONUS : 0;
  const matchStrength = `${settings.mode}${catalogHit ? "+catalog" : ""}`;

  if (settings.mode === "strict") {
    const artistHit = isVarious || hasPhrase(draft.folderText, artist);
    const titleHit = hasPhrase(draft.folderText, title);
    const passes = artistHit && titleHit;
    return { passes, score: (passes ? 1 : 0) + bonus, matchStrength };
  }

  const wanted = tokensOf(isVarious ? title : `${artist} ${title}`);
  const present = new Set(tokensOf(draft.folderText));
  const found = wanted.filter((token) => present.has(token)).length;
  const fraction = wanted.length === 0 ? 0 : found / wanted.length;
  return {
    passes: fraction + bonus >= LOOSE_THRESHOLD,
    score: fraction + bonus,
    matchStrength,
  };
};

// The fields ranking uses. Stored candidates and in-memory drafts both fit this shape.
export type RankableCandidate = {
  tier: QualityTier;
  check: CheckVerdict;
  score: number;
  uploadSpeed: number;
  hasFreeUploadSlot: boolean;
  queueLength: number;
};

const isSuspect = (candidate: RankableCandidate): number => (candidate.check === CHECK_VERDICT.suspect ? 1 : 0);

// A verified size beats an unverified one at the same tier. Suspect candidates never reach this step.
const CHECK_ORDER: Record<CheckVerdict, number> = { clean: 0, unverified: 1, suspect: 2 };

// Suspect last, whatever its tier. Then the quality preference, then the size check, match score, peer speed, free slots, and shortest queue.
// The panel uses this same order, so the rank shown matches the search.
export const compareRankable = (
  a: RankableCandidate,
  b: RankableCandidate,
  tierOrder: readonly QualityTier[] = DEFAULT_TIER_ORDER,
): number => {
  const suspect = isSuspect(a) - isSuspect(b);
  if (suspect !== 0) return suspect;
  const tier = tierRank(tierOrder, a.tier) - tierRank(tierOrder, b.tier);
  if (tier !== 0) return tier;
  const check = CHECK_ORDER[a.check] - CHECK_ORDER[b.check];
  if (check !== 0) return check;
  if (a.score !== b.score) return b.score - a.score;
  if (a.uploadSpeed !== b.uploadSpeed) return b.uploadSpeed - a.uploadSpeed;
  if (a.hasFreeUploadSlot !== b.hasFreeUploadSlot) return a.hasFreeUploadSlot ? -1 : 1;
  return a.queueLength - b.queueLength;
};

export const compareCandidates = (
  a: ScoredCandidate,
  b: ScoredCandidate,
  tierOrder: readonly QualityTier[] = DEFAULT_TIER_ORDER,
): number =>
  compareRankable(
    {
      tier: a.draft.tier,
      check: a.draft.check.verdict,
      score: a.score,
      uploadSpeed: a.draft.uploadSpeed,
      hasFreeUploadSlot: a.draft.hasFreeUploadSlot,
      queueLength: a.draft.queueLength,
    },
    {
      tier: b.draft.tier,
      check: b.draft.check.verdict,
      score: b.score,
      uploadSpeed: b.draft.uploadSpeed,
      hasFreeUploadSlot: b.draft.hasFreeUploadSlot,
      queueLength: b.draft.queueLength,
    },
    tierOrder,
  );

export const evaluateCandidates = (
  drafts: CandidateDraft[],
  release: ReleaseForMatch,
  settings: MatchSettings,
): ScoredCandidate[] =>
  drafts
    .map((draft) => {
      const result = matchCandidate(draft, release, settings);
      return { draft, score: result.score, matchStrength: result.matchStrength, passes: result.passes };
    })
    .filter((entry) => entry.passes)
    .map(({ draft, score, matchStrength }) => ({ draft, score, matchStrength }))
    .sort((a, b) => compareCandidates(a, b, settings.tierOrder))
    .slice(0, MAX_CANDIDATES_PER_RELEASE);
