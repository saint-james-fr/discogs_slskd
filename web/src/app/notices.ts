import type { QueryClient, QueryKey } from "@tanstack/vue-query";
import type { Router } from "vue-router";

import { events, type Notice } from "@/shared/ipc";

import { releaseArtworkKey } from "@/features/release/use-release-artwork";

import {
  autoQuery,
  engineStatusQuery,
  handlingQuery,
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

/** The Transfers page's per-file detail read, keyed under a prefix so one release notice can refresh it. */
const transfersDetails = ["transfers", "details"] as const;

/** The one place a backend notice becomes stale queries. A new notice kind doesn't compile until handled. */
const invalidatedBy = (notice: Notice): QueryKey[] => {
  switch (notice.kind) {
    case "release_changed": {
      // A release's state change is what makes a Needs you lane appear or clear, and what moves a transfer or a
      // retry. The detail keys are invalidated as a prefix rather than one id at a time: a library-wide sync can
      // announce thousands of releases, and the open page is the only detail query that refetches.
      const keys: QueryKey[] = [
        releaseKeys.lists(),
        releaseKeys.details(),
        needsYouQuery.queryKey,
        jobsQuery.queryKey,
        handlingQuery.queryKey,
        transfersDetails,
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

/** At most one refresh per window while notices keep arriving. */
const SETTLE_MS = 200;
/** The badges that rescan a library: refreshed at most this often, however many notices a burst makes. */
const SLOW_MS = 1_000;

const keyId = (key: QueryKey): string => JSON.stringify(key);

/** Keys whose read is library-sized or transfer-detail-heavy, so a burst cannot refetch them on the fast window. */
const slowKeys = new Set([
  keyId(needsYouQuery.queryKey),
  keyId(handlingQuery.queryKey),
  keyId(releaseKeys.lists()),
  keyId(releaseKeys.details()),
  keyId([...transfersDetails]),
]);

/**
 * Listens for notices for the app's lifetime. Returns the unlisten function.
 *
 * A download burst emits a release change per queued file, and every change touches Needs you, the list and the
 * queue. Refetching each one saturates the read pool, so a burst coalesces into one refresh per window; the page's
 * own optimistic update covers the gap. A single notice (a click, a menu action) flushes on the next tick, so an
 * isolated action does not pay the window. `invalidate_all` uses the slow window too: SSE hello plus a lagging
 * subscriber can emit many in a row while the client is refetching; an immediate full invalidation per event saturates
 * the read pool and never catches up.
 */
export const bridgeNotices = (client: QueryClient, router?: Router) => {
  let pending: Pending = { keys: new Map(), everything: false };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastFlushAt = 0;
  let slowPending: Pending = { keys: new Map(), everything: false };
  let slowTimer: ReturnType<typeof setTimeout> | undefined;
  let slowLastFlushAt = 0;

  const flush = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    const { keys, everything } = pending;
    pending = { keys: new Map(), everything: false };
    lastFlushAt = Date.now();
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
    // A timer already owns the next refresh; later notices join it instead of pushing it back (a trailing timer
    // that every notice resets would never fire during a download).
    if (timer !== undefined) {
      return;
    }
    timer = setTimeout(flush, Math.max(0, SETTLE_MS - (Date.now() - lastFlushAt)));
  };

  const flushSlow = () => {
    if (slowTimer !== undefined) {
      clearTimeout(slowTimer);
      slowTimer = undefined;
    }
    const { keys, everything } = slowPending;
    slowPending = { keys: new Map(), everything: false };
    slowLastFlushAt = Date.now();
    if (everything) {
      void client.invalidateQueries({ queryKey: [] });
      return;
    }
    for (const queryKey of keys.values()) {
      void client.invalidateQueries({ queryKey });
    }
  };

  const scheduleSlow = (queryKey: QueryKey) => {
    slowPending.keys.set(keyId(queryKey), queryKey);
    if (slowTimer !== undefined) {
      return;
    }
    slowTimer = setTimeout(flushSlow, Math.max(0, SLOW_MS - (Date.now() - slowLastFlushAt)));
  };

  const listening = events.notice.listen(({ payload }) => {
    if (payload.kind === "show_page") {
      const destination = menuDestination(payload.page);
      if (destination && router) {
        void router.push(destination);
      }
      return;
    }
    if (payload.kind === "invalidate_all") {
      // Full invalidation subsumes narrower pending work. Coalesce on the slow window so hello + lag during a refetch
      // cannot schedule hundreds of full refetches per minute.
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      pending = { keys: new Map(), everything: false };
      slowPending = { keys: new Map(), everything: true };
      if (slowTimer !== undefined) {
        return;
      }
      slowTimer = setTimeout(flushSlow, Math.max(0, SLOW_MS - (Date.now() - slowLastFlushAt)));
      return;
    }
    for (const queryKey of invalidatedBy(payload)) {
      if (slowKeys.has(keyId(queryKey))) {
        scheduleSlow(queryKey);
      } else {
        schedule(queryKey);
      }
    }
  });

  return listening.then((unlisten) => () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (slowTimer !== undefined) {
      clearTimeout(slowTimer);
      slowTimer = undefined;
    }
    unlisten();
  });
};

/** What a window of notices left to refresh: the keys, or "everything" after a lost notice. */
type Pending = { keys: Map<string, QueryKey>; everything: boolean };
