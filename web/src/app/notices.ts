import type { QueryClient, QueryKey } from "@tanstack/vue-query";
import type { Router } from "vue-router";

import { events, type Notice } from "@/shared/ipc";

import { releaseArtworkKey } from "@/features/release/use-release-artwork";

import {
  autoQuery,
  engineStatusQuery,
  jobsQuery,
  needsYouQuery,
  releaseKeys,
  settingsQuery,
} from "./queries";

/**
 * Where a menu item asks the window to go (story 2.3). The menu is not a page, so it cannot be a route: it asks for
 * one by name. Unknown names are ignored rather than pushed, since a menu item is not the place to find a typo.
 */
const menuDestination = (page: string): { name: string } | undefined => {
  switch (page) {
    case "library":
    case "statistics":
    case "help":
      return { name: page };
    default:
      return undefined;
  }
};

/** The one place a backend notice becomes stale queries. A new notice kind doesn't compile until handled. */
const invalidatedBy = (notice: Notice): QueryKey[] => {
  switch (notice.kind) {
    case "release_changed": {
      // A release's state change is what makes a Needs you lane appear or clear. The queue is claimed and
      // finished alongside release changes, so its page reads the same notice instead of polling.
      const keys: QueryKey[] = [
        releaseKeys.detail(notice.release),
        needsYouQuery.queryKey,
        jobsQuery.queryKey,
      ];
      if (notice.library_disk) {
        keys.push(releaseArtworkKey(notice.release));
      }
      return keys;
    }
    case "engine_changed":
      return [engineStatusQuery.queryKey];
    case "ranking_changed":
      return [releaseKeys.details()];
    case "settings_changed":
      // Folders, preferences, the automation window and the scope: the settings page and the Auto page both read
      // them, and neither polls.
      return [settingsQuery.queryKey, autoQuery.queryKey];
    case "show_page":
      // The menu only moves the router; nothing stored changed.
      return [];
    case "invalidate_all":
      // Notices were lost, so anything may have changed: the empty key matches every query.
      return [[]];
    default: {
      const unhandled: never = notice;
      return unhandled;
    }
  }
};

/** Listens for notices for the app's lifetime. Returns the unlisten function. */
export const bridgeNotices = (client: QueryClient, router?: Router) => {
  let listScheduled = false;

  const scheduleListInvalidation = () => {
    if (listScheduled) {
      return;
    }
    listScheduled = true;
    setTimeout(() => {
      listScheduled = false;
      void client.invalidateQueries({ queryKey: releaseKeys.lists() });
    }, 0);
  };

  return events.notice.listen(({ payload }) => {
    if (payload.kind === "release_changed") {
      scheduleListInvalidation();
    }
    if (payload.kind === "show_page") {
      const destination = menuDestination(payload.page);
      if (destination && router) {
        void router.push(destination);
      }
      return;
    }
    for (const queryKey of invalidatedBy(payload)) {
      void client.invalidateQueries({ queryKey });
    }
  });
};
