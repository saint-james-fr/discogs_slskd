import { existsSync, statfsSync } from "node:fs";
import { access } from "node:fs/promises";
import type { DatabaseSync } from "node:sqlite";

import { loadDiskSpaceSettings } from "../settings/disk-space-settings.ts";
import { DownloadError } from "./queue-downloads.ts";

export const GB_BYTES = 1024 ** 3;

// Free bytes on the volume holding `dir`, or null when it cannot be read.
// bavail is what an unprivileged writer actually gets, which is the honest number here:
// bfree counts blocks reserved for root, and on APFS snapshots it drifts far from what a download can use.
export type FreeSpaceReader = (dir: string) => { freeBytes: number; totalBytes: number } | null;

const spaceOf = (stats: { bavail: number; bsize: number; blocks: number }): { freeBytes: number; totalBytes: number } => ({
  freeBytes: stats.bavail * stats.bsize,
  totalBytes: stats.blocks * stats.bsize,
});

// Synchronous, and can block for a second or more on a network volume that has gone away. A process sample of
// this server once showed 2,600 of 2,627 main-thread samples parked in statfs while searches were in flight, and
// every page took seconds to answer. Use `defaultFreeSpace` (below) anywhere this runs more than once; reach for
// the raw call only in a one-shot check.
export const statfsFreeSpace: FreeSpaceReader = (dir) => {
  try {
    return spaceOf(statfsSync(dir));
  } catch {
    // A folder that does not exist yet, or one this user cannot stat. Unknown must never block a download:
    // the library folder is created by the first finished album, and setup can run before any download.
    return null;
  }
};

// The synchronous reader above is correct but expensive on a network volume: it can block for a second per call,
// and the poll loop, the queue guard and Auto Hunt's sweep all call it several times per tick. This wraps it in a
// short TTL so repeated questions in the same few seconds reuse one answer instead of re-statting a possibly dead
// share. The first call for a path still pays the cost once; every caller behind it is free.
export const createCachedFreeSpaceReader = (
  ttlMs = 5_000,
  inner: FreeSpaceReader = statfsFreeSpace,
): FreeSpaceReader => {
  const cache = new Map<string, { at: number; value: { freeBytes: number; totalBytes: number } | null }>();
  return (dir) => {
    const now = Date.now();
    const hit = cache.get(dir);
    if (hit !== undefined && now - hit.at < ttlMs) return hit.value;
    const value = inner(dir);
    cache.set(dir, { at: now, value });
    return value;
  };
};

// What the server uses by default. Tests inject a fixed reader through BuildAppOptions/DownloadDeps and never
// reach this, so their timings stay deterministic.
export const defaultFreeSpace: FreeSpaceReader = createCachedFreeSpaceReader();

// The same answer, read without blocking the event loop. `statfs` on a mounted-but-slow volume parks the whole
// server for ~100 ms per call (one sample had every main-thread tick inside statfs), and a page navigation asks for
// disk space, so the HTTP read must not wait on it synchronously.
export const statfsFreeSpaceAsync = async (
  dirs: readonly string[],
): Promise<Map<string, { freeBytes: number; totalBytes: number } | null>> => {
  const results = new Map<string, { freeBytes: number; totalBytes: number } | null>();
  const { statfs } = await import("node:fs/promises");
  await Promise.all(
    [...new Set(dirs.map((dir) => dir.trim()).filter((dir) => dir !== ""))].map(async (dir) => {
      try {
        results.set(dir, spaceOf(await statfs(dir)));
      } catch {
        results.set(dir, null);
      }
    }),
  );
  return results;
};

// A reader over answers already collected off-thread, so readDiskSpace (synchronous by design, it also runs inside
// download guards) can use them without statting anything itself.
export const readerFrom = (
  answers: ReadonlyMap<string, { freeBytes: number; totalBytes: number } | null>,
): FreeSpaceReader => (dir) => answers.get(dir.trim()) ?? null;

// How long a path-existence answer is reused. These questions are asked per file, on the poll tick and on the
// release panel, against a volume that may be a network share: un-cached, one dropped SMB session turns a page
// open into a multi-second stall. A file moving in or out within a few seconds is not something these callers
// act on differently, so a short TTL is the right trade.
const EXISTS_TTL_MS = 5_000;
// Bound on how many paths are remembered, so a large library cannot grow this without limit. Oldest go first.
const EXISTS_CACHE_LIMIT = 5_000;

export type PathExists = ((path: string) => boolean) & {
  // Told by the poll when the volume has proved unreadable, so cold reads stop statting a dead share.
  markWedged?: (value: boolean) => void;
};

// Cached existence check, for the hot paths: settlement, the release panel's spine, hedge cleanup. It answers the
// same question `existsSync` does, but repeats in the same few seconds reuse the first answer instead of paying
// another stat on a possibly dead share. A miss is cached too: a wedged volume must not be re-probed per file.
//
// Two rules keep this off the event loop's critical path on a network volume:
//  - A known path is answered from the cache until its TTL, and the re-check happens off-thread (refresh below), so
//    the steady state never stats inline.
//  - A path never seen before is read inline once, because answering "missing" for a file that is there is worse
//    than one bounded stat. After a share has proved unreadable, `markVolumeWedged` stops even that: further cold
//    reads answer from the last known value instead of parking the loop again (see volume-reachability.ts).
// How many existence probes may be in flight at once. The sync version was serial by construction; an unbounded
// async version queued hundreds of stats on one page load and made a slow share slower than before (measured: 4 of
// 120 health probes blocked, against 0 of 120 for the serial original). Four keeps the share as busy as one request
// would, without stalling the thread. Anything that fans out over a network volume needs a bound like this one.
const EXISTS_CONCURRENCY = 4;

const createCachedExists = (ttlMs = EXISTS_TTL_MS, limit = EXISTS_CACHE_LIMIT): PathExists => {
  const cache = new Map<string, { at: number; exists: boolean }>();
  const queued = new Map<string, () => void>();
  let active = 0;
  let wedged = false;
  const remember = (path: string, exists: boolean): void => {
    cache.delete(path);
    cache.set(path, { at: Date.now(), exists });
    if (cache.size > limit) {
      for (const oldest of cache.keys()) {
        if (cache.size <= limit) break;
        cache.delete(oldest);
      }
    }
  };
  // Runs at most EXISTS_CONCURRENCY probes at a time, in the order they were asked. A probe that fails leaves the
  // old answer in place rather than declaring a wedged share's files gone.
  const pump = (): void => {
    while (active < EXISTS_CONCURRENCY) {
      const next = queued.entries().next();
      if (next.done === true) return;
      const [path, done] = next.value;
      queued.delete(path);
      active += 1;
      void statAsync(path)
        .then((exists) => {
          if (exists !== null) remember(path, exists);
        })
        .finally(() => {
          active -= 1;
          done();
          pump();
        });
    }
  };
  const refresh = (path: string): void => {
    if (queued.has(path)) return;
    queued.set(path, () => undefined);
    pump();
  };
  const reader = (path: string): boolean => {
    const hit = cache.get(path);
    if (hit !== undefined && Date.now() - hit.at < ttlMs) return hit.exists;
    if (hit !== undefined || wedged) {
      refresh(path);
      return hit?.exists ?? false;
    }
    // First sight of this path on a volume we have not declared dead: one inline answer, so a freshly filed
    // release does not flash as missing. This is the only synchronous stat left.
    const exists = existsSync(path);
    remember(path, exists);
    return exists;
  };
  reader.markWedged = (value: boolean): void => {
    wedged = value;
  };
  return reader;
};

// Non-blocking existence probe. Null is "could not tell" (permissions, a vanished share, any fs error), which must
// not be recorded as a missing file.
const statAsync = async (path: string): Promise<boolean | null> => {
  try {
    await access(path);
    return true;
  } catch (error) {
    return (error as { code?: string }).code === "ENOENT" ? false : null;
  }
};

// The process-wide cached check. A test that needs a deterministic answer passes its own function to the few
// call sites that accept one; everything else uses this, and a wrong answer inside 5 s is harmless.
export const defaultPathExists: PathExists = createCachedExists();

export type DiskGuardDirs = {
  downloadsDir: string;
  libraryDir: string;
};

export type VolumeSpace = {
  id: "downloads" | "library";
  label: string;
  path: string;
  // Null when the folder could not be read.
  freeBytes: number | null;
  totalBytes: number | null;
};

export type DiskSpaceReport = {
  enabled: boolean;
  minFreeGb: number;
  requiredBytes: number;
  volumes: VolumeSpace[];
  // A volume that cannot be read is unknown, not empty, so it never makes this false.
  ok: boolean;
  // The readable volume with the least space left. What the warning names.
  tightest: VolumeSpace | null;
  // Filled when the client asks for folder reachability (GET /api/disk-space).
  pathsReachable?: boolean;
  pathOutageMessage?: string | null;
  // Folders this process may not list. Diagnostic only: never an outage, never a reason to pause or remount.
  pathDenials?: { id: string; path: string; failure: "denied" }[];
};

const VOLUMES: readonly { id: VolumeSpace["id"]; label: string; key: keyof DiskGuardDirs }[] = [
  { id: "downloads", label: "Downloads", key: "downloadsDir" },
  { id: "library", label: "Library", key: "libraryDir" },
];

export const formatGb = (bytes: number): string =>
  bytes >= GB_BYTES ? `${Math.round(bytes / GB_BYTES)} GB` : `${(bytes / GB_BYTES).toFixed(1)} GB`;

// Both folders are checked: slskd stages the files in the downloads folder, then the app moves them into the
// library, which can be a different disk. A passing check on one volume says nothing about the other.
export const readDiskSpace = (
  db: DatabaseSync,
  dirs: DiskGuardDirs,
  read: FreeSpaceReader = defaultFreeSpace,
): DiskSpaceReport => {
  const settings = loadDiskSpaceSettings(db);
  const requiredBytes = settings.minFreeGb * GB_BYTES;
  const volumes: VolumeSpace[] = [];
  for (const volume of VOLUMES) {
    const path = dirs[volume.key].trim();
    if (path === "") continue;
    const space = read(path);
    volumes.push({
      id: volume.id,
      label: volume.label,
      path,
      freeBytes: space?.freeBytes ?? null,
      totalBytes: space?.totalBytes ?? null,
    });
  }
  const readable = volumes.filter(
    (volume): volume is VolumeSpace & { freeBytes: number } => volume.freeBytes !== null,
  );
  const tightest = readable.reduce<(VolumeSpace & { freeBytes: number }) | null>(
    (least, volume) => (least === null || volume.freeBytes < least.freeBytes ? volume : least),
    null,
  );
  const short = readable.some((volume) => volume.freeBytes < requiredBytes);
  return {
    enabled: settings.enabled,
    minFreeGb: settings.minFreeGb,
    requiredBytes,
    volumes,
    ok: !settings.enabled || !short,
    tightest,
  };
};

// The one sentence shown to the user, in the tray, in the API error and in the activity log.
export const diskSpaceMessage = (report: DiskSpaceReport): string => {
  const volume = report.tightest;
  const free = volume?.freeBytes === null || volume === null ? "no readable volume" : `${formatGb(volume.freeBytes)} free`;
  const where = volume === null ? "disk" : `${volume.label.toLowerCase()} disk`;
  return (
    `Not started: ${where} has ${free}, and ${report.minFreeGb} GB is kept free. ` +
    "Free some space or lower the limit in Settings → Library files."
  );
};

// Thrown before a release is dismantled, so a full disk leaves it exactly as it was: no rows cleared,
// nothing sent to slskd, nothing for a later retry to pick up the pieces of.
export const requireFreeSpace = (db: DatabaseSync, dirs: DiskGuardDirs, read?: FreeSpaceReader): void => {
  const report = readDiskSpace(db, dirs, read);
  if (report.ok) return;
  throw new DownloadError(diskSpaceMessage(report), 507);
};
