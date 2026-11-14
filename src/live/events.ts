// Change events for the browser. A write calls emitChange after its transaction commits. The event carries
// ids only, and the browser refetches the rows it shows. See .cursor/rules/live-updates-events.mdc.

export type LiveChange =
  // Any change to a release, including its downloads, searches, candidates and library files.
  | { kind: "release"; releaseId: number }
  | { kind: "batch"; batchId: string }
  | { kind: "bulk_job"; jobId: string }
  // A CSV import changed the collection. One event for the whole import, since it can touch thousands of rows.
  | { kind: "collection" }
  // A new line in the activity log. Monitor reads it through the socket.
  | { kind: "activity"; activityId: number; releaseId: number | null }
  // The library or download folders became unreadable, or readable again. Emitted only when the state flips, so the
  // shell can show or clear its banner without polling statfs on a network volume.
  | { kind: "paths"; reachable: boolean; message: string | null };

export type LiveChangeKind = LiveChange["kind"];

// The reads behind the rail counts cache themselves between changes: the waiting-lane ranking costs ~100 ms and the
// Still missing table scans every downloaded album, and the counts are asked for on every load, nav and inbox read.
// A change to a release, a search, candidates or files is exactly what can move them, so the cache is dropped here,
// where every such write already announces itself (see .cursor/rules/live-updates-events.mdc). Settings edits do not
// emit, so they clear it through clearCachedReads directly.
const cachedReadInvalidators: (() => void)[] = [];

export const registerCachedReadInvalidator = (invalidate: () => void): void => {
  cachedReadInvalidators.push(invalidate);
};

export const clearCachedReads = (): void => {
  for (const invalidate of cachedReadInvalidators) invalidate();
};

export type ChangePublisher = (change: LiveChange) => Promise<void>;

// Until the server installs a publisher, changes are dropped. The server installs one at startup, and tests install a recorder.
let publisher: ChangePublisher = async () => {};

export const setChangePublisher = (next: ChangePublisher): void => {
  publisher = next;
};

// Never throws. A failed publish is logged and the write it describes stays committed.
// The console is deliberate here: this IS the fallback path a database-backed logger would call, so it must not
// depend on the database it is reporting about.
export const emitChange = (change: LiveChange): void => {
  if (change.kind === "release" || change.kind === "collection") clearCachedReads();
  const publish = async (): Promise<void> => publisher(change);
  publish().catch((error: unknown) => {
    console.error(`Live update not published (${change.kind})`, error);
  });
};
