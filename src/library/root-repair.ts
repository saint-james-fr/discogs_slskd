import type { DatabaseSync } from "node:sqlite";

import { emitChange } from "../live/events.ts";
import { logActivity } from "../monitor/activity-log.ts";
import { repointLibraryRoot } from "./repoint-root.ts";

// A library root the setting no longer names. `repointLibraryRoot` needs both sides, and at boot only the current
// one is known: the old one is read back from the rows themselves.
export type StaleRoot = { from: string; rows: number };

const stripTrailingSlash = (path: string): string => path.replace(/\/$/, "");

// Every root that stored paths start with, most common first. A path is "<root>/<Artist - Title>/<file>", so the
// root is the folder the setting points at — matched by prefix rather than by a "/library/" marker, because the
// configured folder is not required to be named "library".
const rootsInUse = (db: DatabaseSync, libraryDir: string): { root: string; rows: number }[] => {
  const current = stripTrailingSlash(libraryDir.trim());
  const counts = new Map<string, number>();
  const remember = (path: string | null): void => {
    if (path === null) return;
    // The configured root first: its own name is the answer, whatever the folder is called.
    if (current !== "" && path.startsWith(`${current}/`)) {
      counts.set(current, (counts.get(current) ?? 0) + 1);
      return;
    }
    const marker = path.indexOf("/library/");
    if (marker === -1) return;
    const root = path.slice(0, marker + "/library".length);
    counts.set(root, (counts.get(root) ?? 0) + 1);
  };
  for (const row of db.prepare("SELECT library_path AS path FROM releases WHERE library_path IS NOT NULL").all() as {
    path: string;
  }[]) {
    remember(row.path);
  }
  for (const row of db.prepare("SELECT path FROM library_files").all() as { path: string }[]) remember(row.path);
  return [...counts]
    .map(([root, rows]) => ({ root, rows }))
    .sort((left, right) => right.rows - left.rows);
};

// The largest group of rows that is not the configured root. A handful of strays from a folder moved by hand is not
// a migration: repointing rewrites every stored path, so the signal has to be a root that dominates the index.
// Required: a few rows at least, and strictly more rows than the configured root already has.
const STALE_ROOT_MIN_ROWS = 5;

export const findStaleRoot = (db: DatabaseSync, libraryDir: string): StaleRoot | null => {
  const current = stripTrailingSlash(libraryDir.trim());
  if (current === "") return null;
  const roots = rootsInUse(db, libraryDir);
  const currentRows = roots.find((entry) => stripTrailingSlash(entry.root) === current)?.rows ?? 0;
  const biggest = roots.filter((entry) => stripTrailingSlash(entry.root) !== current)[0];
  if (biggest === undefined || biggest.rows < STALE_ROOT_MIN_ROWS) return null;
  // The old root must outnumber the new one: otherwise the index is mostly right and this is cleanup, not a move.
  if (biggest.rows <= currentRows) return null;
  return { from: biggest.root, rows: biggest.rows };
};

// Rewrites stored paths from a root the setting no longer names onto the one it does. Runs on every boot, so a
// library moved while the app was closed comes back attached to the same rows instead of looking empty.
//
// Only the prefix changes. A row whose file is missing afterwards is left alone: a network share that is merely slow
// or unreadable reports files as absent, and pruning on that answer would delete real music from the collection. The
// row stays, coverage shows the gap, and a later pass sees the file once the share is back.
export const repairLibraryRoot = (db: DatabaseSync, libraryDir: string): StaleRoot | null => {
  const stale = findStaleRoot(db, libraryDir);
  if (stale === null) return null;
  const touched = repointLibraryRoot(db, stale.from, libraryDir);
  if (touched === 0) return null;
  // repointLibraryRoot emitted one release change per touched row; the collection change is for the root itself,
  // so every open list re-reads rather than keeping the old folder names.
  emitChange({ kind: "collection" });
  logActivity(db, {
    level: "info",
    scope: "library",
    releaseId: null,
    message: `Library folder changed: repointed ${stale.rows} files from ${stale.from} to ${libraryDir} (${touched} releases).`,
  });
  return stale;
};
