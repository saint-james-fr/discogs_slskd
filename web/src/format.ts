import { TIER_LABELS, tierLabelOf } from "../../src/search/audio.ts";
import { userFacingFailure } from "../../src/releases/failure-reason.ts";
import type { CheckVerdict, FileVerdict } from "../../src/search/transcode-check.ts";

export { TIER_LABELS, tierLabelOf };

// Thrown errors reach labels and banners as-is unless they are cleaned first. The server sometimes still names
// hosts or HTTP; this is the one place the UI normalises them before the reader sees them.
export const errorMessageFor = (error: unknown, fallback = "Something went wrong."): string =>
  error instanceof Error ? userFacingFailure(error.message) : fallback;

export const TRANSIENT_NOTICE =
  /could not reach the app|failed to fetch|networkerror|load failed|something went wrong/i;

/** Drop a contextual notice when the shell already shows the same connectivity failure. */
export const duplicateShellNotice = (notice: string | null, shell: string | null): boolean => {
  if (notice === null || shell === null) return false;
  if (notice === shell) return true;
  return TRANSIENT_NOTICE.test(notice) && TRANSIENT_NOTICE.test(shell);
};

// Worded as evidence, never as a verdict on the file.
export const CHECK_LABELS: Record<CheckVerdict, string> = {
  clean: "Looks genuine",
  unverified: "Unchecked",
  suspect: "Possibly re-encoded",
};

// The same for one file. A small lossless file is a question, not an accusation, so it is worded softer.
export const FILE_CHECK_LABELS: Record<FileVerdict, string> = {
  ok: "",
  inferred: "small for lossless",
  unchecked: "",
  contradicted: "size too small for its bitrate",
};

export const formatBytes = (bytes: number): string => {
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
};

// Seconds as "45 s", "3 min" or "1 h 05 min".
export const formatDuration = (seconds: number): string => {
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return `${hours} h ${String(minutes % 60).padStart(2, "0")} min`;
};

// slskd reports upload speed in bytes per second.
export const formatSpeed = (bytesPerSecond: number): string => {
  if (bytesPerSecond <= 0) return "no speed";
  if (bytesPerSecond < 1024 * 1024) return `${Math.round(bytesPerSecond / 1024)} KB/s`;
  return `${(bytesPerSecond / (1024 * 1024)).toFixed(1)} MB/s`;
};

// A candidate's own line: "12 files" for a folder, or the file name for a single track, where "1 files" reads wrong
// and hides the one thing that identifies it.
export const candidateLabel = (candidate: { folderName: string; fileCount: number; files: { name: string }[] }): string =>
  candidate.fileCount === 1
    ? (candidate.files[0]?.name ?? candidate.folderName)
    : candidate.folderName;

// "12 files", "one file".
export const candidateFileCount = (fileCount: number): string =>
  fileCount === 1 ? "1 file" : `${fileCount} files`;
