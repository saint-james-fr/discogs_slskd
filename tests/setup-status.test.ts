import { describe, expect, it } from "vitest";

import { formatSlskdStatus } from "../src/onboarding/setup-status.ts";

describe("formatSlskdStatus", () => {
  it("marks logged in as ok", () => {
    const row = formatSlskdStatus({ reachable: true, loggedIn: true, connecting: false, state: "Connected" });
    expect(row.severity).toBe("ok");
    expect(row.detail).toMatch(/connected/i);
  });

  it("marks unreachable engine as fail", () => {
    const row = formatSlskdStatus({ reachable: false, loggedIn: false, connecting: false, state: "unreachable" });
    expect(row.severity).toBe("fail");
  });
});