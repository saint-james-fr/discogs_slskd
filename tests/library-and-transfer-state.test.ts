import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { mapTransferState } from "../src/downloads/transfer-state.ts";
import { pickAlbumFolder, safePathSegment, uniqueFilePath } from "../src/library/library-path.ts";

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

  it("uses a flat 'Artist - Title' folder, then the release id suffix when it already has files", async () => {
    tmp = mkdtempSync(join(tmpdir(), "library-test-"));
    try {
      const plain = join(tmp, "Kraftwerk - Radioactivity");
      expect(await pickAlbumFolder(tmp, "Kraftwerk", "Radioactivity", 42, null)).toBe(plain);

      mkdirSync(plain, { recursive: true });
      writeFileSync(join(plain, "other.flac"), "x");
      expect(await pickAlbumFolder(tmp, "Kraftwerk", "Radioactivity", 42, null)).toBe(
        join(tmp, "Kraftwerk - Radioactivity [42]"),
      );

      // A folder chosen on an earlier attempt is kept.
      expect(await pickAlbumFolder(tmp, "Kraftwerk", "Radioactivity", 42, plain)).toBe(plain);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("adds a counter before the extension when a file name is taken", async () => {
    tmp = mkdtempSync(join(tmpdir(), "library-test-"));
    try {
      expect(await uniqueFilePath(tmp, "01 Track.flac")).toBe(join(tmp, "01 Track.flac"));
      writeFileSync(join(tmp, "01 Track.flac"), "x");
      expect(await uniqueFilePath(tmp, "01 Track.flac")).toBe(join(tmp, "01 Track (2).flac"));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
