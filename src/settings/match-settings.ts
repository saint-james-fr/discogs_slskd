import type { DatabaseSync } from "node:sqlite";

import { withTransaction } from "../db/transaction.ts";
import { DEFAULT_TIER_ORDER, isQualityTier, type QualityTier } from "../search/audio.ts";

export type MatchMode = "strict" | "loose";

// Also the search settings: matching and quality preference both apply to the next search wave.
export type MatchSettings = {
  mode: MatchMode;
  // When on, a catalog number found in a folder or file name adds to the score.
  catalogSignal: boolean;
  // Tiers best first. Ranking and "download best" follow this order, so WAV can outrank FLAC.
  tierOrder: QualityTier[];
  // The worst tier worth having. Candidates below it are listed and still queueable, but flagged.
  floorTier: QualityTier | null;
};

export const DEFAULT_MATCH_SETTINGS: MatchSettings = {
  mode: "strict",
  catalogSignal: true,
  tierOrder: [...DEFAULT_TIER_ORDER],
  floorTier: null,
};

// A complete permutation of every tier, or null. The API rejects anything else.
export const isTierOrder = (value: unknown): value is QualityTier[] =>
  Array.isArray(value) &&
  value.length === DEFAULT_TIER_ORDER.length &&
  new Set(value).size === value.length &&
  value.every(isQualityTier);

const readSetting = (db: DatabaseSync, key: string): string | null => {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as
    | { value: string }
    | undefined;
  return row?.value ?? null;
};

const loadTierOrder = (db: DatabaseSync): QualityTier[] => {
  const stored: unknown = (readSetting(db, "tier_order") ?? "").split(",").filter((tier) => tier !== "");
  return isTierOrder(stored) ? stored : DEFAULT_MATCH_SETTINGS.tierOrder;
};

const loadFloorTier = (db: DatabaseSync): QualityTier | null => {
  const stored = readSetting(db, "quality_floor");
  return isQualityTier(stored) ? stored : null;
};

export const loadMatchSettings = (db: DatabaseSync): MatchSettings => {
  const mode = readSetting(db, "match_mode");
  const catalog = readSetting(db, "catalog_signal");
  return {
    mode: mode === "loose" || mode === "strict" ? mode : DEFAULT_MATCH_SETTINGS.mode,
    catalogSignal: catalog === null ? DEFAULT_MATCH_SETTINGS.catalogSignal : catalog === "on",
    tierOrder: loadTierOrder(db),
    floorTier: loadFloorTier(db),
  };
};

const writeSetting = (db: DatabaseSync, key: string, value: string): void => {
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(
    key,
    value,
  );
};

// Only the fields present in patch change. Affects the next search wave, not searches already running.
export const saveMatchSettings = (db: DatabaseSync, patch: Partial<MatchSettings>): MatchSettings => {
  withTransaction(db, () => {
    if (patch.mode !== undefined) writeSetting(db, "match_mode", patch.mode);
    if (patch.catalogSignal !== undefined) writeSetting(db, "catalog_signal", patch.catalogSignal ? "on" : "off");
    if (patch.tierOrder !== undefined) writeSetting(db, "tier_order", patch.tierOrder.join(","));
    if (patch.floorTier !== undefined) writeSetting(db, "quality_floor", patch.floorTier ?? "");
  });
  return loadMatchSettings(db);
};
