import type { DatabaseSync } from "node:sqlite";

import { withTransaction } from "../db/transaction.ts";

export type MatchMode = "strict" | "loose";

export type MatchSettings = {
  mode: MatchMode;
  // When on, a catalog number found in a folder or file name adds to the score.
  catalogSignal: boolean;
};

export const DEFAULT_MATCH_SETTINGS: MatchSettings = {
  mode: "strict",
  catalogSignal: true,
};

const readSetting = (db: DatabaseSync, key: string): string | null => {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as
    | { value: string }
    | undefined;
  return row?.value ?? null;
};

export const loadMatchSettings = (db: DatabaseSync): MatchSettings => {
  const mode = readSetting(db, "match_mode");
  const catalog = readSetting(db, "catalog_signal");
  return {
    mode: mode === "loose" || mode === "strict" ? mode : DEFAULT_MATCH_SETTINGS.mode,
    catalogSignal: catalog === null ? DEFAULT_MATCH_SETTINGS.catalogSignal : catalog === "on",
  };
};

const writeSetting = (db: DatabaseSync, key: string, value: string): void => {
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(
    key,
    value,
  );
};

// Only the fields present in patch change. Affects the next search wave, not searches already running.
export const saveMatchSettings = (db: DatabaseSync, patch: Partial<MatchSettings>): MatchSettings =>
  withTransaction(db, () => {
    if (patch.mode !== undefined) writeSetting(db, "match_mode", patch.mode);
    if (patch.catalogSignal !== undefined) writeSetting(db, "catalog_signal", patch.catalogSignal ? "on" : "off");
    return loadMatchSettings(db);
  });
