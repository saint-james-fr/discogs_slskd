import type { SlskdFile } from "../slskd/types.ts";

// Lower rank is better. Ranking uses these values, so a new tier must be added here and in QualityTier.
export const QUALITY_TIERS = {
  wav: 1,
  flac: 2,
  alac: 3,
  mp3_320: 4,
  mp3_low: 5,
  other: 6,
} as const;

export type QualityTier = keyof typeof QUALITY_TIERS;

// How a tier is named wherever it is shown. Kept beside the tiers so a new one cannot be added without a name.
export const TIER_LABELS: Record<QualityTier, string> = {
  wav: "WAV",
  flac: "FLAC",
  alac: "ALAC",
  mp3_320: "MP3 320",
  mp3_low: "Low MP3",
  other: "Other",
};

export const tierLabelOf = (tier: string): string => TIER_LABELS[tier as QualityTier] ?? tier;

// The built-in preference, best first. Settings can put these in another order.
export const DEFAULT_TIER_ORDER: readonly QualityTier[] = Object.keys(QUALITY_TIERS) as QualityTier[];

export const isQualityTier = (value: unknown): value is QualityTier =>
  typeof value === "string" && Object.hasOwn(QUALITY_TIERS, value);

// Position of a tier in a preference order. A tier missing from the order sorts last.
export const tierRank = (order: readonly QualityTier[], tier: QualityTier): number => {
  const at = order.indexOf(tier);
  return at === -1 ? order.length : at;
};

// True when the tier sits below the floor in that order. A null floor flags nothing.
export const isBelowFloor = (
  order: readonly QualityTier[],
  tier: QualityTier,
  floor: QualityTier | null,
): boolean => floor !== null && tierRank(order, tier) > tierRank(order, floor);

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

// slskd reports one average bitrate per file and cannot tell CBR from VBR (see LOSSY_FLOOR in transcode-check.ts).
// A VBR V0 rip averages 220-280 kbps across its tracks, so a 320-only threshold filed real V0 albums under "low" and
// a 320 floor then refused to send them unattended. 220 kbps is the floor of a genuine V1 encode, well above the
// 128-192 kbps most "low" folders actually hold.
export const MP3_GOOD_KBPS = 220;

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
      return file.bitRate >= MP3_GOOD_KBPS ? "mp3_320" : "mp3_low";
    default:
      // m4a can hold AAC or ALAC and is not distinguishable from the file list, so it ranks as other.
      return "other";
  }
};
