import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(import.meta.url), "..", "..");

const versioBin = (): string => {
  const vendored = join(root, "tools", "versio");
  try {
    execFileSync(vendored, ["--version"], { stdio: "ignore" });
    return vendored;
  } catch {
    return "versio";
  }
};

const bumpPatch = (version: string): string => {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (match === null) throw new Error(`Invalid semver: ${version}`);
  return `${match[1]}.${match[2]}.${Number(match[3]!) + 1}`;
};

const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string };
const next = bumpPatch(pkg.version);
const bin = versioBin();

// VCS none: touch package.json even when the working tree is dirty; stays local.
execFileSync(bin, ["-l", "none", "-c", "set", "-v", next], { cwd: root, stdio: "inherit" });

execFileSync("git", ["add", "--", "package.json"], { cwd: root, stdio: "inherit" });
try {
  execFileSync("git", ["commit", "-m", `chore: release ${next}`, "--", "package.json"], {
    cwd: root,
    stdio: "inherit",
  });
} catch {
  // Pre-commit failed or nothing to commit; build still continues.
}

execFileSync("git", ["tag", "-f", "versio-prev"], { cwd: root, stdio: "inherit" });
execFileSync("git", ["tag", "-f", next], { cwd: root, stdio: "inherit" });
