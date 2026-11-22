import { normalizeForMatch } from "../import/normalize.ts";
import type { DiscogsRelease } from "./client.ts";

// A track as the resolution modal shows it: the release's own numbering, and the title for matching.
// Headings are sections of the sleeve notes and are left out. An index entry is not: Discogs nests the real
// tracks underneath it (a "Suite" or a mixtape's continuous mix), so dropping it loses whole tracklists.
export type TracklistEntry = {
  position: string;
  title: string;
};

// Any Discogs line that names a track. Everything Discogs currently emits is one of these; a type it adds later
// is kept too, because a wrong extra row beats a release with no tracklist at all.
const isHeading = (type: string): boolean => type === "heading";

export const tracklistOf = (release: DiscogsRelease): TracklistEntry[] =>
  release.tracklist
    .filter((entry) => !isHeading(entry.type_))
    .flatMap((entry): TracklistEntry[] => {
      const title = entry.title.trim();
      // The index row itself is the umbrella when Discogs nested the tracks under it; otherwise it is the track.
      const nested = (entry.sub_tracks ?? [])
        .map((sub) => ({ position: sub.position.trim() || entry.position.trim(), title: sub.title.trim() }))
        .filter((sub) => sub.title !== "");
      if (nested.length > 0) return nested;
      return title === "" ? [] : [{ position: entry.position.trim(), title }];
    });

// Trailing parentheticals on Discogs titles: reissue notes peers often drop, mix names peers often keep.
const DISCOGS_TRAILING_NOTE = /\s*[([][^)\]]*[)\]]\s*$/;

// The track without a trailing note Discogs adds for a reissue: "Title (Remastered)", "Title [Mono]".
// The position is not part of the name at all, so it is never compared.
const titleKeyOf = (title: string): string =>
  normalizeForMatch(title.replace(DISCOGS_TRAILING_NOTE, "").trim());

// Stripped key first so "Shine On" still matches a file named Shine On; full title second for peers that
// keep "(Guess Who Mix)" or "(Tech-No Jazz Mix)" in the filename while Discogs abbreviates inside.
const titleKeysOf = (title: string): readonly string[] =>
  remembered(titleKeysCache, title, () => {
    const stripped = titleKeyOf(title);
    const full = normalizeForMatch(title.trim());
    if (stripped === full) return stripped === "" ? [] : [stripped];
    return [...new Set([stripped, full].filter((key) => key !== ""))];
  });

// Discogs typography vs peer filenames. Only applied at match time, not when storing titles.
const relaxMatchKey = (key: string): string => key.replace(/\bjazz\b/g, "jaz");

// foldText + the leading-number strip is most of a tracklist match's cost, and the same input comes back every
// time: a page of downloaded rows asks coverTracklist for the same library paths on every list read, and a row can
// be judged several times inside one read. Both transforms are pure, so one small map serves them all.
const KEY_CACHE_LIMIT = 4_000;
const fileKeyCache = new Map<string, string>();
const titleKeysCache = new Map<string, readonly string[]>();

const remembered = <T>(cache: Map<string, T>, key: string, build: () => T): T => {
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const value = build();
  cache.set(key, value);
  if (cache.size > KEY_CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
  return value;
};

// The same track in a peer's file name, matched against a Discogs title. Track names on the wire carry a
// number, often the artist, and their own punctuation; foldText and the leading-number strip remove that.
// A file whose name the title sits inside of ("01 Artist - Title (Live)") still counts, which is what makes
// this useful across the different naming habits of peers.
const fileKeyOf = (remoteFilename: string): string =>
  remembered(fileKeyCache, remoteFilename, () => {
    const baseName = remoteFilename.split(/[\\/]/).pop() ?? remoteFilename;
    const withoutExtension = baseName.replace(/\.[^.]+$/, "");
    return normalizeForMatch(withoutExtension.replace(/^\s*\d{1,3}\s*[-.)_\s]+/, ""));
  });

// Words left after a title in a file name. Null when the title is not there as its own words.
// The last occurrence wins, so "Album - 05 - Album" is the track, not the album name in front of it.
const remainderWords = (key: string, wanted: string): number | null => {
  const relaxedKey = relaxMatchKey(key);
  const relaxedWanted = relaxMatchKey(wanted);
  let best: number | null = null;
  let from = 0;
  while (relaxedWanted !== "" && from < relaxedKey.length) {
    const at = relaxedKey.indexOf(relaxedWanted, from);
    if (at < 0) break;
    const end = at + relaxedWanted.length;
    const before = at === 0 || relaxedKey.charAt(at - 1) === " ";
    const after = end === relaxedKey.length || relaxedKey.charAt(end) === " ";
    if (before && after) {
      const tail = relaxedKey.slice(end).trim();
      const words = tail === "" ? 0 : tail.split(" ").length;
      if (best === null || words < best) best = words;
    }
    from = end;
  }
  return best;
};

const bestRemainderWords = (key: string, wantedKeys: readonly string[]): number | null => {
  let best: number | null = null;
  for (const wanted of wantedKeys) {
    const words = remainderWords(key, wanted);
    if (words === null) continue;
    if (best === null || words < best) best = words;
  }
  return best;
};

// A peer note after the title ("Title (Live)", "Title - 1995 remaster"), not another track.
// ponytail: two words. A longer tail is the next track, which is how an album title in every filename stole the first file.
const MAX_NOTE_WORDS = 2;

// Which tracklist entries a candidate folder holds, and with which file. A file is the track when the title ends
// its name. A short note after the title still counts. Each file is used once, longer titles first, so "One Love"
// is not also "Rose in the Dark" just because the album name sits in front of every file.
export const coverTracklist = (
  tracklist: readonly TracklistEntry[],
  files: readonly { remoteFilename: string }[],
): { position: string; title: string; covered: boolean; remoteFilename: string | null }[] => {
  const keys = files.map((file) => fileKeyOf(file.remoteFilename));
  const titleKeys = tracklist.map((entry) => titleKeysOf(entry.title));
  const chosen: Array<number | null> = tracklist.map(() => null);
  const used = new Set<number>();

  const claim = (loose: boolean): void => {
    const order = titleKeys
      .map((wantedKeys, index) => ({ wantedKeys, index }))
      .filter((item) => chosen[item.index] === null && item.wantedKeys.length > 0)
      .sort(
        (a, b) =>
          Math.max(...b.wantedKeys.map((key) => key.length)) - Math.max(...a.wantedKeys.map((key) => key.length)) ||
          a.index - b.index,
      );
    for (const item of order) {
      let best = -1;
      for (let fileIndex = 0; fileIndex < keys.length; fileIndex += 1) {
        if (used.has(fileIndex)) continue;
        const words = bestRemainderWords(keys[fileIndex] ?? "", item.wantedKeys);
        if (words === null || words > (loose ? MAX_NOTE_WORDS : 0)) continue;
        if (best === -1 || (keys[fileIndex]?.length ?? 0) < (keys[best]?.length ?? 0)) best = fileIndex;
      }
      if (best === -1) continue;
      used.add(best);
      chosen[item.index] = best;
    }
  };

  claim(false);
  claim(true);

  return tracklist.map((entry, index) => {
    const fileIndex = chosen[index] ?? null;
    const file = fileIndex === null ? undefined : files[fileIndex];
    return { ...entry, covered: file !== undefined, remoteFilename: file?.remoteFilename ?? null };
  });
};
