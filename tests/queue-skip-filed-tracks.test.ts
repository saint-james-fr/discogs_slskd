import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { filedTracksOf } from "../src/library/album-coverage.ts";
import { type FakeSlskd } from "./helpers/fake-slskd.ts";
import { createRetryHarness, type RetryHarness } from "./helpers/retry-harness.ts";

// A track already in the library is not downloaded a second time. The rule is the tracklist: a file whose Discogs
// position is covered is left out of the batch, so the peer is never asked and no " (2)" copy is created. Without a
// tracklist there is nothing to judge against, so the whole folder is kept — a guess here would drop real tracks,
// which is why the loose title-only rule is not used (three different tracks can all be called "Untitled").

const TRACKLIST = JSON.stringify([
  { position: "1", title: "One" },
  { position: "2", title: "Two" },
  { position: "3", title: "Three" },
]);

describe("filedTracksOf", () => {
  let harness: RetryHarness;

  beforeEach(async () => {
    harness = await createRetryHarness();
  });

  afterEach(async () => {
    await harness.teardown();
  });

  const withTracklist = (releaseId: number, tracklist: string | null): void => {
    harness.db.prepare("UPDATE releases SET tracklist = ? WHERE release_id = ?").run(tracklist, releaseId);
  };

  const fileOneTrack = (releaseId: number, name: string): void => {
    harness.db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, ?)").run(name, releaseId);
  };

  it("leaves out the files whose positions the library already covers", () => {
    const releaseId = harness.firstReleaseId();
    withTracklist(releaseId, TRACKLIST);
    fileOneTrack(releaseId, "/library/Artist - Album/01 One.flac");
    fileOneTrack(releaseId, "/library/Artist - Album/02 Two.flac");

    const verdict = filedTracksOf(harness.db, releaseId, [
      "dir/01 One.flac",
      "dir/02 Two.flac",
      "dir/03 Three.flac",
    ]);

    expect(verdict).not.toBeNull();
    expect([...(verdict?.wanted ?? [])]).toEqual(["dir/03 Three.flac"]);
    expect(verdict?.alreadyFiled.sort()).toEqual(["dir/01 One.flac", "dir/02 Two.flac"]);
  });

  it("keeps every file when the album has no tracklist, rather than guessing", () => {
    const releaseId = harness.firstReleaseId();
    withTracklist(releaseId, null);
    fileOneTrack(releaseId, "/library/Artist - Album/01 One.flac");

    expect(filedTracksOf(harness.db, releaseId, ["dir/01 One.flac"])).toBeNull();
  });

  it("treats a fully covered album as nothing to fetch", () => {
    const releaseId = harness.firstReleaseId();
    withTracklist(releaseId, TRACKLIST);
    for (const name of ["01 One", "02 Two", "03 Three"]) {
      fileOneTrack(releaseId, `/library/Artist - Album/${name}.flac`);
    }

    const verdict = filedTracksOf(harness.db, releaseId, ["dir/01 One.flac", "dir/02 Two.flac"]);
    expect(verdict?.wanted.size).toBe(0);
  });
});

describe("queueing a whole folder skips tracks already in the library", () => {
  let harness: RetryHarness;
  let fake: FakeSlskd;

  beforeEach(async () => {
    harness = await createRetryHarness();
    fake = harness.fake;
  });

  afterEach(async () => {
    fake.peers = ["peer-a"];
    await harness.teardown();
  });

  const searchAndPick = async (): Promise<{ releaseId: number; candidateId: number }> => {
    fake.peers = ["peer-a"];
    const releaseId = harness.firstReleaseId();
    await harness.searchRelease(releaseId);
    const candidateId = (
      harness.db.prepare("SELECT id FROM candidates WHERE release_id = ? ORDER BY id LIMIT 1").get(releaseId) as {
        id: number;
      }
    ).id;
    return { releaseId, candidateId };
  };

  it("sends only the tracks the library lacks", async () => {
    // The fake peer serves three tracks: 01 One, 02 Two, 03 Three.
    fake.peers = ["peer-a"];
    const releaseId = harness.firstReleaseId();
    harness.db.prepare("UPDATE releases SET tracklist = ? WHERE release_id = ?").run(TRACKLIST, releaseId);
    // Two of the three are already filed.
    mkdirSync(join(harness.libraryDir, "Artist - Album"), { recursive: true });
    writeFileSync(join(harness.libraryDir, "Artist - Album", "01 One.flac"), "x");
    harness.db
      .prepare("INSERT INTO library_files (path, release_id) VALUES (?, ?)")
      .run(join(harness.libraryDir, "Artist - Album", "01 One.flac"), releaseId);

    await harness.searchRelease(releaseId);
    const candidateId = (
      harness.db.prepare("SELECT id FROM candidates WHERE release_id = ? ORDER BY id LIMIT 1").get(releaseId) as {
        id: number;
      }
    ).id;

    await harness.downloads.queue(releaseId, { candidateId });

    // Exactly the two the library lacks: "01 One" is filed, so the peer is never asked for it.
    const sent = fake.enqueued.flatMap((batch) => batch.files).map((file) => file.split(/[\\/]/).pop());
    expect(sent.sort()).toEqual(["02 Two.flac", "03 Three.flac"]);
  });
});
