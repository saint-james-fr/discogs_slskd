import { statfsSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";

import { loadDiskSpaceSettings } from "../settings/disk-space-settings.ts";
import { DownloadError } from "./queue-downloads.ts";

export const GB_BYTES = 1024 ** 3;

// Free bytes on the volume holding `dir`, or null when it cannot be read.
// bavail is what an unprivileged writer actually gets, which is the honest number here:
// bfree counts blocks reserved for root, and on APFS snapshots it drifts far from what a download can use.
export type FreeSpaceReader = (dir: string) => { freeBytes: number; totalBytes: number } | null;

export const statfsFreeSpace: FreeSpaceReader = (dir) => {
  try {
    const stats = statfsSync(dir);
    return { freeBytes: stats.bavail * stats.bsize, totalBytes: stats.blocks * stats.bsize };
  } catch {
    // A folder that does not exist yet, or one this user cannot stat. Unknown must never block a download:
    // the library folder is created by the first finished album, and setup can run before any download.
    return null;
  }
};

export type DiskGuardDirs = {
  downloadsDir: string;
  libraryDir: string;
};

export type VolumeSpace = {
  id: "downloads" | "library";
  label: string;
  path: string;
  // Null when the folder could not be read.
  freeBytes: number | null;
  totalBytes: number | null;
};

export type DiskSpaceReport = {
  enabled: boolean;
  minFreeGb: number;
  requiredBytes: number;
  volumes: VolumeSpace[];
  // A volume that cannot be read is unknown, not empty, so it never makes this false.
  ok: boolean;
  // The readable volume with the least space left. What the warning names.
  tightest: VolumeSpace | null;
  // Filled when the client asks for folder reachability (GET /api/disk-space).
  pathsReachable?: boolean;
  pathOutageMessage?: string | null;
};

const VOLUMES: readonly { id: VolumeSpace["id"]; label: string; key: keyof DiskGuardDirs }[] = [
  { id: "downloads", label: "Downloads", key: "downloadsDir" },
  { id: "library", label: "Library", key: "libraryDir" },
];

export const formatGb = (bytes: number): string =>
  bytes >= GB_BYTES ? `${Math.round(bytes / GB_BYTES)} GB` : `${(bytes / GB_BYTES).toFixed(1)} GB`;

// Both folders are checked: slskd stages the files in the downloads folder, then the app moves them into the
// library, which can be a different disk. A passing check on one volume says nothing about the other.
export const readDiskSpace = (
  db: DatabaseSync,
  dirs: DiskGuardDirs,
  read: FreeSpaceReader = statfsFreeSpace,
): DiskSpaceReport => {
  const settings = loadDiskSpaceSettings(db);
  const requiredBytes = settings.minFreeGb * GB_BYTES;
  const volumes: VolumeSpace[] = [];
  for (const volume of VOLUMES) {
    const path = dirs[volume.key].trim();
    if (path === "") continue;
    const space = read(path);
    volumes.push({
      id: volume.id,
      label: volume.label,
      path,
      freeBytes: space?.freeBytes ?? null,
      totalBytes: space?.totalBytes ?? null,
    });
  }
  const readable = volumes.filter(
    (volume): volume is VolumeSpace & { freeBytes: number } => volume.freeBytes !== null,
  );
  const tightest = readable.reduce<(VolumeSpace & { freeBytes: number }) | null>(
    (least, volume) => (least === null || volume.freeBytes < least.freeBytes ? volume : least),
    null,
  );
  const short = readable.some((volume) => volume.freeBytes < requiredBytes);
  return {
    enabled: settings.enabled,
    minFreeGb: settings.minFreeGb,
    requiredBytes,
    volumes,
    ok: !settings.enabled || !short,
    tightest,
  };
};

// The one sentence shown to the user, in the tray, in the API error and in the activity log.
export const diskSpaceMessage = (report: DiskSpaceReport): string => {
  const volume = report.tightest;
  const free = volume?.freeBytes === null || volume === null ? "no readable volume" : `${formatGb(volume.freeBytes)} free`;
  const where = volume === null ? "disk" : `${volume.label.toLowerCase()} disk`;
  return (
    `Not started: ${where} has ${free}, and ${report.minFreeGb} GB is kept free. ` +
    "Free some space or lower the limit in Settings → Library files."
  );
};

// Thrown before a release is dismantled, so a full disk leaves it exactly as it was: no rows cleared,
// nothing sent to slskd, nothing for a later retry to pick up the pieces of.
export const requireFreeSpace = (db: DatabaseSync, dirs: DiskGuardDirs, read?: FreeSpaceReader): void => {
  const report = readDiskSpace(db, dirs, read);
  if (report.ok) return;
  throw new DownloadError(diskSpaceMessage(report), 507);
};
