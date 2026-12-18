import { screen, waitFor } from "@testing-library/vue";
import { expect, it, vi } from "vitest";

import { events, type ListRequest, type SettingsDto } from "@/shared/ipc";
import { mockCommands } from "@/shared/ipc/testing";

import { releaseArtworkKey } from "@/features/release/use-release-artwork";

import { releaseKeys } from "./queries";
import { freshInstall, mockApp, page, renderApp, row } from "./testing";

const queryKeyOf = (options: unknown): unknown => {
  if (typeof options !== "object" || options === null || !("queryKey" in options)) {
    return undefined;
  }
  return Reflect.get(options, "queryKey");
};

const keyIdOf = (options: unknown): string => JSON.stringify(queryKeyOf(options));

const listInvalidateFilter = (options: unknown): boolean => {
  const queryKey = queryKeyOf(options);
  return (
    Array.isArray(queryKey) && queryKey.length === 2 && queryKey[0] === "releases" && queryKey[1] === "list"
  );
};

it("a missed notice refreshes everything on screen, settings included", async () => {
  let settings: SettingsDto = freshInstall;
  mockCommands({ getSettings: () => settings });
  await renderApp("/setup");
  expect(await screen.findByLabelText("Personal access token")).toBeTruthy();

  settings = { ...freshInstall, discogsConnected: true, discogsUsername: "collector" };
  await events.notice.emit({ kind: "invalidate_all" });

  expect(await screen.findByText(/Connected as collector/)).toBeTruthy();
});

it("a ranking notice asks for the open release page again, not the list", async () => {
  let listReads = 0;
  let releaseReads = 0;
  mockApp({
    listReleases: () => {
      listReads += 1;
      return page([row({ id: 7 })]);
    },
    getRelease: () => {
      releaseReads += 1;
      return null;
    },
  });
  const { queryClient, router } = await renderApp("/library");
  await screen.findByRole("link", { name: /Tender Buttons/ });
  // The rail reads its own counts through the same list command, so the page is not the only reader: what this test
  // pins is that a ranking notice causes no *new* list read, not that exactly one ever happened.
  const listReadsAfterLoad = listReads;

  await router.push("/release/7");
  await screen.findByRole("heading", { name: "This release is not in the library" });
  const listKey = queryClient.getQueryCache().findAll({ queryKey: releaseKeys.lists() })[0]?.queryKey;
  expect(listKey).toBeDefined();
  if (!listKey) {
    return;
  }

  await events.notice.emit({ kind: "ranking_changed" });

  await waitFor(() => {
    expect(releaseReads).toBeGreaterThanOrEqual(2);
  });
  expect(queryClient.getQueryState(listKey)?.isInvalidated).not.toBe(true);
  expect(listReads).toBe(listReadsAfterLoad);
});

it("a burst of release notices costs one refresh, not one per release", async () => {
  mockApp({ listReleases: () => page([row()]) });
  const { queryClient } = await renderApp("/library");
  await screen.findByRole("heading", { name: "Collection" });

  const invalidate = vi.spyOn(queryClient, "invalidateQueries");
  invalidate.mockClear();

  for (const release of [1, 2, 3]) {
    await events.notice.emit({ kind: "release_changed", release });
  }

  // List / detail / Transfers details share the slow window; jobs still flush on the fast settle.
  await waitFor(
    () => {
      const listInvalidations = invalidate.mock.calls.filter(([options]) => listInvalidateFilter(options));
      expect(listInvalidations).toHaveLength(1);
    },
    { timeout: 2_000 },
  );

  const keys = invalidate.mock.calls.map(([options]) => keyIdOf(options));
  for (const key of [
    ["releases", "list"],
    ["releases", "detail"],
    ["needs-you"],
    ["jobs"],
    ["handling"],
    ["transfers", "details"],
  ]) {
    expect(
      keys.filter((seen) => seen === JSON.stringify(key)),
      JSON.stringify(key),
    ).toHaveLength(1);
  }
});

it("refreshes the rail facets (and the dock that reads them) when a release notice lands", async () => {
  const requests: ListRequest[] = [];
  mockApp({
    listReleases: ({ request }) => {
      requests.push(request);
      return page([row()]);
    },
  });
  await renderApp("/library");
  await screen.findByRole("heading", { name: "Collection" });
  requests.length = 0;

  await events.notice.emit({ kind: "release_changed", release: 1 });

  await waitFor(
    () => {
      // The dock shares the rail's unscoped limit-0 query, so a release notice refreshes it once — with no second
      // transferring-only list_releases.
      const zeroLimit = requests.filter((request) => request.limit === 0);
      expect(zeroLimit).toHaveLength(1);
      expect(zeroLimit[0]?.status).toBeNull();
    },
    { timeout: 2_000 },
  );
});

it("a lost notice refreshes everything on the slow window, not once per event", async () => {
  // Lag / reconnect recovery (hello no longer sends invalidate_all on first connect — issue #78 P0).
  mockApp({ listReleases: () => page([row()]) });
  const { queryClient } = await renderApp("/library");
  await screen.findByRole("heading", { name: "Collection" });

  const invalidate = vi.spyOn(queryClient, "invalidateQueries");
  invalidate.mockClear();

  vi.useFakeTimers();
  await events.notice.emit({ kind: "invalidate_all" });
  expect(invalidate).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1_000);
  vi.useRealTimers();

  expect(invalidate).toHaveBeenCalledTimes(1);
  expect(invalidate).toHaveBeenCalledWith({ queryKey: [] });
});

it("a burst of invalidate_all notices costs one full refresh", async () => {
  mockApp({ listReleases: () => page([row()]) });
  const { queryClient } = await renderApp("/library");
  await screen.findByRole("heading", { name: "Collection" });

  const invalidate = vi.spyOn(queryClient, "invalidateQueries");
  invalidate.mockClear();

  vi.useFakeTimers();
  for (let index = 0; index < 10; index += 1) {
    await events.notice.emit({ kind: "invalidate_all" });
  }
  await vi.advanceTimersByTimeAsync(1_000);
  vi.useRealTimers();

  expect(invalidate).toHaveBeenCalledTimes(1);
});

it("library_disk release notice invalidates on-disk artwork", async () => {
  mockApp({ listReleases: () => page([row()]) });
  const { queryClient } = await renderApp("/library");
  await screen.findByRole("heading", { name: "Collection" });
  const invalidate = vi.spyOn(queryClient, "invalidateQueries");
  invalidate.mockClear();

  await events.notice.emit({ kind: "release_changed", release: 7, library_disk: true });

  await waitFor(() => {
    const artworkKey = releaseArtworkKey(7);
    expect(
      invalidate.mock.calls.some(([options]) => {
        const queryKey = queryKeyOf(options);
        return (
          Array.isArray(queryKey) &&
          queryKey.length === artworkKey.length &&
          queryKey.every((part, index) => part === artworkKey[index])
        );
      }),
    ).toBe(true);
  });
});

it("a menu item opens the page it names, without refetching anything", async () => {
  mockApp({ listReleases: () => page([row()]) });
  const { router, queryClient } = await renderApp("/library");
  await screen.findByRole("heading", { name: "Collection" });
  const invalidate = vi.spyOn(queryClient, "invalidateQueries");
  invalidate.mockClear();

  await events.notice.emit({ kind: "show_page", page: "statistics" });

  await waitFor(() => {
    expect(router.currentRoute.value.name).toBe("statistics");
  });
  // The menu only moves the router: nothing the app stores changed.
  expect(invalidate).not.toHaveBeenCalled();
});

it("a page the menu does not know is ignored rather than guessed", async () => {
  mockApp({ listReleases: () => page([row()]) });
  const { router } = await renderApp("/library");
  await screen.findByRole("heading", { name: "Collection" });

  await events.notice.emit({ kind: "show_page", page: "not-a-page" });

  expect(router.currentRoute.value.name).toBe("library");
});
