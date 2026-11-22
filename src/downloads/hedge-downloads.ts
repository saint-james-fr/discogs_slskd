import { readdir, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { emitChange } from "../live/events.ts";
import { removeIfEmpty } from "../library/finalize-release.ts";
import { logActivity } from "../monitor/activity-log.ts";
import { loadHedgeEnabled } from "../settings/hedge-settings.ts";
import { looseTrackKeyOf, trackKeyOf } from "../search/track-key.ts";
import { SlskdError } from "../slskd/client.ts";
import type { ClockStore } from "./clock-store.ts";
import type { DownloadDeps } from "./deps.ts";
import { defaultPathExists } from "./disk-guard.ts";
import { skippedPeersAmong } from "./offline-peers.ts";
import { movesOnOf, type QueuedMovesOn } from "./moves-on.ts";
import { startHedge } from "./queue-downloads.ts";
import { artistOf, untriedSources } from "./switch-candidate.ts";
import { telemetryFor, type Telemetry } from "./telemetry-store.ts";
import { QUEUE_WAIT_LIMIT_MS } from "./transfer-progress.ts";

// A queued file with no start after this long is also sent to a second source (R8).
// ponytail: first guess; check it against the activity log after a week.
export const HEDGE_AFTER_MS = 45_000;

const baseNameOf = (remoteFilename: string): string => remoteFilename.split(/[\\/]/).pop() ?? remoteFilename;

const markSuperseded = (deps: DownloadDeps, downloadId: number, releaseId: number): void => {
  deps.db
    .prepare("UPDATE downloads SET state = 'superseded', updated_at = ? WHERE id = ?")
    .run(new Date().toISOString(), downloadId);
  emitChange({ kind: "release", releaseId });
};

// slskd keeps a cancelled transfer's partial file under <incomplete>/<user>/, in the folders of the remote path.
// The file is found by name. A username that is not a plain folder name is never used as a path.
//
// The root check is cached: a supersede happens on a poll tick, and statting a wedged share per supersede is the
// same class of stall as the poll's own. The walk itself is unavoidable (the remote path's subfolders are only
// known to slskd), but it stops at the first match rather than visiting the whole tree. Asynchronous because a
// recursive walk of a network share is seconds of blocking when the share is slow, and the poll runs on the same
// thread as every HTTP request.
const removePartial = async (incompleteDir: string | undefined, username: string, fileName: string): Promise<void> => {
  if (incompleteDir === undefined || incompleteDir === "") return;
  if (username === "" || username === "." || username === ".." || /[\\/]/.test(username)) return;
  const root = join(incompleteDir, username);
  if (!defaultPathExists(root)) return;
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && entry.name === fileName) {
      await unlink(join(entry.parentPath, entry.name));
      return;
    }
  }
};

type PairRow = {
  hedge_id: number;
  primary_id: number;
  release_id: number;
  hedge_state: string;
  primary_state: string;
  hedge_transfer_id: string | null;
  primary_transfer_id: string | null;
  hedge_user: string;
  primary_user: string;
  hedge_name: string;
  primary_name: string;
};

// Hedge rows and their primaries while both are still live or finished.
const livePairsOf = (db: DatabaseSync): PairRow[] =>
  db
    .prepare(
      `SELECT h.id AS hedge_id, p.id AS primary_id, h.release_id,
              h.state AS hedge_state, p.state AS primary_state,
              h.transfer_id AS hedge_transfer_id, p.transfer_id AS primary_transfer_id,
              ch.peer_username AS hedge_user, cp.peer_username AS primary_user,
              cfh.remote_filename AS hedge_name, cfp.remote_filename AS primary_name
       FROM downloads h
       JOIN downloads p ON p.id = h.hedge_of
       JOIN candidate_files cfh ON cfh.id = h.candidate_file_id
       JOIN candidates ch ON ch.id = cfh.candidate_id
       JOIN candidate_files cfp ON cfp.id = p.candidate_file_id
       JOIN candidates cp ON cp.id = cfp.candidate_id
       WHERE h.state IN ('queued', 'downloading', 'completed') AND p.state IN ('queued', 'downloading', 'completed')
       ORDER BY h.id`,
    )
    .all() as PairRow[];

const isStarted = (state: string): boolean => state === "downloading" || state === "completed";

// Cancels the losing transfer in slskd, then supersedes its row. A cancel that fails leaves the row as it is,
// and the next poll tries again.
const cancelLoser = async (
  deps: DownloadDeps,
  loser: { id: number; releaseId: number; username: string; transferId: string | null; fileName: string },
  winnerUser: string,
): Promise<void> => {
  try {
    if (loser.transferId !== null) await deps.client.cancelTransfer(loser.username, loser.transferId);
  } catch (error) {
    // A transfer slskd no longer knows is already gone. Any other error leaves the row for the next poll.
    if (!(error instanceof SlskdError && error.status === 404)) return;
  }
  try {
    await removePartial(deps.incompleteDir, loser.username, loser.fileName);
  } catch {
    // The partial stays on disk. The row is still superseded: the file is not part of the library.
  }
  markSuperseded(deps, loser.id, loser.releaseId);
  logActivity(deps.db, {
    level: "info",
    scope: "download",
    releaseId: loser.releaseId,
    message: `${loser.fileName} from ${loser.username} replaced by ${winnerUser}`,
  });
};

// Resolves each hedge pair. The first copy observed as downloading or completed wins. When both are observed
// in the same poll, the primary wins. A pair whose copies both finished keeps the primary's copy (R11).
export const resolveHedgePairs = async (deps: DownloadDeps): Promise<void> => {
  for (const pair of livePairsOf(deps.db)) {
    if (pair.primary_state === "completed" && pair.hedge_state === "completed") {
      markSuperseded(deps, pair.hedge_id, pair.release_id);
      logActivity(deps.db, {
        level: "info",
        scope: "download",
        releaseId: pair.release_id,
        message: `Both sources of ${pair.primary_name} finished. Kept ${pair.primary_user}; removed the one from ${pair.hedge_user}.`,
      });
      continue;
    }

    const primaryWins = isStarted(pair.primary_state);
    if (!primaryWins && !isStarted(pair.hedge_state)) continue;

    if (primaryWins) {
      await cancelLoser(
        deps,
        {
          id: pair.hedge_id,
          releaseId: pair.release_id,
          username: pair.hedge_user,
          transferId: pair.hedge_transfer_id,
          fileName: baseNameOf(pair.hedge_name),
        },
        pair.primary_user,
      );
    } else {
      await cancelLoser(
        deps,
        {
          id: pair.primary_id,
          releaseId: pair.release_id,
          username: pair.primary_user,
          transferId: pair.primary_transfer_id,
          fileName: baseNameOf(pair.primary_name),
        },
        pair.hedge_user,
      );
    }
  }
};

type CoveredRow = { id: number; release_id: number; remote_filename: string };

// A failed file whose track has a live or finished sibling is covered: it is superseded, not failed (KTD4).
// Failover then only sees the failures no other copy covers.
export const coverFailedRows = (deps: DownloadDeps): void => {
  const failed = deps.db
    .prepare(
      `SELECT d.id, d.release_id, cf.remote_filename
       FROM downloads d JOIN candidate_files cf ON cf.id = d.candidate_file_id
       WHERE d.state = 'failed'`,
    )
    .all() as CoveredRow[];
  for (const row of failed) {
    const artist = artistOf(deps.db, row.release_id);
    const key = looseTrackKeyOf(row.remote_filename, artist);
    if (key === "") continue;
    const siblings = deps.db
      .prepare(
        `SELECT cf.remote_filename AS name FROM downloads d JOIN candidate_files cf ON cf.id = d.candidate_file_id
         WHERE d.release_id = ? AND d.id <> ? AND d.state IN ('queued', 'downloading', 'completed')`,
      )
      .all(row.release_id, row.id) as { name: string }[];
    if (siblings.some((sibling) => looseTrackKeyOf(sibling.name, artist) === key)) {
      markSuperseded(deps, row.id, row.release_id);
    }
  }
};

// Superseded copies that are still on disk are removed here, on every poll, until the removal succeeds.
export const removeSupersededFiles = async (deps: DownloadDeps): Promise<void> => {
  const rows = deps.db
    .prepare(
      `SELECT d.staging_dir, cf.remote_filename
       FROM downloads d JOIN candidate_files cf ON cf.id = d.candidate_file_id
       WHERE d.state = 'superseded' AND d.staging_dir IS NOT NULL`,
    )
    .all() as { staging_dir: string; remote_filename: string }[];
  for (const row of rows) {
    const staging = join(deps.downloadsDir, row.staging_dir);
    const file = join(staging, baseNameOf(row.remote_filename));
    if (!defaultPathExists(file)) continue;
    try {
      await unlink(file);
      await removeIfEmpty(staging);
      await removeIfEmpty(dirname(staging));
    } catch {
      // Retried on the next poll.
    }
  }
};

type PrimaryRow = {
  id: number;
  release_id: number;
  slskd_batch_id: string;
  peer_username: string;
  remote_filename: string;
};

// Whether a hedge already exists for this track, in any format and in any state. A track is hedged once (R9, R12).
const trackHedged = (db: DatabaseSync, releaseId: number, artist: string, key: string): boolean => {
  const hedges = db
    .prepare(
      `SELECT cf.remote_filename AS name FROM downloads d JOIN candidate_files cf ON cf.id = d.candidate_file_id
       WHERE d.release_id = ? AND d.hedge_of IS NOT NULL`,
    )
    .all(releaseId) as { name: string }[];
  return hedges.some((hedge) => trackKeyOf(hedge.name, artist) === key);
};

type HedgeSource = { peer: string; file: { id: number; remote_filename: string; size: number } };

// The second source a queued file would be hedged to, or null. Used both to send the hedge and to show the
// countdown, so the two always agree. A source needs a free upload slot at search time, a copy of the same track,
// and no offline skip. The primary's own peer and peers that already failed for this release are never used.
const findHedgeSource = async (
  db: DatabaseSync,
  clock: ClockStore | undefined,
  primary: PrimaryRow,
): Promise<HedgeSource | null> => {
  const artist = artistOf(db, primary.release_id);
  const key = trackKeyOf(primary.remote_filename, artist);
  if (key === "" || trackHedged(db, primary.release_id, artist, key)) return null;

  for (const source of untriedSources(db, primary.release_id, artist, new Set([primary.peer_username]))) {
    const file = source.byTrack.get(key);
    if (file === undefined || source.candidate.free_upload_slots !== 1) continue;
    const skipped = await skippedPeersAmong(clock, [source.candidate.peer_username]);
    if (skipped.has(source.candidate.peer_username)) continue;
    return { peer: source.candidate.peer_username, file };
  }
  return null;
};

const hedgeOne = async (deps: DownloadDeps, primary: PrimaryRow): Promise<void> => {
  const source = await findHedgeSource(deps.db, deps.clock, primary);
  if (source === null) return;

  await startHedge(deps, primary.release_id, primary.id, source.peer, source.file);
  logActivity(deps.db, {
    level: "info",
    scope: "download",
    releaseId: primary.release_id,
    message: `No start for ${baseNameOf(primary.remote_filename)} from ${primary.peer_username} after ${Math.round((deps.hedgeAfterMs ?? HEDGE_AFTER_MS) / 1000)} s. Also sending it to ${source.peer}.`,
  });
};

type MovesOnScope = { releaseId: number } | { releaseIds: readonly number[] };

const queuedPrimaries = (db: DatabaseSync, scope?: MovesOnScope): PrimaryRow[] => {
  const base = `SELECT d.id, d.release_id, d.slskd_batch_id, c.peer_username, cf.remote_filename
       FROM downloads d
       JOIN candidate_files cf ON cf.id = d.candidate_file_id
       JOIN candidates c ON c.id = cf.candidate_id
       WHERE d.state = 'queued' AND d.hedge_of IS NULL`;
  if (scope === undefined) {
    return db.prepare(base).all() as PrimaryRow[];
  }
  if ("releaseId" in scope) {
    return db.prepare(`${base} AND d.release_id = ?`).all(scope.releaseId) as PrimaryRow[];
  }
  if (scope.releaseIds.length === 0) return [];
  const marks = scope.releaseIds.map(() => "?").join(", ");
  return db.prepare(`${base} AND d.release_id IN (${marks})`).all(...scope.releaseIds) as PrimaryRow[];
};

// When each queued file moves on, for the countdown. Only queued files have one. A file whose clock has not
// started (Redis is down, or the first poll has not seen it) reads as paused.
export const movesOnByDownload = async (
  db: DatabaseSync,
  clock: ClockStore | undefined,
  telemetry: Map<number, Telemetry>,
  scope?: MovesOnScope,
): Promise<Map<number, QueuedMovesOn>> => {
  const queued = queuedPrimaries(db, scope);
  const hedgeOn = loadHedgeEnabled(db);
  const result = new Map<number, QueuedMovesOn>();
  for (const primary of queued) {
    const queuedSince = telemetryFor(telemetry, primary.id, primary.slskd_batch_id)?.progressChangedAt ?? null;
    const hedgePossible =
      hedgeOn && queuedSince !== null && (await findHedgeSource(db, clock, primary)) !== null;
    result.set(primary.id, {
      releaseId: primary.release_id,
      ...movesOnOf({
        queuedSince,
        hedgePossible,
        hedgeAfterMs: HEDGE_AFTER_MS,
        queueWaitLimitMs: QUEUE_WAIT_LIMIT_MS,
      }),
    });
  }
  return result;
};

// Starts a hedge for each queued file that has waited past the hedge time and has no hedge yet. Does nothing when
// hedging is off, or when Redis cannot say how long the file has waited (its clock is paused).
export const startHedges = async (deps: DownloadDeps): Promise<void> => {
  if (!loadHedgeEnabled(deps.db)) return;
  const primaries = deps.db
    .prepare(
      `SELECT d.id, d.release_id, d.slskd_batch_id, c.peer_username, cf.remote_filename
       FROM downloads d
       JOIN candidate_files cf ON cf.id = d.candidate_file_id
       JOIN candidates c ON c.id = cf.candidate_id
       WHERE d.state = 'queued' AND d.hedge_of IS NULL AND d.slskd_batch_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM downloads h WHERE h.hedge_of = d.id)
       ORDER BY d.id`,
    )
    .all() as PrimaryRow[];
  if (primaries.length === 0) return;

  const samples = await deps.telemetry.read(primaries.map((primary) => primary.id));
  if (samples === null) return;
  const now = Date.now();
  const hedgeAfterMs = deps.hedgeAfterMs ?? HEDGE_AFTER_MS;
  for (const primary of primaries) {
    const queuedSince = telemetryFor(samples, primary.id, primary.slskd_batch_id)?.progressChangedAt ?? null;
    if (queuedSince === null || now - Date.parse(queuedSince) < hedgeAfterMs) continue;
    await hedgeOne(deps, primary);
  }
};
