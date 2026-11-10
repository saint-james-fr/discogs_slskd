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
  const publish = async (): Promise<void> => publisher(change);
  publish().catch((error: unknown) => {
    console.error(`Live update not published (${change.kind})`, error);
  });
};
