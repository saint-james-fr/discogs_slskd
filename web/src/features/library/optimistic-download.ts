import type { QueryClient } from "@tanstack/vue-query";

import { releaseKeys } from "@/app/queries";
import type { LibraryPage, ReleaseRow } from "@/shared/ipc";

/**
 * A release asked to download, as the backend will report it the moment the command commits: the picked tracks are
 * live transfers, so the row is Downloading and its found tracks have moved to the downloading bucket. The command
 * commits that state before it answers (and before the notice), which is what makes this an update and not a guess.
 */
const queued = (release: ReleaseRow): ReleaseRow => ({
  ...release,
  status: "transferring",
  progress: {
    ...release.progress,
    downloading: release.progress.downloading + release.progress.found,
    found: 0,
  },
});

/**
 * Marks a row Downloading in every cached list before the command answers. Every list the row can appear in is
 * updated, not just the visible page, so switching filters or tabs cannot show the old state for a frame.
 */
export const queueOptimistically = (client: QueryClient, releaseId: number): void => {
  client.setQueriesData<LibraryPage>({ queryKey: releaseKeys.lists() }, (page) => {
    if (!page?.rows.some((row) => row.id === releaseId)) {
      return page;
    }
    return { ...page, rows: page.rows.map((row) => (row.id === releaseId ? queued(row) : row)) };
  });
};
