import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export type BuildInfo = {
  version: string;
  commitSha: string;
};

// Electron main.cjs: esbuild `define` maps import.meta.dirname → __dirname (see build-electron.ts).
const moduleDir = (): string => {
  const dir = import.meta.dirname;
  if (typeof dir === "string" && dir.length > 0) return dir;
  return fileURLToPath(new URL(".", import.meta.url));
};

const packageVersion = (): string => {
  const pkg = JSON.parse(readFileSync(join(moduleDir(), "..", "package.json"), "utf8")) as {
    version: string;
  };
  return pkg.version;
};

const gitCommitSha = (): string => {
  try {
    return execSync("git rev-parse --short=7 HEAD", { encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
};

/** Whether the git checkout has uncommitted changes (for diagnostics export). */
export const gitWorkingTreeDirty = (): boolean => {
  try {
    return execSync("git status --porcelain", { encoding: "utf8" }).trim() !== "";
  } catch {
    return false;
  }
};

/** Written on each production build; in dev falls back to package.json + current git HEAD. */
export const readBuildInfo = (): BuildInfo => {
  const dir = moduleDir();
  const candidates = [join(dir, "build-info.json"), join(dir, "..", "build-info.json")];
  for (const path of candidates) {
    if (!existsSync(path)) continue;
    const parsed = JSON.parse(readFileSync(path, "utf8")) as BuildInfo;
    if (typeof parsed.version === "string" && typeof parsed.commitSha === "string") return parsed;
  }
  return { version: packageVersion(), commitSha: gitCommitSha() };
};
