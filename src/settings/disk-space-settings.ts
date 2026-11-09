import type { DatabaseSync } from "node:sqlite";

import { readSetting, writeSetting } from "./store.ts";

// A brake on downloads while the disk is nearly full. A release can be tens of gigabytes, so the number is
// about headroom rather than about the exact size of the next album: with 50 GB kept free, a big box set fits.
export type DiskSpaceSettings = {
  enabled: boolean;
  // Gigabytes that must stay free on the volume before a download may start.
  minFreeGb: number;
};

export const DEFAULT_DISK_SPACE_SETTINGS: DiskSpaceSettings = { enabled: true, minFreeGb: 50 };

export const MIN_FREE_DISK_GB = 1;
export const MAX_FREE_DISK_GB = 10_000;

export const isMinFreeGb = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  value >= MIN_FREE_DISK_GB &&
  value <= MAX_FREE_DISK_GB;

export const loadDiskSpaceSettings = (db: DatabaseSync): DiskSpaceSettings => {
  const enabled = readSetting(db, "disk_guard_enabled");
  const minFreeGb = Number(readSetting(db, "min_free_disk_gb"));
  return {
    enabled: enabled === null ? DEFAULT_DISK_SPACE_SETTINGS.enabled : enabled === "1",
    minFreeGb: isMinFreeGb(minFreeGb) ? minFreeGb : DEFAULT_DISK_SPACE_SETTINGS.minFreeGb,
  };
};

export const saveDiskSpaceSettings = (db: DatabaseSync, patch: Partial<DiskSpaceSettings>): DiskSpaceSettings => {
  if (patch.enabled !== undefined) writeSetting(db, "disk_guard_enabled", patch.enabled ? "1" : "0");
  if (patch.minFreeGb !== undefined) {
    if (!isMinFreeGb(patch.minFreeGb)) {
      throw new Error(`minFreeGb must be a whole number from ${MIN_FREE_DISK_GB} to ${MAX_FREE_DISK_GB}.`);
    }
    writeSetting(db, "min_free_disk_gb", String(patch.minFreeGb));
  }
  return loadDiskSpaceSettings(db);
};
