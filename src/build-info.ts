import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { execSync } from "node:child_process";

export type BuildInfo = {
  version: string;
  commitSha: string;
};

const packageVersion = (): string => {
  const pkg = JSON.parse(readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8")) as {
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
  const candidates = [
    join(import.meta.dirname, "build-info.json"),
    join(import.meta.dirname, "..", "build-info.json"),
  ];
  for (const path of candidates) {
    if (!existsSync(path)) continue;
    const parsed = JSON.parse(readFileSync(path, "utf8")) as BuildInfo;
    if (typeof parsed.version === "string" && typeof parsed.commitSha === "string") return parsed;
  }
  return { version: packageVersion(), commitSha: gitCommitSha() };
};
