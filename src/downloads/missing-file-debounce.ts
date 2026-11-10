// A staging file can stay invisible to the app for tens of seconds after slskd reports the transfer finished:
// macOS caches a negative SMB directory lookup, so `existsSync` keeps answering "no" for a file that is already
// on disk. One miss must therefore not fail a row whose bytes have arrived — the same way one slskd batch 404
// must not fail every transfer (see batch-404-debounce.ts). This is a clock, not a poll counter: the poll
// interval is free to change without silently shortening the grace period.

export const MISSING_FILE_GRACE_MS = 120_000;

// The message both reconcile and the library move write when a track's bytes are not visible.
export const PHANTOM_DISK_FAILURE = "Downloaded file not found on disk";

const missingSince = new Map<number, number>();
const releaseMissingSince = new Map<number, number>();

let currentTime = (): number => Date.now();

const expired = (map: Map<number, number>, key: number, nowMs: number): boolean => {
  const first = map.get(key);
  if (first === undefined) {
    map.set(key, nowMs);
    return false;
  }
  return nowMs - first >= MISSING_FILE_GRACE_MS;
};

// True once the file has been continuously missing for longer than the grace period.
export const missingFileShouldFail = (downloadId: number, nowMs: number = currentTime()): boolean =>
  expired(missingSince, downloadId, nowMs);

// Same grace period for a whole release: moving an album into the library fails as one step, so the
// release must not be labelled "could not move files" while the volume is still catching up.
export const missingReleaseShouldFail = (releaseId: number, nowMs: number = currentTime()): boolean =>
  expired(releaseMissingSince, releaseId, nowMs);

export const clearMissingFile = (downloadId: number): void => {
  missingSince.delete(downloadId);
};

export const clearMissingRelease = (releaseId: number): void => {
  releaseMissingSince.delete(releaseId);
};

export const setMissingFileClockForTests = (now: () => number): void => {
  currentTime = now;
};

export const resetMissingFileDebounceForTests = (): void => {
  missingSince.clear();
  releaseMissingSince.clear();
  currentTime = () => Date.now();
};
