import { DOWNLOAD_STATE, type DownloadState } from "../db/schema.ts";
import type { SlskdTransfer } from "../slskd/types.ts";

// slskd flags that mean the transfer ended without the file.
// "Completed" alone (no "Succeeded") is a failed transfer.
const FAILURE_FLAGS: ReadonlySet<string> = new Set(["Errored", "TimedOut", "Rejected", "Aborted", "Cancelled", "Completed"]);

// The flag reaches the activity log and a release's status, so it is said rather than quoted. The wording is also
// what classifyDownloadFailure reads, which is why "timed out" and "refused" appear literally.
const ENDED_WITHOUT_FILE: Record<string, string> = {
  Errored: "The transfer stopped partway",
  TimedOut: "The transfer timed out",
  Rejected: "The source refused the transfer",
  Aborted: "The source cut the transfer off",
  Cancelled: "The source cancelled the transfer",
  Completed: "The transfer ended early",
};

export type MappedTransfer = {
  state: DownloadState;
  message: string | null;
};

// Maps slskd's flag string, for example "Completed, Succeeded", to a download state.
export const mapTransferState = (transfer: Pick<SlskdTransfer, "state" | "exception">): MappedTransfer => {
  const flags = transfer.state.split(",").map((flag) => flag.trim());

  if (flags.includes("Succeeded")) {
    return { state: DOWNLOAD_STATE.completed, message: null };
  }
  const ended = flags.find((flag) => FAILURE_FLAGS.has(flag) && flag !== "Completed") ?? flags.find((flag) => FAILURE_FLAGS.has(flag));
  if (ended !== undefined) {
    const said = transfer.exception?.message ?? ENDED_WITHOUT_FILE[ended] ?? "The transfer stopped partway";
    return { state: DOWNLOAD_STATE.failed, message: said };
  }
  if (flags.includes("InProgress") || flags.includes("Initializing")) {
    return { state: DOWNLOAD_STATE.downloading, message: null };
  }
  return { state: DOWNLOAD_STATE.queued, message: null };
};
