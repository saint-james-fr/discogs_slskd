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
        releaseKeys.lists(),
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

/** A burst of notices waits this long after its last one before the app refetches. */
const SETTLE_MS = 200;
/** A stream that never pauses still refreshes: a trailing timer must not starve behind a continuous download. */
const MAX_WAIT_MS = 800;

const keyId = (key: QueryKey): string => JSON.stringify(key);

/** What a window of notices left to refresh: the keys, or "everything" after a lost notice. */
type Pending = { keys: Map<string, QueryKey>; everything: boolean };

/**
 * Listens for notices for the app's lifetime. Returns the unlisten function.
 *
 * A download burst emits a release change per queued file, and every change touches Needs you, the list and the
 * queue. Refetching each one saturates the read pool, so notices are coalesced into one refresh per window; the
 * page's own optimistic update covers the gap. A lost notice still invalidates everything immediately.
 */
export const bridgeNotices = (client: QueryClient, router?: Router) => {
  let pending: Pending = { keys: new Map(), everything: false };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let burstStartedAt = 0;

  const flush = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    const { keys, everything } = pending;
    pending = { keys: new Map(), everything: false };
    burstStartedAt = 0;
    if (everything) {
      void client.invalidateQueries({ queryKey: [] });
      return;
    }
    for (const queryKey of keys.values()) {
      void client.invalidateQueries({ queryKey });
    }
  };

  const schedule = (queryKey: QueryKey) => {
    pending.keys.set(keyId(queryKey), queryKey);
    const now = Date.now();
    if (burstStartedAt === 0) {
      burstStartedAt = now;
    }
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    timer = setTimeout(flush, now - burstStartedAt >= MAX_WAIT_MS ? 0 : SETTLE_MS);
  };

  return events.notice.listen(({ payload }) => {
    if (payload.kind === "show_page") {
      const destination = menuDestination(payload.page);
      if (destination && router) {
        void router.push(destination);
      }
      return;
    }
    if (payload.kind === "invalidate_all") {
      pending.everything = true;
      flush();
      return;
    }
    for (const queryKey of invalidatedBy(payload)) {
      schedule(queryKey);
    }
  });
};
