import { normalizeForMatch } from "../import/normalize.ts";
import type { DiscogsRelease } from "./client.ts";

// A track as the resolution modal shows it: the release's own numbering, and the title for matching.
// Headings and index entries are sections of the sleeve notes, not tracks, and are left out.
export type TracklistEntry = {
  position: string;
  title: string;
};

const TRACK_ENTRY = "track";

export const tracklistOf = (release: DiscogsRelease): TracklistEntry[] =>
  release.tracklist
    .filter((entry) => entry.type_ === TRACK_ENTRY)
    .map((entry) => ({ position: entry.position.trim(), title: entry.title.trim() }))
    .filter((entry) => entry.title !== "");

// The track without a trailing note Discogs adds for a reissue: "Title (Remastered)", "Title [Mono]".
// The position is not part of the name at all, so it is never compared.
const titleKeyOf = (title: string): string =>
  normalizeForMatch(title.replace(/\s*[([][^)\]]*[)\]]\s*$/, "").trim());

// The same track in a peer's file name, matched against a Discogs title. Track names on the wire carry a
// number, often the artist, and their own punctuation; foldText and the leading-number strip remove that.
// A file whose name the title sits inside of ("01 Artist - Title (Live)") still counts, which is what makes
// this useful across the different naming habits of peers.
const fileKeyOf = (remoteFilename: string): string => {
  const baseName = remoteFilename.split(/[\\/]/).pop() ?? remoteFilename;
  const withoutExtension = baseName.replace(/\.[^.]+$/, "");
  return normalizeForMatch(withoutExtension.replace(/^\s*\d{1,3}\s*[-.)_\s]+/, ""));
};

// Which tracklist entries a candidate folder holds, and with which file. A file matches a title when the title
// appears in its name, so a suffix the peer added ("Title (Live)", "Title - 1995 remaster") does not hide the track.
export const coverTracklist = (
  tracklist: readonly TracklistEntry[],
  files: readonly { remoteFilename: string }[],
): { position: string; title: string; covered: boolean; remoteFilename: string | null }[] =>
  tracklist.map((entry) => {
    const wanted = titleKeyOf(entry.title);
    const match = wanted === "" ? undefined : files.find((file) => fileKeyOf(file.remoteFilename).includes(wanted));
    return { ...entry, covered: match !== undefined, remoteFilename: match?.remoteFilename ?? null };
  });
