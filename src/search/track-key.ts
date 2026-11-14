import { normalizeForMatch } from "../import/normalize.ts";

// The track a file is: its name without folder, track number, extension and the artist when the name starts with it
// ("Artist - Title"). Matches the same track in another folder, whether or not its name repeats the artist.
// Failover, hedging and the mixed-source plan all identify a track this way, so they agree on what "the same track" is.
export const trackKeyOf = (remoteFilename: string, artist?: string): string => {
  const baseName = remoteFilename.split(/[\\/]/).pop() ?? remoteFilename;
  const withoutExtension = baseName.replace(/\.[^.]+$/, "");
  const track = normalizeForMatch(withoutExtension.replace(/^\s*\d{1,3}\s*[-.)_\s]+/, ""));
  const artistKey = artist === undefined ? "" : normalizeForMatch(artist);
  return artistKey !== "" && track.startsWith(`${artistKey} `) ? track.slice(artistKey.length + 1) : track;
};

// Same track, different peer file names ("01-01 Title" vs "01 - Title"). Sibling checks for duplicate copies only.
export const looseTrackKeyOf = (remoteFilename: string, artist?: string): string => {
  const key = trackKeyOf(remoteFilename, artist);
  const stripped = key.replace(/^\d+\s+/, "");
  return stripped === "" ? key : stripped;
};

// A copy marker: "Title (2)", "Title (3)" or "2. Title", written by anything that could not overwrite an existing
// file. Removed on the way into the library and ignored when recognizing a track, so "Title (3)" is not a new track.
const COPY_MARKER = /(?:^|\s)\(\d+\)$/;

// "Song (Extended Mix)", "Song (Instrumental)": what a peer adds after a title. A parenthetical that starts with a
// number is a copy marker or a year, never a name, so it is left for COPY_MARKER to take off.
const LOOSE_NOTE = /\s*\((?!\d)[^()]*\)$/;
// The counter a copy marker leaves behind once folding turns "(3)" into " 3".
const TRAILING_NUMBER = /\s+\d+$/;

// A title with its copy marker and its trailing note removed, so "Song (3)" and "Song (Extended Mix)" both read as
// "song". Folded first, because normalizeForMatch keeps "(3)" as the word "3" rather than punctuation.
//
// The marker must go before the note, and repeatedly: "Song (Alt Take 1) (2)" ends with a marker, but removing it
// leaves "Song (Alt Take 1)", whose note only the next pass takes off. Stripping in the other order left the two
// spellings reading as different tracks ("alt take" vs "alt take 1"), which is why some copies were never paired.
const titleOf = (stem: string): string => {
  let current = normalizeForMatch(stem);
  for (;;) {
    const next = current.replace(COPY_MARKER, "").replace(TRAILING_NUMBER, "").replace(LOOSE_NOTE, "").trim();
    if (next === current || next === "") return next === "" ? current : next;
    current = next;
  }
};

// The library name of a file, used to recognize one already on disk for the same track. The number is taken off
// first and the copy marker second, because a peer can put the marker before the title ("2. Song (2).flac").
export const libraryStemOf = (fileName: string, artist?: string): string =>
  titleOf(trackKeyOf(fileName, artist).replace(/^\d+\s+/, ""));
