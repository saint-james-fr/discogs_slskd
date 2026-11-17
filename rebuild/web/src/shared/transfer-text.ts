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

export const transferLine = (transfer: ActiveTransferDto, nowMs = Date.now()): string => {
  const base = `${transfer.position} from ${transfer.peer} — ${transferStateLabel(transfer.state)}`;
  if (transfer.state.kind === "queued_at_peer" && transfer.state.moves_on_at !== null) {
    return `${base} (${movesOnCountdown(transfer.state.moves_on_at, nowMs)})`;
  }
  return base;
};
