import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { libraryStemOf } from "../src/search/track-key.ts";
import type { FakeSlskd } from "./helpers/fake-slskd.ts";
import { createRetryHarness, type RetryHarness } from "./helpers/retry-harness.ts";

// The storage bug this pins: a release downloaded more than once used to file " (2)", " (3)", " (4)" beside every
// track, because finalize asked "is this name free?" and never "is this track already here?". On a collection this
// size that is tens of gigabytes of duplicates, so the guarantee is asserted end to end, through the real queue and
// the real finalize, rather than unit-tested on one function.

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("downloading the same release repeatedly never grows the folder", () => {
  let harness: RetryHarness;
  let fake: FakeSlskd;

  beforeEach(async () => {
    harness = await createRetryHarness();
    fake = harness.fake;
    fake.peers = ["peer-a"];
  });

  afterEach(async () => {
    fake.peers = ["peer-a"];
    await harness.teardown();
  });

  const albumFolder = (): string =>
    (harness.db.prepare("SELECT library_path AS p FROM releases WHERE release_id = ?").get(harness.firstReleaseId()) as {
      p: string;
    }).p;

  // Drive the release to `downloaded` through the real service, then force it back to a re-queueable state so the
  // next pass is a genuine second download of the same album. A real re-download hunts again first, so each pass
  // searches and takes the candidate from *that* search — reusing an old one is refused for a good reason.
  const downloadOnce = async (): Promise<void> => {
    const releaseId = harness.firstReleaseId();
    await harness.searchRelease(releaseId);
    const searchId = (
      harness.db
        .prepare("SELECT id FROM searches WHERE release_id = ? AND state = 'completed' ORDER BY id DESC LIMIT 1")
        .get(releaseId) as { id: number }
    ).id;
    const candidateId = (
      harness.db
        .prepare("SELECT id FROM candidates WHERE release_id = ? AND search_id = ? ORDER BY id LIMIT 1")
        .get(releaseId, searchId) as { id: number }
    ).id;
    await harness.downloads.queue(releaseId, { candidateId });
    for (let attempt = 0; attempt < 400; attempt += 1) {
      await harness.downloads.pollOnce();
      if (harness.releaseStatus(releaseId) === "downloaded") return;
      await sleep(5);
    }
    throw new Error(`release never settled; status ${harness.releaseStatus(releaseId)}`);
  };

  // Back to "candidates_found" so a second queue is allowed, exactly as a re-hunt then download would leave it.
  const allowAnotherDownload = (): void => {
    harness.db
      .prepare("UPDATE releases SET status = 'candidates_found' WHERE release_id = ?")
      .run(harness.firstReleaseId());
  };

  it("keeps one copy of each track after three downloads of the same album", async () => {
    await downloadOnce();
    const after = readdirSync(albumFolder()).sort();
    expect(after.length).toBeGreaterThan(0);
    // Nothing numbered after the first pass.
    expect(after.filter((name) => / \(\d+\)\.[^.]+$/.test(name))).toEqual([]);

    for (let pass = 0; pass < 2; pass += 1) {
      allowAnotherDownload();
      await downloadOnce();
      const names = readdirSync(albumFolder()).sort();
      expect(names).toEqual(after);
      expect(names.filter((name) => / \(\d+\)\.[^.]+$/.test(name))).toEqual([]);
    }
  });

  it("does not grow the folder when the track count per pass stays the same", async () => {
    await downloadOnce();
    const first = readdirSync(albumFolder()).length;

    allowAnotherDownload();
    await downloadOnce();
    const second = readdirSync(albumFolder()).length;

    // The storage guarantee, stated as bytes on disk: the same album is the same size.
    expect(second).toBe(first);
  });

  it("never creates two files with the same track key in one folder", async () => {
    await downloadOnce();
    allowAnotherDownload();
    await downloadOnce();

    const artist = (
      harness.db.prepare("SELECT artist_normalized AS a FROM releases WHERE release_id = ?").get(
        harness.firstReleaseId(),
      ) as { a: string }
    ).a;
    const keys = readdirSync(albumFolder()).map((name) => libraryStemOf(name, artist));
    const duplicates = keys.filter((key, index) => key !== "" && keys.indexOf(key) !== index);
    expect(duplicates).toEqual([]);
  });

  // The user asking for a second source of a release already in the library is honoured once. If that batch dies,
  // the release is `failed`, and the retry that follows must not go looking for another source: the album on disk is
  // already complete, so every file the retry fetches is a copy of a track that is already there.
  it("does not refetch the album when a second-source batch fails and is retried", async () => {
    await downloadOnce();
    const before = readdirSync(albumFolder()).sort();

    // A finished release is not searched again; re-hunt first, which is what the UI does.
    allowAnotherDownload();
    await harness.searchRelease(harness.firstReleaseId());
    harness.db
      .prepare("UPDATE releases SET status = 'downloaded' WHERE release_id = ?")
      .run(harness.firstReleaseId());
    const searchId = (
      harness.db
        .prepare("SELECT id FROM searches WHERE release_id = ? AND state = 'completed' ORDER BY id DESC LIMIT 1")
        .get(harness.firstReleaseId()) as { id: number }
    ).id;
    const candidateId = (
      harness.db
        .prepare("SELECT id FROM candidates WHERE release_id = ? AND search_id = ? ORDER BY id LIMIT 1")
        .get(harness.firstReleaseId(), searchId) as { id: number }
    ).id;
    const failing = (
      harness.db
        .prepare("SELECT remote_filename FROM candidate_files WHERE candidate_id = ? ORDER BY id LIMIT 1")
        .get(candidateId) as { remote_filename: string }
    ).remote_filename;
    fake.failingFiles.add(failing);
    await harness.downloads.queue(harness.firstReleaseId(), { candidateId });
    await harness.downloads.pollOnce();
    expect(harness.releaseStatus(harness.firstReleaseId())).toBe("failed");

    fake.failingFiles.clear();
    await harness.downloads.retry(harness.firstReleaseId());

    // Whatever the retry does, the library is exactly what it was: no track gained a copy.
    expect(readdirSync(albumFolder()).sort()).toEqual(before);
  });

  it("leaves no staged files behind in the downloads folder", async () => {
    await downloadOnce();
    allowAnotherDownload();
    await downloadOnce();

    const releaseDir = join(harness.downloadsDir, `release-${harness.firstReleaseId()}`);
    if (!existsSync(releaseDir)) return;
    // Every batch folder that remains must be empty: a re-download's leftover is what filled the library before.
    for (const batch of readdirSync(releaseDir, { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
      expect(readdirSync(join(releaseDir, batch.name))).toEqual([]);
    }
  });
});
