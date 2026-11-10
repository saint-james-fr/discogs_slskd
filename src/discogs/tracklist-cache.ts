import type { DatabaseSync } from "node:sqlite";

import { reportError } from "../monitor/activity-log.ts";

import { emitChange } from "../live/events.ts";
import type { DiscogsClient } from "./client.ts";
import { tracklistOf, type TracklistEntry } from "./tracklist.ts";

// Parses the stored JSON array. Null means the release has never been fetched, which is not the same as a
// release Discogs has no tracklist for: that one is stored as "[]" and is not asked for twice.
export const readStoredTracklist = (value: string | null): TracklistEntry[] | null => {
  if (value === null) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return null;
    return parsed.flatMap((entry): TracklistEntry[] => {
      if (typeof entry !== "object" || entry === null) return [];
      const { position, title } = entry as { position?: unknown; title?: unknown };
      return typeof position === "string" && typeof title === "string" ? [{ position, title }] : [];
    });
  } catch {
    return null;
  }
};

// Tracks the release's stored tracklist holds, or null when it was never fetched or Discogs lists none. The count
// that settles completeness without asking Discogs again.
export const storedTrackCount = (db: DatabaseSync, releaseId: number): number | null => {
  const row = db.prepare("SELECT tracklist FROM releases WHERE release_id = ?").get(releaseId) as
    | { tracklist: string | null }
    | undefined;
  const tracklist = readStoredTracklist(row?.tracklist ?? null);
  return tracklist === null || tracklist.length === 0 ? null : tracklist.length;
};

// The release tracklist, from the database when it was already fetched. Discogs allows 60 requests a minute
// and this is one request per release, so the answer is kept for good: a tracklist does not change.
export const resolveTracklist = async (
  db: DatabaseSync,
  client: DiscogsClient,
  releaseId: number,
): Promise<TracklistEntry[]> => {
  const row = db.prepare("SELECT tracklist FROM releases WHERE release_id = ?").get(releaseId) as
    | { tracklist: string | null }
    | undefined;
  const stored = readStoredTracklist(row?.tracklist ?? null);
  if (stored !== null) return stored;

  const tracklist = tracklistOf(await client.fetchRelease(releaseId));
  db.prepare("UPDATE releases SET tracklist = ? WHERE release_id = ?").run(JSON.stringify(tracklist), releaseId);
  // The track count changes how the row and the dialog judge completeness, so the browser must re-read it.
  emitChange({ kind: "release", releaseId });
  return tracklist;
};

// Fetches the tracklists a read did not have time to wait for, one at a time, and announces each. A release Discogs
// does not know stays null and is asked for again on a later read; the in-flight set keeps a quick series of page
// reads from stacking the same release behind itself. Errors are swallowed per release, so one bad id cannot stop
// the rest and no read path throws.
const fetching = new Set<number>();

export const fetchTracklistsInBackground = (db: DatabaseSync, client: DiscogsClient, releaseIds: number[]): void => {
  const wanted = releaseIds.filter((releaseId) => !fetching.has(releaseId));
  if (wanted.length === 0) return;
  for (const releaseId of wanted) fetching.add(releaseId);
  const run = async (): Promise<void> => {
    for (const releaseId of wanted) {
      try {
        await resolveTracklist(db, client, releaseId);
      } catch (error) {
        reportError(db, {
          scope: "system",
          message: `Could not fetch the Discogs tracklist of release ${releaseId}`,
          error,
          releaseId,
        });
      } finally {
        fetching.delete(releaseId);
      }
    }
  };
  void run();
};
