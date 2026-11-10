import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { execFileSync } from "node:child_process";

// Downloads the slskd release the app ships, verifies it, and puts the binary in dist/slskd/.
//
// slskd is a self-contained .NET build: no runtime to install, no container. It is fetched rather than committed
// because the archive is ~51 MB and the binary ~123 MB, and it changes only when SLSKD_VERSION changes. The
// checksum is pinned, so a corrupted or substituted download fails the build instead of shipping.

export const SLSKD_VERSION = "0.26.2";

// SHA-256 of the release archive, per platform. A version bump must update both, deliberately.
export const SLSKD_ARCHIVE_SHA256: Record<string, string> = {
  "darwin-arm64": "18d3ebf7760cd93296b61f640c87b383b41a142cd445a04a633d3b596313ef85",
};

const ARCHIVE_NAME = (arch: string): string => `slskd-${SLSKD_VERSION}-osx-${arch}.zip`;

const downloadUrl = (arch: string): string =>
  `https://github.com/slskd/slskd/releases/download/${SLSKD_VERSION}/${ARCHIVE_NAME(arch)}`;

export type FetchResult = { path: string; cached: boolean };

const sha256Of = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex");

const slskdArch = (arch: string = process.arch): string => (arch === "arm64" ? "arm64" : "x64");

// The extracted binary is the last thing written, so its presence means the extraction finished.
const binaryPath = (outDir: string): string => join(outDir, "slskd");

export const fetchSlskd = async (
  outDir: string,
  options: { arch?: string; force?: boolean } = {},
): Promise<FetchResult> => {
  const arch = slskdArch(options.arch);
  const key = `darwin-${arch}`;
  const expected = SLSKD_ARCHIVE_SHA256[key];
  if (expected === undefined) {
    throw new Error(`No pinned slskd checksum for ${key}. Add one to SLSKD_ARCHIVE_SHA256 before building.`);
  }

  const binary = binaryPath(outDir);
  // A cached binary from the same version is trusted: it was verified when it was written.
  const stamp = join(outDir, ".version");
  if (
    !options.force &&
    existsSync(binary) &&
    existsSync(stamp) &&
    readFileSync(stamp, "utf8").trim() === SLSKD_VERSION
  ) {
    return { path: binary, cached: true };
  }

  mkdirSync(outDir, { recursive: true });
  const archive = join(outDir, ARCHIVE_NAME(arch));
  const url = downloadUrl(arch);
  console.log(`fetch-slskd: downloading ${url}`);
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok) {
    throw new Error(`fetch-slskd: ${url} answered HTTP ${response.status}`);
  }
  writeFileSync(archive, Buffer.from(await response.arrayBuffer()));

  const actual = sha256Of(archive);
  if (actual !== expected) {
    rmSync(archive, { force: true });
    throw new Error(`fetch-slskd: checksum mismatch for ${ARCHIVE_NAME(arch)}\n  expected ${expected}\n  actual   ${actual}`);
  }

  // ditto preserves the executable bit and the archive's structure; unzip would need a separate chmod pass on
  // some systems and loses symlinks. ditto ships with macOS, which is the only platform this script targets.
  execFileSync("ditto", ["-x", "-k", archive, outDir], { stdio: "inherit" });
  rmSync(archive, { force: true });

  if (!existsSync(binary)) {
    throw new Error(`fetch-slskd: archive did not contain a slskd binary at ${binary}`);
  }
  chmodSync(binary, 0o755);
  writeFileSync(stamp, SLSKD_VERSION, "utf8");
  return { path: binary, cached: false };
};

// `tsx scripts/fetch-slskd.ts` for a manual run; the build imports fetchSlskd instead.
if (import.meta.url === `file://${process.argv[1]}`) {
  const out = join(import.meta.dirname, "..", "dist", "slskd");
  const result = await fetchSlskd(out, { force: process.argv.includes("--force") });
  console.log(`fetch-slskd: ${result.cached ? "cached" : "fetched"} ${result.path}`);
}
