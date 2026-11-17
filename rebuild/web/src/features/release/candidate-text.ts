import type { CandidateDto, TrackRow } from "@/shared/ipc";
import type { PillTone } from "@/shared/ui/UiPill.vue";

type Pill = { label: string; tone: PillTone };

/** A track's row: in the library, not wanted, or which candidates hold it (P5). */
export const trackState = (track: TrackRow, index: number, candidates: readonly CandidateDto[]): Pill => {
  if (track.filed) {
    return { label: "In library", tone: "ok" };
  }
  if (!track.wanted) {
    return { label: "Not wanted", tone: "neutral" };
  }
  if (candidates[0]?.covers[index]) {
    return { label: "Top candidate has it", tone: "accent" };
  }
  if (candidates.some((candidate) => candidate.covers[index])) {
    return { label: "Another candidate has it", tone: "info" };
  }
  if (candidates.length > 0) {
    return { label: "No candidate has it", tone: "warn" };
  }
  return { label: "Wanted", tone: "accent" };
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
