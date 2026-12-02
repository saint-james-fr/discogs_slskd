import { render, screen } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import AccountSetupView from "./AccountSetupView.vue";

/** A fetch that records the one call this screen makes and answers with the status the test wants. */
const server = (status: number) => {
  const calls: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init: RequestInit = {}) => {
      calls.push({ url, init });
      return Promise.resolve(new Response(null, { status }));
    }),
  );
  return calls;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

const fill = async () => {
  await userEvent.type(await screen.findByLabelText("Current password"), "admin");
  await userEvent.type(screen.getByLabelText("Your username"), "maxence");
  await userEvent.type(screen.getByLabelText("New password"), "hunter2");
  await userEvent.type(screen.getByLabelText("Confirm password"), "hunter2");
};

it("replaces the bootstrap account and reports that the app can load", async () => {
  const calls = server(204);
  const done = vi.fn();
  render(AccountSetupView, { props: { onDone: done } });

  await fill();
  await userEvent.click(screen.getByRole("button", { name: "Save account" }));

  const change = calls.find((call) => call.url === "/api/change_credentials");
  expect(change?.init.body).toBe(
    JSON.stringify({ currentPassword: "admin", username: "maxence", password: "hunter2" }),
  );
  expect(done).toHaveBeenCalled();
});

it("refuses a confirmation that does not match without calling the daemon", async () => {
  const calls = server(204);
  render(AccountSetupView);

  await userEvent.type(await screen.findByLabelText("Current password"), "admin");
  await userEvent.type(screen.getByLabelText("Your username"), "maxence");
  await userEvent.type(screen.getByLabelText("New password"), "one");
  await userEvent.type(screen.getByLabelText("Confirm password"), "two");
  await userEvent.click(screen.getByRole("button", { name: "Save account" }));

  expect(await screen.findByText("The two passwords do not match.")).toBeTruthy();
  expect(calls.some((call) => call.url === "/api/change_credentials")).toBe(false);
});

it("says when the current password is wrong", async () => {
  server(401);
  render(AccountSetupView);

  await fill();
  await userEvent.click(screen.getByRole("button", { name: "Save account" }));

  expect(await screen.findByText("The current password is wrong.")).toBeTruthy();
});
