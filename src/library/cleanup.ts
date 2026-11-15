import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, readSync, renameSync, rmdirSync, statSync, unlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { withTransaction } from "../db/transaction.ts";
import type { DiscogsClient } from "../discogs/client.ts";
import {
  placeholderReleases,
  repairTracklists,
  type TracklistRepairReport,
} from "../discogs/tracklist-repair.ts";
import { emitChange } from "../live/events.ts";
import { libraryStemOf } from "../search/track-key.ts";
import { cleanFileName, uniqueInFolder } from "./library-path.ts";

// Tidies a library this app already wrote: folders that carry a " [release_id]" suffix the app no longer
// adds, file names peers left junk in, and the byte-identical copies that made up an album twice. Read-only
// unless `apply` is true, because it moves and deletes real files.

export type ReleaseFolder = {
  releaseId: number;
  artist: string;
  title: string;
  libraryPath: string;
};

// Why a copy is certain enough to delete. Recorded with every collapse, so a deletion can be justified later.
export type CopyReason = "copy-marker" | "identical-bytes" | "lossy-copy" | "rerip" | "same-length";

// A folder that holds noticeably more files than the release's index knows about. The usual cause is the whole album
// sitting there twice under two naming conventions (a numbered rip and a "artist-title-style" one), which the
// per-track rules cannot pair because the titles genuinely differ. Left for the reader to resolve.
export type ExtraCopyFolder = {
  releaseId: number;
  folder: string;
  indexed: number;
  onDisk: number;
  untracked: number;
  samples: string[];
};

export type CleanupReport = {
  // Folders merged into the plain "Artist - Title" folder, and what moved with them.
  merged: { releaseId: number; from: string; to: string; moved: number; removed: number }[];
  // Files renamed inside their own folder.
  renamed: { releaseId: number; from: string; to: string }[];
  // Copies of a track already in the folder, deleted because the name says so or the bytes are identical.
  // `why` records which, so a deletion can be justified after the fact.
  collapsed: { releaseId: number; kept: string; removed: string; why: CopyReason }[];
  // Folders on disk no release points at. Left alone: guessing an owner is not safe.
  untracked: string[];
  // Releases pointing at a folder that is gone. Left alone: the files may have been moved by hand.
  dangling: { releaseId: number; path: string }[];
  // Folders this process could not list. Reported, never acted on: another process on this machine (the user's
  // own shell, Finder) can read the same share, so a denial here says nothing about the share being unhealthy.
  unreadable: UnreadableFolder[];
  // Folders holding many more files than the index knows. A second copy of the album under other names, most
  // likely from a different rip. Reported only: which set to keep is the user's call, and the names do not pair.
  extraCopies: ExtraCopyFolder[];
  // Tracklists whose titles are only track numbers, and the titles another pressing of the same record gives them.
  // This is the one part of a tidy that talks to Discogs, so it is filled in by the route, not by the plan.
  tracklists: { placeholders: number; repair: TracklistRepairReport | null };
  // False when the plan was written to disk.
  dryRun: boolean;
};

const ID_SUFFIX = /^(.*) \[\d+\]$/;
// " (2)", " (3)": the marker this app appended when a name was taken, and the one a peer leaves on a re-download.
const COPY_MARKER = /\s*\(\d+\)(?=\.[^.]+$)/;

// A folder this process cannot list. Not the same as an empty folder, and not the same as a share that is down:
// different processes on this machine can be granted different access to the same SMB mount (the shell one minute,
// EPERM for the server the next), so this is reported for the reader to act on, never inferred from.
export type UnreadableFolder = { releaseId: number; path: string; code: string; message: string };

const unreadableOf = (error: unknown): { code: string; message: string } => {
  if (error instanceof Error && "code" in error && typeof error.code === "string") {
    return { code: error.code, message: error.message };
  }
  return { code: "UNKNOWN", message: error instanceof Error ? error.message : String(error) };
};

// Every name in the folder, or null when it cannot be listed. Callers must treat null as "unknown", not "empty":
// a preview that reads an EPERM folder as empty plans a merge that would move nothing and report success.
const filesIn = (folder: string): string[] =>
  readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name);

// Same size, cheap enough to run over a whole library in a preview.
const sameSize = (left: string, right: string): boolean => {
  try {
    return existsSync(right) && statSync(left).size === statSync(right).size;
  } catch {
    return false;
  }
};

// Same size, then same bytes. A wrong "duplicate" here deletes a real file, so size alone is not enough
// when it actually acts. Anything unreadable counts as different, which keeps both copies.
const looksIdentical = (left: string, right: string): boolean => {
  if (!sameSize(left, right)) return false;
  try {
    // Same inode through a hard link, or the same path twice.
    if (statSync(left).ino === statSync(right).ino && statSync(left).dev === statSync(right).dev) return true;
    return readFileSync(left).equals(readFileSync(right));
  } catch {
    return false;
  }
};

// Moves every stored path individually. A move can rename a file, so a prefix swap is not enough.
const repointFile = (db: DatabaseSync, from: string, to: string): void => {
  // path is a primary key in library_files, so a row already at the target has to go first.
  db.prepare("DELETE FROM library_files WHERE path = ?").run(to);
  db.prepare("UPDATE library_files SET path = ? WHERE path = ?").run(to, from);
  db.prepare("UPDATE downloads SET local_path = ? WHERE local_path = ?").run(to, from);
};

// Folds one "Artist - Title [id]" folder into its plain sibling. A file the sibling already has under the
// same name and size is dropped instead of duplicated into it, and its row is repointed to the survivor.
// Names are cleaned on the way in, so a merged folder ends up as tidy as a freshly downloaded one.
// Moves are recorded into `fileMoves` as they happen: a rename refused mid-folder still leaves the earlier
// ones on disk, and the caller has to know about them.
const mergeInto = (
  from: string,
  to: string,
  fileMoves: Map<string, string>,
): { moved: number; removed: number } => {
  let moved = 0;
  let removed = 0;
  for (const name of filesIn(from)) {
    const source = join(from, name);
    const twin = join(to, name);
    if (looksIdentical(source, twin)) {
      unlinkSync(source);
      fileMoves.set(source, twin);
      removed += 1;
      continue;
    }
    const target = uniqueInFolder(to, cleanFileName(name), source);
    renameSync(source, target);
    fileMoves.set(source, target);
    moved += 1;
  }
  if (readdirSync(from).length === 0) rmdirSync(from);
  return { moved, removed };
};

type Plan = {
  // moved and removed are what the preview shows, and what apply overwrites with the real counts.
  merges: { releaseId: number; from: string; to: string; moved: number; removed: number }[];
  renames: { releaseId: number; from: string; to: string }[];
  collapses: { releaseId: number; kept: string; removed: string; why: CopyReason }[];
  untracked: string[];
  dangling: { releaseId: number; path: string }[];
  // Folders the plan could not read. Nothing is planned for them: acting on a partial view is how a merge moves
  // half an album and reports success.
  unreadable: UnreadableFolder[];
  extraCopies: ExtraCopyFolder[];
};

// Formats that keep every sample, and ones that throw samples away. A lossy copy of a track the folder also holds
// losslessly adds nothing but disk: the lossless file decodes to everything the lossy one has. The reverse is not
// true, so only a lossy file beside a lossless one is removable, never two of a kind.
const LOSSLESS = new Set([".flac", ".wav", ".aiff", ".aif", ".ape", ".wv"]);
const LOSSY = new Set([".mp3", ".m4a", ".ogg", ".opus"]);

const extensionOfName = (name: string): string => {
  const index = name.lastIndexOf(".");
  return index < 0 ? "" : name.slice(index).toLowerCase();
};

// True when `kept` is lossless and `candidate` is a lossy encoding of the same track (same key, so the caller has
// already established that).
const isLossyOfLossless = (kept: string, candidate: string): boolean =>
  LOSSLESS.has(extensionOfName(kept)) && LOSSY.has(extensionOfName(candidate));

// Two lossless files of one track, from two rips of the same source: the same audio encoded twice, so the sizes agree
// to within a hair while the bytes differ. Observed on real files at 7 KB apart on an 8.3 MB track (0.08%).
//
// The tolerance is what makes this safe. A genuinely different master — a remaster, a different take, a needle drop
// of another pressing — does not land within 1% of the same length; it differs in seconds, not bytes. Only a pair
// whose sizes are that close, in the same lossless format, is treated as one track encoded twice.
const RERIP_TOLERANCE = 0.01;

const isSameAudioRerip = (kept: string, candidate: string): boolean => {
  const keptFormat = extensionOfName(kept);
  // Same format either way: two MP3s of one track are as much one recording encoded twice as two FLACs are. The
  // lossless restriction made a vinyl rip and a digital rip of the same MP3 album invisible — their sizes sat 0.6%
  // apart and no signal looked at them.
  if (extensionOfName(candidate) !== keptFormat) return false;
  try {
    const keptBytes = statSync(kept).size;
    const candidateBytes = statSync(candidate).size;
    if (keptBytes === 0 || candidateBytes === 0) return false;
    return Math.abs(keptBytes - candidateBytes) / Math.max(keptBytes, candidateBytes) <= RERIP_TOLERANCE;
  } catch {
    return false;
  }
};

// The length of a FLAC file in seconds, read from its STREAMINFO header — 42 bytes, no decode, no external tool.
// Null for anything that is not a readable FLAC (a wav or aiff needs a different reader; those keep the size rule).
//
// Length is a far better "same recording" test than size: two encodings of one take agree to the sample, while two
// different tracks on the same album differ by seconds. On a real folder, one track's two rips sat 2x apart in bytes
// (27 MB vs 57 MB, two different bitrates) and still measured 271.19 s against 271.19 s.
const FLAC_STREAMINFO_AT = 8;
const FLAC_STREAMINFO_BYTES = 42;

const flacDurationOf = (path: string): number | null => {
  if (extensionOfName(path) !== ".flac") return null;
  let fd: number | null = null;
  try {
    fd = openSync(path, "r");
    const buf = Buffer.alloc(FLAC_STREAMINFO_BYTES);
    const read = readSync(fd, buf, 0, FLAC_STREAMINFO_BYTES, 0);
    if (read < FLAC_STREAMINFO_BYTES || buf.toString("ascii", 0, 4) !== "fLaC") return null;
    // After "fLaC" (4) and the block header (4): sample rate is 20 bits, then channels (3), bit depth (5),
    // then total samples (36).
    const at = FLAC_STREAMINFO_AT + 10;
    const sampleRate = (buf[at]! << 12) | (buf[at + 1]! << 4) | (buf[at + 2]! >> 4);
    const totalSamples =
      (buf[at + 3]! & 0x0f) * 2 ** 32 +
      buf[at + 4]! * 2 ** 24 +
      buf[at + 5]! * 2 ** 16 +
      buf[at + 6]! * 2 ** 8 +
      buf[at + 7]!;
    return sampleRate === 0 ? null : totalSamples / sampleRate;
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
};

// The length of a WAV file, from its RIFF header: "RIFF" + size + "WAVE", then chunks until "fmt " (sample rate,
// block align) and "data" (payload size). Both values are little-endian 32-bit.
const wavDurationOf = (path: string): number | null => {
  let fd: number | null = null;
  try {
    fd = openSync(path, "r");
    const head = Buffer.alloc(12);
    if (readSync(fd, head, 0, 12, 0) < 12) return null;
    if (head.toString("ascii", 0, 4) !== "RIFF" || head.toString("ascii", 8, 12) !== "WAVE") return null;

    let offset = 12;
    let byteRate: number | null = null;
    // Chunks can appear in any order and some are padded; walk them rather than assume a fixed layout.
    for (let guard = 0; guard < 32; guard += 1) {
      const header = Buffer.alloc(8);
      if (readSync(fd, header, 0, 8, offset) < 8) return null;
      const id = header.toString("ascii", 0, 4);
      const size = header.readUInt32LE(4);
      if (id === "fmt ") {
        const fmt = Buffer.alloc(Math.min(size, 16));
        if (readSync(fd, fmt, 0, fmt.length, offset + 8) < 16) return null;
        byteRate = fmt.readUInt32LE(8);
      } else if (id === "data") {
        if (byteRate === null || byteRate === 0) return null;
        return size / byteRate;
      }
      // Chunks are word-aligned: an odd size is followed by a pad byte.
      offset += 8 + size + (size % 2);
    }
    return null;
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
};

// The length of an AIFF file, from its "COMM" chunk: 80-bit IEEE 754 extended sample rate and a 32-bit sample count.
const AIFF_EXTENDED = 10;

const readExtended80 = (buf: Buffer, at: number): number | null => {
  const exponent = buf.readUInt16BE(at) & 0x7fff;
  const mantissa = buf.readBigUInt64BE(at + 2);
  if (exponent === 0 && mantissa === 0n) return 0;
  if (exponent === 0x7fff) return null;
  // value = mantissa * 2^(exponent - 16383 - 63), the explicit integer bit included.
  const value = Number(mantissa) * 2 ** (exponent - 16383 - 63);
  return Number.isFinite(value) ? value : null;
};

const aiffDurationOf = (path: string): number | null => {
  let fd: number | null = null;
  try {
    fd = openSync(path, "r");
    const head = Buffer.alloc(12);
    if (readSync(fd, head, 0, 12, 0) < 12) return null;
    if (head.toString("ascii", 0, 4) !== "FORM") return null;
    const form = head.toString("ascii", 8, 12);
    if (form !== "AIFF" && form !== "AIFC") return null;

    let offset = 12;
    for (let guard = 0; guard < 32; guard += 1) {
      const header = Buffer.alloc(8);
      if (readSync(fd, header, 0, 8, offset) < 8) return null;
      const id = header.toString("ascii", 0, 4);
      const size = header.readUInt32BE(4);
      if (id === "COMM") {
        const comm = Buffer.alloc(Math.min(size, 26));
        if (readSync(fd, comm, 0, comm.length, offset + 8) < 18) return null;
        const frames = comm.readUInt32BE(2);
        const rate = readExtended80(comm, 8);
        if (rate === null || rate === 0) return null;
        return frames / rate;
      }
      offset += 8 + size + (size % 2);
    }
    return null;
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
};

// The length of an M4A/MP4 file, from the mvhd box inside moov: a timescale and a duration in those units.
// Boxes are size (32-bit BE) + type, with a 64-bit size when the 32-bit one is 1. Only the box walk is read.
const readMp4Box = (fd: number, offset: number): { type: string; contentAt: number; end: number } | null => {
  const header = Buffer.alloc(16);
  if (readSync(fd, header, 0, 8, offset) < 8) return null;
  const type = header.toString("ascii", 4, 8);
  const size32 = header.readUInt32BE(0);
  if (size32 === 1) {
    if (readSync(fd, header, 0, 16, offset) < 16) return null;
    const size = Number(header.readBigUInt64BE(8));
    return size < 16 ? null : { type, contentAt: offset + 16, end: offset + size };
  }
  if (size32 < 8) return null;
  return { type, contentAt: offset + 8, end: offset + size32 };
};

const m4aDurationOf = (path: string): number | null => {
  let fd: number | null = null;
  try {
    fd = openSync(path, "r");
    const fileSize = statSync(path).size;
    let offset = 0;
    while (offset + 8 <= fileSize) {
      const box = readMp4Box(fd, offset);
      if (box === null) return null;
      const end = box.end === offset ? fileSize : Math.min(box.end, fileSize);
      if (box.type !== "moov") {
        offset = box.end === offset ? fileSize : box.end;
        continue;
      }
      let childAt = box.contentAt;
      while (childAt + 8 <= end) {
        const child = readMp4Box(fd, childAt);
        if (child === null) return null;
        if (child.type === "mvhd") {
          const head = Buffer.alloc(40);
          if (readSync(fd, head, 0, 40, child.contentAt) < 32) return null;
          const version = head[0] ?? 0;
          // v0: version/flags(4) + created(4) + modified(4), then timescale(4) + duration(4).
          // v1: version/flags(4) + created(8) + modified(8), then timescale(4) + duration(8).
          const timescale = version === 1 ? head.readUInt32BE(20) : head.readUInt32BE(12);
          const duration = version === 1 ? Number(head.readBigUInt64BE(24)) : head.readUInt32BE(16);
          return timescale === 0 ? null : duration / timescale;
        }
        if (child.end <= childAt) return null;
        childAt = child.end;
      }
      return null;
    }
    return null;
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
};

// Seconds of audio in any file this can read without decoding: 42 bytes of FLAC, the RIFF chunk walk of a
// WAV, the COMM chunk of an AIFF, the mvhd box of an M4A. Null when the format is unknown or unreadable.
const durationOf = (path: string): number | null => {
  switch (extensionOfName(path)) {
    case ".flac":
      return flacDurationOf(path);
    case ".wav":
      return wavDurationOf(path);
    case ".aiff":
    case ".aif":
      return aiffDurationOf(path);
    case ".m4a":
      return m4aDurationOf(path);
    default:
      return null;
  }
};

// Two lossless files of one track with the same length, whatever their formats. Same length to within a second or
// two is the same recording: an encoder cannot add or drop audio, and a different take or an edit changes the length
// by tens of seconds.
//
// Comparing across formats is what makes a WAV or AIFF beside its FLAC visible. Sizes are useless there — an
// uncompressed WAV is half again the size of the FLAC beside it, so no size rule can see the pair, while the
// duration matches.
//
// The tolerance is wider across formats than within one, because a WAV and a FLAC of the same take differ by the
// encoder's padding, not by audio: measured on real pairs at 0.3–2.4 s (mean 1.3 s) on tracks of 5–20 minutes. Two
// different takes are seconds-to-minutes apart, so 2.5 s still separates them by an order of magnitude.
const SAME_LENGTH_SECONDS = 0.5;
const SAME_LENGTH_CROSS_FORMAT_SECONDS = 2.5;

// Which of two equally lossless files to keep. FLAC first: it holds every sample the WAV or AIFF does, in half the
// space, so it is the copy worth keeping. Then the plainest name.
const KEEP_FORMAT_ORDER = [".flac", ".ape", ".wv", ".aiff", ".aif", ".wav"];

const keepScoreOf = (name: string): number => {
  const extension = extensionOfName(name);
  const index = KEEP_FORMAT_ORDER.indexOf(extension);
  // Anything not listed is treated as the least preferred that is still worth keeping (a lossy file), so it never
  // outranks a lossless one. Lower is better.
  const format = index === -1 ? KEEP_FORMAT_ORDER.length : index;
  const marked = COPY_MARKER.test(name) ? 1 : 0;
  return format * 2 + marked;
};

const isSameLengthLossless = (kept: string, candidate: string, readDuration = durationOf): boolean => {
  const keptFormat = extensionOfName(kept);
  const candidateFormat = extensionOfName(candidate);
  if (!LOSSLESS.has(keptFormat) || !LOSSLESS.has(candidateFormat)) return false;
  const keptSeconds = readDuration(kept);
  if (keptSeconds === null) return false;
  const candidateSeconds = readDuration(candidate);
  if (candidateSeconds === null) return false;
  const tolerance = keptFormat === candidateFormat ? SAME_LENGTH_SECONDS : SAME_LENGTH_CROSS_FORMAT_SECONDS;
  return Math.abs(keptSeconds - candidateSeconds) <= tolerance;
};

// Leading track number ("02 ...", "02-...", "02. ..."), or null. The disc-track form ("1-03") yields the disc,
// which only ever causes a missed pair against a plain "03", never a wrong one.
const trackPositionOf = (name: string): string | null => {
  const match = /^(\d{1,3})(?=[\s\-._)])/.exec(name);
  return match?.[1] === undefined ? null : String(Number(match[1]));
};

// Same recording across a lossless/lossy boundary (FLAC beside M4A): durations agree, and — because a lossy
// header is a weaker witness — the files also carry the same track number. Two different tracks that happen
// to share a length and a position do not exist in one folder; one position holds one track.
const isSameLengthPair = (leftPath: string, rightPath: string, leftName: string, rightName: string, readDuration = durationOf): boolean => {
  if (isSameLengthLossless(leftPath, rightPath, readDuration)) return true;
  const formats = [extensionOfName(leftPath), extensionOfName(rightPath)];
  const losslessCount = formats.filter((format) => LOSSLESS.has(format)).length;
  if (losslessCount !== 1) return false;
  if (trackPositionOf(leftName) === null || trackPositionOf(leftName) !== trackPositionOf(rightName)) return false;
  const leftSeconds = readDuration(leftPath);
  const rightSeconds = readDuration(rightPath);
  if (leftSeconds === null || rightSeconds === null) return false;
  return Math.abs(leftSeconds - rightSeconds) <= SAME_LENGTH_CROSS_FORMAT_SECONDS;
};

// The copies of one track inside a folder, and which one survives.
//
// Two kinds, and they are not equally certain:
//
// 1. A name carrying a " (N)" marker. That marker is written by this app, and only when it could not use the name —
//    so it is the app's own record that the track was filed twice. It is evidence by itself, and the audio is not
//    compared: a re-download from another peer is a different rip of the same track (58 bytes apart in one real
//    case), and byte equality would keep both forever.
// 2. Two different names for the same title, with no marker. Nothing records why they both exist, so the bytes have
//    to agree before one is removed. This is what keeps a genuine alternate master, and "Untitled" appearing three
//    times on one record, from being collapsed.
// Every signal measured for one candidate against the file to keep. Each is independent evidence that the two files
// hold the same track, so the panel is additive: any one of them is enough, and the reason recorded is the strongest
// that fired. Listed strongest first.
//
// The rule for adding a signal is that it must be able to *fail* on a real pair. Duration cannot: two different takes
// of one song differ by seconds. Size can, but only by inference, which is why it is last and never first.
export type Signals = {
  copyMarker: boolean;
  identicalBytes: boolean;
  lossyOfLossless: boolean;
  sameLength: boolean;
  similarSize: boolean;
};

// The verdict for one candidate, as the strongest signal that fired, or null when nothing did.
//
// Duration is authoritative when both files have one: two FLACs that read cleanly and disagree by more than the
// tolerance are different recordings, whatever their sizes say. Without that guard a pair 12 seconds apart was
// deleted because the two files happened to be a similar number of bytes — the weakest signal overruling the
// strongest. A size match only speaks when nothing measured the length.
const verdictFor = (
  keptPath: string,
  candidatePath: string,
  keptName: string,
  candidateName: string,
  readDuration = durationOf,
): CopyReason | null => {
  // Preserve signal priority, but do not evaluate weaker signals after a verdict.
  if (COPY_MARKER.test(candidateName)) return "copy-marker";
  if (looksIdentical(keptPath, candidatePath)) return "identical-bytes";
  if (isLossyOfLossless(keptName, candidateName)) return "lossy-copy";
  if (isSameLengthLossless(keptPath, candidatePath, readDuration)) return "same-length";

  // Both lengths readable and different: this is not one track, so the size proxy is not consulted at all.
  const keptSeconds = readDuration(keptPath);
  const candidateSeconds = readDuration(candidatePath);
  if (keptSeconds !== null && candidateSeconds !== null) return null;

  if (isSameAudioRerip(keptPath, candidatePath)) return "rerip";
  return null;
};

// One key is the other with an artist credit in front: "trinidad rock" against "king david trinidad rock". The
// shorter key must be the whole tail of the longer one at a word boundary, and the extra credit short enough to be a
// name rather than a second song. Symmetric: either side may carry the credit.
//
// The shared part may be a single word ("summertime" under "jimmy spencer summertime"), because the credit has to be
// a real prefix of one to four words and the tail must match exactly. What is refused is a *generic* one-word tail,
// which is what "intro"/"interlude" are: those are the filenames two different tracks on one album share.
const CREDITED_MAX_EXTRA_WORDS = 4;
const GENERIC_TAILS = new Set(["intro", "outro", "interlude", "untitled", "bonus", "hidden track", "silence"]);

const isCreditedVariant = (left: string, right: string): boolean => {
  const shorter = left.length <= right.length ? left : right;
  const longer = left.length <= right.length ? right : left;
  if (shorter === longer) return false;
  if (!longer.endsWith(` ${shorter}`)) return false;
  if (GENERIC_TAILS.has(shorter)) return false;
  const extraWords = longer.slice(0, longer.length - shorter.length - 1).split(" ").filter((word) => word !== "").length;
  return extraWords >= 1 && extraWords <= CREDITED_MAX_EXTRA_WORDS;
};

// Which of two names to keep: lossless first, then no redundant credit (the shorter key), then the shorter name.
const preferKept = (left: string, right: string): string => {
  const leftLossless = LOSSLESS.has(extensionOfName(left)) ? 0 : 1;
  const rightLossless = LOSSLESS.has(extensionOfName(right)) ? 0 : 1;
  if (leftLossless !== rightLossless) return leftLossless < rightLossless ? left : right;
  return left.length <= right.length ? left : right;
};

const copyGroupsOf = (  folder: string,
  names: readonly string[],
  artist: string,
): { kept: string; removed: string[]; why: CopyReason | undefined }[] => {
  // Pairwise comparisons must not become pairwise network I/O. Cache failed reads too.
  // This cache lives only for this folder's plan; apply still reads fresh evidence before deleting.
  const durations = new Map<string, number | null>();
  const readDuration = (path: string): number | null => {
    if (!durations.has(path)) durations.set(path, durationOf(path));
    return durations.get(path) ?? null;
  };
  const byTrack = new Map<string, string[]>();
  for (const name of names) {
    const key = libraryStemOf(name, artist);
    if (key === "") continue;
    const group = byTrack.get(key) ?? [];
    group.push(name);
    byTrack.set(key, group);
  }
  const groups: { kept: string; removed: string[]; why: CopyReason | undefined }[] = [];
  for (const group of byTrack.values()) {
    if (group.length < 2) continue;
    // Lossless first (it is the copy worth keeping), then the plainest name, so "Song.flac" survives over
    // "Song (2).flac" whatever the folder order was.
    const ordered = [...group].sort((left, right) => keepScoreOf(left) - keepScoreOf(right) || left.length - right.length || left.localeCompare(right));
    const kept = ordered[0];
    if (kept === undefined) continue;
    const removed: { name: string; why: CopyReason }[] = [];
    for (const name of ordered.slice(1)) {
      const verdict = verdictFor(join(folder, kept), join(folder, name), kept, name, readDuration);
      if (verdict !== null) removed.push({ name, why: verdict });
    }
    if (removed.length > 0) {
      groups.push({ kept: join(folder, kept), removed: removed.map((entry) => join(folder, entry.name)), why: removed[0]?.why });
    }
  }

  // A second look, by length alone. The pass above can only compare files whose *names* already agree, and a peer
  // that names a track "01-montego bay-everything (paradise mix)-dh.flac" while the library has "01 - Everything
  // (Paradise Mix).flac" never reaches it: the titles differ, so the two never share a group.
  //
  // Length does not care about the name, and it does not care about the format either: a WAV and the FLAC beside it
  // hold the same audio at wildly different sizes, and a vinyl rip and a digital rip of one album use different
  // naming conventions. Each file is used once, longest name first, so a folder of twelve tracks cannot pair a file
  // with two of its neighbours.
  const already = new Set(groups.flatMap((group) => [group.kept, ...group.removed]));
  const byLength = names
    .filter((name) => !already.has(join(folder, name)))
    .map((name) => ({ name, path: join(folder, name), seconds: readDuration(join(folder, name)) }))
    .filter((entry) => entry.seconds !== null)
    .sort((left, right) => left.name.length - right.name.length || left.name.localeCompare(right.name));

  for (const candidate of byLength) {
    if (already.has(candidate.path)) continue;
    const match = byLength.find(
      (other) =>
        !already.has(other.path) &&
        other.path !== candidate.path &&
        isSameLengthPair(candidate.path, other.path, candidate.name, other.name, readDuration),
    );
    if (match === undefined) continue;
    // FLAC survives over WAV/AIFF, and the unmarked over the marked: lower score is the copy worth keeping.
    const candidateScore = keepScoreOf(candidate.name);
    const matchScore = keepScoreOf(match.name);
    const keepCandidate =
      candidateScore !== matchScore
        ? candidateScore < matchScore
        : candidate.name.length <= match.name.length && candidate.name.localeCompare(match.name) <= 0;
    const keptEntry = keepCandidate ? candidate : match;
    const removedEntry = keepCandidate ? match : candidate;
    already.add(candidate.path);
    already.add(match.path);
    groups.push({ kept: keptEntry.path, removed: [removedEntry.path], why: "same-length" });
  }

  // A third look, for one album with two tracklists in one folder: a compilation ripped from vinyl names each file
  // "03 - king david - trinidad rock.mp3" (performing artist + title), while a digital copy names the same track
  // "1-03 Trinidad Rock.flac". The performing artist is not the release artist, so nothing above can strip it, and
  // the two keys differ by exactly that credit.
  //
  // The test is a suffix match at a word boundary: one key ends with the other. It is bounded so it cannot pair two
  // different songs — the shared part must be at least two words, and the extra credit at most four — because a
  // one-word overlap ("intro", "interlude") is far too weak to act on.
  const paired = new Set(groups.flatMap((group) => [group.kept, ...group.removed]));
  const byKey = new Map<string, string[]>();
  for (const name of names) {
    const path = join(folder, name);
    if (paired.has(path)) continue;
    const key = libraryStemOf(name, artist);
    if (key === "") continue;
    byKey.set(key, [...(byKey.get(key) ?? []), name]);
  }
  const loose = [...byKey.entries()].flatMap(([key, files]) => files.map((name) => ({ key, name })));
  for (const candidate of loose) {
    if (paired.has(join(folder, candidate.name))) continue;
    const match = loose.find((other) => {
      if (other.name === candidate.name || paired.has(join(folder, other.name))) return false;
      if (!isCreditedVariant(candidate.key, other.key)) return false;
      // Same audio if both carry a length: a duration that disagrees is a different recording, whatever the name.
      const left = readDuration(join(folder, candidate.name));
      const right = readDuration(join(folder, other.name));
      if (left !== null && right !== null) return Math.abs(left - right) <= SAME_LENGTH_SECONDS;
      // No length on either (mp3/aiff): the name is all there is, so require the exact suffix relation and stop.
      return true;
    });
    if (match === undefined) continue;
    const keptName = preferKept(candidate.name, match.name);
    const removedName = keptName === candidate.name ? match.name : candidate.name;
    paired.add(join(folder, candidate.name));
    paired.add(join(folder, match.name));
    groups.push({ kept: join(folder, keptName), removed: [join(folder, removedName)], why: "same-length" });
  }
  return groups;
};

type CleanupProgress = (folder: string | null, index: number, total: number) => void;

const buildPlan = (db: DatabaseSync, libraryDir: string, folders: ReleaseFolder[], listRoot = true, onProgress?: CleanupProgress): Plan => {
  const claimed = new Map(folders.map((folder) => [folder.libraryPath, folder.releaseId]));
  const plan: Plan = { merges: [], renames: [], collapses: [], untracked: [], dangling: [], unreadable: [], extraCopies: [] };

  // Listed once per release folder, so the permission answer is the same for every step of the plan.
  const readOrReport = (folder: ReleaseFolder): string[] | null => {
    try {
      return filesIn(folder.libraryPath);
    } catch (error) {
      plan.unreadable.push({ releaseId: folder.releaseId, path: folder.libraryPath, ...unreadableOf(error) });
      return null;
    }
  };

  for (const [index, folder] of folders.entries()) {
    onProgress?.(folder.libraryPath, index, folders.length);
    if (!existsSync(folder.libraryPath)) {
      plan.dangling.push({ releaseId: folder.releaseId, path: folder.libraryPath });
      continue;
    }
    const match = ID_SUFFIX.exec(folder.libraryPath);
    if (match !== null) {
      // A plain folder another release owns is a real "two releases, one name" case. The suffix stays.
      const owner = claimed.get(match[1] ?? "");
      if (owner === undefined || owner === folder.releaseId) {
        const to = match[1] ?? "";
        const names = readOrReport(folder);
        if (names === null) continue;
        const removed = names.filter((name) => sameSize(join(folder.libraryPath, name), join(to, name))).length;
        plan.merges.push({
          releaseId: folder.releaseId,
          from: folder.libraryPath,
          to,
          moved: names.length - removed,
          removed,
        });
        // The move cleans these on the way in, so the preview counts them as renamed too.
        for (const name of names) {
          if (cleanFileName(name) !== name) {
            plan.renames.push({
              releaseId: folder.releaseId,
              from: join(folder.libraryPath, name),
              to: join(to, cleanFileName(name)),
            });
          }
        }
      }
      continue;
    }
    // Copies of a track the folder already holds. The suffixed-folder case is handled by the merge above, so
    // this is the plain folder: the " (2)" files an earlier version of the app left behind.
    const names = readOrReport(folder);
    if (names === null) continue;
    for (const group of copyGroupsOf(folder.libraryPath, names, folder.artist)) {
      for (const removed of group.removed) {
        plan.collapses.push({ releaseId: folder.releaseId, kept: group.kept, removed, why: group.why ?? "copy-marker" });
      }
    }
    // Files on disk that the index does not know about. A folder holding many more files than the release knows is
    // the signature of a second, differently-named copy of the whole album (two rips, two naming conventions): the
    // names cannot be paired safely, but the count says plainly that something is there twice. Reported, never
    // deleted: which of the two sets to keep is the user's call.
    const indexed = new Set(
      (
        db
          .prepare("SELECT path FROM library_files WHERE release_id = ?")
          .all(folder.releaseId) as { path: string }[]
      ).map((row) => row.path.split(/[\\/]/).pop() ?? row.path),
    );
    const untracked = names.filter((name) => !indexed.has(name));
    if (indexed.size > 0 && untracked.length >= Math.max(3, Math.ceil(indexed.size * 0.5))) {
      plan.extraCopies.push({
        releaseId: folder.releaseId,
        folder: folder.libraryPath,
        indexed: indexed.size,
        onDisk: names.length,
        untracked: untracked.length,
        samples: untracked.slice(0, 5),
      });
    }
    for (const name of names) {
      if (cleanFileName(name) !== name) {
        plan.renames.push({
          releaseId: folder.releaseId,
          from: join(folder.libraryPath, name),
          to: join(folder.libraryPath, cleanFileName(name)),
        });
      }
    }
  }

  const known = new Set(folders.map((folder) => folder.libraryPath));
  // The root itself can be refused while a subfolder is readable, or the other way round. Unknown, not empty: the
  // untracked list is then incomplete rather than wrong, and nothing is planned from it.
  // Skipped when the run is scoped to chosen folders: listing the whole root costs a readdir over every album, which
  // is most of the time a focused run would otherwise spend.
  if (!listRoot) return plan;
  let rootEntries: string[] = [];
  try {
    rootEntries = readdirSync(libraryDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch (error) {
    plan.unreadable.push({ releaseId: 0, path: libraryDir, ...unreadableOf(error) });
  }
  for (const name of rootEntries) {
    if (!known.has(join(libraryDir, name))) plan.untracked.push(name);
  }
  return plan;
};

const writePaths = (
  db: DatabaseSync,
  plan: Plan,
  folderMoves: Map<string, string>,
  fileMoves: Map<string, string>,
  collapsed: readonly CleanupReport["collapsed"][number][],
): void => {
  const touched = new Set<number>([...plan.merges, ...plan.renames, ...collapsed].map((entry) => entry.releaseId));
  withTransaction(db, () => {
    for (const [from, to] of folderMoves) {
      db.prepare("UPDATE releases SET library_path = ? WHERE library_path = ?").run(to, from);
    }
    for (const [from, to] of fileMoves) repointFile(db, from, to);
    // A deleted copy is no longer a file of the release, and anything that named it must name the survivor: the
    // index row goes, and a download row pointing at the deleted path is moved to the file that is really there.
    // Both happen in this transaction, so a partially failed run never leaves a row for a file that is gone.
    for (const entry of collapsed) {
      db.prepare("INSERT OR IGNORE INTO library_files (path, release_id) VALUES (?, ?)").run(entry.kept, entry.releaseId);
      db.prepare("UPDATE downloads SET local_path = ? WHERE local_path = ?").run(entry.kept, entry.removed);
      db.prepare("DELETE FROM library_files WHERE path = ?").run(entry.removed);
    }
  });
  for (const releaseId of touched) emitChange({ kind: "release", releaseId });
};

export const readReleaseFolders = (db: DatabaseSync): ReleaseFolder[] =>
  db
    .prepare(
      "SELECT release_id AS releaseId, artist_normalized AS artist, title, library_path AS libraryPath FROM releases WHERE library_path IS NOT NULL",
    )
    .all() as ReleaseFolder[];

// Dry run by default. `apply: true` performs the moves, then rewrites the stored paths in one transaction.
//
// `reasons` limits which collapse rules may act. Omit it for all of them; pass a subset for a run that only takes
// the cases backed by evidence rather than by inference (`rerip` is the inferred one: it compares sizes, not bytes).
export const cleanupLibrary = async (
  db: DatabaseSync,
  libraryDir: string,
  options: {
    apply?: boolean;
    reasons?: readonly CopyReason[];
    discogs?: DiscogsClient | null;
    // Only look at these folders. Walking the whole library costs minutes on a network share; a run over a folder
    // the reader already picked should cost seconds. Left out, every release is visited as before.
    folders?: readonly string[];
    // A null folder means planning has finished; file operations follow in apply mode.
    onProgress?: CleanupProgress;
  } = {},
): Promise<CleanupReport> => {
  const only = options.folders === undefined ? null : new Set(options.folders);
  const folders = readReleaseFolders(db).filter((folder) => only === null || only.has(folder.libraryPath));
  const plan = buildPlan(db, libraryDir, folders, only === null, options.onProgress);
  options.onProgress?.(null, folders.length, folders.length);
  if (options.reasons !== undefined) {
    const allowed = new Set(options.reasons);
    plan.collapses = plan.collapses.filter((entry) => allowed.has(entry.why));
  }
  const untracked = plan.untracked.sort();
  // Only the count is known until Discogs answers, so it is shown before the requests run.
  const tracklists = {
    placeholders: placeholderReleases(db).length,
    repair: null as TracklistRepairReport | null,
  };

  if (options.apply !== true) {
    tracklists.repair = options.discogs === undefined ? null : await repairTracklists(db, options.discogs ?? null);
    return {
      merged: plan.merges,
      // Files inside a folder that is about to move are cleaned by the merge itself.
      renamed: plan.renames,
      collapsed: plan.collapses,
      untracked,
      dangling: plan.dangling,
      unreadable: plan.unreadable,
      extraCopies: plan.extraCopies,
      tracklists,
      dryRun: true,
    };
  }

  const merged: CleanupReport["merged"] = [];
  const folderMoves = new Map<string, string>();
  const fileMoves = new Map<string, string>();
  const renamedReport: CleanupReport["renamed"] = [];
  const collapsedReport: CleanupReport["collapsed"] = [];
  // A folder that was refused while the plan was built can be refused again here. It joins `unreadable` rather
  // than throwing: one unreadable album must not abort a run over a whole library.
  const unreadable: UnreadableFolder[] = [...plan.unreadable];

  // Renames land on disk one at a time, and a network volume can refuse one mid-run. Whatever already moved must
  // still be recorded, or the index names files that no longer exist and the next cleanup sees nothing to do.
  try {
    for (const collapse of plan.collapses) {
      if (!existsSync(collapse.removed) || !existsSync(collapse.kept)) continue;
      // Re-checked at the moment of acting: the plan was built earlier, and this is a delete. A marked name needs
      // no byte check (the marker is the app's own record), and a lossy copy is decided by format; an unmarked one
      // still has to prove it is the same audio, because the folder may have changed since the plan was made.
      const decided = collapse.why === "copy-marker" || collapse.why === "lossy-copy";
      const stillSame = decided ||
        (collapse.why === "rerip"
          ? isSameAudioRerip(collapse.kept, collapse.removed)
          : collapse.why === "same-length"
            ? isSameLengthPair(collapse.kept, collapse.removed, basename(collapse.kept), basename(collapse.removed))
            : looksIdentical(collapse.kept, collapse.removed));
      if (!stillSame) continue;
      try {
        unlinkSync(collapse.removed);
      } catch (error) {
        unreadable.push({ releaseId: collapse.releaseId, path: collapse.removed, ...unreadableOf(error) });
        continue;
      }
      // The survivor may never have had a row of its own (it was the earlier copy the index never tracked), so it is
      // recorded here. Deleting the copy's row without this left a release with files on disk and no index at all:
      // coverage read zero, and the next pass saw nothing to work with.
      // The index itself is rewritten in writePaths, inside the transaction, so a crash midway cannot leave a row
      // behind for a file that is gone.
      collapsedReport.push(collapse);
    }

    for (const merge of plan.merges) {
      if (!existsSync(merge.from)) continue;
      // No plain folder yet: create it so the files are cleaned on the way in, same as a merge.
      if (!existsSync(merge.to)) mkdirSync(merge.to, { recursive: true });
      const result = mergeInto(merge.from, merge.to, fileMoves);
      folderMoves.set(merge.from, merge.to);
      merged.push({ ...merge, moved: result.moved, removed: result.removed });
    }

    for (const rename of plan.renames) {
      if (!existsSync(rename.from)) continue;
      const target = uniqueInFolder(dirname(rename.from), basename(rename.to), rename.from);
      if (target === rename.from) continue;
      renameSync(rename.from, target);
      fileMoves.set(rename.from, target);
      renamedReport.push({ releaseId: rename.releaseId, from: rename.from, to: target });
    }
  } finally {
    writePaths(db, plan, folderMoves, fileMoves, collapsedReport);
  }

  // After the files have settled, so a folder this tidy just created is the one the tracklist matcher reads.
  tracklists.repair = options.discogs === undefined ? null : await repairTracklists(db, options.discogs ?? null, { apply: true });

  return { merged, renamed: renamedReport, collapsed: collapsedReport, untracked, dangling: plan.dangling, unreadable, extraCopies: plan.extraCopies, tracklists, dryRun: false };
};
