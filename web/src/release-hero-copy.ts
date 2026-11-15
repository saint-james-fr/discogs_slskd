import type { ReleaseDetail } from "../../src/releases/release-detail.ts";
import type { ReleaseTrackSpine } from "../../src/releases/track-alignment.ts";

export const releaseHeadingOf = (
  detail: ReleaseDetail | null,
  loadError: string | null,
  fallback = "Release",
): string => {
  const release = detail?.release;
  if (release !== undefined) return `${release.artist} — ${release.title}`;
  return loadError === null ? "Loading…" : fallback;
};

export const releaseMetaLine = (detail: ReleaseDetail | null): string => {
  const release = detail?.release;
  if (!release) return "";
  return [release.catalogNumber, release.label, release.format, release.releasedYear, release.country]
    .filter((part) => part !== null && part !== "" && part !== undefined)
    .join(" · ");
};

export const releaseConditionLine = (detail: ReleaseDetail | null): string => {
  const release = detail?.release;
  if (!release) return "";
  const grades = [
    release.mediaCondition === null ? null : `Media: ${release.mediaCondition}`,
    release.sleeveCondition === null ? null : `Sleeve: ${release.sleeveCondition}`,
  ].filter((part): part is string => part !== null);
  return grades.join(" · ");
};

export const libraryFolderNameOf = (detail: ReleaseDetail | null): string | null => {
  const path = detail?.release.libraryPath ?? null;
  if (path === null || path.trim() === "") return null;
  return path.split("/").filter((part) => part !== "").pop() ?? null;
};

export const releaseHasLibraryPath = (detail: ReleaseDetail | null): boolean =>
  libraryFolderNameOf(detail) !== null;

export const partialLibraryBannerVisible = (
  libraryFileCount: number,
  trackSpine: ReleaseTrackSpine | null,
): boolean => {
  if (libraryFileCount === 0) return false;
  if (trackSpine === null || trackSpine.rows.length === 0) return true;
  const rows = trackSpine.rows;
  const gaps = rows.filter((row) => row.kind === "acquisition_gap").length;
  const onDisc = rows.filter((row) => row.kind === "in_library").length;
  const all = rows.filter((row) => row.kind !== "skipped").length;
  if (gaps === 0 && onDisc >= all) return false;
  if (gaps > 0 && onDisc > 0) return false;
  return true;
};