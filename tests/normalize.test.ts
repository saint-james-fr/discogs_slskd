import { describe, expect, it } from "vitest";

import { normalizeForMatch, stripDiscogsSuffix } from "../src/import/normalize.ts";

describe("stripDiscogsSuffix", () => {
  it("removes a Discogs disambiguation suffix from an artist", () => {
    expect(stripDiscogsSuffix("Garage (2)")).toBe("Garage");
    expect(stripDiscogsSuffix("Mirage (23)")).toBe("Mirage");
    expect(stripDiscogsSuffix("Cosmosis (2)")).toBe("Cosmosis");
  });

  it("leaves names without a numeric suffix unchanged", () => {
    expect(stripDiscogsSuffix("Daft Punk")).toBe("Daft Punk");
    expect(stripDiscogsSuffix("Various")).toBe("Various");
  });

  it("does not touch a parenthesized word that is not a number", () => {
    expect(stripDiscogsSuffix("Saved (Live)")).toBe("Saved (Live)");
  });
});

describe("normalizeForMatch", () => {
  it("lowercases, strips accents and punctuation", () => {
    expect(normalizeForMatch("Beyoncé!")).toBe("beyonce");
    expect(normalizeForMatch("  Daft   Punk ")).toBe("daft punk");
  });

  it("drops a featured-artist clause", () => {
    expect(normalizeForMatch("Domu Feat. Face")).toBe("domu");
    expect(normalizeForMatch("Dego ft Kaidi Tatham")).toBe("dego");
  });
});
