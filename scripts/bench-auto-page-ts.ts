import { performance } from "node:perf_hooks";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { createAutoHuntOrchestrator } from "../src/auto-hunt/orchestrator.ts";
import { loadAutoHuntSettings } from "../src/settings/auto-hunt-settings.ts";
import { autoHuntCounts } from "../src/auto-hunt/eligibility.ts";
import { listReleases, listFacetSummary, selectionWhere } from "../src/releases/list-releases.ts";
import { readDiskSpace, type DiskGuardDirs } from "../src/downloads/disk-guard.ts";
import { readVolumeReachability } from "../src/downloads/volume-reachability.ts";
import { loadConfig } from "../src/config.ts";

// Poll used to re-stat every completed download (including finished library rows) every 3s.
const countCoverCandidates = (database: DatabaseSync): number =>
  (
    database
      .prepare(
        `SELECT COUNT(DISTINCT d.release_id) AS n
         FROM downloads d
         JOIN releases r ON r.release_id = d.release_id
         WHERE d.state = 'completed' AND r.status != 'downloaded'`,
      )
      .get() as { n: number }
  ).n;

const defaultDb = join(homedir(), "Library", "Application Support", "darksoulseek", "app.db");

const ms = async (label: string, fn: () => void | Promise<void>): Promise<number> => {
  const t0 = performance.now();
  await fn();
  const t = performance.now() - t0;
  console.log(`${t.toFixed(2).padStart(8)} ms  ${label}`);
  return t;
};

const dbPath = process.argv[2] ?? defaultDb;
const db = new DatabaseSync(dbPath, { readOnly: true });
process.env["DARKSOULSEEK_DATA"] = join(homedir(), "Library", "Application Support", "darksoulseek");
const config = loadConfig(process.env);

const dirs: DiskGuardDirs = {
  downloadsDir: config.downloadsDir,
  libraryDir: config.libraryDir,
};

const filter = loadAutoHuntSettings(db).filter;
const orchestrator = createAutoHuntOrchestrator({
  db,
  getRunner: () => null,
  getDownloads: () => null,
  dirs,
  incompleteDir: config.incompleteDir,
});

console.log("DB:", dbPath);
console.log("Filter:", JSON.stringify(filter));

let total = 0;
total += await ms("orchestrator.snapshot() [GET /api/auto-hunt body]", () => {
  orchestrator.snapshot();
});
total += await ms("autoHuntCounts only", () => {
  autoHuntCounts(db, filter);
});
total += await ms("selectionWhere scope COUNT", () => {
  const { where, params } = selectionWhere(filter);
  db.prepare(`SELECT COUNT(*) AS n FROM releases ${where}`).get(...params);
});
total += await ms("readVolumeReachability", () => {
  readVolumeReachability({ downloadsDir: dirs.downloadsDir, libraryDir: dirs.libraryDir, incompleteDir: config.incompleteDir });
});
total += await ms("readDiskSpace", () => {
  readDiskSpace(db, dirs);
});

const listQuery = { ...filter, limit: 1, offset: 0, includeFacets: true };
total += await ms("listReleases limit=1 facets [old loadFacetCounts]", () => {
  listReleases(db, listQuery, new Map());
});
total += await ms("listFacetSummary [facetSummary=1]", () => {
  listFacetSummary(db, listQuery);
});
total += await ms("coverCompletedRows candidate COUNT (poll gate)", () => {
  countCoverCandidates(db);
});

console.log(`${"—".repeat(8)}`);
console.log(`${total.toFixed(2).padStart(8)} ms  total (sequential, idle server)`);
console.log(`coverCompletedRows unsettled releases: ${countCoverCandidates(db)}`);
