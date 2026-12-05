import type { ActiveTransferDto, TransferStateDto } from "@/shared/ipc";

/** Human label for slskd transfer state (story 6.1). */
const transferStateLabel = (state: TransferStateDto): string => {
  switch (state.kind) {
    case "requested":
      return "Requesting";
    case "queued_at_peer":
      return "Queued at peer";
    case "in_progress":
      return "In progress";
    default: {
      const unhandled: never = state;
      return unhandled;
    }
  }
};

/** Countdown until the server-stored move-on instant (story 6.3). */
export const movesOnCountdown = (movesOnAtMs: number, nowMs = Date.now()): string => {
  const remainingMs = movesOnAtMs - nowMs;
  if (remainingMs <= 0) {
    return "moving on";
  }
  const totalSeconds = Math.ceil(remainingMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes > 0) {
    return `moves on in ${String(minutes)}:${String(seconds).padStart(2, "0")}`;
  }
  return `moves on in ${String(seconds)}s`;
};

/** "1.2 MB/s", or nothing when there is no rate yet. */
const speedLabel = (bytesPerSecond: number | null | undefined): string | undefined => {
  if (bytesPerSecond === null || bytesPerSecond === undefined || bytesPerSecond <= 0) {
    return undefined;
  }
  const megabyte = 1_000_000;
  if (bytesPerSecond >= megabyte) {
    return `${(bytesPerSecond / megabyte).toFixed(1)} MB/s`;
  }
  return `${String(Math.round(bytesPerSecond / 1_000))} kB/s`;
};

/** How much of the file has arrived, when the source's size is still known. `null` means "working", not "0%". */
export const transferProgress = (transfer: ActiveTransferDto): { value: number; max: number } | null => {
  if (transfer.state.kind !== "in_progress") {
    return null;
  }
  const max = transfer.expectedSize;
  const bytes = transfer.state.bytes;
  if (max === null || max <= 0 || bytes === null) {
    return null;
  }
  return { value: Math.min(bytes, max), max };
};

export const transferLine = (transfer: ActiveTransferDto, nowMs = Date.now()): string => {
  const base = `${transfer.position} from ${transfer.peer} — ${transferStateLabel(transfer.state)}`;
  // Row 6.1: the speed while bytes are moving, and nothing when the transfer has no rate yet.
  const speed = speedLabel(transfer.bytesPerSecond);
  if (transfer.state.kind === "queued_at_peer" && transfer.state.moves_on_at !== null) {
    return `${base} (${movesOnCountdown(transfer.state.moves_on_at, nowMs)})`;
  }
  return speed === undefined ? base : `${base} · ${speed}`;
};
