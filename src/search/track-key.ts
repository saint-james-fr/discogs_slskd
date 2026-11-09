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
