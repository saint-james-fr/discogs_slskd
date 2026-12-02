/** User-facing paths and report labels — never dump absolute data-dir paths in the UI. */

import type { HealthRowDto } from "@/shared/ipc";

type MaintenancePillTone = "bad" | "warn";

export const pathFileName = (path: string): string => path.split(/[/\\]/).pop() ?? path;

export const reportStemFromPath = (path: string): string => {
  const name = pathFileName(path);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
};

export const deletePlanLine = (count: number): string =>
  count === 0
    ? "No extra copies flagged for deletion."
    : count === 1
      ? "Delete 1 extra copy the scan listed."
      : `Delete ${String(count)} extra copies the scan listed.`;

export const retagPlanLine = (count: number): string =>
  count === 0
    ? "No tag fixes in this plan."
    : count === 1
      ? "Retag 1 file to match the catalog."
      : `Retag up to ${String(count)} files to match the catalog.`;

const auditRowPillTone = (cls: string): MaintenancePillTone => {
  switch (cls) {
    case "name_wrong":
    case "tag_wrong":
    case "no_title_tag":
    case "title_wrong":
      return "bad";
    default:
      return "warn";
  }
};

const classLabel = (cls: string): string =>
  cls.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());

export const maintenanceAuditPresentation = (
  row: HealthRowDto,
  libraryRoot: string | undefined,
): {
  title: string;
  meta: string;
  stateHeadline: string;
  stateDetail: string;
  stateTone: MaintenancePillTone;
} => {
  const tagLine = row.tagTitle !== null && row.tagTitle !== "" ? `Tag: ${row.tagTitle}` : "No title tag";
  const filePath = pathInLibrary(row.path, libraryRoot);
  const stateDetail =
    row.class === "name_wrong"
      ? row.file
      : row.class === "missing_file" || row.class === "unreadable"
        ? filePath
        : `${tagLine} · ${filePath}`;
  const stateTone = auditRowPillTone(row.class);
  return {
    title: `${row.artist} — ${row.album}`,
    meta: `${row.position} · ${row.stored}`,
    stateHeadline: classLabel(row.class),
    stateDetail,
    stateTone,
  };
};

/** Relative to the library root when possible; otherwise just the file name. */
export const pathInLibrary = (path: string, libraryRoot: string | undefined): string => {
  if (libraryRoot === undefined || libraryRoot === "") {
    return pathFileName(path);
  }
  const norm = (value: string) => value.replace(/\\/g, "/");
  const root = norm(libraryRoot).replace(/\/$/, "");
  const full = norm(path);
  if (full.startsWith(`${root}/`)) {
    return full.slice(root.length + 1);
  }
  return pathFileName(path);
};
