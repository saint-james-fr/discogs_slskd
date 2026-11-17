import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const src = join(import.meta.dirname, "..", "..");
const read = (path: string) => readFileSync(join(src, path), "utf8");
const styled = readdirSync(src, { recursive: true, encoding: "utf8" }).filter((path) =>
  /\.(vue|css)$/.test(path),
);

const declared = (css: string) => new Set(Array.from(css.matchAll(/(--[\w-]+)\s*:/g), (match) => match[1]));
const referenced = (css: string) =>
  new Set(Array.from(css.matchAll(/var\(\s*(--[\w-]+)/g), (match) => match[1]));

describe("design tokens", () => {
  const tokens = declared(read("shared/ui/tokens.css"));

  it("are found", () => {
    expect(tokens.size).toBeGreaterThan(50);
    expect(styled).toContain(join("shared", "ui", "base.css"));
  });

  it.each(styled)("%s only references tokens that exist", (path) => {
    const css = read(path);
    const local = declared(css);
    const unknown = [...referenced(css)].filter((name) => !tokens.has(name) && !local.has(name));
    expect(unknown).toEqual([]);
  });
});
