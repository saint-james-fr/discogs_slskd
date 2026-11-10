import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// Same question as bench-live-events, but against a COPY of the real database (25 MB, 2,029 releases), because
// insert cost grows with the file and with how many rows the trim has to find.
//
// The realistic worst case: a bulk action settles many releases at once and each emitChange is its own commit.

const source = `${process.env.HOME}/Library/Application Support/darksoulseek/app.db`;
const dir = mkdtempSync(join(tmpdir(), "bench-real-"));
const path = join(dir, "copy.db");
copyFileSync(source, path);

const db = new DatabaseSync(path);
db.exec("PRAGMA busy_timeout = 5000;");
db.exec("PRAGMA journal_mode = WAL;");
db.exec(`
  CREATE TABLE IF NOT EXISTS live_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL,
    change TEXT NOT NULL
  );
`);

const row = db.prepare("SELECT COUNT(*) AS n FROM releases").get() as { n: number };
console.log(`real db: ${row.n} releases, inserted live_events into a copy\n`);

const insert = db.prepare("INSERT INTO live_events (created_at, change) VALUES (?, ?)");
const trimCount = db.prepare("DELETE FROM live_events WHERE id <= (SELECT MAX(id) FROM live_events) - ?");
const trimAge = db.prepare("DELETE FROM live_events WHERE created_at < ?");

const emit = (releaseId: number): void => {
  const now = new Date().toISOString();
  insert.run(now, JSON.stringify({ kind: "release", releaseId }));
  // The trim the plan attaches to every insert, so the table stays bounded.
  trimCount.run(10_000);
  trimAge.run(new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString());
};

const bench = (label: string, count: number): void => {
  const start = performance.now();
  for (let index = 0; index < count; index += 1) emit(index);
  const elapsed = performance.now() - start;
  console.log(
    `${label.padEnd(34)} ${String(count).padStart(4)} events  ${elapsed.toFixed(1).padStart(8)} ms total  ${(elapsed / count).toFixed(3)} ms each`,
  );
};

// Warm the table so the trims have work to do, as they would in a long-running app.
for (let index = 0; index < 10_000; index += 1) emit(index);

bench("500 events (bulk settle burst)", 500);
bench("2000 events (large CSV import)", 2000);

// The read a browser refetch does while emits are landing.
const select = db.prepare("SELECT change FROM live_events ORDER BY id DESC LIMIT 50");
const readStart = performance.now();
for (let index = 0; index < 200; index += 1) {
  emit(index);
  select.all();
}
const readElapsed = performance.now() - readStart;
console.log(`\ninterleaved emit + list read:      200 pairs ${readElapsed.toFixed(1).padStart(8)} ms total  ${(readElapsed / 200).toFixed(3)} ms each`);

const size = db.prepare("SELECT COUNT(*) AS n FROM live_events").get() as { n: number };
console.log(`live_events rows at end: ${size.n} (cap 10,000)`);
db.close();
rmSync(dir, { recursive: true, force: true });
