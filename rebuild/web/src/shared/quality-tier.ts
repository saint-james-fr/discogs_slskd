import type { QualityTierDto, SourceFileDto } from "@/shared/ipc";

/** How a quality tier reads wherever it shows: preferences, candidates, the comparison. */
export const tierLabel = {
  wav: "WAV",
  flac: "FLAC",
  alac: "ALAC",
  mp3_320: "MP3 320",
  mp3_low: "MP3 below 320",
  other: "Any other format",
} as const satisfies Record<QualityTierDto, string>;

/** The fixed order the tier names are offered in, best first by default. */
export const TIERS = Object.keys(tierLabel) as QualityTierDto[];

/** Where a tier sits in the user's order. A tier missing from it sorts last, as it does on the server. */
export const tierRank = (order: readonly QualityTierDto[], tier: QualityTierDto): number => {
  const index = order.indexOf(tier);
  return index === -1 ? order.length : index;
};

/** Where a tier sits relative to the user's floor. No floor means nothing is held back. */
export type QualityBand = "above" | "at" | "below";

export const qualityBand = (
  order: readonly QualityTierDto[],
  tier: QualityTierDto,
  floor: QualityTierDto | null,
): QualityBand => {
  if (floor === null) {
    return "above";
  }
  const rank = tierRank(order, tier);
  const floorRank = tierRank(order, floor);
  if (rank < floorRank) {
    return "above";
  }
  return rank === floorRank ? "at" : "below";
};

/** The server's own cut for a high MP3, in kbps (slskd reports bitrates in kbps). */
const MP3_GOOD_KBPS = 320;

/**
 * The tier of one file, from the same rule the engine classifies with: FLAC/WAV/AIFF/ALAC by extension, MP3 by
 * bitrate, and everything else as `other` (m4a can be AAC or ALAC and the file list cannot tell).
 */
export const tierOfFile = (file: SourceFileDto | null | undefined): QualityTierDto => {
  if (!file) {
    return "other";
  }
  switch (file.extension.trim().toLowerCase()) {
    case "flac":
      return "flac";
    case "wav":
    case "aif":
    case "aiff":
      return "wav";
    case "alac":
      return "alac";
    case "mp3":
      if (file.bitRate === null) {
        return "other";
      }
      return file.bitRate >= MP3_GOOD_KBPS ? "mp3_320" : "mp3_low";
    default:
      return "other";
  }
};
