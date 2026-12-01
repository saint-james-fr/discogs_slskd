import { screen } from "@testing-library/vue";
import { expect, it } from "vitest";

import { mockApp, renderApp } from "@/app/testing";

it("lists what the app is retrying, with the attempt and the next try", async () => {
  const now = Date.now();
  mockApp({
    getHandling: () => [
      {
        release: 7,
        artist: "Broadcast",
        title: "Tender Buttons",
        thumbUrl: null,
        track: "A2",
        attempts: 2,
        nextTryAt: now + 25 * 60_000,
      },
    ],
  });
  await renderApp("/handling");

  expect(await screen.findByRole("heading", { level: 1, name: "Handling" })).toBeTruthy();
  const list = await screen.findByRole("list");
  expect(list.textContent).toContain("Broadcast — Tender Buttons");
  expect(list.textContent).toContain("A2");
  expect(list.textContent).toContain("Attempt 2 of 5");
  expect(screen.getByRole("button", { name: "Try now" })).toBeTruthy();
});

it("says nothing is being retried rather than leaving a gap", async () => {
  mockApp({ getHandling: () => [] });
  await renderApp("/handling");

  expect(await screen.findByRole("heading", { name: "Nothing to retry" })).toBeTruthy();
  expect(screen.getByText(/Nothing is being retried/)).toBeTruthy();
});
