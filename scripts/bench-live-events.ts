import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// Measures what replacing XADD with an INSERT into live_events would cost, on this machine.
//
// The question: emitChange runs *after* the transaction commits, so each call is its own auto-commit and pays a
// WAL fsync. A bulk action that settles 500 releases emits 500 times. Is that 5ms or 5s?

const dir = mkdtempSync(join(tmpdir(), "bench-events-"));
const path = join(dir, "bench.db");

const open = (synchronous: string): DatabaseSync => {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec(`PRAGMA synchronous = ${synchronous};`);
  db.exec(`
    CREATE TABLE IF NOT EXISTS live_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      change TEXT NOT NULL
    );
  `);
  return db;
};

const change = JSON.stringify({ kind: "release", releaseId: 1234567 });

const timeIt = (label: string, count: number, fn: (index: number) => void): void => {
  const start = performance.now();
  for (let index = 0; index < count; index += 1) fn(index);
  const elapsed = performance.now() - start;
  const perOp = elapsed / count;
  console.log(
    `${label.padEnd(46)} ${count.toString().padStart(5)} ops  ${elapsed.toFixed(1).padStart(9)} ms  ${perOp.toFixed(3).padStart(7)} ms/op`,
  );
};

for (const mode of ["FULL", "NORMAL"]) {
  rmSync(path, { force: true });
  const db = open(mode);
  const insert = db.prepare("INSERT INTO live_events (created_at, change) VALUES (?, ?)");
  const now = new Date().toISOString();

  console.log(`\n--- synchronous=${mode} ---`);
  // The realistic shape: one insert per emitChange, each its own commit, with the trim that follows it.
  timeIt("single auto-commit inserts (as emitChange does)", 500, () => {
    insert.run(now, change);
  });

  // The alternative the plan calls a fallback: batch the emits of one logical change.
  timeIt("inserts wrapped in one transaction (batched)", 1, () => {
    db.exec("BEGIN");
    for (let index = 0; index < 500; index += 1) insert.run(now, change);
    db.exec("COMMIT");
  });

  // A read on the same connection while writes are happening: the list route's experience.
  const select = db.prepare("SELECT change FROM live_events ORDER BY id DESC LIMIT 50");
  timeIt("reads interleaved with writes", 200, () => {
    insert.run(now, change);
    select.all();
  });

  db.close();
}

rmSync(dir, { recursive: true, force: true });
