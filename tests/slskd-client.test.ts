import { afterEach, describe, expect, it, vi } from "vitest";

import { loadConfig } from "../src/config.ts";
import { createSlskdClient } from "../src/slskd/client.ts";

const searchInput = (searchTimeoutMs: number) => ({
  id: "search-1",
  searchText: "artist title",
  searchTimeoutMs,
  responseLimit: 100,
  fileLimit: 10_000,
});

// Captures the JSON body of the POST /searches request.
const captureSearchBody = async (searchTimeoutMs: number): Promise<Record<string, unknown>> => {
  let body: Record<string, unknown> = {};
  vi.stubGlobal(
    "fetch",
    async (_url: string, init: RequestInit) => {
      body = JSON.parse(String(init.body)) as Record<string, unknown>;
      return new Response("{}", { status: 201 });
    },
  );
  const client = createSlskdClient({ baseUrl: "http://slskd.test", apiKey: "k" });
  await client.startSearch(searchInput(searchTimeoutMs));
  return body;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("startSearch searchTimeout", () => {
  it("sends the idle window to slskd in milliseconds, as slskd 0.26.1 reads it", async () => {
    expect((await captureSearchBody(15_000)).searchTimeout).toBe(15_000);
    expect((await captureSearchBody(30_000)).searchTimeout).toBe(30_000);
  });
});

describe("stopSearch", () => {
  it("stops a running search with PUT before its responses are read", async () => {
    const calls: { url: string; method: string | undefined }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, method: init.method });
      return new Response(null, { status: 204 });
    });
    const client = createSlskdClient({ baseUrl: "http://slskd.test", apiKey: "k" });
    await client.stopSearch("search-1");
    expect(calls).toEqual([{ url: "http://slskd.test/api/v0/searches/search-1", method: "PUT" }]);
  });
});

describe("SEARCH_TIMEOUT_MS", () => {
  it("defaults to a 15 second idle window", () => {
    expect(loadConfig({}).searchTimeoutMs).toBe(15_000);
  });

  it("reads the value from the environment", () => {
    expect(loadConfig({ SEARCH_TIMEOUT_MS: "20000" }).searchTimeoutMs).toBe(20_000);
  });
});
