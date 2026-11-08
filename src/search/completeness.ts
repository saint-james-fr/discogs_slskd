// How many files a complete copy of a release holds. A fetched Discogs tracklist answers it outright: the
// release's own track count, which no peer can inflate by sharing a longer edition of the same record (the
// 12" of a 7" with an extra acapella). Without a tracklist the peers that answered the search decide: the
// lower median of the folders with more than one file, because a maximum would make an ordinary album look
// incomplete as soon as one peer shares a whole discography. Null when neither is known, which is what a
// single or an EP search looks like. Only audio files are counted (see buildCandidates).
export const expectedFileCount = (counts: readonly number[], trackCount: number | null = null): number | null => {
  if (trackCount !== null && trackCount > 0) return trackCount;
  const sizes = counts.filter((count) => count >= 2).sort((a, b) => a - b);
  if (sizes.length === 0) return null;
  return sizes[Math.floor((sizes.length - 1) / 2)] ?? null;
};

// Files a folder is assumed to be missing, as a share of the expected count. 80 % leaves room for a
// bonus track, a hidden track or a rip that drops one short interlude.
export const INCOMPLETE_SHARE = 0.8;
// Below this, one missing file is a rounding error, not a missing track.
const MIN_EXPECTED_FILES = 3;

// A folder well short of the expected count is missing tracks. A single or an EP has no expected count
// to fall short of, so it is never called incomplete.
export const isIncomplete = (fileCount: number, expected: number | null): boolean =>
  expected !== null && expected >= MIN_EXPECTED_FILES && fileCount < expected * INCOMPLETE_SHARE;
