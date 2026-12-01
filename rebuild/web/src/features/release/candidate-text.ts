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
        return { label: `Requesting from ${transfer.peer}`, tone: "info" };
      case "queued_at_peer":
        return { label: `Queued at ${transfer.peer}`, tone: "info" };
      case "in_progress":
        return { label: `Downloading from ${transfer.peer}`, tone: "accent" };
      default: {
        const unhandled: never = transfer.state;
        return unhandled;
      }
    }
  }
  // P8/10.2: what the hunt loop and the retry budget are actually doing, before what candidates hold. Today's
  // app names these states on the row ("searching", "next try in 3 h"), so the row says the same thing.
  if (track.retryAttempts !== null) {
    if (track.nextRetryAt === null) {
      return { label: `Gave up after ${String(track.retryAttempts)} tries`, tone: "bad" };
    }
    return {
      label: `Retry ${String(track.retryAttempts)} of 5 · ${whenLine(track.nextRetryAt)}`,
      tone: "warn",
    };
  }
  if (track.huntMisses !== null && track.nextSearchAt !== null) {
    return {
      label: `Searched ${String(track.huntMisses)}× · ${whenLine(track.nextSearchAt)}`,
      tone: "info",
    };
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

/** "next in 30 min", "next in 3 h", "next in 2 days": a wait said the way a person plans around it. */
const whenLine = (at: number, now: number = Date.now()): string => {
  const minutes = Math.max(0, Math.round((at - now) / 60_000));
  if (minutes < 1) {
    return "next try now";
  }
  if (minutes < 60) {
    return `next try in ${String(minutes)} min`;
  }
  const hours = Math.round(minutes / 60);
  if (hours < 48) {
    return `next try in ${String(hours)} h`;
  }
  return `next try in ${String(Math.round(hours / 24))} days`;
};

/** Tracks held out of the tracklist, or the file count when there is no tracklist to hold. */
export const holds = (candidate: CandidateDto, trackCount: number) =>
  trackCount > 0
    ? `${String(candidate.covers.filter(Boolean).length)}/${String(trackCount)} tracks`
    : `${String(candidate.files)} ${candidate.files === 1 ? "file" : "files"}`;

/** The S2 size check, said as what it found. */
export const sizeCheck = (candidate: CandidateDto): Pill => {
  switch (candidate.check) {
    case "clean":
      return { label: "Sizes fit", tone: "ok" };
    case "unverified":
      return { label: "Sizes not checked", tone: "neutral" };
    case "suspect":
      return {
        label: `${String(candidate.flaggedFiles)} ${candidate.flaggedFiles === 1 ? "file looks" : "files look"} transcoded`,
        tone: "bad",
      };
    default: {
      const unhandled: never = candidate.check;
      return unhandled;
    }
  }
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
