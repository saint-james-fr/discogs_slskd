/**
 * Dev-only preflight: refuse to start `yarn dev` while the installed app is running.
 *
 * Two processes on one library is how the duplicate files were born: neither can see the other's index, so each
 * treats every file the other filed as a name collision and writes " (2)" beside it. Nothing inside one process can
 * detect that, so the mistake is caught here, before the dev server has an index of its own.
 *
 * This runs from `yarn dev` only. A packaged build never calls it.
 *
 * Exits 0 when it is safe to start, 1 with an explanation when it is not. `--force` skips the check.
 */
import { execFileSync } from "node:child_process";

const force = process.argv.includes("--force");
const APP = "/Applications/darksoulseek.app";
// The Electron binary, not the bundle path. `pgrep -f` matches the command line, and the bundle path also matches
// the slskd daemon bundled inside it ("…/darksoulseek.app/Contents/Resources/slskd/slskd"), which outlives a quit
// app. Only the app itself writes the library, so only it is the conflict this guard is about.
const APP_BINARY = `${APP}/Contents/MacOS/`;

const runningProcesses = (): string[] => {
  try {
    // pgrep -f matches the full command line; the app runs its Electron binary plus a bundled server and slskd.
    const out = execFileSync("/usr/bin/pgrep", ["-fl", APP_BINARY], { encoding: "utf8" });
    return out
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "");
  } catch {
    // pgrep exits 1 when nothing matches, which is the ordinary case.
    return [];
  }
};

const main = (): void => {
  const running = runningProcesses();
  if (running.length === 0) return;

  console.error(
    [
      `The installed app is running (${APP}):`,
      "",
      ...running.map((line) => `  ${line}`),
      "",
      "It writes the same library this dev server would use, and two processes on one library cannot see each",
      'other\'s files: each one files its downloads beside the other\'s, which is where the " (2)" copies came from.',
      "",
      "Quit it first (⌘Q), or start with `yarn dev --force` if you really mean to run both.",
    ].join("\n"),
  );
  if (!force) process.exit(1);
  console.error("\n--force: starting anyway.");
};

main();
