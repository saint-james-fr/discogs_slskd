import type { DatabaseSync } from "node:sqlite";

import type { Redis } from "ioredis";

import { assertAllOk, createRedisGuard } from "./redis-guard.ts";

// Live progress of each download lives in Redis, not SQLite (KTD5). Entries expire a week after the last write.
const TELEMETRY_TTL_S = 7 * 24 * 60 * 60;
const telemetryKey = (downloadId: number): string => `download:${downloadId}`;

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

// Every method resolves even when Redis fails. Reads return null and writes return false, so the caller can pause.
export type TelemetryStore = {
  // Samples by download id. Null when Redis could not be reached.
  read: (downloadIds: number[]) => Promise<Map<number, Telemetry> | null>;
  // Writes every sample in one pipeline. False when Redis could not be reached.
  write: (samples: Map<number, Telemetry>) => Promise<boolean>;
  // Deletes the samples. False when Redis could not be reached.
  forget: (downloadIds: number[]) => Promise<boolean>;
};

export type TelemetryStoreDeps = {
  redis: Redis;
  log?: (message: string) => void;
};

const encode = (value: string | number | null): string => (value === null ? "" : String(value));

const toHash = (sample: Telemetry): Record<string, string> => ({
  batchId: sample.batchId,
  bytesTransferred: encode(sample.bytesTransferred),
  percentComplete: encode(sample.percentComplete),
  speedBps: encode(sample.speedBps),
  progressSampledAt: encode(sample.progressSampledAt),
  slskdState: encode(sample.slskdState),
  progressChangedAt: encode(sample.progressChangedAt),
});

const numberOf = (value: string | undefined): number | null => (value === undefined || value === "" ? null : Number(value));
const textOf = (value: string | undefined): string | null => (value === undefined || value === "" ? null : value);

// A hash without a batch id is empty or was never written by us, so it counts as no sample.
const fromHash = (hash: Record<string, string>): Telemetry | null => {
  if (!hash.batchId) return null;
  return {
    batchId: hash.batchId,
    bytesTransferred: numberOf(hash.bytesTransferred),
    percentComplete: numberOf(hash.percentComplete),
    speedBps: numberOf(hash.speedBps),
    progressSampledAt: textOf(hash.progressSampledAt),
    slskdState: textOf(hash.slskdState),
    progressChangedAt: textOf(hash.progressChangedAt),
  };
};

export const createTelemetryStore = (deps: TelemetryStoreDeps): TelemetryStore => {
  const { redis } = deps;
  const log = deps.log ?? ((message: string) => console.warn(message));
  const attempt = createRedisGuard("Download telemetry", log);

  return {
    read: (downloadIds) =>
      attempt<Map<number, Telemetry> | null>(null, async () => {
        const samples = new Map<number, Telemetry>();
        if (downloadIds.length === 0) return samples;
        const pipeline = redis.pipeline();
        for (const id of downloadIds) pipeline.hgetall(telemetryKey(id));
        const results = await pipeline.exec();
        if (results === null) throw new Error("Redis pipeline was discarded");
        for (const [index, id] of downloadIds.entries()) {
          const [error, hash] = results[index] ?? [null, {}];
          if (error) throw error;
          const sample = fromHash(hash as Record<string, string>);
          if (sample !== null) samples.set(id, sample);
        }
        return samples;
      }),

    write: (samples) =>
      attempt(false, async () => {
        if (samples.size === 0) return true;
        const pipeline = redis.pipeline();
        for (const [id, sample] of samples) {
          pipeline.hset(telemetryKey(id), toHash(sample));
          pipeline.expire(telemetryKey(id), TELEMETRY_TTL_S);
        }
        assertAllOk(await pipeline.exec());
        return true;
      }),

    forget: (downloadIds) =>
      attempt(false, async () => {
        if (downloadIds.length === 0) return true;
        await redis.del(...downloadIds.map(telemetryKey));
        return true;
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

// Samples for every download that is queued or transferring. Empty when Redis cannot be reached: the rows then show no progress.
export const readPendingTelemetry = async (
  db: DatabaseSync,
  store: TelemetryStore,
  scope?: TelemetryScope,
): Promise<Map<number, Telemetry>> => {
  const ids = pendingDownloadIds(db, scope);
  return (await store.read(ids)) ?? new Map();
};
