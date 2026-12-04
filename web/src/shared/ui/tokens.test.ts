import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const src = join(import.meta.dirname, "..", "..");
const read = (path: string) => readFileSync(join(src, path), "utf8");
const files = readdirSync(src, { recursive: true, encoding: "utf8" });
const styled = files.filter((path) => /\.(vue|css)$/.test(path));
const tokenFile = join("shared", "ui", "tokens.css");

const matches = (css: string, pattern: RegExp): string[] =>
  Array.from(css.matchAll(pattern), (match) => match[1]).filter((name): name is string => name !== undefined);

const declared = (css: string) => new Set(matches(css, /(--[\w-]+)\s*:/g));
const referenced = (css: string) => new Set(matches(css, /var\(\s*(--[\w-]+)/g));

/** The theme declaration's value, so a pure alias can be followed to the token it renames. */
const declarationValues = (css: string) => {
  const values = new Map<string, string>();
  for (const match of css.matchAll(/(--[\w-]+)\s*:\s*([^;{}]+);/g)) {
    const name = match[1];
    const value = match[2];
    if (name !== undefined && value !== undefined) {
      values.set(name, value.trim());
    }
  }
  return values;
};

const pureAlias = (value: string): string | undefined => /^var\(\s*(--[\w-]+)\s*\)$/.exec(value)?.[1];

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Longest first: `--font-weight-medium` is a weight, not a font family called "weight-medium". */
const namespaces = [
  "font-weight",
  "inset-shadow",
  "drop-shadow",
  "text-shadow",
  "shadow",
  "radius",
  "spacing",
  "color",
  "font",
  "text",
  "tracking",
  "leading",
  "ease",
  "breakpoint",
] as const;

const utilityPrefixes: Record<(typeof namespaces)[number], readonly string[]> = {
  color: [
    "bg",
    "text",
    "border",
    "ring",
    "outline",
    "fill",
    "stroke",
    "divide",
    "from",
    "via",
    "to",
    "decoration",
    "accent",
    "caret",
    "shadow",
    "inset-shadow",
    "drop-shadow",
  ],
  font: ["font"],
  "font-weight": ["font"],
  text: ["text"],
  tracking: ["tracking"],
  leading: ["leading"],
  spacing: [
    "p",
    "px",
    "py",
    "pt",
    "pr",
    "pb",
    "pl",
    "m",
    "mx",
    "my",
    "mt",
    "mr",
    "mb",
    "ml",
    "gap",
    "gap-x",
    "gap-y",
    "space-x",
    "space-y",
    "w",
    "h",
    "min-w",
    "min-h",
    "max-w",
    "max-h",
    "size",
    "inset",
    "inset-x",
    "inset-y",
    "top",
    "right",
    "bottom",
    "left",
    "translate-x",
    "translate-y",
    "basis",
  ],
  radius: [
    "rounded",
    "rounded-t",
    "rounded-r",
    "rounded-b",
    "rounded-l",
    "rounded-tl",
    "rounded-tr",
    "rounded-br",
    "rounded-bl",
  ],
  shadow: ["shadow"],
  "inset-shadow": ["inset-shadow"],
  "drop-shadow": ["drop-shadow"],
  "text-shadow": ["text-shadow"],
  ease: ["ease"],
  // A breakpoint is used as a variant (`max-shell:hidden`), not as a utility class.
  breakpoint: ["max", "min"],
};

/** A theme token is used when a utility class built from it appears in the source: `bg-accent-fill`, `gap-md`. */
const usedByUtility = (name: string, source: string): boolean => {
  // Tailwind's CSS-variable shorthand: `min-h-(--size-row)`, `scale-(--scale-press)`.
  if (source.includes(`-(${name})`)) {
    return true;
  }
  const namespace = namespaces.find((each) => name.startsWith(`--${each}-`));
  if (namespace === undefined) {
    return false;
  }
  const suffix = name.slice(`--${namespace}-`.length);
  // `--text-body--line-height` rides with the `text-body` utility.
  const base = suffix.endsWith("--line-height") ? suffix.slice(0, -"--line-height".length) : suffix;
  return utilityPrefixes[namespace].some((prefix) =>
    new RegExp(`(?:^|[^\\w-])${escapeRegExp(prefix)}-${escapeRegExp(base)}(?![\\w-])`).test(source),
  );
};

describe("design tokens", () => {
  const css = read(tokenFile);
  const tokens = declared(css);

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

  it("features use theme utilities, not arbitrary paint or dark: variants", () => {
    const sources = files.filter(
      (path) => /\.(vue|ts)$/.test(path) && path !== tokenFile && !path.endsWith("tokens.test.ts"),
    );
    const classAttributes = sources.flatMap((path) =>
      Array.from(read(path).matchAll(/\bclass\s*=\s*"([^"]*)"/g), (match) => match[1] ?? ""),
    );

    // A literal in a class is as off-system as one in CSS: paint comes from `--color-*`, never `bg-[#…]`.
    const painted = classAttributes.filter((classes) =>
      /#[0-9a-f]{3,8}\b|\b(?:rgb|hsl|hwb|lab|lch|oklab|oklch|color)\(/i.test(classes),
    );
    expect(painted).toEqual([]);
    // `light-dark()` is the one dual-appearance switch; a `dark:` utility would fork the theme.
    expect(classAttributes.filter((classes) => /\bdark:/.test(classes))).toEqual([]);
  });

  it("uses the one shell breakpoint for every width media query", () => {
    // `--breakpoint-shell` is the single layout switch; a stray 900px or 640px would fork the narrow mode.
    const widths = styled
      .flatMap((path) =>
        Array.from(read(path).matchAll(/@media \(width\s*[<>=]+\s*([^)]+)\)/g), (match) => match[1]?.trim()),
      )
      .filter((value): value is string => value !== undefined);
    expect([...new Set(widths)]).toEqual(["56.25rem"]);
  });

  it("are all used somewhere: by var(), by a utility, or by the token they rename", () => {
    const sources = files.filter((path) => /\.(vue|css|ts)$/.test(path));
    const source = sources
      .filter((path) => path !== tokenFile)
      .map(read)
      .join("\n");
    const values = declarationValues(css);
    const used = new Set(sources.flatMap((path) => [...referenced(read(path))]));

    // Pure aliases (the `--text-*` and `--spacing-*` theme names) are used when the token they rename is used.
    let changed = true;
    while (changed) {
      changed = false;
      for (const token of tokens) {
        if (used.has(token)) {
          continue;
        }
        const value = values.get(token);
        const sourceToken = value === undefined ? undefined : pureAlias(value);
        if (usedByUtility(token, source) || (sourceToken !== undefined && used.has(sourceToken))) {
          used.add(token);
          changed = true;
        }
      }
    }

    expect([...tokens].filter((name) => !used.has(name))).toEqual([]);
  });
});
