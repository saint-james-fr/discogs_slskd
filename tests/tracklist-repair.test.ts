import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createSchema } from "../src/db/schema.ts";
import type { DiscogsRelease } from "../src/discogs/client.ts";
import { hasPlaceholderTitles, repairTracklists, sameSidesAs } from "../src/discogs/tracklist-repair.ts";
import { cleanupLibrary } from "../src/library/cleanup.ts";
import { createFakeDiscogsClient } from "./helpers/fake-discogs.ts";

const entry = (position: string, title: string) => ({ type_: "track", position, title, duration: "" });

let tmp: string;
let libraryDir: string;
let db: DatabaseSync;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "tracklist-repair-"));
  libraryDir = join(tmp, "library");
  mkdirSync(libraryDir);
  db = new DatabaseSync(":memory:");
  createSchema(db);
});

afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const insertDownloaded = (releaseId: number, folder: string | null, tracklist: DiscogsRelease["tracklist"] | null): void => {
  db.prepare(
    `INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, created_at, updated_at, library_path, tracklist)
     VALUES (?, 'CAT', 'Aquanauts', 'Aquanauts', 'Karma', 'downloaded', '2026-01-01', '2026-01-01', ?, ?)`,
  ).run(
    releaseId,
    folder,
    tracklist === null ? null : JSON.stringify(tracklist.map(({ position, title }) => ({ position, title }))),
  );
};

const album = (names: string[]): string => {
  const folder = join(libraryDir, "Aquanauts - Karma");
  mkdirSync(folder, { recursive: true });
  for (const name of names) writeFileSync(join(folder, name), "audio");
  return folder;
};

const storedTitles = (releaseId: number): { position: string; title: string }[] =>
  JSON.parse((db.prepare("SELECT tracklist FROM releases WHERE release_id = ?").get(releaseId) as { tracklist: string }).tracklist);

describe("tracklist repair", () => {
  it("tells a placeholder list from a real one", () => {
    expect(hasPlaceholderTitles([{ position: "1", title: "01" }, { position: "2", title: "02" }])).toBe(true);
    expect(hasPlaceholderTitles([{ position: "1", title: "1." }, { position: "2", title: "Untitled" }])).toBe(true);
    expect(hasPlaceholderTitles([{ position: "A1", title: "Karma (Hardhouse Mix)" }, { position: "A2", title: "02" }])).toBe(false);
    // "1979" is a title, not a number.
    expect(hasPlaceholderTitles([{ position: "1", title: "1979" }, { position: "2", title: "1978" }])).toBe(false);
  });

  it("treats two pressings with the same sides and counts as one record", () => {
    const twelve = [entry("A1", "x"), entry("A2", "y"), entry("B1", "z"), entry("B2", "w")];
    expect(sameSidesAs(twelve, [entry("A1", "1"), entry("A2", "2"), entry("B1", "3"), entry("B2", "4")])).toBe(true);
    // A CD pressing numbers 1..4, which names no side.
    expect(sameSidesAs(twelve, [entry("1", "a"), entry("2", "b"), entry("3", "c"), entry("4", "d")])).toBe(false);
    // Same sides, one track short: a different edit of the record.
    expect(sameSidesAs(twelve, [entry("A1", "a"), entry("B1", "b"), entry("B2", "c")])).toBe(false);
  });

  // The real shape: the release is filed as "01".."04", the folder holds the tracks in playing order, and another
  // pressing the master holds names them. Discogs stores the sides one after the other, which is not the play order.
  it("takes the titles from another pressing, in the order the folder files them", async () => {
    const folder = album([
      "01 - Karma (Hardhouse Mix).mp3",
      "02 - Karma (Jazzy Mix).mp3",
      "03 - Voyage.mp3",
      "04 - Let's Dance.mp3",
    ]);
    insertDownloaded(406, folder, [entry("A1", "01"), entry("A2", "02"), entry("B1", "03"), entry("B2", "04")]);
    const otherPressing: DiscogsRelease = {
      id: 999,
      master_id: 1,
      tracklist: [
        entry("A1", "Karma (Hardhouse Mix)"),
        entry("B1", "Karma (Jazzy Mix)"),
        entry("A2", "Voyage"),
        entry("B2", "Let's Dance"),
      ],
    };
    const client = createFakeDiscogsClient({ masterVersions: new Map([[1, [otherPressing]]]) });

    const preview = await repairTracklists(db, client);
    expect(preview.dryRun).toBe(true);
    expect(preview.placeholderCount).toBe(1);
    expect(preview.repaired).toEqual([
      {
        releaseId: 406,
        artist: "Aquanauts",
        title: "Karma",
        sourceReleaseId: 999,
        tracks: [
          { position: "A1", from: "01", to: "Karma (Hardhouse Mix)" },
          { position: "A2", from: "02", to: "Karma (Jazzy Mix)" },
          { position: "B1", from: "03", to: "Voyage" },
          { position: "B2", from: "04", to: "Let's Dance" },
        ],
      },
    ]);
    // A preview writes nothing.
    expect(storedTitles(406).map((line) => line.title)).toEqual(["01", "02", "03", "04"]);

    const applied = await repairTracklists(db, client, { apply: true });
    expect(applied.repaired).toHaveLength(1);
    // The positions are the ones that press the record: the file on side B1 really is the jazzy mix.
    expect(storedTitles(406)).toEqual([
      { position: "A1", title: "Karma (Hardhouse Mix)" },
      { position: "B1", title: "Karma (Jazzy Mix)" },
      { position: "A2", title: "Voyage" },
      { position: "B2", title: "Let's Dance" },
    ]);
  });

  it("leaves a placeholder alone when no pressing names the files", async () => {
    const folder = album(["01 - Something Else.mp3", "02 - Another.mp3"]);
    insertDownloaded(406, folder, [entry("A1", "01"), entry("A2", "02")]);
    const client = createFakeDiscogsClient({
      masterVersions: new Map([[1, [{ id: 999, master_id: 1, tracklist: [entry("A1", "Karma"), entry("A2", "Voyage")] }]]]),
    });

    const report = await repairTracklists(db, client, { apply: true });
    expect(report.repaired).toEqual([]);
    expect(report.unmatched).toEqual([{ releaseId: 406, artist: "Aquanauts", title: "Karma" }]);
  });

  it("never touches a real tracklist, and does not even ask Discogs about it", async () => {
    const folder = album(["01 - Karma (Hardhouse Mix).mp3", "02 - Voyage.mp3"]);
    insertDownloaded(406, folder, [entry("A1", "Karma (Hardhouse Mix)"), entry("B1", "Voyage")]);
    const client = createFakeDiscogsClient({});

    const report = await repairTracklists(db, client, { apply: true });
    expect(report.placeholderCount).toBe(0);
    expect(client.fetchReleaseCalls).toEqual([]);
  });

  it("counts placeholders without a token, and asks nothing", async () => {
    const folder = album(["01 - A.mp3", "02 - B.mp3"]);
    insertDownloaded(406, folder, [entry("A1", "01"), entry("B1", "02")]);
    const report = await repairTracklists(db, null, { apply: true });
    expect(report.placeholderCount).toBe(1);
    expect(report.repaired).toEqual([]);
    expect(report.failed).toEqual([]);
  });

  it("is part of the tidy report", async () => {
    const folder = album(["01 - Karma (Hardhouse Mix).mp3", "02 - Voyage.mp3"]);
    insertDownloaded(406, folder, [entry("A1", "01"), entry("A2", "02")]);
    const client = createFakeDiscogsClient({
      masterVersions: new Map([
        [1, [{ id: 999, master_id: 1, tracklist: [entry("A1", "Karma (Hardhouse Mix)"), entry("A2", "Voyage")] }]],
      ]),
    });

    const report = await cleanupLibrary(db, libraryDir, { apply: true, discogs: client });
    expect(report.dryRun).toBe(false);
    expect(report.tracklists.placeholders).toBe(1);
    expect(report.tracklists.repair?.repaired[0]?.sourceReleaseId).toBe(999);
    expect(storedTitles(406).map((line) => line.title)).toEqual(["Karma (Hardhouse Mix)", "Voyage"]);
  });
});
