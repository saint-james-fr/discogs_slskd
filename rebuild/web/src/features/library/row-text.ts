import type { ReleaseRow } from "@/shared/ipc";
import type { PillTone } from "@/shared/ui/UiPill.vue";

import { releaseStatus } from "@/shared/release-status";

/** The state cell's headline and tone, and the line under it when the release is doing something. */
export type RowState = { headline: string; detail?: string; tone: PillTone };

/**
 * What the list says about a release, in today's app's words: the status, then the part the user actually needs —
 * a running search, a download in progress, or how many tracks are still missing.
 */
export const rowState = (release: ReleaseRow): RowState => {
  const { label, tone } = releaseStatus[release.status];
  const missing = release.wanted - release.filed;

  if (release.search === "searching") {
    return { headline: label, detail: "Searching Soulseek…", tone };
  }
  if (release.search === "queued") {
    return { headline: label, detail: "Search queued", tone };
  }
  if (release.status === "transferring") {
    return {
      headline: label,
      detail: `${String(release.filed)} of ${String(release.wanted)} tracks filed`,
      tone,
    };
  }
  if (release.hunting && missing > 0) {
    return {
      headline: label,
      detail: `${String(missing)} ${missing === 1 ? "track" : "tracks"} still missing`,
      tone,
    };
  }
  return { headline: label, tone };
};

/** The second line of the record cell: the track count, and the scope when it is not the collection. */
export const rowMeta = (release: ReleaseRow) => {
  // A skipped or never-hunted release has no count to show; its status pill already carries the state.
  const tracks = release.wanted === 0 ? "" : `${String(release.filed)}/${String(release.wanted)} tracks`;
  const scope = release.scope === "collection" ? null : release.scope === "wantlist" ? "Wantlist" : "Other";
  return [tracks, scope].filter((part): part is string => Boolean(part)).join(" · ");
};

/** The one action the row offers, or `undefined` when the row's status has nothing to start. */
export const rowAction = (release: ReleaseRow): string | undefined => {
  switch (release.status) {
    case "not_hunted":
      return "Hunt";
    case "nothing_wanted":
      return "Unskip";
    case "candidates_found":
      return "Download best";
    case "hunting":
      return "Stop";
    // Nothing to start: filed, no tracklist yet, or a download already running.
    case "complete":
    case "no_tracks":
    case "transferring":
      return undefined;
    default: {
      const unhandled: never = release.status;
      return unhandled;
    }
  }
};
