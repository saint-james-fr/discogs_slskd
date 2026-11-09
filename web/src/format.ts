import type { CheckVerdict, FileVerdict } from "../../src/search/transcode-check.ts";

export const TIER_LABELS: Record<string, string> = {
  flac: "FLAC",
  wav: "WAV",
  alac: "ALAC",
  mp3_320: "MP3 320",
  mp3_low: "Low MP3",
  other: "Other",
};

// Worded as evidence, never as a verdict on the file.
export const CHECK_LABELS: Record<CheckVerdict, string> = {
  clean: "Size checks out",
  unverified: "Not verified",
  suspect: "Possible transcode",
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
