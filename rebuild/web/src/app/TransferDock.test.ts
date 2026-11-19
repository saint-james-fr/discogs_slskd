import { screen, waitFor } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";

import { mockApp, page, renderApp, row } from "@/app/testing";
import type { ListRequest } from "@/shared/ipc";

/**
 * The window foot: the one part of the reference's bottom dock that carries over. Selection has its own bar on the page
 * with the checkboxes, so this is only ever about something moving.
 */
const transferring = (count: number) => ({
  ...page(
    Array.from({ length: count }, (_, index) => row({ id: index + 1, status: "transferring" })),
    count,
  ),
});

it("says nothing while nothing is downloading", async () => {
  mockApp({
    listReleases: ({ request }: { request: ListRequest }) =>
      request.status === "transferring" ? page([]) : page([row()]),
  });
  await renderApp("/library");

  await screen.findByRole("link", { name: /Tender Buttons/ });
  expect(screen.queryByText(/downloading$/)).toBeNull();
});

it("names the total and takes you to Transfers", async () => {
  mockApp({
    listReleases: ({ request }: { request: ListRequest }) =>
      request.status === "transferring" ? transferring(2) : page([row()]),
  });
  const { router } = await renderApp("/library");

  const dock = await screen.findByRole("button", { name: /2 releases are downloading/ });
  // A total, never one release's title: naming the first row made the reference's footer flip on every poll.
  expect(dock.textContent).toContain("Transfers");

  await userEvent.click(dock);
  await waitFor(() => {
    expect(router.currentRoute.value.name).toBe("transfers");
  });
});

it("counts as one release when there is one", async () => {
  mockApp({
    listReleases: ({ request }: { request: ListRequest }) =>
      request.status === "transferring" ? transferring(1) : page([row()]),
  });
  await renderApp("/library");

  expect(await screen.findByRole("button", { name: /1 release is downloading/ })).toBeTruthy();
});
