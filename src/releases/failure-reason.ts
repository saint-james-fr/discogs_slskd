import type { DatabaseSync } from "node:sqlite";

// Stable grouping for Needs you and bulk retry. Set when a release lands in failed, never derived from copy in the UI.
export const FAILURE_REASON = {
  library_move: "library_move",
  fetch_failed: "fetch_failed",
  peer_offline: "peer_offline",
  slskd_unreachable: "slskd_unreachable",
  transfer_missing: "transfer_missing",
  stall: "stall",
  enqueue: "enqueue",
  search_error: "search_error",
  search_stopped: "search_stopped",
  other_download: "other_download",
  other_search: "other_search",
} as const;

export type FailureReason = (typeof FAILURE_REASON)[keyof typeof FAILURE_REASON];

// Said the way the rest of the app says it: a "peer" is a source, and the download engine is just "Soulseek".
const REASON_LABELS: Record<FailureReason, string> = {
  library_move: "Could not be filed",
  fetch_failed: "Could not reach Soulseek",
  peer_offline: "Source went offline",
  slskd_unreachable: "Could not reach Soulseek",
  transfer_missing: "Transfer was lost",
  stall: "Took too long",
  enqueue: "Source refused the request",
  search_error: "Search did not finish",
  search_stopped: "Search stopped early",
  other_download: "Download stopped",
  other_search: "Search did not finish",
};

export const failureReasonLabel = (reason: FailureReason | null): string =>
  reason === null ? "Stopped" : REASON_LABELS[reason];

export const isLibraryFailureReason = (reason: FailureReason | null): boolean =>
  reason === FAILURE_REASON.library_move;

export type LibraryMoveUserHint = {
  lead: string;
  detail: string;
};

const releaseCountLabel = (count: number): string => `${count} ${count === 1 ? "release" : "releases"}`;

// Needs-you banner and lane hint. Folder write errors and missing staging files share failure_reason library_move.
export const libraryMoveUserHint = (count: number, messages: (string | null)[]): LibraryMoveUserHint => {
  const lower = messages.map((message) => (message ?? "").toLowerCase()).join("\n");
  const leadBase = releaseCountLabel(count);

  if (lower.includes("downloaded file not found on disk")) {
    return {
      lead: `${leadBase} could not be moved into the library`,
      detail:
        "Downloads finished, but one or more files were missing on disk before the move. Retry or hunt again for a fresh copy.",
    };
  }

  if (
    lower.includes("eacces") ||
    lower.includes("eperm") ||
    lower.includes("read-only") ||
    lower.includes(" denied")
  ) {
    return {
      lead: `${leadBase} cannot be moved into the library`,
      detail: "The library folder could not be written. Fix the folder in Settings, then retry.",
    };
  }

  if (messages.length === 0) {
    return {
      lead: `${leadBase} could not be moved into the library`,
      detail: "Finished downloads could not be moved into the library.",
    };
  }

  return {
    lead: `${leadBase} could not be moved into the library`,
    detail: "Open a release to see why the move failed, then retry or fix the library folder in Settings.",
  };
};

// What a release row says when something broke. Raw errors name hosts, HTTP verbs and status codes; that detail
// belongs in the activity log, which is what Diagnostics shows. Anything already written for people passes through.
export const userFacingFailure = (message: string): string => {
  const text = message.toLowerCase();
  if (text.includes("slskd is not configured") || text.includes("slskd_api_key") || text.includes("in .env")) {
    return "Soulseek is not set up yet. Open Settings and finish Connections.";
  }
  if (text.includes("discogs is not configured")) {
    return "Discogs is not connected yet. Add your username and token in Settings.";
  }
  if (text.includes("release not found") || text.includes("release id must be")) {
    return "That release is not in your collection.";
  }
  if (text.includes("batch not found")) return "That batch is no longer running.";
  if (
    text === "failed to fetch" ||
    text.includes("networkerror") ||
    text.includes("network request failed") ||
    text.includes("load failed")
  ) {
    return "Could not reach the app. The connection should come back on its own.";
  }
  if (text.includes("fetch failed") || text.includes("econnrefused") || text.includes("enotfound")) {
    return "Could not reach Soulseek";
  }
  if (text.includes("aborted") || text.includes("timeout")) return "Soulseek took too long to answer";
  if (text.includes("http 401") || text.includes("http 403")) return "Soulseek refused the connection";
  if (/http \d{3}/.test(text) || text.startsWith("slskd ")) return "Soulseek did not answer";
  if (/slskd|\/api\/|econn|\bpost\b|\bget\b/i.test(message)) return "Something went wrong.";
  return message;
};

// Anything still naming internals after the pass above. Messages written before this release are already in the
// database, so the reason label stands in for them rather than the raw text reaching a row.
const namesInternals = (message: string): boolean => /slskd|http|\/api|econn|\bpost\b|\bget\b/i.test(message);

// How many tracks a settle message was about, whichever wording wrote it.
const FILE_COUNT = /^(\d+) of (\d+) (?:files? failed|tracks? did not arrive)/i;

// The evidence line under a failed release's headline. Built from the stored reason so it reads the same whether
// the failure happened today or under an older version that wrote a rawer message.
export const failureDetail = (statusMessage: string | null, reason: FailureReason | null): string => {
  // The generic reasons restate the headline the row already shows, so they add nothing to the line under it.
  const isGeneric =
    reason === FAILURE_REASON.other_download ||
    reason === FAILURE_REASON.other_search ||
    reason === FAILURE_REASON.search_error;
  const label = reason === null || isGeneric ? "" : REASON_LABELS[reason];
  if (statusMessage === null || statusMessage.trim() === "") return label;
  const counts = FILE_COUNT.exec(statusMessage);
  if (counts !== null) {
    const failed = Number(counts[1]);
    const total = Number(counts[2]);
    const what = failed === total ? "Nothing arrived" : `${failed} of ${total} tracks missing`;
    return label === "" ? what : `${what} · ${label}`;
  }
  const shown = userFacingFailure(statusMessage);
  return namesInternals(shown) ? (label === "" ? "Something went wrong" : label) : shown;
};

export const classifyDownloadFailure = (message: string | null): FailureReason => {
  const text = (message ?? "").toLowerCase();
  if (text.includes("could not move files to the library")) return FAILURE_REASON.library_move;
  if (text.includes("fetch failed") || text.includes("econnrefused") || text.includes("network")) {
    return FAILURE_REASON.fetch_failed;
  }
  if (text.includes("offline") || text.includes("appears to be offline")) return FAILURE_REASON.peer_offline;
  if (text.includes("unreachable") || text.includes("could not reach")) return FAILURE_REASON.slskd_unreachable;
  if (text.includes("no longer has this transfer") || text.includes("transfer was lost")) {
    return FAILURE_REASON.transfer_missing;
  }
  // Both the wording written today and the older phrasings already stored on existing rows.
  if (
    text.includes("waited too long") ||
    text.includes("stalled") ||
    text.includes("timed out") ||
    text.includes("the transfer stopped after") ||
    text.includes("still waiting in this user's queue") ||
    text.includes("still queued at the peer")
  ) {
    return FAILURE_REASON.stall;
  }
  if (text.includes("not accepted") || text.includes("not yet accepted") || text.includes("refused the transfer")) {
    return FAILURE_REASON.enqueue;
  }
  return FAILURE_REASON.other_download;
};

export const classifySearchFailure = (message: string | null): FailureReason => {
  const text = (message ?? "").toLowerCase();
  if (text.includes("interrupted") || text.includes("restart") || text.includes("stuck")) {
    return FAILURE_REASON.search_stopped;
  }
  if (text.includes("stopped unexpectedly")) return FAILURE_REASON.search_stopped;
  if (text.includes("fetch failed") || text.includes("econnrefused") || text.includes("network")) {
    return FAILURE_REASON.fetch_failed;
  }
  if (
    text.includes("unreachable") ||
    text.includes("could not reach") ||
    text.includes("took too long") ||
    text.includes("timeout") ||
    text.includes("aborted")
  ) {
    return FAILURE_REASON.slskd_unreachable;
  }
  return FAILURE_REASON.search_error;
};

const searchReasonIsSpecific = (reason: FailureReason | null): boolean =>
  reason === FAILURE_REASON.search_stopped ||
  reason === FAILURE_REASON.fetch_failed ||
  reason === FAILURE_REASON.slskd_unreachable;

export const searchFailurePresentation = (
  statusMessage: string | null,
  reason: FailureReason | null,
): { headline: string; detail: string } => {
  const label = reason === null ? "Search stopped" : failureReasonLabel(reason);
  const evidence = failureDetail(statusMessage, reason);

  if (searchReasonIsSpecific(reason)) {
    return {
      headline: label,
      detail: evidence !== "" && evidence !== label ? evidence : "",
    };
  }

  if (evidence !== "" && evidence !== "Search did not finish" && evidence !== "Something went wrong") {
    return { headline: evidence, detail: "" };
  }

  return {
    headline: "Search stopped",
    detail: evidence !== "" && evidence !== label ? evidence : "Try different words, or check Soulseek in Settings.",
  };
};

export const searchStoppedUserHint = (count: number, messages: (string | null)[]): LibraryMoveUserHint => {
  const lower = messages.map((message) => (message ?? "").toLowerCase()).join("\n");
  const lead = `${releaseCountLabel(count)} stopped during search`;

  if (lower.includes("interrupted") || lower.includes("restart") || lower.includes("stuck")) {
    return {
      lead,
      detail: "These were interrupted or left searching with nothing running. Retry all, or clear stuck searches first.",
    };
  }
  if (
    lower.includes("could not reach") ||
    lower.includes("soulseek") ||
    lower.includes("fetch failed") ||
    lower.includes("took too long")
  ) {
    return {
      lead,
      detail: "Soulseek did not answer. Check Connections in Settings, then retry.",
    };
  }
  if (messages.length === 0) {
    return { lead, detail: "Open a row to see why the search stopped, then retry or edit the words." };
  }
  return {
    lead,
    detail: "Retry all to search again, or open a row to edit the search words.",
  };
};

export const setReleaseFailureReason = (db: DatabaseSync, releaseId: number, reason: FailureReason): void => {
  db.prepare("UPDATE releases SET failure_reason = ? WHERE release_id = ?").run(reason, releaseId);
};

export const backfillFailureReasons = (db: DatabaseSync): void => {
  const rows = db
    .prepare("SELECT release_id, status_message FROM releases WHERE status = 'failed' AND failure_reason IS NULL")
    .all() as { release_id: number; status_message: string | null }[];
  if (rows.length === 0) return;
  const isDownload = db.prepare(
    `SELECT 1 AS ok WHERE EXISTS (SELECT 1 FROM downloads d WHERE d.release_id = ?)
     AND COALESCE((SELECT s.state FROM searches s WHERE s.release_id = ? ORDER BY s.id DESC LIMIT 1), '') = 'completed'`,
  );
  const update = db.prepare("UPDATE releases SET failure_reason = ? WHERE release_id = ?");
  for (const row of rows) {
    const download = isDownload.get(row.release_id, row.release_id) as { ok: number } | undefined;
    const reason =
      download !== undefined
        ? classifyDownloadFailure(row.status_message)
        : classifySearchFailure(row.status_message);
    update.run(reason, row.release_id);
  }
};
