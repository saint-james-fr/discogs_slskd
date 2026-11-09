import type { DatabaseSync } from "node:sqlite";

import type { TransferTimeouts } from "../downloads/transfer-progress.ts";
import { readSetting, writeSetting } from "./store.ts";

export const DEFAULT_STALL_MINUTES = 2;
export const DEFAULT_QUEUE_WAIT_MINUTES = 5;
export const MIN_STALL_MINUTES = 1;
export const MAX_STALL_MINUTES = 60;
export const MIN_QUEUE_WAIT_MINUTES = 1;
export const MAX_QUEUE_WAIT_MINUTES = 180;

export type TransferSettings = {
  stallMinutes: number;
  queueWaitMinutes: number;
};

const readMinutes = (value: string | null, fallback: number, min: number, max: number): number => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
};

export const loadTransferSettings = (db: DatabaseSync): TransferSettings => ({
  stallMinutes: readMinutes(
    readSetting(db, "transfer_stall_minutes"),
    DEFAULT_STALL_MINUTES,
    MIN_STALL_MINUTES,
    MAX_STALL_MINUTES,
  ),
  queueWaitMinutes: readMinutes(
    readSetting(db, "transfer_queue_wait_minutes"),
    DEFAULT_QUEUE_WAIT_MINUTES,
    MIN_QUEUE_WAIT_MINUTES,
    MAX_QUEUE_WAIT_MINUTES,
  ),
});

export const transferTimeoutsOf = (db: DatabaseSync): TransferTimeouts => {
  const settings = loadTransferSettings(db);
  return {
    stallAfterMs: settings.stallMinutes * 60_000,
    queueWaitLimitMs: settings.queueWaitMinutes * 60_000,
  };
};

export const saveTransferSettings = (db: DatabaseSync, patch: Partial<TransferSettings>): TransferSettings => {
  if (patch.stallMinutes !== undefined) {
    if (
      !Number.isInteger(patch.stallMinutes) ||
      patch.stallMinutes < MIN_STALL_MINUTES ||
      patch.stallMinutes > MAX_STALL_MINUTES
    ) {
      throw new Error(`stallMinutes must be an integer from ${MIN_STALL_MINUTES} to ${MAX_STALL_MINUTES}.`);
    }
    writeSetting(db, "transfer_stall_minutes", String(patch.stallMinutes));
  }
  if (patch.queueWaitMinutes !== undefined) {
    if (
      !Number.isInteger(patch.queueWaitMinutes) ||
      patch.queueWaitMinutes < MIN_QUEUE_WAIT_MINUTES ||
      patch.queueWaitMinutes > MAX_QUEUE_WAIT_MINUTES
    ) {
      throw new Error(
        `queueWaitMinutes must be an integer from ${MIN_QUEUE_WAIT_MINUTES} to ${MAX_QUEUE_WAIT_MINUTES}.`,
      );
    }
    writeSetting(db, "transfer_queue_wait_minutes", String(patch.queueWaitMinutes));
  }
  return loadTransferSettings(db);
};
