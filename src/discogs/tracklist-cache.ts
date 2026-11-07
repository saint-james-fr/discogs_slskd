import type { DatabaseSync } from "node:sqlite";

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
  return tracklist;
};
