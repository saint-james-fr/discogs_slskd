import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type { BatchRunner, SearchQueueSummary, SkippedRelease } from "../batches/batch-runner.ts";
import type { DiscogsClient } from "../discogs/client.ts";
import {
  BULK_PACE_MS,
  queueBestOneRelease,
  retryOneRelease,
  type BulkQueueOptions,
} from "../downloads/bulk-downloads.ts";
import type { DownloadService } from "../downloads/download-service.ts";
import { emitChange } from "../live/events.ts";
import { logActivity } from "../monitor/activity-log.ts";

export type BulkJobKind = "retry" | "download_best";

export type BulkJobState = "queued" | "running" | "completed" | "failed" | "interrupted" | "cancelled";

export type BulkPendingByKind = {
  retry: number[];
  download_best: number[];
};

export type BulkWorkSummary = {
  active: {
    jobId: string;
    kind: BulkJobKind;
    done: number;
    total: number;
    failed: number;
    source: string | null;
  } | null;
  queued: number;
  pendingByKind: BulkPendingByKind;
};

export type EnqueueBulkResult =
  | { kind: "enqueued"; jobId: string; accepted: number[]; skipped: SkippedRelease[]; jobsAhead: number }
  | { kind: "nothing_eligible"; skipped: SkippedRelease[] };

export type CancelBulkJobResult =
  | { kind: "cancelled"; jobId: string; pending: number }
  | { kind: "not_found" }
  | { kind: "not_active"; state: BulkJobState };

export type WorkQueueSnapshot = {
  search: SearchQueueSummary;
  bulk: BulkWorkSummary;
};

type BulkWorkRunnerDeps = {
  db: DatabaseSync;
  downloads: DownloadService;
  batchRunner: BatchRunner;
  searchSummary: () => SearchQueueSummary;
  paceMs?: number;
  discogsClient?: DiscogsClient | null;
};

const OPEN_STATES: readonly BulkJobState[] = ["queued", "running"];

const nowIso = (): string => new Date().toISOString();

const shortJob = (jobId: string): string => jobId.slice(0, 8);

const emitJob = (jobId: string): void => {
  emitChange({ kind: "bulk_job", jobId });
};

export const recoverInterruptedBulkWork = (db: DatabaseSync): number => {
  const rows = db
    .prepare("SELECT id FROM bulk_jobs WHERE state = 'running'")
    .all() as { id: string }[];
  if (rows.length === 0) return 0;
  const mark = db.prepare("UPDATE bulk_jobs SET state = 'interrupted', finished_at = ? WHERE id = ?");
  for (const { id } of rows) {
    mark.run(nowIso(), id);
    emitJob(id);
  }
  return rows.length;
};

export const createBulkWorkRunner = (deps: BulkWorkRunnerDeps) => {
  const { db, downloads, batchRunner, searchSummary } = deps;
  const paceMs = deps.paceMs ?? BULK_PACE_MS;
  let pacing = false;
  let draining = false;
  let halted = false;
  let followUpTimer: ReturnType<typeof setTimeout> | undefined;

  const jobsAheadOf = (jobId: string): number =>
    (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM bulk_jobs
           WHERE state = 'queued' AND created_at < (SELECT created_at FROM bulk_jobs WHERE id = ?)`,
        )
        .get(jobId) as { n: number }
    ).n;

  const activeJobRow = (): { id: string; kind: BulkJobKind; total: number; done: number; failed: number; source: string | null } | undefined =>
    db
      .prepare(
        `SELECT id, kind, total, done, failed, source FROM bulk_jobs
         WHERE state IN ('queued', 'running')
         ORDER BY CASE state WHEN 'running' THEN 0 ELSE 1 END, created_at
         LIMIT 1`,
      )
      .get() as
      | { id: string; kind: BulkJobKind; total: number; done: number; failed: number; source: string | null }
      | undefined;

  const pendingReleaseIds = (kind: BulkJobKind): number[] =>
    (
      db
        .prepare(
          `SELECT br.release_id AS release_id FROM bulk_job_releases br
           JOIN bulk_jobs j ON j.id = br.job_id
           WHERE j.kind = ? AND j.state IN ('queued', 'running') AND br.state = 'pending'
           ORDER BY br.release_id`,
        )
        .all(kind) as { release_id: number }[]
    ).map((row) => row.release_id);

  const summary = (): BulkWorkSummary => {
    const row = activeJobRow();
    const queued =
      (db.prepare("SELECT COUNT(*) AS n FROM bulk_jobs WHERE state = 'queued'").get() as { n: number }).n;
    const pendingByKind: BulkPendingByKind = {
      retry: pendingReleaseIds("retry"),
      download_best: pendingReleaseIds("download_best"),
    };
    if (row === undefined) return { active: null, queued, pendingByKind };
    const kind = row.kind;
    return {
      active: {
        jobId: row.id,
        kind,
        done: row.done,
        total: row.total,
        failed: row.failed,
        source: row.source,
      },
      queued,
      pendingByKind,
    };
  };

  const workQueue = (): Omit<WorkQueueSnapshot, "search"> & { search: SearchQueueSummary } => ({
    search: searchSummary(),
    bulk: summary(),
  });

  const releaseOnActiveJob = (releaseId: number, kind: BulkJobKind): boolean =>
  (
    db
      .prepare(
        `SELECT 1 FROM bulk_job_releases br
         JOIN bulk_jobs j ON j.id = br.job_id
         WHERE br.release_id = ? AND j.kind = ? AND j.state IN ('queued', 'running') AND br.state = 'pending'
         LIMIT 1`,
      )
      .get(releaseId, kind) as { 1: number } | undefined
  ) !== undefined;

  const insertJob = (
    kind: BulkJobKind,
    releaseIds: number[],
    source: string | null,
    allowBelowFloor: boolean,
  ): { jobId: string; accepted: number[] } => {
    const jobId = randomUUID();
    const createdAt = nowIso();
    db.prepare(
      "INSERT INTO bulk_jobs (id, kind, state, total, done, failed, source, allow_below_floor, created_at) VALUES (?, ?, 'queued', ?, 0, 0, ?, ?, ?)",
    ).run(jobId, kind, releaseIds.length, source, allowBelowFloor ? 1 : 0, createdAt);
    const insertRelease = db.prepare(
      "INSERT INTO bulk_job_releases (job_id, release_id, state) VALUES (?, ?, 'pending')",
    );
    for (const releaseId of releaseIds) {
      insertRelease.run(jobId, releaseId);
    }
    return { jobId, accepted: releaseIds };
  };

  const mergeIntoJob = (jobId: string, releaseIds: number[]): number[] => {
    const accepted: number[] = [];
    const insert = db.prepare(
      "INSERT OR IGNORE INTO bulk_job_releases (job_id, release_id, state) VALUES (?, ?, 'pending')",
    );
    for (const releaseId of releaseIds) {
      const result = insert.run(jobId, releaseId);
      if (result.changes > 0) accepted.push(releaseId);
    }
    if (accepted.length > 0) {
      db.prepare("UPDATE bulk_jobs SET total = total + ? WHERE id = ?").run(accepted.length, jobId);
    }
    return accepted;
  };

  const finishIfIdle = (jobId: string): void => {
    const pending = (
      db
        .prepare("SELECT COUNT(*) AS n FROM bulk_job_releases WHERE job_id = ? AND state = 'pending'")
        .get(jobId) as { n: number }
    ).n;
    if (pending > 0) return;
    db.prepare("UPDATE bulk_jobs SET state = 'completed', finished_at = ? WHERE id = ?").run(nowIso(), jobId);
    emitJob(jobId);
    const row = db
      .prepare("SELECT kind, done, failed, total FROM bulk_jobs WHERE id = ?")
      .get(jobId) as { kind: BulkJobKind; done: number; failed: number; total: number };
    const scope = row.kind === "retry" ? "download" : "download";
    logActivity(db, {
      level: "info",
      scope,
      releaseId: null,
      message: `Bulk ${row.kind} ${shortJob(jobId)} finished: ${row.done} processed, ${row.failed} skipped of ${row.total}.`,
    });
  };

  const processOne = async (): Promise<boolean> => {
    const jobRow = db
      .prepare(
        `SELECT id, kind, total, done, failed, source, allow_below_floor FROM bulk_jobs
         WHERE state IN ('queued', 'running')
         ORDER BY CASE state WHEN 'running' THEN 0 ELSE 1 END, created_at
         LIMIT 1`,
      )
      .get() as
      | {
          id: string;
          kind: BulkJobKind;
          total: number;
          done: number;
          failed: number;
          source: string | null;
          allow_below_floor: number;
        }
      | undefined;
    if (jobRow === undefined) return false;
    const job = jobRow;
    const jobState = db.prepare("SELECT state FROM bulk_jobs WHERE id = ?").get(job.id) as { state: BulkJobState };
    if (jobState.state === "cancelled" || jobState.state === "completed") return false;
    const pending = db
      .prepare(
        "SELECT release_id FROM bulk_job_releases WHERE job_id = ? AND state = 'pending' ORDER BY release_id LIMIT 1",
      )
      .get(job.id) as { release_id: number } | undefined;
    if (pending === undefined) {
      finishIfIdle(job.id);
      return false;
    }
    db.prepare("UPDATE bulk_jobs SET state = 'running' WHERE id = ? AND state = 'queued'").run(job.id);
    const releaseId = pending.release_id;
    let failed = false;
    let message: string | null = null;
    try {
      if (job.kind === "retry") {
        const outcome = await retryOneRelease(db, downloads, batchRunner, releaseId, deps.discogsClient);
        switch (outcome.kind) {
          case "redownloading":
          case "searching":
            break;
          case "skipped":
            failed = true;
            message = outcome.reason;
            break;
          default: {
            const _exhaustive: never = outcome;
            throw new Error(`Unexpected retry outcome: ${JSON.stringify(_exhaustive)}`);
          }
        }
      } else {
        const outcome = await queueBestOneRelease(db, downloads, releaseId, {
          allowBelowFloor: job.allow_below_floor === 1,
        });
        switch (outcome.kind) {
          case "queued":
            break;
          case "below_floor":
            failed = true;
            message = "Below your quality cutoff.";
            break;
          case "contested":
            failed = true;
            message = "Sources disagree; open the release to choose.";
            break;
          case "skipped":
            failed = true;
            message = outcome.reason;
            break;
          default: {
            const _exhaustive: never = outcome;
            throw new Error(`Unexpected queue outcome: ${JSON.stringify(_exhaustive)}`);
          }
        }
      }
    } catch (error) {
      failed = true;
      message = error instanceof Error ? error.message : "Unknown error";
    }
    const releaseState = failed ? "skipped" : "done";
    db.prepare("UPDATE bulk_job_releases SET state = ?, message = ? WHERE job_id = ? AND release_id = ?").run(
      releaseState,
      message,
      job.id,
      releaseId,
    );
    db.prepare("UPDATE bulk_jobs SET done = done + 1, failed = failed + ? WHERE id = ?").run(failed ? 1 : 0, job.id);
    emitJob(job.id);
    finishIfIdle(job.id);
    return true;
  };

  const scheduleNext = (): void => {
    if (draining || halted) return;
    pacing = true;
    if (followUpTimer !== undefined) clearTimeout(followUpTimer);
    followUpTimer = setTimeout(() => {
      followUpTimer = undefined;
      pacing = false;
      void runTick();
    }, paceMs);
  };

  // The tick currently awaiting a download. Kept so halt() can wait for it: processOne writes, and tearing the
  // database down underneath it fails with "database is not open" — a race that shows up only when the close
  // happens to land mid-write.
  let inFlight: Promise<void> | null = null;

  const tick = async (): Promise<void> => {
    if (halted) return;
    if (pacing && !draining) return;
    const ran = await processOne();
    if (ran && !draining) scheduleNext();
    else if (ran && draining) await tick();
  };

  const runTick = (): Promise<void> => {
    const started = tick().finally(() => {
      if (inFlight === started) inFlight = null;
    });
    inFlight = started;
    return started;
  };

  const kick = (): void => {
    if (pacing || draining) return;
    void runTick();
  };

  const enqueue = (
    kind: BulkJobKind,
    releaseIds: number[],
    skipped: SkippedRelease[],
    source: string | null,
    options: BulkQueueOptions = {},
  ): EnqueueBulkResult => {
    const unique = [...new Set(releaseIds)];
    const accepted: number[] = [];
    const enqueueSkipped = [...skipped];
    for (const releaseId of unique) {
      if (releaseOnActiveJob(releaseId, kind)) {
        enqueueSkipped.push({ releaseId, reason: "already queued" });
        continue;
      }
      accepted.push(releaseId);
    }
    if (accepted.length === 0) {
      return { kind: "nothing_eligible", skipped: enqueueSkipped };
    }
    const open = db
      .prepare("SELECT id FROM bulk_jobs WHERE kind = ? AND state IN ('queued', 'running') ORDER BY created_at LIMIT 1")
      .get(kind) as { id: string } | undefined;
    let jobId: string;
    let merged: number[];
    const allowBelowFloor = options.allowBelowFloor === true && kind === "download_best" && accepted.length === 1;
    if (open === undefined) {
      const created = insertJob(kind, accepted, source, allowBelowFloor);
      jobId = created.jobId;
      merged = created.accepted;
    } else {
      jobId = open.id;
      merged = mergeIntoJob(jobId, accepted);
      if (merged.length === 0) {
        return { kind: "nothing_eligible", skipped: enqueueSkipped };
      }
    }
    emitJob(jobId);
    kick();
    return {
      kind: "enqueued",
      jobId,
      accepted: merged,
      skipped: enqueueSkipped,
      jobsAhead: jobsAheadOf(jobId),
    };
  };

  const enqueueRetry = (releaseIds: number[], source: string | null = null): EnqueueBulkResult => enqueue("retry", releaseIds, [], source);

  const enqueueDownloadBest = (releaseIds: number[] | undefined, options: BulkQueueOptions = {}): EnqueueBulkResult => {
    const targets =
      releaseIds ??
      (
        db
          .prepare("SELECT release_id FROM releases WHERE status = 'candidates_found' AND in_collection = 1")
          .all() as { release_id: number }[]
      ).map((row) => row.release_id);
    return enqueue("download_best", targets, [], null, options);
  };

  const cancelJob = (jobId?: string): CancelBulkJobResult => {
    const id = jobId ?? activeJobRow()?.id;
    if (id === undefined) return { kind: "not_found" };
    const row = db.prepare("SELECT state FROM bulk_jobs WHERE id = ?").get(id) as { state: BulkJobState } | undefined;
    if (row === undefined) return { kind: "not_found" };
    if (row.state !== "queued" && row.state !== "running") {
      return { kind: "not_active", state: row.state };
    }
    const pending = (
      db
        .prepare("SELECT COUNT(*) AS n FROM bulk_job_releases WHERE job_id = ? AND state = 'pending'")
        .get(id) as { n: number }
    ).n;
    db.prepare("UPDATE bulk_job_releases SET state = 'cancelled' WHERE job_id = ? AND state = 'pending'").run(id);
    db.prepare("UPDATE bulk_jobs SET state = 'cancelled', finished_at = ? WHERE id = ?").run(nowIso(), id);
    emitJob(id);
    logActivity(db, {
      level: "info",
      scope: "download",
      releaseId: null,
      message: `Bulk job ${shortJob(id)} stopped: ${pending} ${pending === 1 ? "release" : "releases"} left in the queue.`,
    });
    return { kind: "cancelled", jobId: id, pending };
  };

  const resume = (): number => {
    const open = db
      .prepare("SELECT COUNT(*) AS n FROM bulk_jobs WHERE state IN ('queued', 'running')")
      .get() as { n: number };
    if (open.n > 0) kick();
    return open.n;
  };

  // Stops scheduling and resolves once the in-flight tick has finished, so a caller that closes the database next
  // cannot race a write. Awaiting is optional: the flag takes effect immediately either way.
  const halt = async (): Promise<void> => {
    halted = true;
    if (followUpTimer !== undefined) clearTimeout(followUpTimer);
    await inFlight;
  };

  const drainForTests = async (): Promise<void> => {
    draining = true;
    pacing = false;
    while (activeJobRow() !== undefined) {
      const pending = activeJobRow();
      if (pending === undefined) break;
      const row = db
        .prepare("SELECT COUNT(*) AS n FROM bulk_job_releases WHERE job_id = ? AND state = 'pending'")
        .get(pending.id) as { n: number };
      if (row.n === 0) break;
      await processOne();
    }
    draining = false;
    pacing = false;
  };

  return {
    enqueueRetry,
    enqueueDownloadBest,
    cancelJob,
    summary,
    workQueue,
    resume,
    drainForTests,
    halt,
  };
};

export type BulkWorkRunner = ReturnType<typeof createBulkWorkRunner>;
