// Times every SQL statement the app runs while serving the API calls the browser makes on a first load.
//
// Two sources of data:
//   yarn bench:api                      synthetic library shaped like the real one (2,030 releases, ~14k candidates,
//                                       ~94k candidate files, ~30k searches, ~7k downloads)
//   yarn bench:api --db=<app.db>        a copy of a real database (copied first: never benchmark the live file)
//
// Then it builds the app in-process, fires the requests `web/src/api.ts` sends, and prints the slowest statements
// per route and overall, so a regression is attributable to one query rather than to "the app feels slow".
// Exits non-zero when a route blows BENCH_BUDGET_MS (default 500).
//
// No network, no slskd, no Discogs: the point is the SQL and the route, not the outside world.

import { DatabaseSync } from "node:sqlite";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildApp } from "../src/app.ts";
import type { AppConfig } from "../src/config.ts";
import { createSchema } from "../src/db/schema.ts";
import { createMemoryClock } from "../tests/helpers/memory-clock.ts";
import { createMemoryTelemetry } from "../tests/helpers/memory-telemetry.ts";

const RELEASES = 2_030;
const DOWNLOADED = 1_026;
const CANDIDATES_PER_RELEASE = 7;
const SEARCHES_PER_RELEASE = 15;
const FILES_PER_CANDIDATE = 6;

const STATUSES = [
  "not_searched",
  "search_queued",
  "searching",
  "candidates_found",
  "queued",
  "downloading",
  "downloaded",
  "no_good_match",
  "failed",
] as const;

const GENRES = ["Electronic", "Jazz", "Soul", "Funk", "Hip Hop"];
const STYLES = ["House", "Techno", "Disco", "Boogie", "Deep House", "Garage"];

const arg = (name: string): string | null =>
  process.argv.find((entry) => entry.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;

const only = arg("only");
const sourceDb = arg("db");
const budgetMs = Number(process.env["BENCH_BUDGET_MS"] ?? "500");

const dir = mkdtempSync(join(tmpdir(), "dss-bench-"));
const dbPath = join(dir, "app.db");
if (sourceDb !== null) {
  copyFileSync(sourceDb, dbPath);
  console.log(`bench: copied ${sourceDb}`);
}

const db = new DatabaseSync(dbPath);
db.exec("PRAGMA journal_mode = WAL;");
db.exec("PRAGMA foreign_keys = OFF;");
createSchema(db);

const now = "2026-11-11T00:00:00.000Z";

// A copy of a real database already holds its rows. Only the synthetic one is seeded.
const seedSynthetic = (): void => {
  const startedAt = performance.now();
  const insertRelease = db.prepare(
    `INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, label, format,
                           released_year, rating, collection_folder, date_added, status, library_path,
                           created_at, updated_at, genres, styles, in_collection)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
  );
  const insertSearch = db.prepare(
    "INSERT INTO searches (release_id, slskd_search_id, query, state, response_count, started_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  const insertCandidate = db.prepare(
    `INSERT INTO candidates (search_id, release_id, peer_username, directory, file_count, total_bytes, quality_tier,
                             upload_speed, free_upload_slots, queue_length, score, match_strength)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertCandidateFile = db.prepare(
    `INSERT INTO candidate_files (candidate_id, remote_filename, size, extension, bit_rate, bit_depth, sample_rate, length)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertLibraryFile = db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, ?)");
  const insertDownload = db.prepare(
    "INSERT INTO downloads (release_id, candidate_file_id, transfer_id, state, local_path, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
  );

  db.exec("BEGIN");
  for (let index = 0; index < RELEASES; index += 1) {
    const artist = `Artist ${String(index % 700).padStart(3, "0")}`;
    const downloaded = index < DOWNLOADED;
    insertRelease.run(
      1_000_000 + index,
      `CAT${index}`,
      artist,
      artist,
      `Title ${index}`,
      `Label ${index % 90}`,
      'Vinyl 12"',
      1970 + (index % 50),
      index % 5,
      `Artist/${index}`,
      now,
      downloaded ? "downloaded" : STATUSES[index % STATUSES.length]!,
      downloaded ? `/lib/Artist/${index}` : null,
      now,
      now,
      JSON.stringify([GENRES[index % GENRES.length]]),
      JSON.stringify([STYLES[index % STYLES.length]]),
    );

    // A third of the collection has never been hunted, like a freshly imported library.
    if (index % 3 !== 2) {
      let lastSearchId = 0;
      for (let searchIndex = 0; searchIndex < SEARCHES_PER_RELEASE; searchIndex += 1) {
        lastSearchId = Number(
          insertSearch.run(
            1_000_000 + index,
            `s-${index}-${searchIndex}`,
            `${artist} Title ${index}`,
            "completed",
            CANDIDATES_PER_RELEASE,
            now,
          ).lastInsertRowid,
        );
      }
      for (let candidateIndex = 0; candidateIndex < CANDIDATES_PER_RELEASE; candidateIndex += 1) {
        const candidateId = Number(
          insertCandidate.run(
            lastSearchId,
            1_000_000 + index,
            `peer-${candidateIndex}`,
            `/music/${index}`,
            FILES_PER_CANDIDATE,
            30_000_000 * FILES_PER_CANDIDATE,
            candidateIndex === 0 ? "flac" : candidateIndex < 3 ? "mp3_320" : "mp3_low",
            500_000,
            1,
            candidateIndex * 10,
            0.9 - candidateIndex * 0.05,
            candidateIndex === 0 ? "strong" : "partial",
          ).lastInsertRowid,
        );
        for (let fileIndex = 0; fileIndex < FILES_PER_CANDIDATE; fileIndex += 1) {
          insertCandidateFile.run(
            candidateId,
            `Music\\Artist ${index}\\0${fileIndex + 1} Track.${candidateIndex === 0 ? "flac" : "mp3"}`,
            30_000_000,
            candidateIndex === 0 ? "flac" : "mp3",
            candidateIndex === 0 ? null : candidateIndex < 3 ? 320 : 128,
            candidateIndex === 0 ? 16 : null,
            44_100,
            240,
          );
        }
      }
    }

    if (downloaded) {
      for (let fileIndex = 0; fileIndex < FILES_PER_CANDIDATE; fileIndex += 1) {
        insertLibraryFile.run(`/lib/Artist/${index}/0${fileIndex + 1} Track.flac`, 1_000_000 + index);
      }
      const candidateFile = db
        .prepare("SELECT id FROM candidate_files WHERE candidate_id IN (SELECT id FROM candidates LIMIT 1) LIMIT 1")
        .get() as { id: number } | undefined;
      if (candidateFile !== undefined) {
        insertDownload.run(1_000_000 + index, candidateFile.id, null, "completed", `/lib/Artist/${index}`, now);
      }
    }
  }
  db.exec("COMMIT");
  console.log(`bench: seeded synthetic library in ${Math.round(performance.now() - startedAt)}ms`);
};

if (sourceDb === null) seedSynthetic();

const config: AppConfig = {
  host: "127.0.0.1",
  port: 0,
  dbPath,
  batchSize: 25,
  searchConcurrency: 2,
  searchTimeoutMs: 15_000,
  slskd: null,
  downloadsDir: join(dir, "downloads"),
  incompleteDir: join(dir, "incomplete"),
  libraryDir: join(dir, "library"),
  discogs: null,
};

const app = buildApp(db, { config, telemetry: createMemoryTelemetry(), clock: createMemoryClock() });
await app.ready();

// Every id the detail routes can be pointed at, taken from the database rather than assumed.
const sampleReleaseId =
  (db.prepare(`SELECT release_id FROM releases ORDER BY release_id LIMIT 1`).get() as { release_id: number } | undefined)
    ?.release_id ?? 1;

const endpoints: { name: string; url: string }[] = [
  { name: "health", url: "/api/health" },
  { name: "config", url: "/api/config" },
  { name: "onboarding", url: "/api/onboarding" },
  { name: "settings", url: "/api/settings" },
  { name: "disk-space", url: "/api/disk-space" },
  { name: "inbox/counts", url: "/api/inbox/counts" },
  { name: "auto-hunt", url: "/api/auto-hunt" },
  { name: "downloads", url: "/api/downloads" },
  { name: "statistics", url: "/api/statistics" },
  { name: "releases:first-load", url: "/api/releases?limit=100&offset=0&sort=artist&shortCount=1" },
  { name: "releases:page-2", url: "/api/releases?limit=100&offset=100&sort=artist" },
  { name: "releases:filters", url: "/api/releases?limit=100&offset=0&sort=artist&facets=1" },
  { name: "releases:search", url: "/api/releases?limit=100&offset=0&sort=artist&q=Artist&facets=1" },
  { name: "releases:sort-added", url: "/api/releases?limit=100&offset=0&sort=added" },
  { name: "releases:sort-searched", url: "/api/releases?limit=100&offset=0&sort=searched" },
  { name: "releases:facet-summary", url: "/api/releases?facetSummary=1" },
  { name: "releases:short", url: "/api/releases?coverage=short&limit=100&shortCount=1" },
  { name: "releases:hunt-queue", url: "/api/releases?huntQueue=1&limit=500&offset=0&facets=0" },
  { name: "releases:one", url: `/api/releases/${sampleReleaseId}` },
  { name: "releases:resolution", url: `/api/releases/${sampleReleaseId}/resolution` },
  { name: "doctor", url: "/api/doctor" },
  { name: "monitor", url: "/api/monitor" },
];

const selected = only === null ? endpoints : endpoints.filter((entry) => entry.name.includes(only));

// Time the statements, not just the route: a route that spends 5s in one query and 10ms elsewhere must name the query.
const proto = Object.getPrototypeOf(db.prepare("SELECT 1"));
const original = { all: proto.all, get: proto.get, run: proto.run };
const statements = new Map<string, { calls: number; ms: number; maxMs: number }>();
const normalize = (sql: string): string => sql.replace(/\s+/g, " ").trim().slice(0, 170);

for (const method of ["all", "get", "run"] as const) {
  proto[method] = function (this: unknown, ...args: unknown[]) {
    const startedAt = performance.now();
    const result = original[method].apply(this, args);
    const ms = performance.now() - startedAt;
    const sql = normalize(String((this as { sourceSQL?: string }).sourceSQL ?? ""));
    const entry = statements.get(sql) ?? { calls: 0, ms: 0, maxMs: 0 };
    entry.calls += 1;
    entry.ms += ms;
    entry.maxMs = Math.max(entry.maxMs, ms);
    statements.set(sql, entry);
    return result;
  };
}

type RouteResult = { name: string; ms: number; status: number };
const results: RouteResult[] = [];

for (const endpoint of selected) {
  const before = new Map([...statements].map(([sql, entry]) => [sql, entry.ms]));
  const startedAt = performance.now();
  const response = await app.inject({ method: "GET", url: endpoint.url });
  const ms = performance.now() - startedAt;
  results.push({ name: endpoint.name, ms, status: response.statusCode });

  const flag = ms > budgetMs ? "  OVER BUDGET" : "";
  console.log(`${ms.toFixed(0).padStart(6)}ms  ${String(response.statusCode)}  ${endpoint.name}${flag}`);
  for (const [sql, entry] of [...statements]
    .map(([sql, entry]) => [sql, entry.ms - (before.get(sql) ?? 0)] as const)
    .filter(([, spent]) => spent > 20)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)) {
    console.log(`          ${entry.toFixed(0)}ms  ${sql}`);
  }
}

console.log("\nslowest statements:");
for (const [sql, entry] of [...statements].sort((a, b) => b[1].ms - a[1].ms).slice(0, 10)) {
  console.log(
    `${entry.ms.toFixed(0).padStart(7)}ms  x${String(entry.calls).padStart(3)}  max ${entry.maxMs.toFixed(0)}ms  ${sql}`,
  );
}

const slowest = results.reduce<RouteResult | null>((worst, entry) => (worst === null || entry.ms > worst.ms ? entry : worst), null);
console.log(`\nslowest route: ${slowest?.name ?? "none"} ${slowest?.ms.toFixed(0) ?? 0}ms (budget ${budgetMs}ms)`);

await app.close();
db.close();
rmSync(dir, { recursive: true, force: true });

const overBudget = results.filter((entry) => entry.ms > budgetMs);
if (overBudget.length > 0) {
  console.error(`\nbench: ${overBudget.length} route(s) over ${budgetMs}ms: ${overBudget.map((entry) => `${entry.name} ${entry.ms.toFixed(0)}ms`).join(", ")}`);
  process.exit(1);
}
