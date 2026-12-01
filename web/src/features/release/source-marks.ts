import type { CandidateDto, SourceFileDto, TrackRow } from "@/shared/ipc";
import type { IconName } from "@/shared/ui/icons";

/** The marks a source and its files share: an icon, the color it means, and the words for its title. */
type SourceMark = { icon: IconName; tone: "ok" | "muted" | "below"; label: string };

/** The size check as one mark: green check, gray "not checked", orange alert. */
export const sizeMark = (candidate: CandidateDto): SourceMark => {
  switch (candidate.check) {
    case "clean":
      return { icon: "check", tone: "ok", label: "Sizes fit" };
    case "unverified":
      return { icon: "help", tone: "muted", label: "Sizes not checked" };
    case "suspect":
      return { icon: "alert", tone: "below", label: "Sizes look transcoded" };
    default: {
      const unhandled: never = candidate.check;
      return unhandled;
    }
  }
};

/** The per-file mark: already here, not wanted, name verified, or a fuzzy name. */
export const fileCheck = (
  candidate: CandidateDto,
  row: { track: TrackRow; index: number; file: SourceFileDto },
): SourceMark => {
  if (row.track.filed) {
    return { icon: "check", tone: "ok", label: "Already in your library" };
  }
  if (!row.track.wanted) {
    return { icon: "minus-circle", tone: "muted", label: "Not wanted" };
  }
  return candidate.verified[row.index]
    ? { icon: "check", tone: "ok", label: "Name verified" }
    : { icon: "alert", tone: "below", label: "Fuzzy name match" };
};

/** The size check's order, cleanest first. */
export const CHECK_ORDER: Record<CandidateDto["check"], number> = {
  clean: 0,
  unverified: 1,
  suspect: 2,
};
