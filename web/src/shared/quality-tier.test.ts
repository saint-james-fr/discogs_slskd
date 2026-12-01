import { expect, it } from "vitest";

import type { SourceFileDto } from "@/shared/ipc";

import { TIERS, qualityBand, tierOfFile, tierRank } from "./quality-tier";

it("ranks a tier in the user's order", () => {
  expect(tierRank(TIERS, "wav")).toBe(0);
  expect(tierRank(TIERS, "flac")).toBe(1);
  expect(tierRank(TIERS, "mp3_low")).toBe(4);
  expect(tierRank(["flac", "mp3_320"], "wav")).toBe(2);
});

it("bands a tier against the floor: above, at, below", () => {
  expect(qualityBand(TIERS, "wav", "flac")).toBe("above");
  expect(qualityBand(TIERS, "flac", "flac")).toBe("at");
  expect(qualityBand(TIERS, "mp3_320", "flac")).toBe("below");
  expect(qualityBand(TIERS, "mp3_320", null)).toBe("above");
  // The order is the user's, not a fixed ladder.
  expect(qualityBand(["mp3_320", "flac"], "flac", "mp3_320")).toBe("below");
});

const file = (extension: string, bitRate: number | null = null): SourceFileDto => ({
  path: `Music\\Album\\01.${extension}`,
  size: 1,
  extension,
  bitRate,
  bitDepth: null,
  sampleRate: null,
  lengthSecs: 200,
});

it("reads a file's tier the way the engine does", () => {
  expect(tierOfFile(file("flac"))).toBe("flac");
  expect(tierOfFile(file("WAV"))).toBe("wav");
  expect(tierOfFile(file("aiff"))).toBe("wav");
  expect(tierOfFile(file("alac"))).toBe("alac");
  expect(tierOfFile(file("mp3", 320))).toBe("mp3_320");
  expect(tierOfFile(file("mp3", 192))).toBe("mp3_low");
  expect(tierOfFile(file("mp3", null))).toBe("other");
  expect(tierOfFile(file("m4a", 320))).toBe("other");
  expect(tierOfFile(null)).toBe("other");
});
