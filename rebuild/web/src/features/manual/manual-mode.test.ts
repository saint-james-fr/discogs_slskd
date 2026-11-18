import { describe, expect, it } from "vitest";

import { canSearch, readStoredMode, searchWords, storeMode } from "./manual-mode";

const storage = (initial?: string) => {
  const values = new Map<string, string>();
  if (initial !== undefined) {
    values.set("darksoulseek.manual_search_mode", initial);
  }
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
};

describe("manual search mode", () => {
  it("defaults to release mode and remembers track mode", () => {
    expect(readStoredMode(storage())).toBe("release");
    const store = storage();
    storeMode(store, "track");
    expect(readStoredMode(store)).toBe("track");
  });

  it("ignores a stored value that is not a mode", () => {
    expect(readStoredMode(storage("album"))).toBe("release");
  });

  it("survives storage that refuses to save", () => {
    const refusing = {
      setItem: () => {
        throw new Error("quota");
      },
    };
    expect(() => {
      storeMode(refusing, "track");
    }).not.toThrow();
  });

  it("names the track in track mode, and sends the plain words in release mode", () => {
    expect(searchWords("  broadcast tender buttons ", "release", "unused")).toBe("broadcast tender buttons");
    expect(searchWords("broadcast", "track", " Paper Girl ")).toBe("broadcast Paper Girl");
  });

  it("needs something to search for", () => {
    expect(canSearch("   ", "release", "")).toBe(false);
    expect(canSearch("broadcast", "release", "")).toBe(true);
    expect(canSearch("  ", "track", "")).toBe(false);
  });
});
