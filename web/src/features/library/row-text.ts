import type { ReleaseRow } from "@/shared/ipc";
import type { PillTone } from "@/shared/ui/UiPill.vue";

import { releaseState } from "@/shared/release-status";

/** The state cell's headline and tone, and the line under it when the release is doing something. */
export type RowState = { headline: string; detail?: string; tone: PillTone };

/**
 * What the list says about a release, in today's app's words: the status and, while a search waits or runs, what it
 * is doing. The track counts and "still missing" line belong to the row's bar, so the copy never repeats it.
 */
export const rowState = (release: ReleaseRow): RowState => {
  const { label, tone } = releaseState(release);

  if (release.search === "searching") {
    return { headline: label, detail: "Searching Soulseek…", tone };
  }
  if (release.search === "queued") {
    return { headline: label, detail: "Search queued", tone };
  }
  return { headline: label, tone };
};

/** The second line of the record cell: the scope, on the pages that mix scopes (Hunt). The bar carries the counts. */
export const rowMeta = (release: ReleaseRow) =>
  release.scope === "collection" ? "" : release.scope === "wantlist" ? "Wantlist" : "Other";

/**
 * Every wanted track has a source above the floor: the bar is all green and the release is one click from a full
 * download. Downloads in flight are blue, so a release with any is not all green.
 */
export const isAllGreen = (release: ReleaseRow): boolean => {
  const { progress } = release;
  return (
    release.status === "candidates_found" &&
    progress.found > 0 &&
    progress.remaining === 0 &&
    progress.downloading === 0
  );
};

/** The one action the row offers, or `undefined` when the row's status has nothing to start. */
export const rowAction = (release: ReleaseRow): string | undefined => {
  switch (release.status) {
    case "not_hunted":
      return "Hunt";
    case "nothing_wanted":
      return "Unskip";
    case "candidates_found":
      return "Download";
    // A hunt already running, a filed release, no tracklist, or a download: nothing to start.
    case "hunting":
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
