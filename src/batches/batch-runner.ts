import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { RELEASE_STATUS, type ReleaseStatus } from "../db/schema.ts";
import { RELEASE_BUSY_STATUSES, SEARCHABLE_STATUSES } from "../releases/action-eligibility.ts";
import { withTransaction } from "../db/transaction.ts";
import { emitChange } from "../live/events.ts";
import { logActivity } from "../monitor/activity-log.ts";
import { FAILURE_REASON } from "../releases/failure-reason.ts";
import { recoverStuckSearches } from "./recover-stuck-searches.ts";
import { removeFromSearch } from "../search/remove-from-search.ts";
import { isSearchMode, SEARCH_MODE, type SearchMode } from "../search/search-mode.ts";
import { loadMatchSettings, type MatchSettings } from "../settings/match-settings.ts";
import { loadSearchTuningSettings } from "../settings/search-tuning-settings.ts";
import { loadSearchTimeoutMs } from "../settings/runtime-settings.ts";
import {
  searchRelease,
  type SearchDeps,
  type SearchableRelease,
} from "../search/run-release-search.ts";

// Re-exported for callers that imported from batch-runner before action-eligibility existed.
export { SEARCHABLE_STATUSES };

const BUSY_STATUSES = RELEASE_BUSY_STATUSES;

export type BatchState = "queued" | "running" | "completed" | "failed" | "interrupted" | "cancelled";

export type BatchRecord = {
  id: string;
  state: BatchState;
  total: number;
  completed: number;
  failed: number;
  createdAt: string;
  finishedAt: string | null;
};

// Batches being searched, and batches still waiting for their first search slot. Both oldest first.
export type QueueDescription = {
  running: BatchRecord[];
  queued: BatchRecord[];
};

export type SearchQueueSummary = {
  // The oldest batch being searched now, or null when nothing runs.
  running: BatchRecord | null;
  // Batches waiting for their first search slot.
  queued: number;
  // Releases waiting for their search to start.
  waitingReleases: number;
};

export type SkippedRelease = {
  releaseId: number;
  reason: string;
};

export type StartBatchResult =
  | { kind: "started"; batchId: string; accepted: number[]; skipped: SkippedRelease[]; batchesAhead: number }
  | { kind: "nothing_eligible"; skipped: SkippedRelease[] };

export type CancelBatchResult =
  | { kind: "cancelled"; removed: number }
  | { kind: "not_queued"; state: BatchState }
  | { kind: "not_found" };

export type CancelAllQueuedBatchesResult = {
  cancelledBatches: number;
  removedReleases: number;
};

export type FlushSearchQueueResult = CancelAllQueuedBatchesResult & {
  flushedReleases: number;
};

const FLUSH_CHUNK = 2000;

export type BatchRunnerDeps = {
  db: DatabaseSync;
  search: Omit<SearchDeps, "db">;
  batchSize: number;
  concurrency: number;
  onBatchCompleted?: (batchId: string) => void;
};

type ReleaseRow = {
  release_id: number;
  artist_normalized: string;
  title: string;
  catalog_number: string;
  status: ReleaseStatus;
};

type Job = {
  batchId: string;
  releaseIds: number[];
  overrides: ReadonlyMap<number, string>;
  // Manual searches can aim at a whole release or at one track. Every other batch searches releases.
  modes: ReadonlyMap<number, SearchMode>;
};

const nowIso = (): string => new Date().toISOString();

// Batch ids are UUIDs. The first 8 characters are enough to tell them apart in the log.
const shortBatch = (batchId: string): string => batchId.slice(0, 8);

const errorMessageOf = (error: unknown): string => (error instanceof Error ? error.message : "Unknown error");

const chunk = <T>(items: T[], size: number): T[][] => {
  const waves: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    waves.push(items.slice(index, index + size));
  }
  return waves;
};

// Runs worker over items with at most `concurrency` in flight at once. Exported for any pass that is I/O-bound on a
// network volume: the per-item cost is mostly waiting, so a handful of lanes at once turns a serial walk into a short
// one without flooding the host.
export const runPool = async <T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> => {
  let next = 0;
  const lanes = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    for (;;) {
      const item = items[next];
      if (item === undefined) return;
      next += 1;
      await worker(item);
    }
  });
  await Promise.all(lanes);
};

// Caps the searches in flight across every batch. Waiting searches get a slot in arrival order.
const createSearchSlots = (size: number) => {
  let free = size;
  const waiting: (() => void)[] = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (free > 0) {
      free -= 1;
    } else {
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else free += 1;
    }
  };
};

// Batches run at once. Their searches share SEARCH_CONCURRENCY slots, and the releases that wait for one stay search_queued.
export const createBatchRunner = (deps: BatchRunnerDeps) => {
  const { db } = deps;
  const runInSlot = createSearchSlots(deps.concurrency);
  // Batches that have not finished yet, oldest first.
  const jobs = new Map<string, Job>();
  // Batches cancelled while queued. Their waiting releases must not start a search.
  const cancelled = new Set<string>();
  // The in-flight run() of every started batch. Work is fire-and-forget from the caller's point of view, so this is
  // the only handle on it: without it a test that closes the database once the API call returns races the search
  // that is still writing, and fails with "database is not open".
  const running = new Set<Promise<void>>();

  const track = (work: Promise<void>): void => {
    const tracked = work.finally(() => running.delete(tracked));
    running.add(tracked);
  };

  const findRelease = (releaseId: number): ReleaseRow | undefined =>
    db
      .prepare("SELECT release_id, artist_normalized, title, catalog_number, status FROM releases WHERE release_id = ?")
      .get(releaseId) as ReleaseRow | undefined;

  const getBatch = (batchId: string): BatchRecord | undefined => {
    const row = db
      .prepare("SELECT id, state, total, completed, failed, created_at, finished_at FROM batches WHERE id = ?")
      .get(batchId) as
      | {
          id: string;
          state: BatchState;
          total: number;
          completed: number;
          failed: number;
          created_at: string;
          finished_at: string | null;
        }
      | undefined;
    if (row === undefined) return undefined;
    return {
      id: row.id,
      state: row.state,
      total: row.total,
      completed: row.completed,
      failed: row.failed,
      createdAt: row.created_at,
      finishedAt: row.finished_at,
    };
  };

  const partition = (releaseIds: number[]) => {
    const accepted: number[] = [];
    const skipped: SkippedRelease[] = [];
    const seen = new Set<number>();
    for (const releaseId of releaseIds) {
      if (seen.has(releaseId)) continue;
      seen.add(releaseId);
      const release = findRelease(releaseId);
      if (release === undefined) {
        skipped.push({ releaseId, reason: "not in the collection" });
      } else if (!SEARCHABLE_STATUSES.includes(release.status)) {
        skipped.push({ releaseId, reason: `status is ${release.status}` });
      } else {
        accepted.push(releaseId);
      }
    }
    return { accepted, skipped };
  };

  // A manual search names one release on purpose, so it does not need an unsearched status. It is refused only
  // while that release is already moving: a search of its own, or a transfer.
  const partitionManual = (releaseId: number) => {
    const release = findRelease(releaseId);
    if (release === undefined) {
      return { accepted: [] as number[], skipped: [{ releaseId, reason: "not in the collection" }] };
    }
    if (BUSY_STATUSES.includes(release.status)) {
      return { accepted: [] as number[], skipped: [{ releaseId, reason: `status is ${release.status}` }] };
    }
    return { accepted: [releaseId], skipped: [] as SkippedRelease[] };
  };

  const processRelease = async (
    batchId: string,
    releaseId: number,
    settings: MatchSettings,
    overrideText: string | undefined,
    mode: SearchMode,
  ): Promise<{ linkDown: boolean }> => {
    const row = findRelease(releaseId);
    if (row === undefined) {
      db.prepare("UPDATE batches SET completed = completed + 1, failed = failed + 1 WHERE id = ?").run(batchId);
      emitChange({ kind: "batch", batchId });
      return { linkDown: false };
    }
    // Removed from the search while it waited in the queue. It is back in the collection, so skip it.
    if (row.status !== RELEASE_STATUS.search_queued) {
      db.prepare("UPDATE batches SET completed = completed + 1 WHERE id = ?").run(batchId);
      emitChange({ kind: "batch", batchId });
      return { linkDown: false };
    }
    const release: SearchableRelease = {
      releaseId: row.release_id,
      artistNormalized: row.artist_normalized,
      title: row.title,
      catalogNumber: row.catalog_number,
    };
    const tuning = loadSearchTuningSettings(db);
    const searchDeps = {
      db,
      ...deps.search,
      searchTimeoutMs: loadSearchTimeoutMs(db, deps.search.searchTimeoutMs),
      responseLimit: tuning.responseLimit,
      fileLimit: tuning.fileLimit,
    };
    const outcome = await searchRelease(searchDeps, release, batchId, settings, overrideText, mode);
    if (outcome.linkDown === true) return { linkDown: true };
    const failedDelta = outcome.status === RELEASE_STATUS.failed ? 1 : 0;
    db.prepare("UPDATE batches SET completed = completed + 1, failed = failed + ? WHERE id = ?").run(
      failedDelta,
      batchId,
    );
    emitChange({ kind: "batch", batchId });
    return { linkDown: false };
  };

  const run = async (job: Job): Promise<void> => {
    const label = `Batch ${shortBatch(job.batchId)}`;
    // The first search that gets a slot marks the batch running. Until then it is queued.
    let started = false;
    const markRunning = (): void => {
      if (started) return;
      started = true;
      db.prepare("UPDATE batches SET state = 'running' WHERE id = ?").run(job.batchId);
      emitChange({ kind: "batch", batchId: job.batchId });
      logActivity(db, {
        level: "info",
        scope: "search",
        releaseId: null,
        message: `${label} started: ${job.releaseIds.length} releases in waves of ${deps.batchSize}`,
      });
    };
    try {
      const settings = loadMatchSettings(db);
      let linkDown = false;
      for (const wave of chunk(job.releaseIds, deps.batchSize)) {
        if (linkDown) break;
        await runPool(wave, deps.concurrency, (releaseId) =>
          runInSlot(async () => {
            if (cancelled.has(job.batchId)) return;
            if (linkDown) return;
            markRunning();
            const result = await processRelease(
              job.batchId,
              releaseId,
              settings,
              job.overrides.get(releaseId),
              job.modes.get(releaseId) ?? SEARCH_MODE.release,
            );
            if (result.linkDown) linkDown = true;
          }),
        );
      }
      if (cancelled.has(job.batchId)) return;
      // Soulseek went away mid-batch. Everything this batch has not searched goes back to where it was: marking it
      // failed would claim a verdict the engine never reached.
      if (linkDown) {
        const restored = restoreUnsearched(job.batchId);
        db.prepare("UPDATE batches SET state = 'interrupted', finished_at = ? WHERE id = ?").run(nowIso(), job.batchId);
        emitChange({ kind: "batch", batchId: job.batchId });
        logActivity(db, {
          level: "warn",
          scope: "search",
          releaseId: null,
          message: `${label} stopped: Soulseek is not reachable. ${restored} ${restored === 1 ? "release" : "releases"} put back to search again later.`,
        });
        return;
      }
      db.prepare("UPDATE batches SET state = 'completed', finished_at = ? WHERE id = ?").run(nowIso(), job.batchId);
      emitChange({ kind: "batch", batchId: job.batchId });
      deps.onBatchCompleted?.(job.batchId);
      const finished = getBatch(job.batchId);
      logActivity(db, {
        level: finished !== undefined && finished.failed > 0 ? "warn" : "info",
        scope: "search",
        releaseId: null,
        message: `${label} finished: ${finished?.completed ?? 0} searched, ${finished?.failed ?? 0} failed`,
      });
    } catch (error) {
      logActivity(db, {
        level: "error",
        scope: "search",
        releaseId: null,
        message: `${label} stopped unexpectedly: ${errorMessageOf(error)}`,
        detail: error instanceof Error ? (error.stack ?? null) : null,
      });
      // Releases this batch never reached must not stay queued forever.
      const stop = db.prepare(
        "UPDATE releases SET status = ?, status_message = ?, failure_reason = ?, updated_at = ? WHERE release_id = ? AND status = ?",
      );
      for (const releaseId of job.releaseIds) {
        stop.run(
          RELEASE_STATUS.failed,
          "The search stopped unexpectedly. Search again.",
          FAILURE_REASON.search_stopped,
          nowIso(),
          releaseId,
          RELEASE_STATUS.search_queued,
        );
        emitChange({ kind: "release", releaseId });
      }
      db.prepare("UPDATE batches SET state = 'failed', finished_at = ? WHERE id = ?").run(nowIso(), job.batchId);
      emitChange({ kind: "batch", batchId: job.batchId });
    } finally {
      jobs.delete(job.batchId);
      cancelled.delete(job.batchId);
    }
  };

  const enqueue = (
    accepted: number[],
    skipped: SkippedRelease[],
    overrides: ReadonlyMap<number, string>,
    modes: ReadonlyMap<number, SearchMode> = new Map(),
  ): StartBatchResult => {
    const batchId = randomUUID();
    const batchesAhead = jobs.size;
    const now = nowIso();
    withTransaction(db, () => {
      db.prepare(
        "INSERT INTO batches (id, state, total, completed, failed, created_at) VALUES (?, 'queued', ?, 0, 0, ?)",
      ).run(batchId, accepted.length, now);
      const mark = db.prepare("UPDATE releases SET status = ?, status_message = NULL, updated_at = ? WHERE release_id = ?");
      const statusOf = db.prepare("SELECT status FROM releases WHERE release_id = ?");
      const addRelease = db.prepare(
        "INSERT INTO batch_releases (batch_id, release_id, query, mode, prior_status) VALUES (?, ?, ?, ?, ?)",
      );
      for (const releaseId of accepted) {
        // Read before the write: a cancel puts the release back where the batch found it.
        const prior = (statusOf.get(releaseId) as { status: ReleaseStatus } | undefined)?.status ?? null;
        mark.run(RELEASE_STATUS.search_queued, now, releaseId);
        addRelease.run(batchId, releaseId, overrides.get(releaseId) ?? null, modes.get(releaseId) ?? SEARCH_MODE.release, prior);
      }
    });
    emitChange({ kind: "batch", batchId });
    for (const releaseId of accepted) emitChange({ kind: "release", releaseId });
    const sharing =
      batchesAhead === 0 ? "" : `, sharing search slots with ${batchesAhead} unfinished ${batchesAhead === 1 ? "batch" : "batches"}`;
    const skippedNote = skipped.length > 0 ? `, ${skipped.length} skipped` : "";
    logActivity(db, {
      level: "info",
      scope: "search",
      releaseId: null,
      message: `Batch ${shortBatch(batchId)} queued: ${accepted.length} releases${sharing}${skippedNote}`,
    });
    const job: Job = { batchId, releaseIds: accepted, overrides, modes };
    jobs.set(batchId, job);
    track(run(job));
    return { kind: "started", batchId, accepted, skipped, batchesAhead };
  };

  // Puts back every release of `batchId` that is still waiting for its search, at the status the batch found it in.
  // Used when Soulseek goes away mid-batch: the releases were never searched, so they must not stay `search_queued`
  // (nothing will pick them up) and must not be marked failed (nothing about them failed).
  const restoreUnsearched = (batchId: string): number => {
    const rows = db
      .prepare(
        `SELECT b.release_id, b.prior_status FROM batch_releases b
           JOIN releases r ON r.release_id = b.release_id
          WHERE b.batch_id = ? AND r.status = ?`,
      )
      .all(batchId, RELEASE_STATUS.search_queued) as { release_id: number; prior_status: ReleaseStatus | null }[];
    if (rows.length === 0) return 0;
    const restore = db.prepare(
      "UPDATE releases SET status = ?, updated_at = ? WHERE release_id = ? AND status = ?",
    );
    const now = nowIso();
    withTransaction(db, () => {
      for (const row of rows) {
        restore.run(row.prior_status ?? RELEASE_STATUS.not_searched, now, row.release_id, RELEASE_STATUS.search_queued);
      }
    });
    for (const row of rows) emitChange({ kind: "release", releaseId: row.release_id });
    return rows.length;
  };

  // Takes a queued batch out of the search queue. Its releases go back to the collection. A batch that has
  // started searching is not cancelled here, because some of its searches are already running.
  const cancelBatch = (batchId: string): CancelBatchResult => {
    const batch = getBatch(batchId);
    const job = jobs.get(batchId);
    if (batch === undefined) return { kind: "not_found" };
    if (job === undefined || batch.state !== "queued") return { kind: "not_queued", state: batch.state };

    cancelled.add(batchId);
    // A release that another open batch also lists was queued again after this one. It belongs to that batch.
    const claimedElsewhere = new Set(
      [...jobs.values()].filter((other) => other.batchId !== batchId).flatMap((other) => other.releaseIds),
    );
    const own = job.releaseIds.filter((releaseId) => !claimedElsewhere.has(releaseId));
    // A queued batch has not searched anything yet, so nothing of its own is in `searches`. Put each release back
    // where the batch found it: a re-hunt of no_good_match rows returns to no_good_match, not to not_searched.
    // Only a release still waiting for its search is touched; one that moved on is left alone.
    const priorOf = db.prepare("SELECT prior_status FROM batch_releases WHERE batch_id = ? AND release_id = ?");
    const restore = db.prepare(
      "UPDATE releases SET status = ?, updated_at = ? WHERE release_id = ? AND status = ?",
    );
    let removed = 0;
    withTransaction(db, () => {
      for (const releaseId of own) {
        const prior = (priorOf.get(batchId, releaseId) as { prior_status: ReleaseStatus | null } | undefined)
          ?.prior_status;
        // Only a release still waiting for its search is put back; one that moved on belongs to that state now.
        const restored = restore.run(prior ?? RELEASE_STATUS.not_searched, nowIso(), releaseId, RELEASE_STATUS.search_queued);
        if (restored.changes > 0) removed += 1;
      }
    });
    for (const releaseId of own) emitChange({ kind: "release", releaseId });
    db.prepare("UPDATE batches SET state = 'cancelled', finished_at = ? WHERE id = ?").run(nowIso(), batchId);
    emitChange({ kind: "batch", batchId });
    logActivity(db, {
      level: "info",
      scope: "search",
      releaseId: null,
      message: `Batch ${shortBatch(batchId)} cancelled: ${removed} releases back in the collection`,
    });
    return { kind: "cancelled", removed };
  };

  const cancelAllQueuedBatches = (): CancelAllQueuedBatchesResult => {
    const ids = describeQueue()
      .queued.map((batch) => batch.id)
      .slice();
    let cancelledBatches = 0;
    let removedReleases = 0;
    for (const batchId of ids) {
      const result = cancelBatch(batchId);
      if (result.kind === "cancelled") {
        cancelledBatches += 1;
        removedReleases += result.removed;
      }
    }
    return { cancelledBatches, removedReleases };
  };

  const flushSearchQueue = (): FlushSearchQueueResult => {
    const cancelled = cancelAllQueuedBatches();
    const rows = db
      .prepare(
        `SELECT release_id FROM releases WHERE in_collection = 1 AND status IN (?, ?) ORDER BY release_id`,
      )
      .all(RELEASE_STATUS.search_queued, RELEASE_STATUS.searching) as { release_id: number }[];
    let flushedReleases = 0;
    for (let offset = 0; offset < rows.length; offset += FLUSH_CHUNK) {
      const chunk = rows.slice(offset, offset + FLUSH_CHUNK).map((row) => row.release_id);
      flushedReleases += removeFromSearch(db, chunk).removed.length;
    }
    if (flushedReleases > 0) {
      logActivity(db, {
        level: "info",
        scope: "search",
        releaseId: null,
        message: `Search queue flushed: ${flushedReleases} ${flushedReleases === 1 ? "release" : "releases"} returned to the collection.`,
      });
    }
    return { ...cancelled, flushedReleases };
  };

  const describeQueue = (): QueueDescription => {
    const open = [...jobs.keys()].flatMap((batchId) => getBatch(batchId) ?? []);
    return {
      running: open.filter((batch) => batch.state === "running"),
      queued: open.filter((batch) => batch.state === "queued"),
    };
  };

  return {
    start: (releaseIds: number[]): StartBatchResult => {
      const { accepted, skipped } = partition(releaseIds);
      if (accepted.length === 0) {
        return { kind: "nothing_eligible", skipped };
      }
      return enqueue(accepted, skipped, new Map());
    },

    // One release, searched with the exact text the user typed instead of "artist title". A manual search can aim at
    // the whole release or at one track, and the mode decides how the answers are grouped and matched.
    startManual: (releaseId: number, query: string, mode: SearchMode = SEARCH_MODE.release): StartBatchResult => {
      const { accepted, skipped } = partitionManual(releaseId);
      if (accepted.length === 0) {
        return { kind: "nothing_eligible", skipped };
      }
      return enqueue(accepted, skipped, new Map([[releaseId, query]]), new Map([[releaseId, mode]]));
    },

    getBatch,

    cancelBatch,

    cancelAllQueuedBatches,

    flushSearchQueue,

    // Re-queues what open batches still owe, oldest batch first. Call once at startup, after recoverInterruptedWork.
    resume: (): number => {
      const open = db
        .prepare("SELECT id FROM batches WHERE state IN ('queued', 'running') ORDER BY created_at")
        .all() as { id: string }[];
      const pending = db.prepare(
        `SELECT br.release_id, br.query, br.mode FROM batch_releases br
         JOIN releases r ON r.release_id = br.release_id
         WHERE br.batch_id = ? AND r.status = ? ORDER BY br.rowid`,
      );
      let resumed = 0;
      for (const { id: batchId } of open) {
        const rows = pending.all(batchId, RELEASE_STATUS.search_queued) as {
          release_id: number;
          query: string | null;
          mode: string | null;
        }[];
        if (rows.length === 0) {
          db.prepare("UPDATE batches SET state = 'completed', finished_at = ? WHERE id = ?").run(nowIso(), batchId);
          emitChange({ kind: "batch", batchId });
          continue;
        }
        const overrides = new Map<number, string>();
        const modes = new Map<number, SearchMode>();
        for (const row of rows) {
          if (row.query !== null) overrides.set(row.release_id, row.query);
          // A batch queued before modes existed has no mode stored, and was a release search.
          if (isSearchMode(row.mode) && row.mode === SEARCH_MODE.track) modes.set(row.release_id, row.mode);
        }
        const job: Job = { batchId, releaseIds: rows.map((row) => row.release_id), overrides, modes };
        jobs.set(batchId, job);
        track(run(job));
        resumed += 1;
      }
      if (resumed > 0) {
        logActivity(db, {
          level: "info",
          scope: "search",
          releaseId: null,
          message: `Restart: resumed ${resumed} ${resumed === 1 ? "batch" : "batches"} of searches`,
        });
      }
      return resumed;
    },

    describeQueue,

    // Resolves once every started batch has finished. For tests and shutdown: the API returns while a batch is
    // still searching, so anything that tears the database down has to wait for this first.
    drain: async (): Promise<void> => {
      while (running.size > 0) await Promise.allSettled([...running]);
    },

    summary: (): SearchQueueSummary => {
      // in_collection keeps a manual search's tracking row out: the Waiting list only ever shows library rows, so
      // counting one here would make the badge disagree with the list under it.
      const waiting = db
        .prepare("SELECT COUNT(*) AS n FROM releases WHERE status = ? AND in_collection = 1")
        .get(RELEASE_STATUS.search_queued) as { n: number };
      const { running, queued } = describeQueue();
      return {
        running: running[0] ?? null,
        queued: queued.length,
        waitingReleases: waiting.n,
      };
    },
  };
};

export type BatchRunner = ReturnType<typeof createBatchRunner>;

// Run at startup before resume(). A search that was in flight starts over, since its slskd search is gone.
// Waiting releases stay queued when an open batch can resume them. Any others are marked failed so the user can search again.
export const recoverInterruptedWork = (db: DatabaseSync): void => {
  const result = recoverStuckSearches(db, "Interrupted by a restart. Search again.");
  if (result.markedFailed > 0) {
    logActivity(db, {
      level: "warn",
      scope: "search",
      releaseId: null,
      message: `Restart: ${result.markedFailed} releases had no batch to resume and were marked failed. Search again.`,
    });
  }
};
