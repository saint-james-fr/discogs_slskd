import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { SLSKD_BINARY_NAME, slskdOutDir, type SlskdTarget } from "./fetch-slskd.ts";

// The gate between "the bundle was built" and "electron-builder packs it". A payload without its slskd binary
// cannot download anything, and without the right ffmpeg it cannot write cover art. Both are checked here so the
// failure names the target instead of surfacing later as a splash screen that says "Soulseek couldn't start".

const root = join(import.meta.dirname, "..");

const readArg = (name: string): string | null => {
  const flag = process.argv.find((arg) => arg.startsWith(`--${name}=`));
  return flag === undefined ? null : flag.slice(`--${name}=`.length);
};

const TARGETS: readonly SlskdTarget[] = ["darwin-arm64", "darwin-x64", "win32-x64"];

const readTarget = (): SlskdTarget => {
  const value = readArg("target") ?? "darwin-arm64";
  const match = TARGETS.find((candidate) => candidate === value);
  if (match === undefined) throw new Error(`verify-release-target: unknown target ${value}`);
  return match;
};

const target = readTarget();

const fail = (message: string): never => {
  throw new Error(`verify-release-target (${target}): ${message}`);
};

// The first bytes of a binary: MZ is a Windows PE image, ELF a Linux one, and anything else is neither.
const magicOf = (path: string): string => readFileSync(path).subarray(0, 4).toString("latin1");

// Mach-O is not one magic but four, depending on byte order and 32/64-bit-ness. Compared as hex so the byte
// order is explicit rather than relying on how a string literal happens to be encoded.
const MACH_O_MAGICS = new Set([0xfeedface, 0xcefaedfe, 0xfeedfacf, 0xcffaedfe]);

const binaryKind = (path: string): "windows" | "linux" | "macos" | "unknown" => {
  const magic = magicOf(path);
  if (magic.startsWith("MZ")) return "windows";
  if (magic.startsWith("\u007fELF")) return "linux";
  if (MACH_O_MAGICS.has(readFileSync(path).readUInt32BE(0))) return "macos";
  return "unknown";
};

// The check that matters: a payload carrying another platform's binary builds and packages perfectly, then fails
// on the user's machine. A Mach-O ffmpeg inside the Windows zip is silent here and broken there.
const assertBinaryKind = (path: string, target: SlskdTarget): void => {
  const kind = binaryKind(path);
  const expected = target === "win32-x64" ? "windows" : "macos";
  if (kind !== expected) {
    fail(`${path} is a ${kind} binary, but ${target} needs a ${expected} one. Run the build for this target.`);
  }
};

const serverEntry = join(root, "dist", "server", "server.js");
if (!existsSync(serverEntry)) fail("missing dist/server/server.js. Run the build first.");

// 1. slskd: present, and the right kind of file for the target.
const binary = join(slskdOutDir(join(root, "dist"), target), SLSKD_BINARY_NAME[target]);
if (!existsSync(binary)) {
  fail(`slskd is missing at ${binary}. Fetch it: tsx scripts/fetch-slskd.ts --target=${target}`);
}
if (target === "win32-x64") {
  // A Windows binary cannot be executed here, so its format and size are what prove it is a real, self-contained
  // build rather than a stray Mac payload in the wrong folder.
  assertBinaryKind(binary, target);
  const size = statSync(binary).size;
  if (size < 50 * 1024 * 1024) fail(`${binary} is ${size} bytes, too small for a self-contained slskd build.`);
  console.log(`verify-release-target: slskd.exe ready (${target}, ${Math.round(size / 1024 / 1024)} MB)`);
} else {
  const mode = statSync(binary).mode;
  if ((mode & 0o111) === 0) fail(`${binary} is not executable (mode ${mode.toString(8)}).`);
  const version = execFileSync(binary, ["--version"], { encoding: "utf8" }).trim();
  if (!/^\d+\.\d+/.test(version)) fail(`${binary} --version printed "${version}", which is not a version.`);
  console.log(`verify-release-target: slskd ${version.split(" ")[0]} ready (${target})`);
}

// 2. ffmpeg: the file name has to match the target, since the runtime looks for exactly one.
const ffmpegName = target === "win32-x64" ? "ffmpeg.exe" : "ffmpeg";
const ffmpeg = join(root, "dist", `ffmpeg-${target}`, ffmpegName);
if (!existsSync(ffmpeg)) fail(`missing ${ffmpeg}.`);
assertBinaryKind(ffmpeg, target);
console.log(`verify-release-target: ${ffmpegName} ready (${target})`);

// 3. The server bundle is shared by both targets, but a Windows path branch that got tree-shaken away would be a
// runtime failure on the user's machine and invisible here.
if (!readFileSync(serverEntry, "utf8").includes("win32")) {
  fail("the server bundle has no win32 branches: the platform-dependent paths were tree-shaken out.");
}
console.log("verify-release-target: server bundle keeps its win32 branches");
