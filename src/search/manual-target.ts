import type { DatabaseSync } from "node:sqlite";

import type { DiscogsClient, DiscogsRelease, DiscogsSearchRaw } from "../discogs/client.ts";
import { artistLine, catalogLine, formatLine, labelLine } from "../discogs/map-item.ts";
import { tracklistOf } from "../discogs/tracklist.ts";
import { RELEASE_STATUS, type ReleaseStatus } from "../db/schema.ts";
import { withTransaction } from "../db/transaction.ts";
import { stripDiscogsSuffix, foldText } from "../import/normalize.ts";
import { emitChange } from "../live/events.ts";
import { logActivity, reportError } from "../monitor/activity-log.ts";
import { splitArtistTitle } from "./build-query.ts";

// Where a manual search points. Searches, candidates and downloads all hang off a release row, so a release the
// collection does not hold still gets one. That row is tracking only: it is never part of the collection, never
// listed in it, never counted in it. Nothing a manual search does can add a release to the library.
export type ManualTarget = {
  releaseId: number;
  artist: string;
  title: string;
  coverUrl: string | null;
  // The words sent to Soulseek: the Discogs spelling when there is one, otherwise what the user typed.
  searchText: string;
  // True when this call created the row that holds the search. It is a tracking row when the collection does not
  // already hold the release, so this is not "added to the collection".
  isNew: boolean;
  // "discogs" when artist, title and metadata came from the API. "text" when Discogs had no answer and the typed
  // words became the release, which is still searchable.
  source: "discogs" | "text";
  // True when the release is also in the collection, so its row is already a library row.
  isInCollection: boolean;
};

export type DiscogsSuggestion = {
  discogsReleaseId: number;
  artist: string;
  title: string;
  year: number | null;
  label: string | null;
  format: string | null;
  thumbUrl: string | null;
};

export type ResolveDeps = {
  db: DatabaseSync;
  // Null when Discogs is not configured. The search then runs against the typed text.
  client: DiscogsClient | null;
};

// A year as Discogs reports it: text, and 0 when it does not know.
const positiveYear = (value: string | number | undefined): number | null => {
  const parsed = Number(value ?? "");
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
};

export const searchDiscogs = async (client: DiscogsClient, query: string): Promise<DiscogsSuggestion[]> => {
  const results = await client.searchReleases(query);
  return results
    .filter((raw) => raw.id > 0)
    .map((raw: DiscogsSearchRaw) => {
      const { artist, title } = splitArtistTitle(raw.title ?? "");
      return {
        discogsReleaseId: raw.id,
        artist,
        title,
        year: positiveYear(raw.year),
        label: raw.label?.[0]?.trim() ?? null,
        format: raw.format?.[0]?.trim() ?? null,
        thumbUrl: raw.thumb?.trim() || null,
      };
    });
};

// Discogs' own ranking puts the marketplace first, so result #0 for "kerri chandler track 1" is a white-label whose
// title merely mentions the artist. The typed words are the better statement of intent, so the suggestion holding
// the most of them wins. Ties keep Discogs' order, since its score is still better than nothing.
const overlapScore = (typed: readonly string[], suggestion: DiscogsSuggestion): number => {
  const haystack = ` ${foldText(`${suggestion.artist} ${suggestion.title}`)} `;
  return typed.filter((token) => haystack.includes(` ${token} `)).length;
};

export const rankSuggestions = (query: string, suggestions: DiscogsSuggestion[]): DiscogsSuggestion[] => {
  const typed = foldText(query).split(" ").filter((token) => token !== "");
  if (typed.length === 0) return suggestions;
  return suggestions
    .map((suggestion) => ({ suggestion, score: overlapScore(typed, suggestion) }))
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.suggestion);
};

type NewRow = {
  // The Discogs release id, or null for a row that is only the typed text.
  releaseId: number | null;
  artist: string;
  title: string;
  label: string | null;
  format: string | null;
  releasedYear: number | null;
  catalogNumber: string;
  coverUrl: string | null;
  thumbUrl: string | null;
  genres: string[] | null;
  styles: string[] | null;
  source: "discogs" | "text";
};

// Ids this app makes up live above this, so they can never collide with a Discogs id (about 13 million today).
const LOCAL_ID_BASE = 10_000_000_000;

const nextLocalId = (db: DatabaseSync): number => {
  const row = db.prepare("SELECT MAX(release_id) AS largest FROM releases WHERE release_id >= ?").get(LOCAL_ID_BASE) as {
    largest: number | null;
  };
  return (row.largest ?? LOCAL_ID_BASE) + 1;
};

// A tracking row: it exists so the search has somewhere to keep its candidates, and it is marked out of the
// collection (in_collection = 0), so the library never lists or counts it. A Discogs id is kept as is, so a later
// sync that finds the record in the real collection fills in the library fields on this same row.
const insertTrackingRow = (db: DatabaseSync, input: NewRow): ManualTarget => {
  const now = new Date().toISOString();
  const releaseId = withTransaction(db, () => {
    const id = input.releaseId ?? nextLocalId(db);
    db.prepare(
      `INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, label, format,
                             released_year, genres, styles, cover_url, thumb_url, in_collection, status,
                             created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
    ).run(
      id,
      input.catalogNumber,
      input.artist,
      stripDiscogsSuffix(input.artist),
      input.title,
      input.label,
      input.format,
      input.releasedYear,
      input.genres === null ? null : JSON.stringify(input.genres),
      input.styles === null ? null : JSON.stringify(input.styles),
      input.coverUrl,
      input.thumbUrl,
      RELEASE_STATUS.not_searched,
      now,
      now,
    );
    return id;
  });
  // Not a collection change: this row is deliberately outside the collection. Its own release row is what the
  // manual search page tracks, and the search that follows announces itself.
  emitChange({ kind: "release", releaseId });
  logActivity(db, {
    level: "info",
    scope: "search",
    releaseId,
    message:
      input.source === "discogs"
        ? `Manual search tracked "${input.artist} — ${input.title}" (not in your collection)`
        : `Manual search "${input.artist} — ${input.title}", no Discogs match: searching the words as typed`,
  });
  return {
    releaseId,
    artist: input.artist,
    title: input.title,
    coverUrl: input.coverUrl,
    searchText: `${input.artist} ${input.title}`.trim(),
    isNew: true,
    source: input.source,
    isInCollection: false,
  };
};

const storedTarget = (db: DatabaseSync, releaseId: number): ManualTarget | null => {
  const row = db
    .prepare("SELECT release_id, artist, title, cover_url, in_collection FROM releases WHERE release_id = ?")
    .get(releaseId) as
    | { release_id: number; artist: string; title: string; cover_url: string | null; in_collection: number }
    | undefined;
  return row === undefined
    ? null
    : {
        releaseId: row.release_id,
        artist: row.artist,
        title: row.title,
        coverUrl: row.cover_url,
        searchText: `${row.artist} ${row.title}`.trim(),
        isNew: false,
        source: "discogs",
        isInCollection: row.in_collection === 1,
      };
};

const fromDiscogs = (release: DiscogsRelease): NewRow => {
  const labels = release.labels ?? [];
  const artist = artistLine(release.artists ?? []);
  const title = (release.title ?? "").trim();
  return {
    releaseId: release.id,
    // A release Discogs lists without an artist ("Various" compilations keep one) still needs a non-empty artist.
    artist: artist === "" ? "Various" : artist,
    title,
    label: labelLine(labels),
    format: formatLine(release.formats ?? []),
    releasedYear: positiveYear(release.year),
    catalogNumber: catalogLine(labels),
    coverUrl: release.images?.[0]?.uri ?? null,
    thumbUrl: release.images?.[0]?.uri150 ?? null,
    genres: release.genres ?? null,
    styles: release.styles ?? null,
    source: "discogs",
  };
};

// A row already describing the same words, so a text-only search does not add a duplicate on every run. Needs both
// halves: a title on its own ("Greatest Hits") could belong to any artist, and reusing the wrong row would store the
// candidates against the wrong release.
const matchingRow = (db: DatabaseSync, artist: string, title: string): number | null => {
  const wantedArtist = foldText(stripDiscogsSuffix(artist));
  const wantedTitle = foldText(title);
  if (wantedArtist === "" || wantedTitle === "") return null;
  const rows = db
    .prepare("SELECT release_id, artist_normalized, title FROM releases WHERE lower(title) LIKE ?")
    .all(`%${title.toLowerCase()}%`) as { release_id: number; artist_normalized: string; title: string }[];
  const found = rows.find(
    (row) => foldText(row.title) === wantedTitle && foldText(row.artist_normalized) === wantedArtist,
  );
  return found?.release_id ?? null;
};

// The release row this manual search works against. It never adds anything to the collection: a release the
// collection does not hold gets a tracking row instead (in_collection = 0). Discogs is asked first, because it
// spells the artist and title right and its metadata makes the row usable; when Discogs has no answer the typed
// words are used as they are, which is fine: the search still runs.
export const resolveManualTarget = async (deps: ResolveDeps, query: string): Promise<ManualTarget> => {
  const { db, client } = deps;
  if (client !== null) {
    const suggestions = await searchDiscogs(client, query).catch((error: unknown) => {
      reportError(db, { scope: "system", message: "Discogs search failed", error });
      return [];
    });
    // One request for ten suggestions rather than one result taken on trust, ranked by the typed words.
    const best = rankSuggestions(query, suggestions)[0];
    if (best !== undefined) {
      const stillThere = storedTarget(db, best.discogsReleaseId);
      if (stillThere !== null) return stillThere;
      const release = await client.fetchRelease(best.discogsReleaseId).catch((error: unknown) => {
        reportError(db, {
          scope: "system",
          message: `Could not read Discogs release ${best.discogsReleaseId}`,
          error,
          releaseId: best.discogsReleaseId,
        });
        return null;
      });
      if (release !== null) return insertTrackingRow(db, fromDiscogs(release));
    }
  }
  const { artist, title } = splitArtistTitle(query);
  const words = { artist: artist === "" ? query.trim() : artist, title: title === "" ? query.trim() : title };
  // The same words searched before reuse their row, so repeated runs do not pile up tracking rows.
  const existing = matchingRow(db, words.artist, words.title);
  if (existing !== null) {
    const stored = storedTarget(db, existing);
    if (stored !== null) return stored;
  }
  return insertTrackingRow(db, {
    releaseId: null,
    ...words,
    label: null,
    format: null,
    releasedYear: null,
    catalogNumber: "",
    coverUrl: null,
    thumbUrl: null,
    genres: null,
    styles: null,
    source: "text",
  });
};

// A release the user picked from the Discogs suggestions. Nothing is added to the collection: a release it does not
// hold gets a tracking row.
export const targetFromDiscogsId = async (deps: ResolveDeps, discogsReleaseId: number): Promise<ManualTarget> => {
  const already = storedTarget(deps.db, discogsReleaseId);
  if (already !== null) return already;
  if (deps.client === null) throw new Error("Discogs is not configured.");
  return insertTrackingRow(deps.db, fromDiscogs(await deps.client.fetchRelease(discogsReleaseId)));
};

export const targetOfStoredRelease = (db: DatabaseSync, releaseId: number): ManualTarget | null =>
  storedTarget(db, releaseId);

// A Discogs release as the manual search page's left column shows it. Read only: nothing is written until a search
// runs, so opening a release to read its tracklist cannot touch the collection.
export type DiscogsReleaseDetail = {
  discogsReleaseId: number;
  artist: string;
  title: string;
  year: number | null;
  label: string | null;
  catalogNumber: string;
  format: string | null;
  genres: string[];
  styles: string[];
  coverUrl: string | null;
  thumbUrl: string | null;
  // Where to open it on Discogs, for the artwork, the pressings and the marketplace.
  pageUrl: string;
  tracklist: { position: string; title: string }[];
  // True when this release is already in the collection, so its row exists and a search updates that row.
  isInCollection: boolean;
};

export const discogsReleaseDetail = async (
  deps: ResolveDeps,
  discogsReleaseId: number,
): Promise<DiscogsReleaseDetail> => {
  if (deps.client === null) throw new Error("Discogs is not configured.");
  const release = await deps.client.fetchRelease(discogsReleaseId);
  const labels = release.labels ?? [];
  const stored = storedTarget(deps.db, discogsReleaseId);
  return {
    discogsReleaseId: release.id,
    artist: artistLine(release.artists ?? []) || "Various",
    title: (release.title ?? "").trim(),
    year: positiveYear(release.year),
    label: labelLine(labels),
    catalogNumber: catalogLine(labels),
    format: formatLine(release.formats ?? []),
    genres: release.genres ?? [],
    styles: release.styles ?? [],
    coverUrl: release.images?.[0]?.uri ?? null,
    thumbUrl: release.images?.[0]?.uri150 ?? null,
    pageUrl: `https://www.discogs.com/release/${release.id}`,
    tracklist: tracklistOf(release),
    isInCollection: stored?.isInCollection ?? false,
  };
};

// The searches the page ran that are not in the collection. Nothing else lists them: they are deliberately out of
// the Collection, the Waiting list and the counts, so without this the candidates would be unreachable after a
// reload. Newest first, so the search just run is at the top.
export type RecentManualSearch = ManualTarget & {
  status: ReleaseStatus;
  candidateCount: number;
  startedAt: string;
};

export const recentManualSearches = (db: DatabaseSync, limit = 20): RecentManualSearch[] => {
  const rows = db
    .prepare(
      `SELECT r.release_id, r.artist, r.title, r.cover_url, r.status, s.query, s.started_at,
              (SELECT COUNT(*) FROM candidates c WHERE c.search_id = s.id) AS candidate_count
       FROM releases r
       JOIN searches s ON s.id = (SELECT MAX(id) FROM searches WHERE release_id = r.release_id)
       WHERE r.in_collection = 0 AND s.state IN ('completed', 'running', 'errored')
       ORDER BY s.id DESC
       LIMIT ?`,
    )
    .all(limit) as {
    release_id: number;
    artist: string;
    title: string;
    cover_url: string | null;
    status: ReleaseStatus;
    query: string;
    started_at: string;
    candidate_count: number;
  }[];
  return rows.map((row) => ({
    releaseId: row.release_id,
    artist: row.artist,
    title: row.title,
    coverUrl: row.cover_url,
    searchText: row.query,
    isNew: false,
    source: "discogs",
    isInCollection: false,
    status: row.status,
    candidateCount: row.candidate_count,
    startedAt: row.started_at,
  }));
};
