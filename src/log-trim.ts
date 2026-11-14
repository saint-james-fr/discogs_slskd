import { closeSync, copyFileSync, existsSync, ftruncateSync, openSync, statSync, unlinkSync } from "node:fs";

/** Active log size before we roll once to `{name}.1`. One backup ≈ 10 MB on disk per log family. */
export const DEFAULT_LOG_MAX_BYTES = 5 * 1024 * 1024;
export const DEFAULT_LOG_BACKUPS = 1;

export type TrimLogOptions = {
  maxBytes?: number;
  backups?: number;
};

// Copy-truncate rotation: slskd keeps stdout attached to the log fd for days. Renaming the path only moves the
// inode slskd still writes to, so the backup grows forever and the active path never shrinks. Truncate after copy
// keeps the open writer on the same path with a fresh file.
const truncateInPlace = (path: string): void => {
  try {
    const fd = openSync(path, "r+");
    try {
      ftruncateSync(fd, 0);
    } finally {
      closeSync(fd);
    }
  } catch {
    // Best effort.
  }
};

const rotateActiveLog = (logPath: string, maxBytes: number, backups: number): boolean => {
  if (!existsSync(logPath)) return false;

  let size = 0;
  try {
    size = statSync(logPath).size;
  } catch {
    return false;
  }
  if (size <= maxBytes) return false;

  if (backups === 0) {
    truncateInPlace(logPath);
    return true;
  }

  const backup = `${logPath}.1`;
  if (existsSync(backup)) {
    try {
      unlinkSync(backup);
    } catch {
      // Best effort.
    }
  }
  try {
    copyFileSync(logPath, backup);
    truncateInPlace(logPath);
    return true;
  } catch {
    // Busy or read-only: leave the file as-is.
    return false;
  }
};

export const trimLogFileIfNeeded = (logPath: string, options: TrimLogOptions = {}): void => {
  const maxBytes = options.maxBytes ?? DEFAULT_LOG_MAX_BYTES;
  const backups = Math.max(0, Math.floor(options.backups ?? DEFAULT_LOG_BACKUPS));
  const rotated = rotateActiveLog(logPath, maxBytes, backups);
  if (rotated) return;
  // Legacy rename while slskd was running: the engine keeps appending to `.1` and the active path stays tiny.
  rotateActiveLog(`${logPath}.1`, maxBytes, 0);
};