import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// Compares the mitigations for the emit cost, on a copy of the real database.
//  A: as planned  — own commit, trim on every insert, synchronous=FULL (the default)
//  B: NORMAL      — WAL durability trade: a crash can lose the last few events, which are only catch-up hints
//  C: trim rarely — the trim's DELETE is the expensive half; run it every 100 inserts instead of every one
//  D: B + C

const source = `${process.env.HOME}/Library/Application Support/darksoulseek/app.db`;
const dir = mkdtempSync(join(tmpdir(), "bench-opt-"));
const path = join(dir, "copy.db");

const setup = (synchronous: string): DatabaseSync => {
  copyFileSync(source, path);
  const db = new DatabaseSync(path);
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec(`PRAGMA synchronous = ${synchronous};`);
  db.exec(`CREATE TABLE IF NOT EXISTS live_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL, change TEXT NOT NULL)`);
  return db;
};

type Variant = { label: string; synchronous: string; trimEvery: number };

const variants: Variant[] = [
  { label: "A  FULL, trim every insert (plan)", synchronous: "FULL", trimEvery: 1 },
  { label: "B  NORMAL, trim every insert", synchronous: "NORMAL", trimEvery: 1 },
  { label: "C  FULL, trim every 100", synchronous: "FULL", trimEvery: 100 },
  { label: "D  NORMAL, trim every 100", synchronous: "NORMAL", trimEvery: 100 },
];

const BURST = 500;

for (const variant of variants) {
  const db = setup(variant.synchronous);
  const insert = db.prepare("INSERT INTO live_events (created_at, change) VALUES (?, ?)");
  const trimCount = db.prepare("DELETE FROM live_events WHERE id <= (SELECT MAX(id) FROM live_events) - ?");
  const trimAge = db.prepare("DELETE FROM live_events WHERE created_at < ?");
  const old = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  // Warm to the cap with FRESH timestamps, so the age trim does not purge the warm rows and the table actually
  // sits at 10,000 as it does in a long-running app. (An earlier version warmed with old timestamps, which made
  // every trim delete everything and produced numbers six times too good.)
  const warmNow = new Date().toISOString();
  for (let index = 0; index < 12_000; index += 1) {
    insert.run(warmNow, JSON.stringify({ kind: "release", releaseId: index }));
  }
  trimCount.run(10_000);
  const warmed = db.prepare("SELECT COUNT(*) AS n FROM live_events").get() as { n: number };
  if (warmed.n !== 10_000) throw new Error(`warm-up did not reach the cap: ${warmed.n} rows`);

  let sinceTrim = 0;
  const emit = (releaseId: number): void => {
    insert.run(new Date().toISOString(), JSON.stringify({ kind: "release", releaseId }));
    sinceTrim += 1;
    if (sinceTrim >= variant.trimEvery) {
      sinceTrim = 0;
      trimCount.run(10_000);
      trimAge.run(new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString());
    }
  };

  const start = performance.now();
  for (let index = 0; index < BURST; index += 1) emit(index);
  const elapsed = performance.now() - start;
  const rows = db.prepare("SELECT COUNT(*) AS n FROM live_events").get() as { n: number };
  // Rows must stay near the cap for the comparison to be meaningful.
  if (rows.n > 11_000) throw new Error(`table ran away: ${rows.n} rows`);
  console.log(
    `${variant.label.padEnd(38)} ${elapsed.toFixed(1).padStart(7)} ms / ${BURST}  =>  ${(elapsed / BURST).toFixed(3)} ms each   rows=${rows.n}`,
  );
  db.close();
}

rmSync(dir, { recursive: true, force: true });
