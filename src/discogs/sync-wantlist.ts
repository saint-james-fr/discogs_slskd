import type { DatabaseSync } from "node:sqlite";

import { withTransaction } from "../db/transaction.ts";
import { upsertNewReleases } from "../import/upsert-new-releases.ts";
import type { CollectionRecord } from "../import/parse-collection-csv.ts";
import { emitChange } from "../live/events.ts";
import type { DiscogsClient, DiscogsWantPage } from "./client.ts";
import { toWantRecord } from "./map-item.ts";
import { writeDiscogsMetadata } from "./write-metadata.ts";

export type SyncWantlistSummary = {
  requests: number;
  // Wanted rows that did not exist before this run.
  added: number;
  // Wants Discogs no longer lists. The row stays; only the want flag is cleared.
  removed: number;
  // Rows that already existed and gained the want flag (a tracking row, or a record moved from owned-only).
  moved: number;
  // Items already wanted with the date we had stored.
  unchanged: number;
  // The touched ids that still have no stored tracklist, for the caller to fetch in a capped batch. Empty when no
  // tracklist fetch is warranted.
  withoutTracklist: number[];
  // The ids this run wrote to, so the caller can pick which tracklists are worth fetching.
  touchedIds: number[];
};

export type SyncWantlistInput = {
  client: DiscogsClient;
  maxPages?: number;
  // Walks every page instead of stopping at the first settled one, so a want added long ago is still dated right.
  full?: boolean;
};

const DEFAULT_MAX_PAGES = 200;

// A want row with no tracklist cannot be settled or resolved. Fetching every one inside the sync would take about
// fifteen minutes for 800 wants at Discogs' 60 requests a minute, so one sync fetches this many and the next sync
// takes the next batch. Each arrival emits its own release change, so the row corrects itself without a reload.
export const WANTLIST_TRACKLIST_BATCH = 50;

type PageOutcome = { added: number; moved: number; unchanged: number; settled: boolean };

// Mirrors the Discogs wantlist into releases. Unlike the collection sync, this run also CLEARS: a want no longer
// listed has its flag set to NULL. The row survives, because it may hold candidates or files.
//
// The early stop is the sharp edge. A page is "settled" only when every item on it is already wanted with the date
// we stored. If one lost its flag or moved, the walk runs to the end so the clearing sweep below sees everything.
export const syncWantlist = async (db: DatabaseSync, input: SyncWantlistInput): Promise<SyncWantlistSummary> => {
  const maxPages = input.maxPages ?? DEFAULT_MAX_PAGES;
  const full = input.full ?? false;

  let requests = 0;
  let added = 0;
  let moved = 0;
  let unchanged = 0;
  let walkedEverything = false;
  const touched = new Set<number>();
  const seen = new Set<number>();

  for (let page = 1; page <= maxPages; page += 1) {
    const response: DiscogsWantPage = await input.client.fetchWantlistPage({
      page,
      sort: "added",
      sortOrder: "desc",
    });
    requests += 1;

    const outcome = withTransaction(db, () => writePage(db, response, seen, touched));
    added += outcome.added;
    moved += outcome.moved;
    unchanged += outcome.unchanged;

    // The last page: the walk covered the whole list, so clearing unseen flags is safe.
    if (page >= response.pagination.pages) {
      walkedEverything = true;
      break;
    }
    // A settled page one ends a routine run on one request, but it proves nothing about the pages we did not read:
    // a want removed deeper in the list would look "unseen" if we cleared on this evidence. So the early stop is
    // allowed only when nothing is going to be cleared from it.
    if (outcome.settled && !full) break;
  }

  // Clearing needs the whole list. A routine run stopped at a settled page one, or hit the page cap, so it leaves
  // the flags alone; `full` is the way to find a want removed deeper in the list.
  const removed = walkedEverything ? clearUnseen(db, seen) : 0;

  if (added + moved + removed > 0) emitChange({ kind: "collection" });
  const touchedIds = [...touched];
  return { requests, added, removed, moved, unchanged, touchedIds, withoutTracklist: missingTracklists(db, touchedIds) };
};

// Which of the touched rows still need a tracklist. Read after the transactions commit, in one query.
const missingTracklists = (db: DatabaseSync, releaseIds: readonly number[]): number[] => {
  if (releaseIds.length === 0) return [];
  const marks = releaseIds.map(() => "?").join(", ");
  const rows = db
    .prepare(`SELECT release_id FROM releases WHERE tracklist IS NULL AND release_id IN (${marks})`)
    .all(...releaseIds) as { release_id: number }[];
  return rows.map((row) => row.release_id);
};

// One page, inside a transaction. Sets the want date on every item and writes metadata from the same item, so a
// want looks like a collection row (R8). A brand-new row is inserted first, through the shared seam.
const writePage = (
  db: DatabaseSync,
  response: DiscogsWantPage,
  seen: Set<number>,
  touched: Set<number>,
): PageOutcome => {
  // 1 AS present, because a row that exists with a NULL flag still returns an object: without this column the
  // "does not exist" and "exists, not wanted" cases would be indistinguishable.
  const known = db.prepare("SELECT 1 AS present, wantlist_added_at FROM releases WHERE release_id = ?");
  const now = new Date().toISOString();

  const records: CollectionRecord[] = [];
  const wanted = new Map<number, string | null>();
  // Read once, before any write: after the insert every one of these ids exists, so asking again would turn a
  // fresh row into an "existing" one and count it twice. Undefined means the row did not exist yet.
  const before = new Map<number, string | null | undefined>();
  let settled = true;
  for (const item of response.wants) {
    const { record, wantlistAddedAt } = toWantRecord(item);
    seen.add(record.releaseId);
    records.push(record);
    wanted.set(record.releaseId, wantlistAddedAt);
    const stored = known.get(record.releaseId) as { present: number; wantlist_added_at: string | null } | undefined;
    before.set(record.releaseId, stored?.wantlist_added_at);
    if (stored === undefined || stored.wantlist_added_at !== wantlistAddedAt) settled = false;
  }

  const { inserted } = upsertNewReleases(db, records, now, { inCollection: 0 });

  let moved = 0;
  let unchanged = 0;
  const setFlag = db.prepare("UPDATE releases SET wantlist_added_at = ?, updated_at = ? WHERE release_id = ?");
  for (const [releaseId, wantlistAddedAt] of wanted) {
    const previous = before.get(releaseId);
    // Undefined means the row did not exist when this page was read: created by the insert above, counted as added.
    if (previous === undefined) {
      setFlag.run(wantlistAddedAt, now, releaseId);
      touched.add(releaseId);
      continue;
    }
    if (previous === wantlistAddedAt) {
      unchanged += 1;
      continue;
    }
    // The date is what identifies a want: a record removed and re-added on Discogs moves its date, and the flag
    // must follow, not stay on the old one.
    setFlag.run(wantlistAddedAt, now, releaseId);
    moved += 1;
    touched.add(releaseId);
  }

  writeDiscogsMetadata(db, response.wants, now);
  return { added: inserted, moved, unchanged, settled };
};

// Clears the want flag on rows Discogs no longer lists. The row survives: it may hold candidates or files.
const clearUnseen = (db: DatabaseSync, seen: ReadonlySet<number>): number => {
  const wanted = db
    .prepare("SELECT release_id FROM releases WHERE wantlist_added_at IS NOT NULL")
    .all() as { release_id: number }[];
  const stale = wanted.map((row) => row.release_id).filter((releaseId) => !seen.has(releaseId));
  if (stale.length === 0) return 0;

  const clear = db.prepare("UPDATE releases SET wantlist_added_at = NULL, updated_at = ? WHERE release_id = ?");
  const now = new Date().toISOString();
  withTransaction(db, () => {
    for (const releaseId of stale) clear.run(now, releaseId);
  });
  return stale.length;
};

// One want, cleared locally. Discogs is not written to: the next sync restores the flag until it is removed there,
// which is why the caller logs the caveat. Idempotent; false only when the release row does not exist.
export const removeWant = (db: DatabaseSync, releaseId: number): boolean => {
  const row = db.prepare("SELECT wantlist_added_at FROM releases WHERE release_id = ?").get(releaseId) as
    | { wantlist_added_at: string | null }
    | undefined;
  if (row === undefined) return false;
  if (row.wantlist_added_at === null) return true;
  db.prepare("UPDATE releases SET wantlist_added_at = NULL, updated_at = ? WHERE release_id = ?").run(
    new Date().toISOString(),
    releaseId,
  );
  emitChange({ kind: "release", releaseId });
  return true;
};
