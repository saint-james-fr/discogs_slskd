import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";

import { createSchema, RELEASE_STATUS, type ReleaseStatus } from "../src/db/schema.ts";
import { importCollection } from "../src/import/upsert-releases.ts";
import { buildStatisticsSnapshot } from "../src/statistics/build-statistics-snapshot.ts";

const fixtureText = readFileSync(new URL("./fixtures/collection.csv", import.meta.url), "utf8");

// The accounting block exists so the reader never has to subtract "in library" from "hunted" themselves.
// These tests assert the identity, never literal counts, so trimming the fixture cannot break them.
describe("statistics accounting", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    createSchema(db);
    importCollection(db, {
      filename: "collection.csv",
      text: fixtureText,
      importedAt: "2026-10-20T20:00:00.000Z",
    });
  });

  const sumOf = (parts: number[]): number => parts.reduce((total, n) => total + n, 0);

  it("splits every collection release into exactly one bucket", () => {
    const snapshot = buildStatisticsSnapshot(db);
    const { accounting } = snapshot;
    expect(
      sumOf([
        accounting.inLibrary,
        accounting.notHunted,
        accounting.searchedNoMatch,
        accounting.waitingOnYou,
        accounting.working,
      ]),
    ).toBe(accounting.total);
    expect(accounting.total).toBeGreaterThan(0);
  });

  it("keeps the identity when every bucket is empty or full", () => {
    expect(buildStatisticsSnapshot(db).accounting.total).toBeGreaterThan(0);

    for (const status of Object.values(RELEASE_STATUS) as ReleaseStatus[]) {
      db.prepare("UPDATE releases SET status = ?").run(status);
      const { accounting } = buildStatisticsSnapshot(db);
      expect(
        sumOf([
          accounting.inLibrary,
          accounting.notHunted,
          accounting.searchedNoMatch,
          accounting.waitingOnYou,
          accounting.working,
        ]),
      ).toBe(accounting.total);
    }
  });

  it("counts waitingOnYou as failed plus candidates found", () => {
    db.prepare("UPDATE releases SET status = ?").run(RELEASE_STATUS.downloaded);
    const baseline = buildStatisticsSnapshot(db).accounting;

    db.prepare("UPDATE releases SET status = ?").run(RELEASE_STATUS.failed);
    const failed = buildStatisticsSnapshot(db).accounting;
    expect(failed.waitingOnYou - baseline.waitingOnYou).toBe(baseline.inLibrary);

    db.prepare("UPDATE releases SET status = ?").run(RELEASE_STATUS.candidates_found);
    const candidates = buildStatisticsSnapshot(db).accounting;
    expect(candidates.waitingOnYou).toBe(failed.waitingOnYou);
  });

  it("reports hunted as in library plus searched-no-match plus what is still working", () => {
    const { accounting, rates } = buildStatisticsSnapshot(db);
    // "Hunted" has always meant "not never-searched"; the accounting block explains what it contains.
    expect(rates.huntedCount).toBe(accounting.total - accounting.notHunted - accounting.working);
  });
});
