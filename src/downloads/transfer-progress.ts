import { DOWNLOAD_STATE, type DownloadState } from "../db/schema.ts";

// Weight of the newest speed sample. Higher reacts faster, lower gives a steadier ETA.
const NEW_SAMPLE_WEIGHT = 0.3;

// A downloading file with no new bytes for this long is stalled. Waiting in a peer's queue is "queued", not "downloading", so it never counts.
// ponytail: one fixed threshold; make it a setting if 2 minutes proves wrong for slow peers.
export const STALL_AFTER_MS = 120_000;
// A file still queued at its peer after this long is given up, so another source can take it.
// ponytail: one fixed limit; make it a setting if 5 minutes gives up on peers that would have started.
export const QUEUE_WAIT_LIMIT_MS = 300_000;

export type TransferTimeouts = { stallAfterMs: number; queueWaitLimitMs: number };

export const DEFAULT_TRANSFER_TIMEOUTS: TransferTimeouts = {
  stallAfterMs: STALL_AFTER_MS,
  queueWaitLimitMs: QUEUE_WAIT_LIMIT_MS,
};

export type ProgressClock = {
  state: DownloadState;
  bytesTransferred: number | null;
  changedAt: string | null;
};

// When the clock last restarted: a new state, a moved byte count, or a first sample. A queued file keeps its clock
// while it waits at the peer, so that wait can be measured.
export const nextProgressChangedAt = (
  previous: ProgressClock,
  nextState: DownloadState,
  bytesTransferred: number,
  now: Date,
): string => {
  const moved = previous.bytesTransferred === null || bytesTransferred !== previous.bytesTransferred;
  const keepsState = nextState === previous.state;
  if (!keepsState || moved || previous.changedAt === null) return now.toISOString();
  return previous.changedAt;
};

export const isStalled = (state: DownloadState, changedAt: string | null, now: Date): boolean =>
  state === DOWNLOAD_STATE.downloading &&
  changedAt !== null &&
  now.getTime() - Date.parse(changedAt) >= STALL_AFTER_MS;

// Waiting times are read by people, so they are said in minutes rather than in seconds since an epoch.
const waitedFor = (ms: number): string => {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "under a minute";
  if (minutes === 1) return "a minute";
  if (minutes < 60) return `${minutes} minutes`;
  const hours = Math.round(minutes / 60);
  return hours === 1 ? "an hour" : `${hours} hours`;
};

// Why a file in this state must be given up, or null when it may keep going.
export const staleReasonOf = (
  state: DownloadState,
  changedAt: string | null,
  now: Date,
  timeouts: TransferTimeouts,
): string | null => {
  if (changedAt === null) return null;
  const idleMs = now.getTime() - Date.parse(changedAt);
  if (state === DOWNLOAD_STATE.downloading && idleMs >= timeouts.stallAfterMs) {
    return `The transfer stopped after ${waitedFor(idleMs)} without sending anything`;
  }
  if (state === DOWNLOAD_STATE.queued && idleMs >= timeouts.queueWaitLimitMs) {
    return `Still waiting in this user's queue after ${waitedFor(idleMs)}`;
  }
  return null;
};

export type ProgressSample = {
  bytesTransferred: number | null;
  sampledAt: string | null;
  speedBps: number | null;
};

// Download speed in bytes per second, from the bytes received since the previous poll and smoothed over polls.
// Null until there are two samples to compare, or when the byte count went backwards (the transfer restarted).
export const nextSpeedBps = (previous: ProgressSample, bytesTransferred: number, now: Date): number | null => {
  if (previous.bytesTransferred === null || previous.sampledAt === null) return null;
  if (bytesTransferred < previous.bytesTransferred) return null;

  const elapsedSeconds = (now.getTime() - Date.parse(previous.sampledAt)) / 1000;
  if (elapsedSeconds <= 0) return previous.speedBps;

  const instant = (bytesTransferred - previous.bytesTransferred) / elapsedSeconds;
  if (previous.speedBps === null) return instant;
  return NEW_SAMPLE_WEIGHT * instant + (1 - NEW_SAMPLE_WEIGHT) * previous.speedBps;
};

// Seconds left at the current speed. Null when the speed is unknown or zero.
export const etaSecondsOf = (sizeBytes: number, bytesTransferred: number, speedBps: number | null): number | null => {
  if (speedBps === null || speedBps <= 0) return null;
  const remaining = sizeBytes - bytesTransferred;
  return remaining > 0 ? Math.ceil(remaining / speedBps) : 0;
};
