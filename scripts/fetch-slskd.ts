import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { inflateRawSync } from "node:zlib";

import { execFileSync } from "node:child_process";

// Downloads the slskd release the app ships, verifies it, and puts the binary in dist/slskd/.
//
// slskd is a self-contained .NET build: no runtime to install, no container. It is fetched rather than committed
// because the archive is ~52 MB and the binary ~123 MB, and it changes only when SLSKD_VERSION changes. The
// checksum is pinned, so a corrupted or substituted download fails the build instead of shipping.
//
// The platform is a parameter, not process.platform: `build:all` cross-fetches the Windows build from a Mac.

export const SLSKD_VERSION = "0.26.2";

// "darwin-arm64" | "darwin-x64" | "win32-x64". A release tag has no Windows arm64 build we pin, so an arm64
// Windows machine runs the x64 binary under emulation, which .NET handles.
// "linux-x64" is the Linux build for headless server deployments. It is not an Electron target.
export type SlskdTarget = "darwin-arm64" | "darwin-x64" | "win32-x64" | "linux-x64";

// SHA-256 of the release archive, per target. A version bump must update all of them, deliberately.
// Only darwin-arm64 is pinned from a downloaded artifact; a target without a pin refuses to build below.
export const SLSKD_ARCHIVE_SHA256: Record<SlskdTarget, string> = {
  "darwin-arm64": "18d3ebf7760cd93296b61f640c87b383b41a142cd445a04a633d3b596313ef85",
  "darwin-x64": "1df5c0cbe3b44dd6fae78f2461b5dd3353930a3c5b4128a8309d63b6bd435d95",
  "win32-x64": "ffe186ecbedce15bf19b6a690c6213c669f34acc793ef53aa92390a5cd9c48f0",
  "linux-x64": "53102e91e0123f62d17627d5e02a24d9dcd08a165e75182c0f1d76d087510f37",
};

const ARCHIVE_NAME: Record<SlskdTarget, string> = {
  "darwin-arm64": `slskd-${SLSKD_VERSION}-osx-arm64.zip`,
  "darwin-x64": `slskd-${SLSKD_VERSION}-osx-x64.zip`,
  "win32-x64": `slskd-${SLSKD_VERSION}-win-x64.zip`,
  "linux-x64": `slskd-${SLSKD_VERSION}-linux-x64.zip`,
};

// The executable's name inside the archive, and the name the runtime looks for in dist/slskd/.
export const SLSKD_BINARY_NAME: Record<SlskdTarget, string> = {
  "darwin-arm64": "slskd",
  "darwin-x64": "slskd",
  "win32-x64": "slskd.exe",
  "linux-x64": "slskd",
};

// What `electron-builder --win` and `--mac` need to be told, derived from the same target.
export const slskdTargetForElectronPlatform = (platform: NodeJS.Platform, arch: string): SlskdTarget => {
  if (platform === "win32") return "win32-x64";
  return arch === "arm64" ? "darwin-arm64" : "darwin-x64";
};

const downloadUrl = (target: SlskdTarget): string =>
  `https://github.com/slskd/slskd/releases/download/${SLSKD_VERSION}/${ARCHIVE_NAME[target]}`;

export type FetchResult = { path: string; cached: boolean };

const sha256Of = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex");

const binaryPath = (outDir: string, target: SlskdTarget): string => join(outDir, SLSKD_BINARY_NAME[target]);

// The extracted tree is flat: slskd (or slskd.exe) sits beside its .dll files, so the whole directory is the
// payload. Each target gets its own dist/slskd-<target>/ so a Mac and a Windows build never overwrite each other,
// and electron-builder maps exactly one of them onto <resources>/slskd at packaging time.
export const slskdOutDir = (distDir: string, target: SlskdTarget): string => join(distDir, `slskd-${target}`);

// Extracted in-process, with no external tool: macOS has ditto, Windows has tar.exe (libarchive, not the Unix
// tar), so shelling out would make the build depend on which machine runs it.
const u16 = (buffer: Buffer, offset: number): number => buffer.readUInt16LE(offset);
const u32 = (buffer: Buffer, offset: number): number => buffer.readUInt32LE(offset);

// Minimal zip extractor: the archives are deflate or stored, with no encryption. Enough for a release zip and
// nothing more, which is why there is no dependency here.
export const extractZip = (archiveBytes: Buffer, outDir: string): void => {
  const endMagic = 0x06054b50;
  let end = archiveBytes.length - 22;
  while (end >= 0 && u32(archiveBytes, end) !== endMagic) end -= 1;
  if (end < 0) throw new Error("extractZip: not a zip archive (no end-of-central-directory record)");

  const entryCount = u16(archiveBytes, end + 10);
  let cursor = u32(archiveBytes, end + 16);
  for (let index = 0; index < entryCount; index += 1) {
    if (u32(archiveBytes, cursor) !== 0x02014b50) throw new Error("extractZip: corrupt central directory");
    const method = u16(archiveBytes, cursor + 10);
    const compressedSize = u32(archiveBytes, cursor + 20);
    const nameLength = u16(archiveBytes, cursor + 28);
    const extraLength = u16(archiveBytes, cursor + 30);
    const commentLength = u16(archiveBytes, cursor + 32);
    const localOffset = u32(archiveBytes, cursor + 42);
    const name = archiveBytes.toString("utf8", cursor + 46, cursor + 46 + nameLength);
    // Directory entries carry nothing to write; every file's parent is created before it is written.
    if (!name.endsWith("/")) {
      const localNameLength = u16(archiveBytes, localOffset + 26);
      const localExtraLength = u16(archiveBytes, localOffset + 28);
      const dataStart = localOffset + 30 + localNameLength + localExtraLength;
      const raw = archiveBytes.subarray(dataStart, dataStart + compressedSize);
      const data = method === 0 ? raw : method === 8 ? inflateRawSync(raw) : null;
      if (data === null) throw new Error(`extractZip: unsupported compression method ${method} for ${name}`);
      const destination = join(outDir, name);
      mkdirSync(dirname(destination), { recursive: true });
      writeFileSync(destination, data);
    }
    cursor += 46 + nameLength + extraLength + commentLength;
  }
};

export const fetchSlskd = async (
  target: SlskdTarget,
  distDir: string,
  options: { force?: boolean } = {},
): Promise<FetchResult> => {
  const expected = SLSKD_ARCHIVE_SHA256[target];
  if (expected === "") {
    throw new Error(
      `No pinned slskd checksum for ${target}. Download ${ARCHIVE_NAME[target]}, run sha256 on it, and add the ` +
        "hash to SLSKD_ARCHIVE_SHA256 before building that target.",
    );
  }

  const outDir = slskdOutDir(distDir, target);
  const binary = binaryPath(outDir, target);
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
  const url = downloadUrl(target);
  console.log(`fetch-slskd: downloading ${url}`);
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok) {
    throw new Error(`fetch-slskd: ${url} answered HTTP ${response.status}`);
  }
  // Hashed in memory: the archive is ~52 MB, and a temp file would leave a copy behind on a failed download.
  const archiveBytes = Buffer.from(await response.arrayBuffer());
  const actual = createHash("sha256").update(archiveBytes).digest("hex");
  if (actual !== expected) {
    throw new Error(`fetch-slskd: checksum mismatch for ${ARCHIVE_NAME[target]}\n  expected ${expected}\n  actual   ${actual}`);
  }

  extractZip(archiveBytes, outDir);

  if (!existsSync(binary)) {
    throw new Error(`fetch-slskd: archive did not contain ${SLSKD_BINARY_NAME[target]} at ${binary}`);
  }
  // A Windows binary has no execute bit to set; chmod is a no-op there and keeps the Mac build runnable.
  chmodSync(binary, 0o755);
  writeFileSync(stamp, SLSKD_VERSION, "utf8");
  return { path: binary, cached: false };
};

// `tsx scripts/fetch-slskd.ts` for a manual run; the build imports fetchSlskd instead.
if (import.meta.url === `file://${process.argv[1]}`) {
  const target = (process.argv.find((arg) => arg.startsWith("--target="))?.slice("--target=".length) ??
    slskdTargetForElectronPlatform(process.platform, process.arch)) as SlskdTarget;
  const result = await fetchSlskd(target, join(import.meta.dirname, "..", "dist"), {
    force: process.argv.includes("--force"),
  });
  console.log(`fetch-slskd: ${result.cached ? "cached" : "fetched"} ${result.path}`);
}
