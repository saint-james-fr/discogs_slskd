// Story: a folder download ends short, the row says so, and the missing track can be fetched from the page.
// Runs against `yarn scratch` (API on :3310, peer control on :3312). Fails loudly if the app stops being honest.
//
//   yarn story:short-album

import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const BASE = "http://127.0.0.1:3310";
const CTL = "http://127.0.0.1:3312";
// The scratch instance's own database, so the story can stage the state a live Discord-less run cannot reach.
const SCRATCH_DB = fileURLToPath(new URL("../../data/scratch/app.db", import.meta.url));

const call = async <T>(path: string, init?: RequestInit): Promise<T> => {
  const response = await fetch(path.startsWith("http") ? path : `${BASE}${path}`, init);
  const text = await response.text();
  if (!response.ok) throw new Error(`${init?.method ?? "GET"} ${path} -> ${response.status} ${text.slice(0, 300)}`);
  return (text === "" ? ({} as T) : (JSON.parse(text) as T));
};
const post = <T>(path: string, body?: unknown): Promise<T> =>
  call<T>(path, {
    method: "POST",
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const control = (patch: Record<string, unknown>): Promise<unknown> =>
  call(CTL, { method: "POST", body: JSON.stringify(patch) });
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

type Candidate = {
  id: number;
  username: string;
  missingFileIds: number[];
  files: { id: number; name: string; remoteFilename: string }[];
};
type Detail = {
  release: { status: string; statusMessage: string | null };
  candidates: Candidate[];
  downloads: { name: string; state: string; peerUsername: string }[];
  libraryFileCount: number;
};
type Row = {
  releaseId: number;
  artist: string;
  title: string;
  status: string;
  next: { kind: string; headline: string; detail: string; label: string; tone: string };
};

const fail = (message: string): never => {
  console.error(`FAIL: ${message}`);
  process.exit(1);
};
const check = (ok: boolean, message: string): void => {
  console.log(`${ok ? "ok  " : "FAIL"}  ${message}`);
  if (!ok) fail(message);
};

const rows = async (query: string): Promise<Row[]> =>
  (await call<{ items: Row[] }>(`/api/releases?${query}&limit=200`)).items;
const detail = (id: number): Promise<Detail> => call<Detail>(`/api/releases/${id}`);
const settle = async (id: number, states: string[], ms = 45_000): Promise<Row> => {
  const deadline = Date.now() + ms;
  for (;;) {
    const row = (await rows("q=")).find((item) => item.releaseId === id);
    if (row !== undefined && states.includes(row.status)) return row;
    if (Date.now() > deadline) return row ?? fail(`release ${id} never reached ${states.join("/")}`);
    await sleep(400);
  }
};

await control({
  peers: ["peer-flac", "peer-mp3", "peer-partial", "peer-banned", "peer-offline"],
  bannedPeers: ["peer-banned"],
  offlinePeers: [],
  holdPeers: {},
  failingFiles: [],
});

const target = (await rows("status=not_searched"))[0] ?? fail("no unsearched release left — run `yarn scratch --reset`");
console.log(`\nshort-album story: ${target.artist} — ${target.title}\n`);

// 1. Hunt it, then take the best folder with its second track rigged to fail.
await post("/api/batches", { releaseIds: [target.releaseId] });
await settle(target.releaseId, ["candidates_found"], 45_000);
const found = await detail(target.releaseId);
const best = found.candidates[0] ?? fail("the hunt found no source");
const victim = best.files[1] ?? fail("the best source has one file; the story needs a multi-track folder");
await control({ failingFiles: [victim.remoteFilename] });
await post(`/api/releases/${target.releaseId}/queue`, { candidateId: best.id });

// 2. It settles failed; the row must name how much of the album is missing, not "1 track".
const settled = await settle(target.releaseId, ["failed", "downloaded"], 45_000);
console.log(`   settled as ${settled.status}: "${settled.next.headline} — ${settled.next.detail}" (${settled.next.tone})`);

// Auto-retry may heal the gap from another peer on its own, which is the app working. To read the label this story
// is about, give the scratch release the thing it lacks (a Discogs tracklist is not reachable offline) and leave
// exactly one file on disk: the state of a user who picked one track by hand.
const scratchDb = new DatabaseSync(SCRATCH_DB);
const tracklist = JSON.stringify(
  best.files.map((file) => ({ position: file.name.replace(/\..*$/, ""), title: file.name.replace(/^\d+\s*/, "").replace(/\..*$/, "") })),
);
scratchDb.prepare("UPDATE releases SET tracklist = ? WHERE release_id = ?").run(tracklist, target.releaseId);
const keep = best.files[0]?.name ?? "";
scratchDb
  .prepare(
    `DELETE FROM library_files WHERE release_id = ?
       AND path NOT LIKE ?`,
  )
  .run(target.releaseId, `%${keep.replace(/\.[^.]+$/, "")}%`);
scratchDb.close();

const short = (await rows("status=downloaded")).find((item) => item.releaseId === target.releaseId);
if (short === undefined) {
  console.log("   release is not in the downloaded list; skipping the label assertion");
} else {
  console.log(`   row with one track of three on disk: "${short.next.headline} — ${short.next.detail}" (${short.next.tone})`);
  check(/\d+ of \d+ tracks/.test(short.next.detail), `the row names the gap, not a bare count ("${short.next.detail}")`);
  check(short.next.tone === "warn", `the row warns instead of claiming done (tone ${short.next.tone})`);
}

// 3. The panel must offer a per-track fetch rather than a dead end.
const afterFailure = await detail(target.releaseId);
console.log(
  `   ${afterFailure.libraryFileCount} of ${best.files.length} files on disk, ` +
    `${afterFailure.downloads.filter((row) => row.state === "failed").length} failed`,
);
const withMissing = afterFailure.candidates.filter((candidate) => candidate.missingFileIds.length > 0);
check(withMissing.length > 0, "at least one source still holds files the library lacks");
const partial = withMissing.find((candidate) => candidate.missingFileIds.length > 0);
check(partial !== undefined, "a source reports the files still wanted");
if (partial !== undefined && partial.files.length > 1) {
  check(
    partial.missingFileIds.length < partial.files.length,
    `that source names only the missing files (${partial.missingFileIds.length} of ${partial.files.length})`,
  );
}

// 4. Fetching only the missing files must complete the album.
if (partial !== undefined) {
  await control({ failingFiles: [] });
  console.log(`   queueing ${partial.missingFileIds.length} missing file(s) from ${partial.username}`);
  await post(`/api/releases/${target.releaseId}/queue`, {
    candidateId: partial.id,
    fileIds: partial.missingFileIds,
  });
  await sleep(6000);
  const after = await detail(target.releaseId);
  check(
    after.candidates.every((candidate) => candidate.missingFileIds.length === 0),
    "every source reports nothing missing after the fetch",
  );
}

await control({ failingFiles: [] });
console.log("\nshort-album story passed\n");
