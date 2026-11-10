// What the browser receives from /api/live. Mirrors src/live/events.ts and src/live/socket.ts. Kept free of Vue so it can be tested alone.

export type LiveChange =
  | { kind: "release"; releaseId: number }
  | { kind: "batch"; batchId: string }
  | { kind: "bulk_job"; jobId: string }
  | { kind: "activity"; activityId: number; releaseId: number | null }
  | { kind: "collection" }
  // Emitted only when reachability flips, so the shell can show or clear its banner without polling.
  | { kind: "paths"; reachable: boolean; message: string | null };

export type LiveKind = LiveChange["kind"];

export type LiveMessage = { type: "change"; id: string; change: LiveChange } | { type: "resync" };

// A subscriber hears the changes of the kinds it lists, and every resync (a refetch of everything it shows).
export type LiveSubscription = {
  kinds: readonly LiveKind[];
  onChange: (change: LiveChange) => void;
  onResync: () => void;
};

const isLiveChange = (value: unknown): value is LiveChange => {
  if (typeof value !== "object" || value === null) return false;
  const change = value as Record<string, unknown>;
  switch (change["kind"]) {
    case "release":
      return typeof change["releaseId"] === "number";
    case "batch":
      return typeof change["batchId"] === "string";
    case "bulk_job":
      return typeof change["jobId"] === "string";
    case "activity":
      return typeof change["activityId"] === "number";
    case "paths":
      return typeof change["reachable"] === "boolean";
    case "collection":
      return true;
    default:
      return false;
  }
};

// Returns null for anything that is not a message the browser acts on. Malformed input is logged, never thrown.
export const parseLiveMessage = (raw: string): LiveMessage | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    console.warn("Live update dropped: not JSON");
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) {
    console.warn("Live update dropped: not an object");
    return null;
  }
  const message = parsed as Record<string, unknown>;
  if (message["type"] === "resync") return { type: "resync" };
  if (message["type"] === "change" && typeof message["id"] === "string") {
    if (isLiveChange(message["change"])) return { type: "change", id: message["id"], change: message["change"] };
    console.warn("Live update ignored: unknown or malformed change");
  }
  return null;
};

export const routeMessage = (message: LiveMessage, subscriptions: ReadonlySet<LiveSubscription>): void => {
  for (const subscription of subscriptions) {
    if (message.type === "resync") {
      subscription.onResync();
    } else if (subscription.kinds.includes(message.change.kind)) {
      subscription.onChange(message.change);
    }
  }
};
