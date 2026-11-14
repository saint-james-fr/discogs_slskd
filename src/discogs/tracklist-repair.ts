import { existsSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";

import { normalizeForMatch } from "../import/normalize.ts";
import { audioFilesIn } from "../library/release-folder.ts";
import { reportError } from "../monitor/activity-log.ts";
import type { DiscogsClient, DiscogsRelease } from "./client.ts";
import { readStoredTracklist } from "./tracklist-cache.ts";
import { tracklistOf, type TracklistEntry } from "./tracklist.ts";

// Some releases are filed on Discogs with the number where the title goes ("01", "02", "Untitled"), so the stored
// tracklist matches no file and coverage reads zero. The titles are usually on Discogs anyway, on the release's
// other pressings: the same record, pressed again, keeps its tracks and its side positions.
//
// Only a placeholder tracklist is ever revisited. A real title is never questioned, and a placeholder no other
// pressing can name is left alone: a wrong title is worse than a number.

// A title that names nothing: "01", "1.", "Track 3", "Untitled". Short real titles exist ("1979"), so the number
// has to stand alone as the whole title.
const PLACEHOLDER_TITLE = /^(?:0*\d{1,3}[.)]?|(?:track|untitled|unknown)\s*\d*)$/i;

const isPlaceholder = (title: string): boolean => PLACEHOLDER_TITLE.test(title.trim());

// Most of the list says nothing, so the whole list is a placeholder. One numbered skit beside real titles is not.
export const hasPlaceholderTitles = (tracklist: readonly TracklistEntry[]): boolean =>
  tracklist.filter((entry) => !isPlaceholder(entry.title)).length < Math.ceil(tracklist.length / 2);

// A side position with its run-out number ignored: A1, A2 -> A; AA1 -> AA.
const sideOf = (position: string): string | null => {
  const match = /^([a-z]{1,2})\s*\d*$/i.exec(position.trim());
  return match === null ? null : (match[1] ?? "").toUpperCase();
};

const sideCounts = (entries: readonly TracklistEntry[]): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    const side = sideOf(entry.position);
    if (side === null) return new Map();
    counts.set(side, (counts.get(side) ?? 0) + 1);
  }
  return counts;
};

// Two pressings of one record: same sides, same number of tracks on each. The titles are what is being borrowed,
// so they are not compared.
export const sameSidesAs = (target: readonly TracklistEntry[], other: readonly TracklistEntry[]): boolean => {
  if (target.length === 0 || target.length !== other.length) return false;
  const targetSides = sideCounts(target);
  const otherSides = sideCounts(other);
  if (targetSides.size === 0 || targetSides.size !== otherSides.size) return false;
  for (const [side, count] of targetSides) if (otherSides.get(side) !== count) return false;
  return true;
};

const sameSequence = (entries: readonly TracklistEntry[], keys: readonly string[]): boolean =>
  entries.length === keys.length && entries.every((entry, index) => fileKeyOf(entry.title) === keys[index]);


// The title a file is named after, folded: its number and extension off, accents and punctuation gone. A note after
// the title is kept: two mixes of one track differ only by it, and it is the only thing telling them apart.
const fileKeyOf = (name: string): string =>
  normalizeForMatch(name.replace(/\.[^.]+$/, "").replace(/^\s*\d{1,3}\s*[-.)_\s]+/, "")).replace(/^(?:\d{1,3}\s+)+/, "");

// The other pressing's tracks in the order the folder files them. A 12" is filed in playing order while Discogs
// stores the sides one after the other, so both directions are tried; the files decide which one it is.
const orderedToFiles = (candidate: readonly TracklistEntry[], keys: readonly string[]): TracklistEntry[] | null => {
  if (sameSequence(candidate, keys)) return [...candidate];
  const reversed = [...candidate].reverse();
  return sameSequence(reversed, keys) ? reversed : null;
};

export type TracklistRepair = {
  releaseId: number;
  artist: string;
  title: string;
  // The pressing the titles were taken from, for the reader to open on Discogs and check by eye.
  sourceReleaseId: number;
  tracks: { position: string; from: string; to: string }[];
};

export type TracklistRepairReport = {
  // Found by a preview, rewritten by a tidy.
  repaired: TracklistRepair[];
  // Placeholder tracklists no other pressing could name. Left alone.
  unmatched: { releaseId: number; artist: string; title: string }[];
  // Releases Discogs could not be asked about (a 429, a dead network, no token). Reported, never retried here.
  failed: { releaseId: number; message: string }[];
  // Every release with a placeholder tracklist, whether or not it was repairable.
  placeholderCount: number;
  dryRun: boolean;
};

// A release whose stored titles all number the track: one request to Discogs, so a big library pays one per
// release and nothing else. This is the cheap half of the pass, and it needs no token.
export const placeholderReleases = (db: DatabaseSync): { releaseId: number; tracklist: TracklistEntry[] }[] =>
  (
    db
      .prepare("SELECT release_id AS releaseId, tracklist FROM releases WHERE tracklist IS NOT NULL ORDER BY release_id")
      .all() as { releaseId: number; tracklist: string | null }[]
  ).flatMap((row) => {
    const tracklist = readStoredTracklist(row.tracklist);
    return tracklist !== null && tracklist.length > 0 && hasPlaceholderTitles(tracklist)
      ? [{ releaseId: row.releaseId, tracklist }]
      : [];
  });

// A pressing that names every file of the folder, with the source release it came from.
const matchPressings = (
  target: readonly TracklistEntry[],
  keys: readonly string[],
  pressings: readonly { releaseId: number; tracklist: readonly TracklistEntry[] }[],
): { sourceReleaseId: number; tracks: TracklistEntry[] } | null => {
  for (const pressing of pressings) {
    if (!sameSidesAs(target, pressing.tracklist)) continue;
    const tracks = orderedToFiles(pressing.tracklist, keys);
    if (tracks !== null) return { sourceReleaseId: pressing.releaseId, tracks };
  }
  return null;
};

// The titles for one release: its master's other pressings, then what Discogs holds for the release itself. Its own
// tracklist may be the label's ("01") too, in which case nothing here names the files and the release is left alone.
const matchForRelease = async (
  client: DiscogsClient,
  releaseId: number,
  target: readonly TracklistEntry[],
  keys: readonly string[],
): Promise<{ sourceReleaseId: number; tracks: TracklistEntry[] } | null> => {
  const release = await client.fetchRelease(releaseId);

  const versions = release.master_id === undefined ? [] : await client.fetchMasterVersions(release.master_id, releaseId);
  // The pressed record's own positions are the shape the folder is compared with: A1, A2, B1, B2.
  const own = tracklistOf(release);
  const shape = own.length === target.length ? own : target;
  const pressings = [
    ...versions.map((version) => ({ releaseId: version.id, tracklist: tracklistOf(version) })),
    { releaseId, tracklist: target },
  ];
  return matchPressings(shape, keys, pressings);
};

export const repairTracklists = async (
  db: DatabaseSync,
  client: DiscogsClient | null,
  options: { apply?: boolean } = {},
): Promise<TracklistRepairReport> => {
  const rows = db
    .prepare(
      `SELECT release_id AS releaseId, artist_normalized AS artist, title, library_path AS folder, tracklist
       FROM releases
       WHERE tracklist IS NOT NULL AND status = 'downloaded'
       ORDER BY release_id`,
    )
    .all() as { releaseId: number; artist: string; title: string; folder: string | null; tracklist: string | null }[];

  // Counted before anything is asked, so the caller can say how many there are before the requests run.
  const placeholders = rows.flatMap((row) => {
    const tracklist = readStoredTracklist(row.tracklist);
    return tracklist !== null && hasPlaceholderTitles(tracklist) ? [{ row, target: tracklist }] : [];
  });
  const report: TracklistRepairReport = {
    repaired: [],
    unmatched: [],
    failed: [],
    placeholderCount: placeholders.length,
    dryRun: options.apply !== true,
  };

  for (const { row, target } of placeholders) {
    // The folder decides the call: a release with no files has nothing to match a pressing against.
    const names = row.folder !== null && existsSync(row.folder) ? audioFilesIn(row.folder) : null;
    if (names === null || names.length === 0) continue;
    // No token is not a failure of the library: the count alone is still worth showing.
    if (client === null) break;
    const keys = names.map(fileKeyOf);
    try {
      const matched = await matchForRelease(client, row.releaseId, target, keys);
      if (matched === null) {
        report.unmatched.push({ releaseId: row.releaseId, artist: row.artist, title: row.title });
        continue;
      }
      report.repaired.push({
        releaseId: row.releaseId,
        artist: row.artist,
        title: row.title,
        sourceReleaseId: matched.sourceReleaseId,
        tracks: target.map((entry, index) => ({
          position: entry.position,
          from: entry.title,
          to: matched.tracks[index]?.title ?? entry.title,
        })),
      });
      if (options.apply === true) {
        db.prepare("UPDATE releases SET tracklist = ? WHERE release_id = ?").run(JSON.stringify(matched.tracks), row.releaseId);
      }
    } catch (error) {
      report.failed.push({ releaseId: row.releaseId, message: error instanceof Error ? error.message : String(error) });
      reportError(db, {
        scope: "system",
        message: `Could not repair the tracklist of release ${row.releaseId}`,
        error,
        releaseId: row.releaseId,
      });
    }
  }
  return report;
};
