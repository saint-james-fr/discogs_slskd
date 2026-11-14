import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { clearCachedReads } from "../live/events.ts";
import { createSchema } from "./schema.ts";

export const openDatabase = (path: string): DatabaseSync => {
  if (path !== ":memory:") {
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = new DatabaseSync(path);
  // WAL allows concurrent readers, not concurrent writers: without this, a second process on the same file
  // (a stale `yarn dev`, a CLI, tests) makes the first write fail instantly with "database is locked".
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec("PRAGMA foreign_keys = ON;");
  if (path !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL;");
  }
  createSchema(db);
  // Startup repairs and migrations write rows before any browser is listening, so no change event drops the cached
  // reads. A store opened after one was computed (a second process, a test reusing the module) must not read rows
  // the startup pass just rewrote.
  clearCachedReads();
  return db;
};
