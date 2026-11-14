import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.fn();

vi.mock("undici", () => ({
  Agent: class MockAgent {
    constructor(_options?: unknown) {}
  },
  fetch: (...args: unknown[]) => fetchMock(...args),
}));

import { checkListenPort } from "../src/onboarding/setup.ts";

describe("checkListenPort", () => {
  beforeEach(() => {
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("forces IPv4 for the probe and treats reachable true as open", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ ip: "203.0.113.1", port: 50300, reachable: true }), { status: 200 }),
    );

    await expect(checkListenPort(50300)).resolves.toEqual({
      reachable: true,
      detail: "Your computer is reachable on port 50300 from the internet (IPv4).",
    });

    const init = fetchMock.mock.calls[0]?.[1] as { dispatcher?: unknown } | undefined;
    expect(init?.dispatcher).toBeDefined();
  });

  it("surfaces the probed public IPv4 when the port is closed", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ ip: "82.67.221.252", port: 50300, reachable: false }), { status: 200 }),
    );

    const result = await checkListenPort();
    expect(result.reachable).toBe(false);
    expect(result.detail).toContain("82.67.221.252");
  });
});