import type { StatusDto } from "@/shared/ipc";
import type { PillTone } from "@/shared/ui/UiPill.vue";

/** How a release status reads wherever it shows: the list, the release page, the status filter. */
export const releaseStatus = {
  no_tracks: { label: "No tracklist", tone: "neutral" },
  complete: { label: "In library", tone: "ok" },
  nothing_wanted: { label: "Nothing wanted", tone: "neutral" },
  transferring: { label: "Downloading", tone: "accent" },
  candidates_found: { label: "Candidates found", tone: "info" },
  hunting: { label: "Hunting", tone: "info" },
  not_hunted: { label: "Not hunted", tone: "neutral" },
} as const satisfies Record<StatusDto, { label: string; tone: PillTone }>;
