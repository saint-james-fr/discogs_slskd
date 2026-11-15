import { trackHuntQuery } from "../../src/search/track-hunt-query.ts";
import type { ReleaseStatus } from "../../src/db/schema.ts";
import type { ReleaseDetail } from "../../src/releases/release-detail.ts";
import { SEARCH_MODE, type SearchMode } from "../../src/search/search-mode.ts";
import type { StartBatchResponse } from "./api.ts";

const RELEASE_BUSY: ReadonlySet<ReleaseStatus> = new Set([
  "search_queued",
  "searching",
  "queued",
  "downloading",
]);

export { trackHuntQuery };

export const waitForReleaseSearchIdle = async (
  releaseId: number,
  fetchDetail: (id: number) => Promise<ReleaseDetail>,
  timeoutMs = 120_000,
): Promise<ReleaseDetail> => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const detail = await fetchDetail(releaseId);
    if (!RELEASE_BUSY.has(detail.release.status)) return detail;
    if (Date.now() >= deadline) {
      throw new Error("Search took too long — check Hunt queue or try again.");
    }
    await new Promise((resolve) => setTimeout(resolve, 750));
  }
};

export const huntTracksSequential = async (input: {
  releaseId: number;
  artist: string;
  rows: readonly { position: string; title: string }[];
  startSearch: (releaseId: number, query: string, mode: SearchMode) => Promise<StartBatchResponse>;
  fetchDetail: (releaseId: number) => Promise<ReleaseDetail>;
}): Promise<ReleaseDetail> => {
  let detail = await input.fetchDetail(input.releaseId);
  for (const row of input.rows) {
    if (RELEASE_BUSY.has(detail.release.status)) {
      detail = await waitForReleaseSearchIdle(input.releaseId, input.fetchDetail);
    }
    const query = trackHuntQuery(input.artist, row.title);
    const started = await input.startSearch(input.releaseId, query, SEARCH_MODE.track);
    const skipped = started.skipped[0];
    if (skipped !== undefined) {
      throw new Error(`Could not hunt ${row.position}: ${skipped.reason}.`);
    }
    detail = await waitForReleaseSearchIdle(input.releaseId, input.fetchDetail);
  }
  return detail;
};