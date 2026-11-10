import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { createSchema, runDeferredSchemaRepairsSync } from "../src/db/schema.ts";
import { buildCandidates, type CandidateDraft } from "../src/search/group-candidates.ts";
import { compareCandidates, compareRankable, type RankableCandidate } from "../src/search/match.ts";
import {
  checkCandidate,
  checkFile,
  toCheckVerdict,
  type CheckableFile,
} from "../src/search/transcode-check.ts";
import type { SlskdFile, SlskdSearchResponse } from "../src/slskd/types.ts";

const FOUR_MINUTES = 240;

// A lossy file of `length` seconds whose size implies `kbps`.
const lossy = (kbps: number, advertised: number | null, length: number | null = FOUR_MINUTES): CheckableFile => ({
  extension: "mp3",
  size: (kbps * 1000 * (length ?? 0)) / 8,
  length,
  bitRate: advertised,
  bitDepth: null,
  sampleRate: null,
});

// A 16-bit 44.1 kHz FLAC of `length` seconds whose size implies `kbps`.
const flac = (kbps: number, length: number | null = FOUR_MINUTES): CheckableFile => ({
  extension: "flac",
  size: (kbps * 1000 * (length ?? 0)) / 8,
  length,
  bitRate: null,
  bitDepth: 16,
  sampleRate: 44100,
});

describe("checkFile", () => {
  it("passes a lossy file whose size matches its advertised bitrate", () => {
    expect(checkFile(lossy(320, 320))).toBe("ok");
  });

  it("contradicts a lossy file whose size is far below its advertised bitrate", () => {
    expect(checkFile(lossy(192, 320))).toBe("contradicted");
  });

  it("tolerates a moderate shortfall, because VBR averages do not match exactly", () => {
    expect(checkFile(lossy(256, 320))).toBe("ok");
  });

  it("leaves a lossy file unchecked when it is below 160 kbps or has no bitrate", () => {
    expect(checkFile(lossy(96, 128))).toBe("unchecked");
    expect(checkFile(lossy(320, null))).toBe("unchecked");
  });

  it("passes a lossless file with a normal compression ratio", () => {
    expect(checkFile(flac(800))).toBe("ok");
  });

  it("infers a lossy source for a lossless file that is far too small", () => {
    expect(checkFile(flac(192))).toBe("inferred");
  });

  it("leaves a lossless file unchecked when sample rate or bit depth is missing", () => {
    expect(checkFile({ ...flac(192), bitDepth: null })).toBe("unchecked");
  });

  it("leaves a file unchecked when it has no duration or is too short to judge", () => {
    expect(checkFile(lossy(192, 320, null))).toBe("unchecked");
    expect(checkFile(lossy(192, 320, 20))).toBe("unchecked");
  });
});

describe("checkCandidate", () => {
  it("is clean when every checked file fits its claim", () => {
    expect(checkCandidate([lossy(320, 320), lossy(318, 320), lossy(319, 320)])).toEqual({
      verdict: "clean",
      checkedFiles: 3,
      suspectFiles: 0,
    });
  });

  it("is suspect when even one lossy file contradicts its claim", () => {
    const result = checkCandidate([lossy(320, 320), lossy(320, 320), lossy(320, 320), lossy(320, 320), lossy(192, 320)]);
    expect(result).toEqual({ verdict: "suspect", checkedFiles: 5, suspectFiles: 1 });
  });

  it("does not call lossless files suspect on size alone: it is unverified, with the flagged count", () => {
    // Quiet music compresses well, so a small FLAC is a question, not proof of a transcode.
    expect(checkCandidate([flac(192), flac(192), flac(800)])).toEqual({
      verdict: "unverified",
      checkedFiles: 3,
      suspectFiles: 2,
    });
  });

  it("is never clean while any lossless file is flagged", () => {
    expect(checkCandidate([flac(192), flac(800), flac(800), flac(800), flac(800)]).verdict).toBe("unverified");
  });

  it("is unverified when no file can be checked", () => {
    expect(checkCandidate([lossy(320, null), lossy(320, 320, null)])).toEqual({
      verdict: "unverified",
      checkedFiles: 0,
      suspectFiles: 0,
    });
  });

  it("is unverified when only a small part of the folder can be checked", () => {
    const files = [lossy(320, 320), lossy(320, 320), ...Array.from({ length: 8 }, () => lossy(320, null))];
    expect(checkCandidate(files).verdict).toBe("unverified");
  });

  it("maps rows written before the check existed to unverified", () => {
    expect(toCheckVerdict(null)).toBe("unverified");
    expect(toCheckVerdict("clean")).toBe("clean");
    expect(toCheckVerdict("suspect")).toBe("suspect");
  });
});

describe("ranking with the check", () => {
  const candidate = (overrides: Partial<RankableCandidate>): RankableCandidate => ({
    tier: "flac",
    check: "clean",
    score: 1,
    fileCount: 4,
    uploadSpeed: 100,
    hasFreeUploadSlot: true,
    queueLength: 0,
    ...overrides,
  });

  it("ranks a suspect FLAC below a clean MP3 320", () => {
    const fakeFlac = candidate({ tier: "flac", check: "suspect" });
    const realMp3 = candidate({ tier: "mp3_320", check: "clean" });
    expect(compareRankable(realMp3, fakeFlac)).toBeLessThan(0);
  });

  it("keeps quality order among candidates that are not suspect", () => {
    const unverifiedFlac = candidate({ tier: "flac", check: "unverified" });
    const cleanMp3 = candidate({ tier: "mp3_320", check: "clean" });
    expect(compareRankable(unverifiedFlac, cleanMp3)).toBeLessThan(0);
  });

  it("prefers a verified size over an unverified one at the same tier", () => {
    const unverified = candidate({ tier: "mp3_320", check: "unverified", score: 2 });
    const clean = candidate({ tier: "mp3_320", check: "clean", score: 1 });
    expect(compareRankable(clean, unverified)).toBeLessThan(0);
  });

  it("orders suspect drafts last when built from real search responses", () => {
    const file = (overrides: Partial<SlskdFile> & { filename: string }): SlskdFile => ({
      size: 0,
      extension: "",
      bitRate: null,
      bitDepth: null,
      sampleRate: null,
      length: null,
      isLocked: false,
      ...overrides,
    });
    const response = (username: string, files: SlskdFile[]): SlskdSearchResponse => ({
      username,
      token: 1,
      files,
      lockedFiles: [],
      hasFreeUploadSlot: true,
      queueLength: 0,
      uploadSpeed: 500,
    });

    // Claims 320 kbps, but the bytes only carry 192 kbps.
    const fakeMp3Files = [1, 2].map((n) =>
      file({ filename: `Music\\Artist\\Album\\0${n}.mp3`, extension: "mp3", size: 5_760_000, length: 240, bitRate: 320 }),
    );
    const realMp3Files = [1, 2].map((n) =>
      file({ filename: `Music\\Artist\\Album\\0${n}.mp3`, extension: "mp3", size: 9_600_000, length: 240, bitRate: 320 }),
    );
    const drafts: CandidateDraft[] = buildCandidates([
      response("fake", fakeMp3Files),
      response("real", realMp3Files),
    ]);
    const ordered = drafts
      .map((draft) => ({ draft, score: 1, matchStrength: "strict" }))
      .sort(compareCandidates)
      .map((entry) => entry.draft.username);

    expect(ordered).toEqual(["real", "fake"]);
  });
});

describe("verdicts stored on candidates", () => {
  it("are computed from stored file fields on every startup, so a stale verdict is corrected", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    // The fixture has no search or release rows. Only the stored file fields matter here.
    db.exec("PRAGMA foreign_keys = OFF;");
    const candidate = Number(
      db
        .prepare(
          "INSERT INTO candidates (search_id, release_id, peer_username, directory, file_count, total_bytes, quality_tier, score, match_strength) VALUES (1, 1, 'peer', 'dir', 1, 1, 'flac', 1, 'strict')",
        )
        .run().lastInsertRowid,
    );
    db.prepare(
      "INSERT INTO candidate_files (candidate_id, remote_filename, size, extension, length, bit_depth, sample_rate) VALUES (?, 'dir\\01.flac', 5760000, 'flac', 240, 16, 44100)",
    ).run(candidate);

    createSchema(db);
    runDeferredSchemaRepairsSync(db);

    const row = db
      .prepare("SELECT check_verdict, check_checked_files, check_suspect_files FROM candidates WHERE id = ?")
      .get(candidate) as { check_verdict: string; check_checked_files: number; check_suspect_files: number };
    // A small lossless file is flagged, but on its own it stays unverified.
    expect(row).toEqual({ check_verdict: "unverified", check_checked_files: 1, check_suspect_files: 1 });

    db.prepare("UPDATE candidates SET check_verdict = 'clean' WHERE id = ?").run(candidate);
    createSchema(db);
    runDeferredSchemaRepairsSync(db);
    expect(
      (db.prepare("SELECT check_verdict FROM candidates WHERE id = ?").get(candidate) as { check_verdict: string })
        .check_verdict,
    ).toBe("unverified");
    db.close();
  });
});
