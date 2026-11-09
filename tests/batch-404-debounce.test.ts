import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createSchema, DOWNLOAD_STATE } from "../src/db/schema.ts";
import {
  BATCH_404_FAIL_AFTER,
  batch404ShouldFail,
  resetBatch404DebounceForTests,
} from "../src/downloads/batch-404-debounce.ts";
import { pollDownloads } from "../src/downloads/poll-downloads.ts";
import { SlskdError } from "../src/slskd/client.ts";
import type { SlskdClient } from "../src/slskd/client.ts";
import { createMemoryTelemetry } from "./helpers/memory-telemetry.ts";

describe("batch404ShouldFail", () => {
  afterEach(() => resetBatch404DebounceForTests());

  it(`fails only after ${BATCH_404_FAIL_AFTER} misses for the same batch`, () => {
    const id = "batch-a";
    for (let attempt = 0; attempt < BATCH_404_FAIL_AFTER - 1; attempt += 1) {
      expect(batch404ShouldFail(id)).toBe(false);
    }
    expect(batch404ShouldFail(id)).toBe(true);
  });
});

describe("pollDownloads batch 404", () => {
  let db: DatabaseSync;
  let tmp: string;

  beforeEach(() => {
    resetBatch404DebounceForTests();
    tmp = mkdtempSync(join(tmpdir(), "batch-404-"));
    db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
    db.exec(`
      INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, created_at, updated_at, in_collection)
      VALUES (1, 'X', 'A', 'A', 'Album', 'downloading', '2026-01-01', '2026-01-01', 1);
      INSERT INTO searches (id, release_id, slskd_search_id, query, state, started_at, finished_at)
      VALUES (1, 1, 's', 'q', 'completed', '2026-01-01', '2026-01-01');
      INSERT INTO candidates (id, search_id, release_id, peer_username, directory, file_count, total_bytes, quality_tier, score, match_strength)
      VALUES (1, 1, 1, 'peer', 'dir', 1, 100, 'flac', 1, 'album');
      INSERT INTO candidate_files (id, candidate_id, remote_filename, size, extension)
      VALUES (10, 1, 'dir/01.flac', 100, 'flac');
      INSERT INTO downloads (id, release_id, candidate_file_id, state, slskd_batch_id, transfer_id, updated_at)
      VALUES (1, 1, 10, 'downloading', 'lost-batch', 'tx-1', '2026-01-01');
    `);
  });

  afterEach(() => {
    db.close();
    rmSync(tmp, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  const client404 = (): SlskdClient =>
    ({
      getBatch: async () => {
        throw new SlskdError("not found", 404);
      },
    }) as unknown as SlskdClient;

  it("keeps rows alive through transient batch 404s", async () => {
    const deps = {
      db,
      client: client404(),
      telemetry: createMemoryTelemetry(),
      downloadsDir: join(tmp, "dl"),
      libraryDir: join(tmp, "lib"),
    };
    for (let poll = 0; poll < BATCH_404_FAIL_AFTER - 1; poll += 1) {
      await pollDownloads(deps);
      expect((db.prepare("SELECT state FROM downloads WHERE id = 1").get() as { state: string }).state).toBe(
        DOWNLOAD_STATE.downloading,
      );
    }
    await pollDownloads(deps);
    expect((db.prepare("SELECT state FROM downloads WHERE id = 1").get() as { state: string }).state).toBe(
      DOWNLOAD_STATE.failed,
    );
  });
});
