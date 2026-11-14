/**
 * HTTP integration for retry, bulk lanes, auto-retry settings, and startup repairs.
 * Uses `createRetryHarness` — same collaborators as production `server.ts` (minus the listen loop).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.ts";
import { runDownloadStartupRepairs } from "../src/downloads/startup-repairs.ts";
import { saveAutoRetrySettings } from "../src/settings/auto-retry-settings.ts";
import { createRetryHarness, type RetryHarness } from "./helpers/retry-harness.ts";

type App = ReturnType<typeof buildApp>;

describe("retry and escalation over HTTP", () => {
  let harness: RetryHarness;
  let app: App;

  beforeEach(async () => {
    harness = await createRetryHarness();
    app = buildApp(harness.db, {
      config: harness.config,
      batchRunner: harness.runner,
      downloadService: harness.downloads,
      bulkWorkRunner: harness.bulkWork,
      telemetry: harness.telemetry,
      clock: harness.clock,
      discogsClient: harness.discogs,
      freeSpace: harness.freeSpace,
    });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    await harness.teardown();
  });

  it("POST /api/releases/:id/retry re-queues failed download files", async () => {
    const { releaseId, failing } = await harness.failOneTrack();
    harness.fake.failingFiles.clear();

    const response = await app.inject({ method: "POST", url: `/api/releases/${releaseId}/retry` });
    expect(response.statusCode).toBe(202);
    await harness.downloads.pollOnce();

    const last = harness.fake.enqueued.at(-1);
    expect(last?.files).toEqual([failing]);
    expect(harness.releaseStatus(releaseId)).not.toBe("failed");
  });

  it("POST /api/retry enqueues a bulk job that redownloads failed files", async () => {
    const { releaseId, failing } = await harness.failOneTrack();
    harness.fake.failingFiles.clear();
    const enqueuedBefore = harness.fake.enqueued.length;

    // The route kicks the real runner, whose tick is a detached promise. Drain only what the route enqueued, or the
    // two race and this can find no pending row left to process (see the same halt() in the harness teardown).
    await harness.bulkWork.halt();

    const response = await app.inject({
      method: "POST",
      url: "/api/retry",
      payload: { releaseIds: [releaseId] },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ kind: "enqueued" });

    await harness.bulkWork.drainForTests();
    await harness.downloads.pollOnce();
    const retried = harness.fake.enqueued.slice(enqueuedBefore).find((batch) => batch.files.includes(failing));
    expect(retried?.files).toEqual([failing]);
  });

  it("POST /api/retry/lane on searched_no_match fetches discogs then searches", async () => {
    const releaseId = harness.firstReleaseId();
    harness.db.prepare("UPDATE releases SET status = 'no_good_match' WHERE release_id = ?").run(releaseId);

    const response = await app.inject({
      method: "POST",
      url: "/api/retry/lane",
      payload: { lane: "searched_no_match" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ kind: "enqueued" });

    await harness.bulkWork.drainForTests();
    await harness.waitForSearch(releaseId);
    expect(harness.discogs.fetchReleaseCalls).toContain(releaseId);
    expect(harness.storedTracklist(releaseId)?.length).toBeGreaterThan(0);
    expect(harness.releaseStatus(releaseId)).toBe("candidates_found");
  });

  it("GET /api/work-queue lists pending bulk retry release ids", async () => {
    await harness.bulkWork.halt();
    const { releaseId } = await harness.failOneTrack();
    const enqueued = await app.inject({
      method: "POST",
      url: "/api/retry",
      payload: { releaseIds: [releaseId] },
    });
    expect(enqueued.json().kind).toBe("enqueued");

    const queue = await app.inject({ method: "GET", url: "/api/work-queue" });
    expect(queue.statusCode).toBe(200);
    expect(queue.json().bulk.pendingByKind.retry).toContain(releaseId);

    const jobId = enqueued.json().jobId as string;
    const cancelled = await app.inject({
      method: "POST",
      url: "/api/bulk-jobs/cancel",
      payload: { jobId },
    });
    expect(cancelled.json().kind).toBe("cancelled");
    await harness.drainBatchQueue();
  });

  it("runDownloadStartupRepairs matches server boot behavior", async () => {
    saveAutoRetrySettings(harness.db, { minutes: 5 });
    const { releaseId } = await harness.failOneTrack();
    harness.db.prepare("UPDATE releases SET escalation_at = ?, status = ? WHERE release_id = ?").run(
      new Date().toISOString(),
      "no_good_match",
      releaseId,
    );

    const repairs = runDownloadStartupRepairs(harness.db);
    expect(repairs).toEqual({ intervalRaised: true, unblockedEscalations: 1 });

    const row = harness.db
      .prepare("SELECT escalation_at FROM releases WHERE release_id = ?")
      .get(releaseId) as { escalation_at: string | null };
    expect(row.escalation_at).toBeNull();
  });

  it("poll + exhaust through download service escalates like server hooks", async () => {
    saveAutoRetrySettings(harness.db, { enabled: true, minutes: 30, escalateOnExhaust: true });
    const { releaseId, failing } = await harness.failOneTrack();
    const enqueuedBefore = harness.fake.enqueued.length;

    harness.db.prepare("UPDATE releases SET auto_retry_count = 5, auto_retried_at = updated_at WHERE release_id = ?").run(
      releaseId,
    );
    await harness.downloads.pollOnce();

    expect(harness.discogs.fetchReleaseCalls).toContain(releaseId);
    await harness.waitForSearch(releaseId);

    const escalated = harness.fake.enqueued.slice(enqueuedBefore).find((batch) => batch.files.includes(failing));
    expect(escalated?.files).toEqual([failing]);
  });
});
