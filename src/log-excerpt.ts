import { closeSync, existsSync, fstatSync, openSync, readSync } from "node:fs";

export const BUNDLE_LOG_MAX_LINES = 2_000;
export const BUNDLE_LOG_MAX_BYTES = 512 * 1024;
export const UI_LOG_MAX_LINES = 80;

const splitLines = (text: string): string[] => text.split(/\r?\n/);

/** Newest end of a log file. Avoids loading multi‑MB slskd logs into memory or spreading huge line arrays. */
const readFileTailUtf8 = (path: string, maxBytes: number): string => {
  const fd = openSync(path, "r");
  try {
    const size = fstatSync(fd).size;
    if (size === 0) return "";
    const readLen = Math.min(size, maxBytes);
    const buf = Buffer.alloc(readLen);
    readSync(fd, buf, 0, readLen, size - readLen);
    return buf.toString("utf8");
  } finally {
    closeSync(fd);
  }
};

export type ReadRotatedLogOptions = {
  lines?: number;
  maxBytes?: number;
  redact?: (line: string) => string;
};

// Newest lines last: reads `{path}.1` then `{path}`, trims to line/byte caps. For bundle export and UI tails.
export const readRotatedLogTail = (logPath: string, options: ReadRotatedLogOptions = {}): string | null => {
  const linesCap = options.lines ?? UI_LOG_MAX_LINES;
  const maxBytes = options.maxBytes ?? BUNDLE_LOG_MAX_BYTES;
  const redact = options.redact ?? ((line: string) => line);
  const parts: string[] = [];
  const backup = `${logPath}.1`;
  if (existsSync(backup)) {
    try {
      const fromBackup = readFileTailUtf8(backup, maxBytes).trimEnd();
      if (fromBackup !== "") parts.push(fromBackup);
    } catch {
      // Unreadable backup: skip.
    }
  }
  if (existsSync(logPath)) {
    try {
      const fromActive = readFileTailUtf8(logPath, maxBytes).trimStart();
      if (fromActive !== "") parts.push(fromActive);
    } catch {
      if (parts.length === 0) return null;
    }
  }
  if (parts.length === 0) return null;

  let tail = splitLines(parts.join("\n")).map(redact);
  while (tail.length > 0 && tail[0] === "") tail = tail.slice(1);
  while (tail.length > 0 && tail[tail.length - 1] === "") tail = tail.slice(0, -1);
  if (tail.length === 0) return null;

  if (tail.length > linesCap) tail = tail.slice(-linesCap);

  let text = tail.join("\n");
  if (text.length > maxBytes) {
    text = text.slice(text.length - maxBytes);
    const firstNl = text.indexOf("\n");
    if (firstNl !== -1) text = text.slice(firstNl + 1);
  }
  const trimmed = text.trim();
  return trimmed === "" ? null : trimmed;
};