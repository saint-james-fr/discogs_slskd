import { describe, expect, it } from "vitest";

import { userFacingFailure } from "../src/releases/failure-reason.ts";

describe("userFacingFailure", () => {
  it("rewrites Soulseek setup errors that mention env keys", () => {
    expect(userFacingFailure("slskd is not configured. Set SLSKD_API_KEY in .env.")).toBe(
      "Soulseek is not set up yet. Open Settings and finish Connections.",
    );
  });

  it("rewrites Discogs setup errors", () => {
    expect(userFacingFailure("Discogs is not configured. Set DISCOGS_USERNAME and DISCOGS_TOKEN.")).toBe(
      "Discogs is not connected yet. Add your username and token in Settings.",
    );
  });

  it("strips slskd path errors", () => {
    expect(userFacingFailure("slskd POST /searches failed with 500")).toBe("Soulseek did not answer");
  });

  it("rewrites browser fetch outages", () => {
    expect(userFacingFailure("Failed to fetch")).toBe(
      "Could not reach the app. The connection should come back on its own.",
    );
  });
});
