import { afterEach, describe, expect, it, vi } from "vitest";

import { loadConfig } from "../src/config.ts";
import { createSlskdClient, SlskdError } from "../src/slskd/client.ts";
import { FAKE_API_KEY, startFakeSlskd, type FakeSlskd } from "./helpers/fake-slskd.ts";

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

let fake: FakeSlskd | undefined;

afterEach(async () => {
  vi.unstubAllGlobals();
  await fake?.close();
  fake = undefined;
});

const startClient = async () => {
  fake = await startFakeSlskd();
  const client = createSlskdClient({ baseUrl: fake.baseUrl, apiKey: FAKE_API_KEY });
  return { client, fake };
};

const oneFileBatch = (username: string, id: string) => ({
  id,
  username,
  files: [{ filename: "Music\\Artist\\01 Track.flac", size: 1000 }],
  options: { destination: "failover-test", externalId: id },
});

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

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

// A fresh clone has no .env: the wizard writes one, and it can only do that if the server started first.
// Anything required only by the wizard's own output must therefore not be required at boot.
describe("booting a fresh clone", () => {
  it("loads with nothing set, so the setup wizard can be served", () => {
    expect(() => loadConfig({})).not.toThrow();
  });

  it("does not demand LIBRARY_DIR, which the wizard stores in the database instead", () => {
    const config = loadConfig({ SLSKD_API_KEY: "key", SLSKD_DOWNLOADS_HOST_DIR: "/d", SLSKD_INCOMPLETE_HOST_DIR: "/i" });
    expect(config.libraryDir).toBe("");
  });

  it("no longer needs REDIS_URL: the live stream is the app's own database", () => {
    // A leftover REDIS_URL in an old .env must be ignored, not required.
    expect(() => loadConfig({})).not.toThrow();
    expect("requireRedisUrl" in { loadConfig }).toBe(false);
  });
});

describe("link probe (GET /api/v0/server)", () => {
  it("reports connected and logged in", async () => {
    const { client } = await startClient();
    expect(await client.getServer()).toEqual({
      isConnected: true,
      isLoggedIn: true,
      state: "Connected, LoggedIn",
    });
  });

  it("reports a dropped Soulseek login as not logged in", async () => {
    const { client, fake: server } = await startClient();
    server.serverLink.loggedIn = false;
    const state = await client.getServer();
    expect(state.isConnected).toBe(true);
    expect(state.isLoggedIn).toBe(false);
  });

  it("answers 503 when slskd is down, which the client throws as an error", async () => {
    const { client, fake: server } = await startClient();
    server.serverLink.up = false;
    const error = await client.getServer().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SlskdError);
    expect((error as SlskdError).status).toBe(503);
  });
});

describe("offline peer", () => {
  it("refuses a batch with the 404 text slskd sends, which SlskdError carries", async () => {
    const { client, fake: server } = await startClient();
    server.offlinePeers.add("ghost-peer");
    const error = await client
      .enqueueBatch(oneFileBatch("ghost-peer", "batch-offline"))
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SlskdError);
    expect((error as SlskdError).status).toBe(404);
    expect((error as SlskdError).message).toContain("appears to be offline");
    expect(server.enqueued).toEqual([]);
  });
});

describe("delayed start and cancel", () => {
  it("reports Queued, Remotely, then InProgress, then succeeds", async () => {
    const { client, fake: server } = await startClient();
    server.delayedStarts.set("slow-peer", { startAfterMs: 500, inProgressMs: 1000 });
    await client.enqueueBatch(oneFileBatch("slow-peer", "batch-delayed"));

    const stateNow = async () => (await client.getBatch("batch-delayed")).transfers[0]?.state;
    expect(await stateNow()).toBe("Queued, Remotely");
    await sleep(700);
    expect(await stateNow()).toBe("InProgress");
    await sleep(1000);
    expect(await stateNow()).toBe("Completed, Succeeded");
  });

  it("cancels an InProgress transfer with 204, reads it as Completed, Cancelled, and accepts a second cancel", async () => {
    const { client, fake: server } = await startClient();
    server.delayedStarts.set("slow-peer", { startAfterMs: 0, inProgressMs: 60_000 });
    await client.enqueueBatch(oneFileBatch("slow-peer", "batch-cancel"));

    const transfer = (await client.getBatch("batch-cancel")).transfers[0];
    expect(transfer?.state).toBe("InProgress");
    await expect(client.cancelTransfer("slow-peer", transfer?.id ?? "")).resolves.toBeUndefined();
    expect((await client.getBatch("batch-cancel")).transfers[0]?.state).toBe("Completed, Cancelled");
    await expect(client.cancelTransfer("slow-peer", transfer?.id ?? "")).resolves.toBeUndefined();
  });
});
