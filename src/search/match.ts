import { foldText, normalizeForMatch } from "../import/normalize.ts";
import type { MatchSettings } from "../settings/match-settings.ts";
import { DEFAULT_TIER_ORDER, tierRank, type QualityTier } from "./audio.ts";
import { artistVariants, titleVariants } from "./build-query.ts";
import type { CandidateDraft } from "./group-candidates.ts";
import { CHECK_VERDICT, CHECK_ORDER, type CheckVerdict } from "./transcode-check.ts";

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

const hasPhrase = (haystack: string, phrase: string): boolean =>
  phrase !== "" && ` ${haystack} `.includes(` ${phrase} `);

// Any of the spellings a folder may carry ("Caché", "Cache", "The Buggles", "Buggles") and any title half.
const hasAnyPhrase = (haystack: string, phrases: readonly string[]): boolean =>
  phrases.some((phrase) => hasPhrase(haystack, phrase));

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
  // Nothing to check means unconstrained. A manual search over words with no "Artist - Title" separator has no
  // artist half, and requiring one would reject every answer.
  const hasArtist = !isVarious && artist !== "";
  const catalogHit =
    settings.catalogSignal && hasPhrase(draft.folderText, foldText(release.catalogNumber));
  const bonus = catalogHit ? CATALOG_BONUS : 0;
  const matchStrength = `${settings.mode}${catalogHit ? "+catalog" : ""}`;

  if (settings.mode === "strict") {
    // Peers file the record under the whole credit line or just its first artist, with or without "The", and they
    // put the A side in the folder and the B side in the file names. Any of those spellings is the same record.
    const artistHit = !hasArtist || hasAnyPhrase(draft.folderText, artistVariants(release.artistNormalized));
    const titleHit =
      hasAnyPhrase(draft.folderText, titleVariants(release.title)) ||
      hasAnyPhrase(draft.fileNameText, titleVariants(release.title));
    const passes = artistHit && titleHit;
    return { passes, score: (passes ? 1 : 0) + bonus, matchStrength };
  }

  const wanted = tokensOf(
    isVarious ? title : `${artistVariants(release.artistNormalized)[0] ?? artist} ${title}`,
  );
  const present = new Set(tokensOf(`${draft.folderText} ${draft.fileNameText}`));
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
  // Files the folder holds. More files means a more complete copy of the same release, so it outranks a folder that
  // only holds part of it, at the same tier and match score (see src/search/resolution.ts).
  fileCount: number;
  uploadSpeed: number;
  hasFreeUploadSlot: boolean;
  queueLength: number;
};

const isSuspect = (candidate: RankableCandidate): number => (candidate.check === CHECK_VERDICT.suspect ? 1 : 0);

// Within one tier, a folder holding well under what another holds in the same tier is a partial copy: the peer shares
// three of the four tracks, or a single track of an EP. Completeness settles that without the user, so it ranks before
// the match score. Same threshold as isContested's INCOMPLETE_SHARE, so the two can never disagree about "short".
// Cross-tier gaps are left to isContested: better quality against more tracks is the user's trade-off, not ours.
const PARTIAL_COPY_SHARE = 0.8;

const completenessOrder = (a: RankableCandidate, b: RankableCandidate): number => {
  if (a.fileCount === b.fileCount) return 0;
  const [fuller, shorter] = a.fileCount > b.fileCount ? [a, b] : [b, a];
  if (shorter.fileCount >= fuller.fileCount * PARTIAL_COPY_SHARE) return 0;
  return a === fuller ? -1 : 1;
};

// Suspect last, whatever its tier. Then the quality preference, then the size check. Within a tier, a partial copy
// after the fuller one, then match score, peer speed, free slots, and shortest queue.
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
  const completeness = completenessOrder(a, b);
  if (completeness !== 0) return completeness;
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
      fileCount: a.draft.fileCount,
      uploadSpeed: a.draft.uploadSpeed,
      hasFreeUploadSlot: a.draft.hasFreeUploadSlot,
      queueLength: a.draft.queueLength,
    },
    {
      tier: b.draft.tier,
      check: b.draft.check.verdict,
      score: b.score,
      fileCount: b.draft.fileCount,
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
  // One candidate per peer keeps a release search from listing the same peer's other albums. A track search wants
  // them: the same peer holds several files, and each one is a different song.
  onePerPeer = true,
  // A manual search is judged against a second name as well: the words the user typed, which are also the words
  // Soulseek was asked for. Discogs' spelling of a release can be nothing like the way peers name the file
  // ("Tsiy (Kerri Chandler Instrumental)" against "kerri chandler - track 1 - bigga mix"), and a peer answer is
  // already constrained by the query, so requiring it to also match a catalogue name only loses real answers.
  alsoMatchOn?: ReleaseForMatch,
): ScoredCandidate[] => {
  const best = (draft: CandidateDraft) => {
    const primary = matchCandidate(draft, release, settings);
    if (alsoMatchOn === undefined) return primary;
    const typed = matchCandidate(draft, alsoMatchOn, settings);
    return typed.score > primary.score ? typed : primary;
  };
  const matched = drafts
    .map((draft) => {
      const result = best(draft);
      return { draft, score: result.score, matchStrength: result.matchStrength, passes: result.passes };
    })
    .filter((entry) => entry.passes)
    .map(({ draft, score, matchStrength }) => ({ draft, score, matchStrength }));

  if (!onePerPeer) {
    return matched
      .sort((a, b) => compareCandidates(a, b, settings.tierOrder))
      .slice(0, MAX_CANDIDATES_PER_RELEASE);
  }

  const bestByPeer = new Map<string, ScoredCandidate>();
  for (const entry of matched) {
    const existing = bestByPeer.get(entry.draft.username);
    if (existing === undefined || compareCandidates(entry, existing, settings.tierOrder) < 0) {
      bestByPeer.set(entry.draft.username, entry);
    }
  }

  return [...bestByPeer.values()]
    .sort((a, b) => compareCandidates(a, b, settings.tierOrder))
    .slice(0, MAX_CANDIDATES_PER_RELEASE);
};
