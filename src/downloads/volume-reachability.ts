import { dirname } from "node:path";

import { statfsFreeSpace as defaultRead, type FreeSpaceReader } from "./disk-guard.ts";
import { DownloadError } from "./queue-downloads.ts";

export type VolumePathId = "downloads" | "incomplete" | "library";

export type VolumePath = {
  id: VolumePathId;
  label: string;
  path: string;
  reachable: boolean;
};

export type VolumePaths = {
  downloadsDir: string;
  incompleteDir?: string;
  libraryDir: string;
};

export type VolumeReachabilityReport = {
  paths: VolumePath[];
  ok: boolean;
};

const PATH_SPECS: readonly { id: VolumePathId; label: string; key: keyof VolumePaths }[] = [
  { id: "downloads", label: "Downloads", key: "downloadsDir" },
  { id: "incomplete", label: "Incomplete", key: "incompleteDir" },
  { id: "library", label: "Library", key: "libraryDir" },
];

const canStat = (read: FreeSpaceReader, path: string): boolean => read(path) !== null;

// The library folder is created on the first finished album; only its parent volume has to be up.
const libraryReachable = (read: FreeSpaceReader, path: string): boolean => {
  if (canStat(read, path)) return true;
  const parent = dirname(path);
  return parent !== path && canStat(read, parent);
};

const pathReachable = (read: FreeSpaceReader, id: VolumePathId, path: string): boolean => {
  if (path.trim() === "") return true;
  if (id === "library") return libraryReachable(read, path);
  return canStat(read, path);
};

export const readVolumeReachability = (
  dirs: VolumePaths,
  read: FreeSpaceReader = defaultRead,
): VolumeReachabilityReport => {
  const paths: VolumePath[] = [];
  for (const spec of PATH_SPECS) {
    const path = (dirs[spec.key] ?? "").trim();
    if (spec.id === "incomplete" && path === "") continue;
    paths.push({
      id: spec.id,
      label: spec.label,
      path,
      reachable: pathReachable(read, spec.id, path),
    });
  }
  return { paths, ok: paths.every((entry) => entry.reachable) };
};

export const volumeOutageMessage = (report: VolumeReachabilityReport): string => {
  const names = report.paths.filter((entry) => !entry.reachable).map((entry) => entry.label.toLowerCase());
  if (names.length === 0) return "A library or download folder could not be read.";
  const list =
    names.length === 1
      ? names[0]
      : names.length === 2
        ? `${names[0]} and ${names[1]}`
        : `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`;
  return `Paused: the ${list} folder could not be read (volume unmounted or offline). Mount it or fix the path in Settings, then downloads resume on their own.`;
};

export const requireReachableVolumes = (dirs: VolumePaths, read?: FreeSpaceReader): void => {
  const report = readVolumeReachability(dirs, read);
  if (report.ok) return;
  throw new DownloadError(volumeOutageMessage(report), 503);
};
