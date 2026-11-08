// Checks a file's claimed quality against its size on the wire.
//
// A slskd file claims a bitrate (lossy) or a sample rate and bit depth (lossless). The byte count
// and duration are harder to fake, so they can contradict the claim. Two checks, kept apart:
//   lossy    the advertised bitrate can be contradicted by the size. Strong evidence.
//   lossless there is no bitrate claim, so size only hints at a lossy source. Weaker.
// Missing data gives "unchecked", never "clean".
// Thresholds are heuristics adapted from Seek (github.com/IvaKap/seek, app/src/domain/quality.ts).

export const FILE_VERDICT = {
  ok: "ok",
  contradicted: "contradicted",
  inferred: "inferred",
  unchecked: "unchecked",
} as const;

export type FileVerdict = (typeof FILE_VERDICT)[keyof typeof FILE_VERDICT];

// Per-file version of CHECK_ORDER: a contradicted file never wins over one that checks out, and an unchecked file
// beats nothing but a contradicted one. Used by the mixed-source plan, which compares files rather than folders.
export const FILE_CHECK_ORDER: Record<FileVerdict, number> = {
  ok: 0,
  inferred: 1,
  unchecked: 2,
  contradicted: 3,
};

export const CHECK_VERDICT = {
  clean: "clean",
  unverified: "unverified",
  suspect: "suspect",
} as const;

export type CheckVerdict = (typeof CHECK_VERDICT)[keyof typeof CHECK_VERDICT];

export type CandidateCheck = {
  verdict: CheckVerdict;
  checkedFiles: number;
  suspectFiles: number;
};

export type CheckableFile = {
  extension: string;
  size: number;
  length: number | null;
  bitRate: number | null;
  bitDepth: number | null;
  sampleRate: number | null;
};

const LOSSLESS_EXTENSIONS: ReadonlySet<string> = new Set(["flac", "wav", "aif", "aiff", "alac"]);

// Shorter files: tags and headers dominate the size, so the ratio means little.
const MIN_LENGTH_SECONDS = 30;
// Below this bitrate a size check says little.
const MIN_LOSSY_KBPS = 160;
// slskd does not report VBR. A VBR file's size can sit well below its average, so the lenient floor applies to all lossy files.
const LOSSY_FLOOR = 0.78;
// Share of uncompressed stereo PCM a real lossless encode stays above. Quiet or mono music can fall below it too, so a lossless file under this is flagged, never suspect on its own.
const LOSSLESS_FLOOR = 0.3;

export const checkFile = (file: CheckableFile): FileVerdict => {
  if (file.length === null || file.length < MIN_LENGTH_SECONDS || file.size <= 0) return FILE_VERDICT.unchecked;
  const impliedKbps = (file.size * 8) / file.length / 1000;

  if (LOSSLESS_EXTENSIONS.has(file.extension)) {
    if (file.sampleRate === null || file.bitDepth === null) return FILE_VERDICT.unchecked;
    const pcmKbps = (file.sampleRate * file.bitDepth * 2) / 1000;
    return impliedKbps / pcmKbps < LOSSLESS_FLOOR ? FILE_VERDICT.inferred : FILE_VERDICT.ok;
  }

  if (file.bitRate === null || file.bitRate < MIN_LOSSY_KBPS) return FILE_VERDICT.unchecked;
  return impliedKbps / file.bitRate < LOSSY_FLOOR ? FILE_VERDICT.contradicted : FILE_VERDICT.ok;
};

// Only a contradicted lossy file makes a candidate suspect. A lossy file nothing contradicts beats one that cannot be
// checked at all, and a possible transcode never wins: this is the order every ranking and the mixed-source plan use.
export const CHECK_ORDER: Record<CheckVerdict, number> = { clean: 0, unverified: 1, suspect: 2 };

// Only a contradicted lossy file makes a candidate suspect. A lossless file that looks small does not:
// quiet or sparse music compresses well, so that is a question, not an accusation. It leaves the candidate
// unverified and is still counted as flagged, so the UI can say why.
export const checkCandidate = (files: CheckableFile[]): CandidateCheck => {
  const verdicts = files.map(checkFile);
  const checkedFiles = verdicts.filter((verdict) => verdict !== FILE_VERDICT.unchecked).length;
  const contradicted = verdicts.filter((verdict) => verdict === FILE_VERDICT.contradicted).length;
  const inferred = verdicts.filter((verdict) => verdict === FILE_VERDICT.inferred).length;

  const isSuspect = contradicted > 0;
  // Any inferred lossless file blocks "clean": size only hints at a transcode, but the folder must not look verified.
  const isClean = !isSuspect && inferred === 0 && checkedFiles > 0 && checkedFiles * 2 >= files.length;

  return {
    verdict: isSuspect ? CHECK_VERDICT.suspect : isClean ? CHECK_VERDICT.clean : CHECK_VERDICT.unverified,
    checkedFiles,
    suspectFiles: contradicted + inferred,
  };
};

// Rows written before the check existed have no verdict. They count as unverified.
export const toCheckVerdict = (value: string | null): CheckVerdict =>
  value === CHECK_VERDICT.clean || value === CHECK_VERDICT.suspect ? value : CHECK_VERDICT.unverified;
