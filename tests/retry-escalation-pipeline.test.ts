/**
 * Service-layer behavioral tests for auto-retry → escalation → bulk retry.
 * HTTP routes live in retry-escalation-api.test.ts; shared wiring in tests/helpers/retry-harness.ts.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { autoRetryFailedReleases } from "../src/downloads/auto-retry.ts";
import { retryReleases } from "../src/downloads/bulk-downloads.ts";
import {
  finishEscalationAfterSearch,
  queueEscalationSearch,
  repairEscalationBlockers,
} from "../src/downloads/post-retry-escalation.ts";
import { runDownloadStartupRepairs } from "../src/downloads/startup-repairs.ts";
import {
  MAX_AUTO_RETRY_ATTEMPTS,
  saveAutoRetrySettings,
} from "../src/settings/auto-retry-settings.ts";
import { createRetryHarness, type RetryHarness } from "./helpers/retry-harness.ts";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("retry and escalation pipeline", () => {
  let harness: RetryHarness;

  beforeEach(async () => {
    harness = await createRetryHarness();
  });

  afterEach(async () => {
    await harness.teardown();
  });

  it("does not burn an auto-retry attempt when the peer is on the offline skip list", async () => {
    saveAutoRetrySettings(harness.db, { enabled: true, minutes: 30 });
    const { releaseId } = await harness.failOneTrack();
    const batches = harness.fake.enqueued.length;

    await harness.clock.skipPeer("peer-a", 60_000);
    harness.backdate(releaseId, 31);
    await harness.downloads.pollOnce();

    expect(harness.fake.enqueued).toHaveLength(batches);
    const attempts = (
      harness.db.prepare("SELECT auto_retry_count FROM releases WHERE release_id = ?").get(releaseId) as {
        auto_retry_count: number;
      }
    ).auto_retry_count;
    expect(attempts).toBe(0);
  });

  it("exhaust → discogs tracklist → hunt → re-queues only the missing track", async () => {
    saveAutoRetrySettings(harness.db, { enabled: true, minutes: 30, escalateOnExhaust: true });
    const { releaseId, failing } = await harness.failOneTrack();
    expect(harness.storedTracklist(releaseId)).toBeNull();

    const enqueuedBefore = harness.fake.enqueued.length;
    harness.db.prepare("UPDATE releases SET auto_retry_count = ?, auto_retried_at = updated_at WHERE release_id = ?").run(
      MAX_AUTO_RETRY_ATTEMPTS,
      releaseId,
    );

    await harness.downloads.pollOnce();

    expect(harness.discogs.fetchReleaseCalls).toEqual([releaseId]);
    expect(harness.storedTracklist(releaseId)?.length).toBeGreaterThan(0);

    await harness.waitForSearch(releaseId);
    expect(harness.releaseStatus(releaseId)).not.toBe("no_good_match");

    const escalatedBatch = harness.fake.enqueued.slice(enqueuedBefore).find((batch) => batch.files.includes(failing));
    expect(escalatedBatch?.files).toEqual([failing]);

    const row = harness.db
      .prepare("SELECT escalation_at FROM releases WHERE release_id = ?")
      .get(releaseId) as { escalation_at: string | null };
    expect(row.escalation_at).not.toBeNull();

    harness.fake.failingFiles.delete(failing);
    for (let tick = 0; tick < 40; tick += 1) {
      await harness.downloads.pollOnce();
      if (harness.releaseStatus(releaseId) === "downloaded") break;
      await sleep(20);
    }
    expect(harness.releaseStatus(releaseId)).toBe("downloaded");
  });

  it("leaves escalation_at null when the post-exhaust hunt finds nothing", async () => {
    const { releaseId } = await harness.failOneTrack();
    harness.db.prepare("UPDATE releases SET escalation_pending = 1 WHERE release_id = ?").run(releaseId);

    await finishEscalationAfterSearch(harness.downloadDeps, releaseId, "no_good_match");

    const row = harness.db
      .prepare("SELECT escalation_at, status FROM releases WHERE release_id = ?")
      .get(releaseId) as { escalation_at: string | null; status: string };
    expect(row.escalation_at).toBeNull();
    expect(row.status).toBe("failed");
  });

  it("bulk retry on no_good_match fetches discogs before starting a hunt", async () => {
    const releaseId = harness.firstReleaseId();
    harness.db.prepare("UPDATE releases SET status = 'no_good_match' WHERE release_id = ?").run(releaseId);

    const result = await retryReleases(
      harness.db,
      harness.downloads,
      harness.runner,
      [releaseId],
      harness.discogs,
    );

    expect(result).toEqual({ redownloading: 0, searching: 1, skipped: [] });
    expect(harness.discogs.fetchReleaseCalls).toEqual([releaseId]);
    expect(harness.storedTracklist(releaseId)?.length).toBeGreaterThan(0);
    await harness.waitForSearch(releaseId);
    expect(harness.releaseStatus(releaseId)).toBe("candidates_found");
  });

  it("runDownloadStartupRepairs raises interval and clears stale escalation locks", async () => {
    saveAutoRetrySettings(harness.db, { minutes: 5 });
    const { releaseId } = await harness.failOneTrack();
    harness.db.prepare("UPDATE releases SET escalation_at = ?, status = ? WHERE release_id = ?").run(
      new Date().toISOString(),
      "no_good_match",
      releaseId,
    );

    const repairs = runDownloadStartupRepairs(harness.db);
    expect(repairs.intervalRaised).toBe(true);
    expect(repairs.unblockedEscalations).toBe(1);
  });

  it("auto-retry exhaust hook queues escalation search", async () => {
    saveAutoRetrySettings(harness.db, { enabled: true, minutes: 30, escalateOnExhaust: true });
    const { releaseId } = await harness.failOneTrack();
    let exhausted: number | null = null;

    harness.db.prepare("UPDATE releases SET auto_retry_count = ? WHERE release_id = ?").run(
      MAX_AUTO_RETRY_ATTEMPTS,
      releaseId,
    );

    await autoRetryFailedReleases(
      harness.db,
      async () => ({ heldForSkippedPeers: 0 }),
      async (id) => {
        exhausted = id;
        await queueEscalationSearch(harness.db, harness.runner, id, harness.discogs);
      },
    );

    expect(exhausted).toBe(releaseId);
    const pending = (
      harness.db.prepare("SELECT escalation_pending FROM releases WHERE release_id = ?").get(releaseId) as {
        escalation_pending: number;
      }
    ).escalation_pending;
    expect(pending).toBe(1);
    await harness.waitForSearch(releaseId);
  });
});
