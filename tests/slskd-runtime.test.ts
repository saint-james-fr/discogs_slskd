import { describe, expect, it } from "vitest";

import { readSoulseekLink } from "../electron/slskd.ts";

describe("readSoulseekLink", () => {
  it("treats connected and logged in as up", async () => {
    const fetch = async () =>
      new Response(
        JSON.stringify({
          isConnected: true,
          isLoggedIn: true,
          state: "LoggedIn",
        }),
        { status: 200 },
      );
    const link = await readSoulseekLink("http://127.0.0.1:5030", "key", 1_000, fetch);
    expect(link).toMatchObject({ reachable: true, loggedIn: true, connecting: false });
  });

  it("does not grant connecting grace while Disconnecting", async () => {
    const fetch = async () =>
      new Response(
        JSON.stringify({
          isConnected: false,
          isLoggedIn: false,
          isTransitioning: true,
          state: "Disconnecting",
        }),
        { status: 200 },
      );
    const link = await readSoulseekLink("http://127.0.0.1:5030", "key", 1_000, fetch);
    expect(link).toMatchObject({ reachable: true, loggedIn: false, connecting: false, state: "Disconnecting" });
  });
});
