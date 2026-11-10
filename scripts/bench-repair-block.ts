import { performance } from "node:perf_hooks";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { checkCandidate } from "../src/search/transcode-check.ts";

const dbPath = join(homedir(), "Library/Application Support", "darksoulseek", "app.db");
const db = new DatabaseSync(dbPath, { readOnly: true });

const candidates = db.prepare("SELECT id FROM candidates LIMIT 400").all() as { id: number }[];
const filesOf = db.prepare(
  "SELECT extension, size, length, bit_rate, bit_depth, sample_rate FROM candidate_files WHERE candidate_id = ?",
);

const t0 = performance.now();
for (const { id } of candidates) {
  const rows = filesOf.all(id) as {
    extension: string;
    size: number;
    length: number | null;
    bit_rate: number | null;
    bit_depth: number | null;
    sample_rate: number | null;
  }[];
  checkCandidate(
    rows.map((r) => ({
      extension: r.extension,
      size: r.size,
      length: r.length,
      bitRate: r.bit_rate,
      bitDepth: r.bit_depth,
      sampleRate: r.sample_rate,
    })),
  );
}
const block400Ms = performance.now() - t0;
const total = (db.prepare("SELECT COUNT(*) AS n FROM candidates").get() as { n: number }).n;

console.log("DB candidates:", total, "candidate_files:", (db.prepare("SELECT COUNT(*) n FROM candidate_files").get() as { n: number }).n);
console.log("400-candidate CPU block:", (block400Ms / 1000).toFixed(2), "s");
console.log("Estimated full repair:", ((block400Ms / 400) * total / 1000).toFixed(1), "s");
console.log("API can freeze for", (block400Ms / 1000).toFixed(2), "s", "every 400 candidates until setImmediate yield");
