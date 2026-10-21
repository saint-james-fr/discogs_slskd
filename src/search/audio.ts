import type { SlskdFile } from "../slskd/types.ts";

// Lower rank is better. Ranking uses these values, so a new tier must be added here and in QualityTier.
export const QUALITY_TIERS = {
  flac: 1,
  wav: 2,
  alac: 3,
  mp3_320: 4,
  mp3_low: 5,
  other: 6,
} as const;

export type QualityTier = keyof typeof QUALITY_TIERS;

export const AUDIO_EXTENSIONS: ReadonlySet<string> = new Set([
  "flac",
  "wav",
  "aif",
  "aiff",
  "alac",
  "mp3",
  "m4a",
  "ogg",
  "opus",
  "aac",
  "wma",
]);

const baseNameOf = (filename: string): string => filename.split(/[\\/]/).pop() ?? "";

// slskd sometimes reports an empty extension, so the filename is the fallback.
export const extensionOf = (file: Pick<SlskdFile, "filename" | "extension">): string => {
  const declared = file.extension.trim().replace(/^\./, "").toLowerCase();
  if (declared !== "") return declared;
  const name = baseNameOf(file.filename);
  const dot = name.lastIndexOf(".");
  return dot === -1 ? "" : name.slice(dot + 1).toLowerCase();
};

// Returns the quality tier for an audio file, or null for non-audio files (covers, logs, cue sheets).
export const classifyAudio = (
  file: Pick<SlskdFile, "filename" | "extension" | "bitRate">,
): QualityTier | null => {
  const extension = extensionOf(file);
  if (!AUDIO_EXTENSIONS.has(extension)) return null;
  switch (extension) {
    case "flac":
      return "flac";
    case "wav":
    case "aif":
    case "aiff":
      return "wav";
    case "alac":
      return "alac";
    case "mp3":
      // An MP3 with no bitrate reported stays "other": we cannot tell how good it is.
      if (file.bitRate === null) return "other";
      return file.bitRate >= 320 ? "mp3_320" : "mp3_low";
    default:
      // m4a can hold AAC or ALAC and is not distinguishable from the file list, so it ranks as other.
      return "other";
  }
};
