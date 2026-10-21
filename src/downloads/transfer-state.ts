import { DOWNLOAD_STATE, type DownloadState } from "../db/schema.ts";
import type { SlskdTransfer } from "../slskd/types.ts";

// slskd flags that mean the transfer ended without the file.
// "Completed" alone (no "Succeeded") is a failed transfer.
const FAILURE_FLAGS: ReadonlySet<string> = new Set(["Errored", "TimedOut", "Rejected", "Aborted", "Cancelled", "Completed"]);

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
  if (flags.some((flag) => FAILURE_FLAGS.has(flag))) {
    return { state: DOWNLOAD_STATE.failed, message: transfer.exception?.message ?? `slskd: ${transfer.state}` };
  }
  if (flags.includes("InProgress") || flags.includes("Initializing")) {
    return { state: DOWNLOAD_STATE.downloading, message: null };
  }
  return { state: DOWNLOAD_STATE.queued, message: null };
};
