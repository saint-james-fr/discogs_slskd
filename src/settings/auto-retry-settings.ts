import type { DatabaseSync } from "node:sqlite";

// A failed download is retried on a timer, so a peer with a long queue gets another chance without a click.
// Off by default: every retry asks the same peers again.
export const DEFAULT_AUTO_RETRY_ENABLED = false;
export const DEFAULT_AUTO_RETRY_MINUTES = 30;
export const MIN_AUTO_RETRY_MINUTES = 1;
export const MAX_AUTO_RETRY_MINUTES = 1_440;
// Attempts on one run of failures before the release is left to a manual retry.
// ponytail: one fixed cap; make it a setting if 5 proves wrong for peers that are just slow.
export const MAX_AUTO_RETRY_ATTEMPTS = 5;
// The wait doubles per attempt, up to this. At the default 30 min that is 30, 60, 120, 240, 480 min.
export const MAX_AUTO_RETRY_BACKOFF_MINUTES = 1_440;

export type AutoRetrySettings = {
  enabled: boolean;
  // Minutes between two attempts on the same release. Read again on every poll, so a change applies at once.
  minutes: number;
};

export const isAutoRetryMinutes = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  value >= MIN_AUTO_RETRY_MINUTES &&
  value <= MAX_AUTO_RETRY_MINUTES;

const readSetting = (db: DatabaseSync, key: string): string | null => {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
  return row?.value ?? null;
};

export const loadAutoRetrySettings = (db: DatabaseSync): AutoRetrySettings => {
  const enabled = readSetting(db, "auto_retry_enabled");
  const minutes = Number(readSetting(db, "auto_retry_minutes"));
  return {
    enabled: enabled === null ? DEFAULT_AUTO_RETRY_ENABLED : enabled === "1",
    minutes: isAutoRetryMinutes(minutes) ? minutes : DEFAULT_AUTO_RETRY_MINUTES,
  };
};

const writeSetting = (db: DatabaseSync, key: string, value: string): void => {
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(
    key,
    value,
  );
};

export const saveAutoRetrySettings = (db: DatabaseSync, patch: Partial<AutoRetrySettings>): AutoRetrySettings => {
  if (patch.enabled !== undefined) writeSetting(db, "auto_retry_enabled", patch.enabled ? "1" : "0");
  if (patch.minutes !== undefined) writeSetting(db, "auto_retry_minutes", String(patch.minutes));
  return loadAutoRetrySettings(db);
};
