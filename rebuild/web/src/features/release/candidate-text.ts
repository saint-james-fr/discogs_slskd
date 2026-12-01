import type { ActiveTransferDto, CandidateDto, TrackRow } from "@/shared/ipc";
import type { PillTone } from "@/shared/ui/UiPill.vue";

type Pill = { label: string; tone: PillTone };

/** Why the plan has nothing for a track. The source and quality columns say what exists; this says why not. */
export type TrackAvailability = "pick" | "below-floor" | "no-source";

/** A track's row state: work state only. Where the file would come from is the source column's job. */
export const trackState = (
  track: TrackRow,
  availability: TrackAvailability = "pick",
  activeTransfers: readonly ActiveTransferDto[] = [],
): Pill => {
  if (track.filed) {
    return { label: "In library", tone: "ok" };
  }
  if (!track.wanted) {
    return { label: "Not wanted", tone: "neutral" };
  }
  // What is happening right now outranks an old retry state: a track that failed over is requesting another peer
  // while its retry budget may already read "gave up".
  const transfer = activeTransfers.find((active) => active.position === track.position);
  if (transfer !== undefined) {
    switch (transfer.state.kind) {
      case "requested":
        return { label: "Requesting", tone: "info" };
      case "queued_at_peer":
        return { label: "Queued", tone: "info" };
      case "in_progress":
        return { label: "Downloading", tone: "accent" };
      default: {
        const unhandled: never = transfer.state;
        return unhandled;
      }
    }
  }
  // P8/10.2: what the hunt loop and the retry budget are actually doing. The source column already names the
  // peer, so the state stays short enough to fit its cell.
  if (track.retryAttempts !== null) {
    // The pill is the state; the count and the wait are the row's detail line, where they fit.
    return track.nextRetryAt === null
      ? { label: "Gave up", tone: "bad" }
      : { label: "Retrying", tone: "warn" };
  }
  if (track.huntMisses !== null && track.nextSearchAt !== null) {
    return { label: "Hunting", tone: "info" };
  }
  switch (availability) {
    case "below-floor":
      return { label: "Below floor only", tone: "warn" };
    case "no-source":
      return { label: "No source", tone: "warn" };
    case "pick":
      return { label: "Not in library", tone: "neutral" };
    default: {
      const unhandled: never = availability;
      return unhandled;
    }
  }
};

/**
 * What a waiting row knows besides its state: how many tries the hunt or the retry ladder has spent, and when the next
 * one is due. It sits under the track's name — a pill is a word, not a sentence.
 */
export const trackDetail = (
  track: TrackRow,
  activeTransfers: readonly ActiveTransferDto[] = [],
  now: number = Date.now(),
): string | undefined => {
  if (track.filed || !track.wanted) {
    return undefined;
  }
  if (activeTransfers.some((active) => active.position === track.position)) {
    return undefined;
  }
  if (track.retryAttempts !== null) {
    if (track.nextRetryAt === null) {
      const noun = track.retryAttempts === 1 ? "try" : "tries";
      return `Gave up after ${String(track.retryAttempts)} ${noun}`;
    }
    return `Retry ${String(track.retryAttempts)}/5, next ${whenLine(track.nextRetryAt, now)}`;
  }
  if (track.huntMisses !== null && track.nextSearchAt !== null) {
    return `Searched ${String(track.huntMisses)}×, next ${whenLine(track.nextSearchAt, now)}`;
  }
  return undefined;
};

/** "in 30 min", "in 3 h", "in 2 days": a wait said the way a person plans around it. */
const whenLine = (at: number, now: number = Date.now()): string => {
  const minutes = Math.max(0, Math.round((at - now) / 60_000));
  if (minutes < 1) {
    return "now";
  }
  if (minutes < 60) {
    return `in ${String(minutes)} min`;
  }
  const hours = Math.round(minutes / 60);
  if (hours < 48) {
    return `in ${String(hours)} h`;
  }
  return `in ${String(Math.round(hours / 24))} days`;
};

/** What the peer said about serving it: a free slot now, or a queue; and its speed. */
export const availability = (candidate: CandidateDto) => {
  const slot = candidate.freeSlot ? "Free slot" : `${String(candidate.queueLength)} in queue`;
  const megabytes = candidate.uploadSpeed / 1_000_000;
  const speed =
    megabytes >= 1
      ? `${megabytes.toFixed(1)} MB/s`
      : `${String(Math.round(candidate.uploadSpeed / 1000))} kB/s`;
  return `${slot} · ${speed}`;
};
