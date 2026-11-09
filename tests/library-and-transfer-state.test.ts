import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { mapTransferState } from "../src/downloads/transfer-state.ts";
import { cleanFileName, pickAlbumFolder, safePathSegment, uniqueFilePath } from "../src/library/library-path.ts";

describe("mapTransferState", () => {
  const transfer = (state: string, message?: string) => ({
    state,
    exception: message ? { message } : null,
  });

  it("maps a succeeded transfer to completed", () => {
    expect(mapTransferState(transfer("Completed, Succeeded"))).toEqual({ state: "completed", message: null });
  });

  it("maps a completed transfer without success to failed, with the slskd message", () => {
    expect(mapTransferState(transfer("Completed, Errored", "Peer closed the connection"))).toEqual({
      state: "failed",
      message: "Peer closed the connection",
    });
    expect(mapTransferState(transfer("Completed, Rejected"))).toMatchObject({ state: "failed" });
    expect(mapTransferState(transfer("Completed, TimedOut"))).toMatchObject({ state: "failed" });
  });

  it("maps in-flight states to downloading or queued", () => {
    expect(mapTransferState(transfer("InProgress"))).toEqual({ state: "downloading", message: null });
    expect(mapTransferState(transfer("Initializing"))).toEqual({ state: "downloading", message: null });
    expect(mapTransferState(transfer("Requested"))).toEqual({ state: "queued", message: null });
    expect(mapTransferState(transfer("Queued, Remotely"))).toEqual({ state: "queued", message: null });
  });
});

describe("safePathSegment", () => {
  it("removes path separators and characters that are not safe in file names", () => {
    expect(safePathSegment("AC/DC: Back in Black?")).toBe("AC DC Back in Black");
    expect(safePathSegment("  Title.  ")).toBe("Title");
    expect(safePathSegment("...")).toBe("Unknown");
  });
});

describe("library folders and file names", () => {
  let tmp: string;

  it("uses a flat 'Artist - Title' folder, and only adds the release id when another release owns that name", () => {
    tmp = mkdtempSync(join(tmpdir(), "library-test-"));
    try {
      const plain = join(tmp, "Kraftwerk - Radioactivity");
      expect(pickAlbumFolder(tmp, "Kraftwerk", "Radioactivity", 42, null)).toBe(plain);

      // A folder no release claims is the user's: a download joins it instead of making a twin.
      mkdirSync(plain, { recursive: true });
      writeFileSync(join(plain, "other.flac"), "x");
      expect(pickAlbumFolder(tmp, "Kraftwerk", "Radioactivity", 42, null)).toBe(plain);

      // Another release already has the name, so this one is suffixed.
      expect(pickAlbumFolder(tmp, "Kraftwerk", "Radioactivity", 42, null, new Set([plain]))).toBe(
        join(tmp, "Kraftwerk - Radioactivity [42]"),
      );

      // A folder chosen on an earlier attempt is kept.
      expect(pickAlbumFolder(tmp, "Kraftwerk", "Radioactivity", 42, plain)).toBe(plain);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("cleans the junk peers leave in file names", () => {
    expect(cleanFileName("Brian Harden - Wet Dreams (2024 Remaster) www.electronicfresh.com.aif")).toBe(
      "Brian Harden - Wet Dreams (2024 Remaster).aif",
    );
    expect(cleanFileName("13-swoop-black_market_(gregor_tresher_mix)-www.newpct.com.mp3")).toBe(
      "13-swoop-black market (gregor tresher mix).mp3",
    );
    expect(cleanFileName("01  Try It Out.flac")).toBe("01 Try It Out.flac");
    expect(cleanFileName("09. I Believe In You (1).flac")).toBe("09. I Believe In You.flac");
    // A clean name is left exactly as it is.
    expect(cleanFileName("01 One.flac")).toBe("01 One.flac");
  });

  it("adds a counter before the extension when a file name is taken", () => {
    tmp = mkdtempSync(join(tmpdir(), "library-test-"));
    try {
      expect(uniqueFilePath(tmp, "01 Track.flac")).toBe(join(tmp, "01 Track.flac"));
      writeFileSync(join(tmp, "01 Track.flac"), "x");
      expect(uniqueFilePath(tmp, "01 Track.flac")).toBe(join(tmp, "01 Track (2).flac"));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
