import { DatabaseSync } from "node:sqlite";
import { getResolution } from "../src/search/resolution.ts";
import { rankedCandidateRows } from "../src/search/ranked-candidates.ts";
import { expectedFileCount } from "../src/search/completeness.ts";

const db = new DatabaseSync("data/app.db");
const r = getResolution(db, 2904859);
console.log("tracklist", r?.tracklist, "expectedFiles", r?.expectedFiles, "contested", r?.isContested);
console.log(r?.candidates.map(c => ({ rank: c.rank, peer: c.username, files: c.fileCount, tier: c.tier, incomplete: c.isIncomplete, covered: c.coveredCount })));
const ranked = rankedCandidateRows(db, 2904859, 1378);
console.log("expected from peers", expectedFileCount(ranked.map(c => c.file_count), null));
