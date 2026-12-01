import type { StatusDto } from "@/shared/ipc";
import type { PillTone } from "@/shared/ui/UiPill.vue";

/** How a release status reads wherever it shows: the list, the release page, the status filter. */
export const releaseStatus = {
  no_tracks: { label: "No tracklist", tone: "neutral" },
  complete: { label: "Complete", tone: "ok" },
  nothing_wanted: { label: "Skipped", tone: "neutral" },
  transferring: { label: "Downloading", tone: "accent" },
  candidates_found: { label: "Sources found", tone: "info" },
  hunting: { label: "Hunting", tone: "info" },
  not_hunted: { label: "Never hunted", tone: "neutral" },
} as const satisfies Record<StatusDto, { label: string; tone: PillTone }>;

/**
 * How one release reads in a row or a page header. A release with some tracks already filed is not "never hunted":
 * the album is partly there, so the status the user sees is Incomplete. Status alone can't say this, hence `filed`.
 */
export const releaseState = (release: { status: StatusDto; filed: number }) =>
  release.status === "not_hunted" && release.filed > 0
    ? { label: "Incomplete", tone: "warn" as const }
    : releaseStatus[release.status];
