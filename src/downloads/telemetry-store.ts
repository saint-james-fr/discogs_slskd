import type { DatabaseSync } from "node:sqlite";

// Live progress of each download, formerly Redis hashes. Kept in the database rather than in memory so a restart of
// the server does not blank the progress bars (KTD5). Rows are swept a week after their last write.

const TELEMETRY_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type Telemetry = {
  // The slskd batch the sample came from. A download queued again gets a new batch, so older samples are ignored.
  batchId: string;
  bytesTransferred: number | null;
  percentComplete: number | null;
  speedBps: number | null;
  progressSampledAt: string | null;
  slskdState: string | null;
  progressChangedAt: string | null;
};

// Every method resolves even when the database write fails. Reads return null and writes return false, so the caller
// can pause rather than publish progress it does not have.
export type TelemetryStore = {
  // Samples by download id. Null when the store could not be read.
  read: (downloadIds: number[]) => Promise<Map<number, Telemetry> | null>;
  // Writes every sample in one transaction. False when the write failed.
  write: (samples: Map<number, Telemetry>) => Promise<boolean>;
  // Deletes the samples. False when the write failed.
  forget: (downloadIds: number[]) => Promise<boolean>;
  // Drops samples nobody has refreshed in a week. Called on a timer.
  sweep: () => Promise<void>;
};

export type TelemetryStoreDeps = {
  db: DatabaseSync;
  log?: (message: string) => void;
  now?: () => number;
};

type Row = {
  download_id: number;
  batch_id: string;
  bytes_transferred: number | null;
  percent_complete: number | null;
  speed_bps: number | null;
  progress_sampled_at: string | null;
  slskd_state: string | null;
  progress_changed_at: string | null;
};

const toTelemetry = (row: Row): Telemetry => ({
  batchId: row.batch_id,
  bytesTransferred: row.bytes_transferred,
  percentComplete: row.percent_complete,
  speedBps: row.speed_bps,
  progressSampledAt: row.progress_sampled_at,
  slskdState: row.slskd_state,
  progressChangedAt: row.progress_changed_at,
});

export const createTelemetryStore = (deps: TelemetryStoreDeps): TelemetryStore => {
  const { db } = deps;
  const now = deps.now ?? (() => Date.now());
  const log = deps.log ?? ((message: string) => console.warn(message));
  // One outage logs once, not once per call.
  let down = false;

  const guard = <T>(fallback: T, work: () => T): Promise<T> => {
    try {
      const result = work();
      down = false;
      return Promise.resolve(result);
    } catch (error) {
      if (!down) log(`Download telemetry paused: ${error instanceof Error ? error.message : String(error)}`);
      down = true;
      return Promise.resolve(fallback);
    }
  };

  const readOne = db.prepare(
    `SELECT download_id, batch_id, bytes_transferred, percent_complete, speed_bps,
            progress_sampled_at, slskd_state, progress_changed_at
       FROM download_telemetry WHERE download_id = ?`,
  );
  const upsert = db.prepare(
    `INSERT INTO download_telemetry
       (download_id, batch_id, bytes_transferred, percent_complete, speed_bps,
        progress_sampled_at, slskd_state, progress_changed_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(download_id) DO UPDATE SET
       batch_id = excluded.batch_id,
       bytes_transferred = excluded.bytes_transferred,
       percent_complete = excluded.percent_complete,
       speed_bps = excluded.speed_bps,
       progress_sampled_at = excluded.progress_sampled_at,
       slskd_state = excluded.slskd_state,
       progress_changed_at = excluded.progress_changed_at,
       updated_at = excluded.updated_at`,
  );
  const remove = db.prepare("DELETE FROM download_telemetry WHERE download_id = ?");
  const sweepOld = db.prepare("DELETE FROM download_telemetry WHERE updated_at < ?");

  return {
    read: (downloadIds) =>
      guard<Map<number, Telemetry> | null>(null, () => {
        const samples = new Map<number, Telemetry>();
        for (const id of downloadIds) {
          const row = readOne.get(id) as Row | undefined;
          if (row !== undefined) samples.set(id, toTelemetry(row));
        }
        return samples;
      }),

    write: (samples) =>
      guard(false, () => {
        if (samples.size === 0) return true;
        const updatedAt = new Date(now()).toISOString();
        // One transaction: a burst of samples is one write, not one per download.
        db.exec("BEGIN");
        try {
          for (const [id, sample] of samples) {
            upsert.run(
              id,
              sample.batchId,
              sample.bytesTransferred,
              sample.percentComplete,
              sample.speedBps,
              sample.progressSampledAt,
              sample.slskdState,
              sample.progressChangedAt,
              updatedAt,
            );
          }
          db.exec("COMMIT");
          return true;
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      }),

    forget: (downloadIds) =>
      guard(false, () => {
        if (downloadIds.length === 0) return true;
        for (const id of downloadIds) remove.run(id);
        return true;
      }),

    sweep: () =>
      guard(undefined, () => {
        sweepOld.run(new Date(now() - TELEMETRY_TTL_MS).toISOString());
      }),
  };
};

// The sample for a download, or null when it has none or it belongs to an earlier batch of the same download.
export const telemetryFor = (
  samples: Map<number, Telemetry>,
  downloadId: number,
  batchId: string | null,
): Telemetry | null => {
  const sample = samples.get(downloadId);
  return sample !== undefined && sample.batchId === batchId ? sample : null;
};

type TelemetryScope =
  | { releaseId: number }
  | { releaseIds: readonly number[] };

const pendingDownloadIds = (db: DatabaseSync, scope?: TelemetryScope): number[] => {
  if (scope === undefined) {
    return (
      db.prepare("SELECT id FROM downloads WHERE state IN ('queued', 'downloading')").all() as { id: number }[]
    ).map((row) => row.id);
  }
  if ("releaseId" in scope) {
    return (
      db
        .prepare("SELECT id FROM downloads WHERE release_id = ? AND state IN ('queued', 'downloading')")
        .all(scope.releaseId) as { id: number }[]
    ).map((row) => row.id);
  }
  if (scope.releaseIds.length === 0) return [];
  const marks = scope.releaseIds.map(() => "?").join(", ");
  return (
    db
      .prepare(
        `SELECT id FROM downloads WHERE release_id IN (${marks}) AND state IN ('queued', 'downloading')`,
      )
      .all(...scope.releaseIds) as { id: number }[]
  ).map((row) => row.id);
};

// Samples for every download that is queued or transferring. Empty when the store cannot be read: the rows then show no progress.
export const readPendingTelemetry = async (
  db: DatabaseSync,
  store: TelemetryStore,
  scope?: TelemetryScope,
): Promise<Map<number, Telemetry>> => {
  const ids = pendingDownloadIds(db, scope);
  return (await store.read(ids)) ?? new Map();
};
