import type { DatabaseSync } from "node:sqlite";

import { readSetting, writeSetting } from "./store.ts";

// A failed download is retried on a timer, so a peer with a long queue gets another chance without a click.
// Off by default: every retry asks the same peers again.
export const DEFAULT_AUTO_RETRY_ENABLED = true;
export const DEFAULT_AUTO_RETRY_MINUTES = 30;
export const MIN_AUTO_RETRY_MINUTES = 1;
export const MAX_AUTO_RETRY_MINUTES = 1_440;
// Default attempts on one run of failures before the release is left to a manual retry.
export const DEFAULT_MAX_AUTO_RETRY_ATTEMPTS = 5;
export const MIN_MAX_AUTO_RETRY_ATTEMPTS = 1;
export const MAX_MAX_AUTO_RETRY_ATTEMPTS = 20;
/** @deprecated Use `loadAutoRetrySettings(db).maxAttempts` or `DEFAULT_MAX_AUTO_RETRY_ATTEMPTS`. */
export const MAX_AUTO_RETRY_ATTEMPTS = DEFAULT_MAX_AUTO_RETRY_ATTEMPTS;
// The wait doubles per attempt, up to this. At the default 30 min that is 30, 60, 120, 240, 480 min.
export const MAX_AUTO_RETRY_BACKOFF_MINUTES = 1_440;

export type AutoRetrySettings = {
  enabled: boolean;
  // Minutes between two attempts on the same release. Read again on every poll, so a change applies at once.
  minutes: number;
  // After the attempt cap, queue one more search and send only still-missing tracks from sources at or above the floor.
  escalateOnExhaust: boolean;
  maxAttempts: number;
};

export const DEFAULT_ESCALATE_ON_EXHAUST = true;

export const isAutoRetryMinutes = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  value >= MIN_AUTO_RETRY_MINUTES &&
  value <= MAX_AUTO_RETRY_MINUTES;

const isMaxAttempts = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  value >= MIN_MAX_AUTO_RETRY_ATTEMPTS &&
  value <= MAX_MAX_AUTO_RETRY_ATTEMPTS;

export const loadAutoRetrySettings = (db: DatabaseSync): AutoRetrySettings => {
  const enabled = readSetting(db, "auto_retry_enabled");
  const minutes = Number(readSetting(db, "auto_retry_minutes"));
  const escalate = readSetting(db, "auto_retry_escalate_on_exhaust");
  const maxAttempts = Number(readSetting(db, "auto_retry_max_attempts"));
  return {
    enabled: enabled === null ? DEFAULT_AUTO_RETRY_ENABLED : enabled === "1",
    minutes: isAutoRetryMinutes(minutes) ? minutes : DEFAULT_AUTO_RETRY_MINUTES,
    escalateOnExhaust: escalate === null ? DEFAULT_ESCALATE_ON_EXHAUST : escalate === "1",
    maxAttempts: isMaxAttempts(maxAttempts) ? maxAttempts : DEFAULT_MAX_AUTO_RETRY_ATTEMPTS,
  };
};

export const saveAutoRetrySettings = (db: DatabaseSync, patch: Partial<AutoRetrySettings>): AutoRetrySettings => {
  if (patch.enabled !== undefined) writeSetting(db, "auto_retry_enabled", patch.enabled ? "1" : "0");
  if (patch.minutes !== undefined) writeSetting(db, "auto_retry_minutes", String(patch.minutes));
  if (patch.escalateOnExhaust !== undefined) {
    writeSetting(db, "auto_retry_escalate_on_exhaust", patch.escalateOnExhaust ? "1" : "0");
  }
  if (patch.maxAttempts !== undefined) {
    if (!isMaxAttempts(patch.maxAttempts)) {
      throw new Error(
        `maxAttempts must be an integer from ${MIN_MAX_AUTO_RETRY_ATTEMPTS} to ${MAX_MAX_AUTO_RETRY_ATTEMPTS}.`,
      );
    }
    writeSetting(db, "auto_retry_max_attempts", String(patch.maxAttempts));
  }
  return loadAutoRetrySettings(db);
};
