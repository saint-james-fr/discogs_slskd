// What happens to a queued file next, and when (R14, KTD7). Pure: the caller works out the inputs.
//   hedge     the file is sent to a second source at queuedSince + hedgeAfterMs
//   give_up   the file is given up at queuedSince + queueWaitLimitMs
//   paused    the queue clock is not running (Redis is down, or the first poll has not seen the file)
export type MovesOnKind = "hedge" | "give_up" | "paused";

export type MovesOn = { at: string | null; kind: MovesOnKind };

// A queued file's deadline, tagged with its release so the release aggregate can be built.
export type QueuedMovesOn = MovesOn & { releaseId: number };

export const movesOnOf = (input: {
  queuedSince: string | null;
  hedgePossible: boolean;
  hedgeAfterMs: number;
  queueWaitLimitMs: number;
}): MovesOn => {
  if (input.queuedSince === null) return { at: null, kind: "paused" };
  const since = Date.parse(input.queuedSince);
  if (input.hedgePossible) return { at: new Date(since + input.hedgeAfterMs).toISOString(), kind: "hedge" };
  return { at: new Date(since + input.queueWaitLimitMs).toISOString(), kind: "give_up" };
};

// The earliest deadline per release. A release with a paused file and a timed file shows the timed one.
export const earliestMovesOnByRelease = (entries: Iterable<QueuedMovesOn>): Map<number, MovesOn> => {
  const earliest = new Map<number, MovesOn>();
  for (const entry of entries) {
    const current = earliest.get(entry.releaseId);
    if (current === undefined || isEarlier(entry, current)) {
      earliest.set(entry.releaseId, { at: entry.at, kind: entry.kind });
    }
  }
  return earliest;
};

const isEarlier = (candidate: MovesOn, current: MovesOn): boolean => {
  if (candidate.at === null) return false;
  if (current.at === null) return true;
  return Date.parse(candidate.at) < Date.parse(current.at);
};
