import { render, screen } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import LoginView from "./LoginView.vue";

/** A fetch that answers by path, so the form's first `auth/status` call is covered too. */
const server = (status: "configured" | "fresh") => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = vi.fn((url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    if (url === "/auth/status") {
      return Promise.resolve(
        new Response(JSON.stringify({ configured: status === "configured", username: "admin" }), {
          status: 200,
        }),
      );
    }
    return Promise.resolve(new Response(null, { status: 204 }));
  });
  vi.stubGlobal("fetch", fetch);
  return calls;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

it("signs in with a name and a password", async () => {
  const calls = server("configured");
  const signedIn = vi.fn();
  render(LoginView, { props: { onSignedIn: signedIn } });

  await userEvent.clear(await screen.findByLabelText("Username"));
  await userEvent.type(screen.getByLabelText("Username"), "admin");
  await userEvent.type(screen.getByLabelText("Password"), "hunter2");
  await userEvent.click(screen.getByRole("button", { name: "Sign in" }));

  const login = calls.find((call) => call.url === "/login");
  expect(login?.init.body).toBe(JSON.stringify({ username: "admin", password: "hunter2" }));
  expect(signedIn).toHaveBeenCalled();
});

it("creates the first account, with confirmation", async () => {
  const calls = server("fresh");
  const signedIn = vi.fn();
  render(LoginView, { props: { onSignedIn: signedIn } });

  expect(await screen.findByText("Create the account for this daemon.")).toBeTruthy();
  await userEvent.type(screen.getByLabelText("Password"), "admin");
  await userEvent.type(screen.getByLabelText("Confirm password"), "admin");
  await userEvent.click(screen.getByRole("button", { name: "Create account" }));

  const registration = calls.find((call) => call.url === "/register");
  expect(registration?.init.body).toBe(JSON.stringify({ username: "admin", password: "admin" }));
  expect(signedIn).toHaveBeenCalled();
});

it("refuses a confirmation that does not match", async () => {
  const calls = server("fresh");
  const signedIn = vi.fn();
  render(LoginView, { props: { onSignedIn: signedIn } });

  await userEvent.type(await screen.findByLabelText("Password"), "one");
  await userEvent.type(screen.getByLabelText("Confirm password"), "two");
  await userEvent.click(screen.getByRole("button", { name: "Create account" }));

  expect(await screen.findByText("The two passwords do not match.")).toBeTruthy();
  expect(calls.some((call) => call.url === "/register")).toBe(false);
  expect(signedIn).not.toHaveBeenCalled();
});

it("says when the name or password is wrong", async () => {
  const calls = server("configured");
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init: RequestInit = {}) => {
      calls.push({ url, init });
      if (url === "/auth/status") {
        return Promise.resolve(
          new Response(JSON.stringify({ configured: true, username: "admin" }), { status: 200 }),
        );
      }
      return Promise.resolve(new Response(null, { status: 401 }));
    }),
  );
  render(LoginView);

  await userEvent.type(await screen.findByLabelText("Password"), "nope");
  await userEvent.click(screen.getByRole("button", { name: "Sign in" }));

  expect(await screen.findByText("Wrong name or password.")).toBeTruthy();
});

it("says when attempts are throttled", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      if (url === "/auth/status") {
        return Promise.resolve(
          new Response(JSON.stringify({ configured: true, username: "admin" }), { status: 200 }),
        );
      }
      return Promise.resolve(new Response(null, { status: 429 }));
    }),
  );
  render(LoginView);

  await userEvent.type(await screen.findByLabelText("Password"), "nope");
  await userEvent.click(screen.getByRole("button", { name: "Sign in" }));

  expect(await screen.findByText("Too many attempts. Wait a few minutes.")).toBeTruthy();
});
