import { expect, it } from "vitest";

import type { SourceFileDto } from "@/shared/ipc";

import { fileQuality } from "./file-quality";

const file = (overrides: Partial<SourceFileDto> = {}): SourceFileDto => ({
  path: "Music\\Album\\01.flac",
  size: 1,
  extension: "flac",
  bitRate: null,
  bitDepth: 16,
  sampleRate: 44_100,
  lengthSecs: 200,
  ...overrides,
});

it("reads a lossless file's depth and rate", () => {
  expect(fileQuality(file())).toBe("FLAC 16/44");
  expect(fileQuality(file({ bitDepth: 24, sampleRate: 96_000 }))).toBe("FLAC 24/96");
});

it("falls back to the extension when the peer sent no detail", () => {
  expect(fileQuality(file({ bitDepth: null, sampleRate: null }))).toBe("FLAC");
});

it("reads a lossy file's bitrate", () => {
  expect(fileQuality(file({ extension: "mp3", bitRate: 320_000, bitDepth: null, sampleRate: null }))).toBe(
    "MP3 320",
  );
  expect(fileQuality(file({ extension: "mp3", bitRate: null, bitDepth: null, sampleRate: null }))).toBe(
    "MP3",
  );
});

it("says nothing when there is no file", () => {
  expect(fileQuality(null)).toBe("—");
  expect(fileQuality(file({ extension: "  " }))).toBe("—");
});
