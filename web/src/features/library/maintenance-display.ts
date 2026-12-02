/** User-facing paths and report labels — never dump absolute data-dir paths in the UI. */

import type { HealthRowDto } from "@/shared/ipc";
import type { PillTone } from "@/shared/ui/UiPill.vue";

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

export const maintenanceClassLabel = (cls: string): string =>
  cls.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());

export const maintenanceClassTone = (cls: string): PillTone => {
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

export const maintenanceRowIsName = (row: HealthRowDto) => row.class === "name_wrong";
export const maintenanceRowIsTag = (row: HealthRowDto) =>
  row.class === "tag_wrong" || row.class === "no_title_tag";

export const maintenanceAuditPresentation = (
  row: HealthRowDto,
  libraryRoot: string | undefined,
): { meta: string } => {
  const filePath = pathInLibrary(row.path, libraryRoot);
  const issue = maintenanceClassLabel(row.class);
  const parts = [`${row.position} · ${row.stored}`, issue];
  if (row.class === "name_wrong") {
    parts.push(row.file);
  } else if (row.class === "tag_wrong" || row.class === "title_wrong" || row.class === "no_title_tag") {
    const tagLine = row.tagTitle !== null && row.tagTitle !== "" ? `Tag: ${row.tagTitle}` : "No title tag";
    parts.push(tagLine);
  } else if (row.class === "missing_file" || row.class === "unreadable") {
    parts.push(filePath);
  }
  return { meta: parts.join(" · ") };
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
