import type { QualityTierDto } from "@/shared/ipc";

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
