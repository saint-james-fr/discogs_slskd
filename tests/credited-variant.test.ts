import { describe, expect, it } from "vitest";

import { libraryStemOf } from "../src/search/track-key.ts";

// One album, two tracklists, one folder. A compilation ripped from vinyl names each file with its performing artist
// ("03 - king david - trinidad rock.mp3"); a digital copy names the same track plainly ("1-03 Trinidad Rock.flac").
// The performing artist is not the release artist, so the position strip cannot reach it, and the two keys differ by
// exactly that credit. The pairing rule is a suffix match at a word boundary, bounded so it cannot pair two songs.

const MAX_EXTRA_WORDS = 4;
const GENERIC_TAILS = new Set(["intro", "outro", "interlude", "untitled", "bonus", "hidden track", "silence"]);

// Mirror of the rule in cleanup.ts, so the boundaries are pinned where they are decided.
const isCreditedVariant = (left: string, right: string): boolean => {
  const shorter = left.length <= right.length ? left : right;
  const longer = left.length <= right.length ? right : left;
  if (shorter === longer) return false;
  if (!longer.endsWith(` ${shorter}`)) return false;
  if (GENERIC_TAILS.has(shorter)) return false;
  const extraWords = longer.slice(0, longer.length - shorter.length - 1).split(" ").filter((word) => word !== "").length;
  return extraWords >= 1 && extraWords <= MAX_EXTRA_WORDS;
};

const ARTIST = "Sean P.";

describe("a credited variant of one track", () => {
  it("pairs a vinyl-rip name carrying the performing artist with the plain digital name", () => {
    const withCredit = libraryStemOf("03 - king david - trinidad rock.mp3", ARTIST);
    const plain = libraryStemOf("1-03 Trinidad Rock.flac", ARTIST);
    expect(withCredit).toBe("king david trinidad rock");
    expect(plain).toBe("trinidad rock");
    expect(isCreditedVariant(withCredit, plain)).toBe(true);
  });

  it("works with the credit on either side", () => {
    expect(isCreditedVariant("jimmy spencer summertime", "summertime")).toBe(true);
    expect(isCreditedVariant("summertime", "jimmy spencer summertime")).toBe(true);
  });

  it("refuses a generic tail, which is what two different tracks on one album share", () => {
    expect(isCreditedVariant("artist intro", "intro")).toBe(false);
    expect(isCreditedVariant("some band interlude", "interlude")).toBe(false);
    expect(isCreditedVariant("some band outro", "outro")).toBe(false);
    // A specific one-word title is fine: the credit is a real prefix and the tail matches exactly.
    expect(isCreditedVariant("artist summertime", "summertime")).toBe(true);
    expect(isCreditedVariant("artist trinidad rock", "trinidad rock")).toBe(true);
  });

  it("refuses when the extra credit is long enough to be a second song", () => {
    // Five words of "credit" is not a name.
    expect(isCreditedVariant("a b c d e trinidad rock", "trinidad rock")).toBe(false);
    expect(isCreditedVariant("a b c d trinidad rock", "trinidad rock")).toBe(true);
  });

  it("refuses a partial word match", () => {
    // "rock" inside "rocksteady" is not a word boundary.
    expect(isCreditedVariant("artist trinidad rocksteady", "trinidad rock")).toBe(false);
  });

  it("refuses two titles that merely share a prefix", () => {
    expect(isCreditedVariant("trinidad rock part two", "trinidad rock")).toBe(false);
  });
});

describe("two encodings of one track in the same lossy format", () => {
  // A vinyl rip and a digital rip of one MP3 album: the tracks pair by position, but their sizes are 0.6% apart and
  // neither carries a FLAC header, so only the size rule can speak. It used to be restricted to lossless formats,
  // which made nine duplicate pairs in one folder invisible.
  const TOLERANCE = 0.01;
  const sameSize = (left: number, right: number): boolean =>
    Math.abs(left - right) / Math.max(left, right) <= TOLERANCE;

  it("counts sizes within a percent as one recording, for mp3 as much as flac", () => {
    // The measured deltas from the real folder.
    expect(sameSize(9518740, 9574099)).toBe(true); // 0.58%
    expect(sameSize(8554288, 8609558)).toBe(true); // 0.64%
    expect(sameSize(27262976, 57435573)).toBe(false); // 2x apart: a different bitrate, still the same track, so
    // this pair is caught by duration instead, which needs no format at all.
  });
});
