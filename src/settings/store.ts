import type { DatabaseSync } from "node:sqlite";

// The settings table is one TEXT key/value row per setting. These three helpers are the whole API:
// nothing is cached, so a write applies to the next read without a restart.

export const readSetting = (db: DatabaseSync, key: string): string | null => {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
  return row?.value ?? null;
};

export const writeSetting = (db: DatabaseSync, key: string, value: string): void => {
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(
    key,
    value,
  );
};
