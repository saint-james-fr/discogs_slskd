import type { QueryClient, QueryKey } from "@tanstack/vue-query";

import { events, type Notice } from "@/shared/ipc";

import { releaseKeys } from "./queries";

/** The one place a backend notice becomes stale queries. A new notice kind doesn't compile until handled. */
const invalidatedBy = (notice: Notice): QueryKey[] => {
  switch (notice.kind) {
    case "release_changed":
      return [releaseKeys.list(), releaseKeys.detail(notice.release)];
    case "invalidate_all":
      return [releaseKeys.all];
    default: {
      const unhandled: never = notice;
      return unhandled;
    }
  }
};

/** Listens for notices for the app's lifetime. Returns the unlisten function. */
export const bridgeNotices = (client: QueryClient) =>
  events.notice.listen(({ payload }) => {
    for (const queryKey of invalidatedBy(payload)) {
      void client.invalidateQueries({ queryKey });
    }
  });
