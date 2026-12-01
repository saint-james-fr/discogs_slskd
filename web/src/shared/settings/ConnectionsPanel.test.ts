import { screen, waitFor, within } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import type { ConnectionDto } from "@/shared/ipc";

import { mockApp, renderApp } from "@/app/testing";

it("names each connection, its state and what it means", async () => {
  mockApp({
    getConnections: () => [
      { name: "Soulseek engine", link: "ok", detail: "Soulseek is connected and signed in." },
      { name: "Inbound port", link: "fail", detail: "Connection refused (port 50300)." },
      {
        name: "Folders",
        link: "fail",
        detail: "library is inside downloads: filing cannot move a file into its own folder.",
      },
    ],
  });
  await renderApp("/settings");

  const panel = await screen.findByRole("region", { name: "Connections" });
  const engine = within(panel).getByRole("row", { name: /Soulseek engine/ });
  expect(within(engine).getByText("OK")).toBeTruthy();
  expect(within(engine).getByText("Soulseek is connected and signed in.")).toBeTruthy();

  const port = within(panel).getByRole("row", { name: /Inbound port/ });
  expect(within(port).getByText("Problem")).toBeTruthy();
  expect(port.textContent).toContain("Connection refused");

  // The folder problem is said as the thing to fix, not as the symptom.
  const folders = within(panel).getByRole("row", { name: /^Folders/ });
  expect(within(folders).getByText("Problem")).toBeTruthy();
  expect(folders.textContent).toContain("library is inside downloads");
});

it("re-checks the port only when asked, since it costs a round trip", async () => {
  const getConnections = vi.fn((): ConnectionDto[] => [
    { name: "Inbound port", link: "idle", detail: "Not checked yet." },
  ]);
  mockApp({ getConnections });
  await renderApp("/settings");

  await screen.findByRole("region", { name: "Connections" });
  expect(getConnections).toHaveBeenCalledTimes(1);

  getConnections.mockReturnValue([
    { name: "Inbound port", link: "ok", detail: "Reachable from outside (port 50300)." },
  ]);
  await userEvent.click(screen.getByRole("button", { name: "Check again" }));

  await waitFor(() => {
    expect(screen.getByText("Reachable from outside (port 50300).")).toBeTruthy();
  });
  expect(getConnections).toHaveBeenCalledTimes(2);
});
