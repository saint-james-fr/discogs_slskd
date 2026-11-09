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

const REASON_LABELS: Record<FailureReason, string> = {
  library_move: "Move to library failed",
  fetch_failed: "Fetch failed",
  peer_offline: "Peer offline",
  slskd_unreachable: "Engine unreachable",
  transfer_missing: "Transfer lost",
  stall: "Timed out",
  enqueue: "Not accepted by the engine",
  search_error: "Search error",
  search_stopped: "Search stopped",
  other_download: "Download error",
  other_search: "Search error",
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

export const classifyDownloadFailure = (message: string | null): FailureReason => {
  const text = (message ?? "").toLowerCase();
  if (text.includes("could not move files to the library")) return FAILURE_REASON.library_move;
  if (text.includes("fetch failed") || text.includes("econnrefused") || text.includes("network")) {
    return FAILURE_REASON.fetch_failed;
  }
  if (text.includes("offline") || text.includes("appears to be offline")) return FAILURE_REASON.peer_offline;
  if (text.includes("unreachable") || text.includes("could not reach slskd")) return FAILURE_REASON.slskd_unreachable;
  if (text.includes("no longer has this transfer")) return FAILURE_REASON.transfer_missing;
  if (text.includes("waited too long") || text.includes("stalled") || text.includes("timed out")) {
    return FAILURE_REASON.stall;
  }
  if (text.includes("not accepted") || text.includes("not yet accepted")) return FAILURE_REASON.enqueue;
  return FAILURE_REASON.other_download;
};

export const classifySearchFailure = (message: string | null): FailureReason => {
  const text = message ?? "";
  if (text.includes("stopped unexpectedly")) return FAILURE_REASON.search_stopped;
  return FAILURE_REASON.search_error;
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
