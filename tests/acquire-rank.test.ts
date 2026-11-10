import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { createSchema } from "../src/db/schema.ts";
import { sortCandidatesForAcquire, trackCoverageCount } from "../src/search/acquire-rank.ts";
import { DEFAULT_TIER_ORDER } from "../src/search/audio.ts";
import type { CandidateRow } from "../src/search/ranked-candidates.ts";
import { rankedCandidateRows } from "../src/search/ranked-candidates.ts";

const row = (overrides: Partial<CandidateRow>): CandidateRow => ({
  id: 1,
  peer_username: "peer",
  directory: "Music\\Artist\\Album",
  file_count: 4,
  total_bytes: 1000,
  quality_tier: "flac",
  upload_speed: 100,
  free_upload_slots: 1,
  queue_length: 0,
  score: 1,
  match_strength: "strict",
  is_chosen: 0,
  check_verdict: "clean",
  check_checked_files: 4,
  check_suspect_files: 0,
  ...overrides,
});

describe("acquire ranking", () => {
  it("prefers a full FLAC folder over a one-file WAV when the tracklist is known", () => {
    const tracklist = Array.from({ length: 8 }, (_, index) => ({
      position: String(index + 1),
      title: `Track ${index + 1}`,
    }));
    const wav = row({ id: 1, quality_tier: "wav", file_count: 1 });
    const flac = row({ id: 2, quality_tier: "flac", file_count: 10 });
    const wavFiles = ["01 Track 1.wav"];
    const flacFiles = Array.from({ length: 8 }, (_, index) => `0${index + 1} Track ${index + 1}.flac`);
    const ranked = sortCandidatesForAcquire(
      [wav, flac],
      tracklist,
      new Map([
        [1, wavFiles],
        [2, flacFiles],
      ]),
      DEFAULT_TIER_ORDER,
      null,
    );
    expect(ranked[0]?.id).toBe(2);
    expect(trackCoverageCount(tracklist, wavFiles)).toBe(1);
    expect(trackCoverageCount(tracklist, flacFiles)).toBe(8);
  });

  it("wires through rankedCandidateRows on a seeded release", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    const now = "2026-11-10T12:00:00.000Z";
    const tracklist = JSON.stringify(Array.from({ length: 8 }, (_, index) => ({ position: String(index + 1), title: `T${index + 1}` })));
    db.prepare(
      "INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, created_at, updated_at, tracklist) VALUES (1, 'CAT', 'G', 'g', 'EP', 'candidates_found', ?, ?, ?)",
    ).run(now, now, tracklist);
    db.prepare(
      "INSERT INTO searches (id, release_id, slskd_search_id, query, state, response_count, started_at) VALUES (1, 1, 'x', 'g ep', 'completed', 2, ?)",
    ).run(now);
    db.prepare(
      `INSERT INTO candidates (id, search_id, release_id, peer_username, directory, file_count, total_bytes, quality_tier, score, match_strength, check_verdict)
       VALUES (1, 1, 1, 'frag', 'Music\\\\frag', 1, 100, 'wav', 1, 'strict', 'clean')`,
    ).run();
    db.prepare(
      `INSERT INTO candidates (id, search_id, release_id, peer_username, directory, file_count, total_bytes, quality_tier, score, match_strength, check_verdict)
       VALUES (2, 1, 1, 'full', 'Music\\\\full', 8, 1000, 'flac', 1, 'strict', 'clean')`,
    ).run();
    db.prepare("INSERT INTO candidate_files (candidate_id, remote_filename, size, extension) VALUES (1, '01.wav', 100, 'wav')").run();
    for (let index = 1; index <= 8; index += 1) {
      db.prepare("INSERT INTO candidate_files (candidate_id, remote_filename, size, extension) VALUES (2, ?, 100, 'flac')").run(
        `0${index} T${index}.flac`,
      );
    }
    const ranked = rankedCandidateRows(db, 1, 1);
    expect(ranked[0]?.peer_username).toBe("full");
  });
});
