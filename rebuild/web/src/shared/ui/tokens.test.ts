import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const src = join(import.meta.dirname, "..", "..");
const read = (path: string) => readFileSync(join(src, path), "utf8");
const files = readdirSync(src, { recursive: true, encoding: "utf8" });
const styled = files.filter((path) => /\.(vue|css)$/.test(path));
const tokenFile = join("shared", "ui", "tokens.css");

const declared = (css: string) => new Set(Array.from(css.matchAll(/(--[\w-]+)\s*:/g), (match) => match[1]));
const referenced = (css: string) =>
  new Set(Array.from(css.matchAll(/var\(\s*(--[\w-]+)/g), (match) => match[1]));

describe("design tokens", () => {
  const tokens = declared(read(tokenFile));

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

  it.each(styled.filter((path) => path !== tokenFile))("%s does not redeclare a token", (path) => {
    const shadowed = [...declared(read(path))].filter((name) => tokens.has(name));
    expect(shadowed).toEqual([]);
  });

  it("are all used somewhere", () => {
    const used = new Set(
      files.filter((path) => /\.(vue|css|ts)$/.test(path)).flatMap((path) => [...referenced(read(path))]),
    );
    expect([...tokens].filter((name) => !used.has(name))).toEqual([]);
  });
});
