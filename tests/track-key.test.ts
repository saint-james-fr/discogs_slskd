import { describe, expect, it } from "vitest";

import { libraryStemOf, looseTrackKeyOf, trackKeyOf } from "../src/search/track-key.ts";

// Two tracklists of one album, in one folder, used to share no key at all: a vinyl rip names its files
// "A1 - Pure Love.mp3" and a digital one "1 Pure Love.mp3". The side letter survived the number strip, so every
// track looked unique and no duplicate was ever found. These pin the position strip for each notation in use.

const ARTIST = "Sonya Spence";

describe("libraryStemOf positions", () => {
  it("strips a vinyl side and track number, so it pairs with digital numbering", () => {
    expect(libraryStemOf("A1 - Pure Love.mp3", ARTIST)).toBe(libraryStemOf("1 Pure Love.mp3", ARTIST));
    expect(libraryStemOf("B3 - I Belong To You.mp3", ARTIST)).toBe(libraryStemOf("8 I Belong To You.mp3", ARTIST));
    // The side letter is part of the position, never of the title.
    expect(libraryStemOf("A1 - Pure Love.mp3", ARTIST)).toBe("pure love");
  });

  it("strips a disc and track number", () => {
    expect(libraryStemOf("1-03 Trinidad Rock.flac", "Sean P.")).toBe("trinidad rock");
    expect(libraryStemOf("2-11 Track.flac", "Sean P.")).toBe("track");
  });

  it("strips the digital forms it already handled", () => {
    expect(libraryStemOf("01 - Free Will.flac", "Gil Scott-Heron")).toBe("free will");
    expect(libraryStemOf("1. Track.flac", "Gil Scott-Heron")).toBe("track");
    expect(libraryStemOf("1 Track.flac", "Gil Scott-Heron")).toBe("track");
  });

  it("keeps a title that merely starts with a letter, rather than eating it as a side", () => {
    // "a1" as a position is only a position when something follows it; a title like "A1" alone is the title.
    expect(libraryStemOf("A1.flac", ARTIST)).not.toBe("");
    // A word starting with a-d is untouched.
    expect(libraryStemOf("01 - Another Night.flac", ARTIST)).toBe("another night");
    expect(libraryStemOf("02 - Back In Time.flac", ARTIST)).toBe("back in time");
    expect(libraryStemOf("03 - Close To You.flac", ARTIST)).toBe("close to you");
    expect(libraryStemOf("04 - Don't Stop.flac", ARTIST)).toBe("don t stop");
  });

  it("still strips copy markers and notes after the position", () => {
    expect(libraryStemOf("A1 - Pure Love (2).mp3", ARTIST)).toBe("pure love");
    expect(libraryStemOf("1-03 Trinidad Rock (2).flac", "Sean P.")).toBe("trinidad rock");
  });
});

describe("trackKeyOf is unchanged by the position strip", () => {
  // Failover, hedging and the mixed-source plan identify tracks with trackKeyOf. The vinyl handling belongs to
  // libraryStemOf only, so those callers keep seeing exactly what they saw before.
  it("keeps its own behaviour", () => {
    expect(trackKeyOf("01 - Free Will.flac", "Gil Scott-Heron")).toBe("free will");
    expect(looseTrackKeyOf("1-01 Listen.mp3", "Leon Lowman")).toBe("listen");
  });
});
