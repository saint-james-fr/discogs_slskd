import { render, screen } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it, vi, afterEach } from "vitest";

import LoginView from "./LoginView.vue";

const answer = (status: number) => {
  const fetch = vi.fn(() => Promise.resolve(new Response(null, { status })));
  vi.stubGlobal("fetch", fetch);
  return fetch;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

it("asks for the password and signs in", async () => {
  const fetch = answer(204);
  const signedIn = vi.fn();
  render(LoginView, { props: { onSignedIn: signedIn } });

  await userEvent.type(screen.getByLabelText("Password"), "hunter2");
  await userEvent.click(screen.getByRole("button", { name: "Sign in" }));

  expect(fetch).toHaveBeenCalledWith(
    "/login",
    expect.objectContaining({ method: "POST", body: JSON.stringify({ password: "hunter2" }) }),
  );
  expect(signedIn).toHaveBeenCalled();
});

it("says when the password is wrong", async () => {
  answer(401);
  const signedIn = vi.fn();
  render(LoginView, { props: { onSignedIn: signedIn } });

  await userEvent.type(screen.getByLabelText("Password"), "nope");
  await userEvent.click(screen.getByRole("button", { name: "Sign in" }));

  expect(await screen.findByText("Wrong password.")).toBeTruthy();
  expect(signedIn).not.toHaveBeenCalled();
});

it("says when attempts are throttled", async () => {
  answer(429);
  render(LoginView);

  await userEvent.type(screen.getByLabelText("Password"), "nope");
  await userEvent.click(screen.getByRole("button", { name: "Sign in" }));

  expect(await screen.findByText("Too many attempts. Wait a few minutes.")).toBeTruthy();
});
