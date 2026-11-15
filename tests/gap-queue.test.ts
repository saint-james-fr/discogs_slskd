import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createSchema, RELEASE_STATUS } from "../src/db/schema.ts";
import type { DownloadDeps } from "../src/downloads/deps.ts";
import { queueGapTracks } from "../src/releases/gap-queue.ts";
import { gapQueuePlanOf } from "../src/releases/gap-queue.ts";
import type { EnqueueBatchRequest } from "../src/slskd/types.ts";
import { createMemoryTelemetry } from "./helpers/memory-telemetry.ts";

const now = "2026-01-01T00:00:00.000Z";

describe("gapQueuePlanOf", () => {
  it("picks missing positions using planMix", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    const tracklist = JSON.stringify([
      { position: "A1", title: "One" },
      { position: "A2", title: "Two" },
    ]);
    db.prepare(
      "INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, tracklist, created_at, updated_at) VALUES (1, 'CAT', 'A', 'a', 'B', ?, ?, ?, ?)",
    ).run(RELEASE_STATUS.downloaded, tracklist, now, now);
    db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, 1)").run("/lib/01 One.flac");
    db.prepare(
      "INSERT INTO searches (release_id, slskd_search_id, query, state, response_count, started_at, finished_at) VALUES (1, 'seed', 'q', 'completed', 1, ?, ?)",
    ).run(now, now);
    db.prepare(
      "INSERT INTO candidates (id, release_id, search_id, peer_username, directory, file_count, total_bytes, quality_tier, score, match_strength, is_chosen, check_verdict, check_checked_files, check_suspect_files) VALUES (1, 1, 1, 'peer-a', '/x', 2, 1000, 'flac', 1, 'strong', 0, 'clean', 2, 0)",
    ).run();
    db.prepare(
      "INSERT INTO candidate_files (id, candidate_id, remote_filename, size, extension, bit_rate) VALUES (1, 1, '02 Two.flac', 500, 'flac', 1411), (2, 1, '01 One.flac', 500, 'flac', 1411)",
    ).run();

    const plan = gapQueuePlanOf(db, 1);
    expect(plan?.picks).toHaveLength(1);
    expect(plan?.picks[0]?.position).toBe("A2");
    expect(plan?.picks[0]?.fileId).toBe(1);
  });

  it("merges track-level hunts with a newer album hunt when filling gaps", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    const tracklist = JSON.stringify([
      { position: "A1", title: "One" },
      { position: "A2", title: "Two" },
    ]);
    db.prepare(
      "INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, tracklist, created_at, updated_at) VALUES (1, 'CAT', 'A', 'a', 'B', ?, ?, ?, ?)",
    ).run(RELEASE_STATUS.downloaded, tracklist, now, now);
    db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, 1)").run("/lib/01 One.flac");
    db.prepare(
      "INSERT INTO searches (release_id, slskd_search_id, query, state, response_count, started_at, finished_at) VALUES (1, 't1', 'A Two', 'completed', 1, ?, ?)",
    ).run(now, now);
    db.prepare(
      "INSERT INTO candidates (id, release_id, search_id, peer_username, directory, file_count, total_bytes, quality_tier, score, match_strength, is_chosen, check_verdict, check_checked_files, check_suspect_files) VALUES (1, 1, 1, 'peer-track', '/solo', 1, 500, 'flac', 1, 'strong', 0, 'clean', 1, 0)",
    ).run();
    db.prepare(
      "INSERT INTO candidate_files (id, candidate_id, remote_filename, size, extension, bit_rate) VALUES (1, 1, '02 Two.flac', 500, 'flac', 1411)",
    ).run();
    db.prepare(
      "INSERT INTO searches (release_id, slskd_search_id, query, state, response_count, started_at, finished_at) VALUES (1, 't2', 'A B', 'completed', 0, ?, ?)",
    ).run(now, now);

    const plan = gapQueuePlanOf(db, 1);
    expect(plan?.picks).toHaveLength(1);
    expect(plan?.picks[0]?.position).toBe("A2");
    expect(plan?.optionsByPosition.A2?.[0]?.username).toBe("peer-track");
  });
});

describe("queueGapTracks", () => {
  let tmp: string;

  afterEach(() => {
    if (tmp !== undefined) rmSync(tmp, { recursive: true, force: true });
  });

  it("queues picks from an older track hunt after a newer empty album hunt", async () => {
    tmp = mkdtempSync(join(tmpdir(), "gap-queue-"));
    for (const dir of ["downloads", "library"]) mkdirSync(join(tmp, dir), { recursive: true });

    const db = new DatabaseSync(":memory:");
    createSchema(db);
    const tracklist = JSON.stringify([
      { position: "A1", title: "One" },
      { position: "A2", title: "Two" },
    ]);
    db.prepare(
      "INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, tracklist, created_at, updated_at) VALUES (1, 'CAT', 'A', 'a', 'B', ?, ?, ?, ?)",
    ).run(RELEASE_STATUS.downloaded, tracklist, now, now);
    db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, 1)").run("/lib/01 One.flac");
    db.prepare(
      "INSERT INTO searches (release_id, slskd_search_id, query, state, response_count, started_at, finished_at) VALUES (1, 't1', 'A Two', 'completed', 1, ?, ?)",
    ).run(now, now);
    db.prepare(
      "INSERT INTO candidates (id, release_id, search_id, peer_username, directory, file_count, total_bytes, quality_tier, score, match_strength, is_chosen, check_verdict, check_checked_files, check_suspect_files) VALUES (1, 1, 1, 'peer-track', '/solo', 1, 500, 'flac', 1, 'strong', 0, 'clean', 1, 0)",
    ).run();
    db.prepare(
      "INSERT INTO candidate_files (id, candidate_id, remote_filename, size, extension, bit_rate) VALUES (1, 1, '02 Two.flac', 500, 'flac', 1411)",
    ).run();
    db.prepare(
      "INSERT INTO searches (release_id, slskd_search_id, query, state, response_count, started_at, finished_at) VALUES (1, 't2', 'A B', 'completed', 0, ?, ?)",
    ).run(now, now);

    const deps: DownloadDeps = {
      db,
      client: {
        enqueueBatch: vi.fn(async (request: EnqueueBatchRequest) => ({
          batch: {
            transfers: request.files.map((file, index) => ({ id: `xfer-${index}`, filename: file.filename })),
          },
          failures: null,
        })),
        getBatch: vi.fn(async () => null),
      } as never,
      telemetry: createMemoryTelemetry(),
      clock: { skippedUsernames: async () => [], remainingSkipMs: async () => 0 } as never,
      downloadsDir: join(tmp, "downloads"),
      libraryDir: join(tmp, "library"),
      freeSpace: () => ({ freeBytes: 500 * 1024 ** 3, totalBytes: 1000 * 1024 ** 3 }),
    };

    await expect(
      queueGapTracks(deps, 1, { positions: ["A2"], picks: [{ position: "A2", fileId: 1 }] }),
    ).resolves.toBeUndefined();
    expect(db.prepare("SELECT COUNT(*) AS n FROM downloads WHERE release_id = 1").get()).toEqual({ n: 1 });
  });
});
