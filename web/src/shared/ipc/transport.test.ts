import { afterEach, expect, it, vi } from "vitest";

/** A fresh module per test: the SSE hub remembers its stream. */
const transport = async () => {
  vi.resetModules();
  return import("./transport");
};

type FakeSource = {
  url: string;
  fire: (name: string, data?: unknown) => void;
};

/** A stand-in EventSource whose callbacks the test can fire like the browser. */
const stubEventSource = (): FakeSource[] => {
  const sources: FakeSource[] = [];
  class Source {
    readonly listeners = new Map<string, Set<(event: { data: string | undefined }) => void>>();
    constructor(readonly url: string) {
      sources.push(this);
    }
    addEventListener(name: string, callback: (event: { data: string | undefined }) => void) {
      const callbacks = this.listeners.get(name) ?? new Set();
      callbacks.add(callback);
      this.listeners.set(name, callbacks);
    }
    fire(name: string, data?: unknown) {
      for (const callback of this.listeners.get(name) ?? []) {
        callback({ data: data === undefined ? undefined : JSON.stringify(data) });
      }
    }
  }
  vi.stubGlobal("EventSource", Source);
  return sources;
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("posts a command to its route and returns the answer", async () => {
  const fetch = vi.fn(() =>
    Promise.resolve(new Response(JSON.stringify({ autoScope: null }), { status: 200 })),
  );
  vi.stubGlobal("fetch", fetch);
  const { invoke } = await transport();

  await expect(invoke("get_settings")).resolves.toEqual({ autoScope: null });

  expect(fetch).toHaveBeenCalledWith("/api/get_settings", expect.objectContaining({ method: "POST" }));
});

it("sends the arguments as JSON", async () => {
  const fetch = vi.fn(() => Promise.resolve(new Response("1", { status: 200 })));
  vi.stubGlobal("fetch", fetch);
  const { invoke } = await transport();

  await invoke("get_release", { releaseId: 7 });

  const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
  expect(init.body).toBe(JSON.stringify({ releaseId: 7 }));
});

it("turns a refusal into an error the pages can read", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({ code: "invalid", message: "no such release" }), {
          status: 400,
        }),
      ),
    ),
  );
  const { invoke } = await transport();

  await expect(invoke("get_release", { releaseId: 1 })).rejects.toMatchObject({
    code: "invalid",
    message: "no such release",
  });
});

it("forwards server-sent notices to the listener", async () => {
  const sources = stubEventSource();
  const { listen } = await transport();

  const seen: unknown[] = [];
  const off = await listen("notice", (event) => {
    seen.push(event.payload);
  });
  const stream = sources[0];
  expect(stream?.url).toBe("/events");
  stream?.fire("notice", { kind: "engine_changed" });
  expect(seen).toEqual([{ kind: "engine_changed" }]);

  off();
  stream?.fire("notice", { kind: "ranking_changed" });
  expect(seen).toEqual([{ kind: "engine_changed" }]);
});

it("does not reset on the first stream open, but does on a reconnect", async () => {
  const sources = stubEventSource();
  const { listen } = await transport();

  const seen: unknown[] = [];
  await listen("notice", (event) => {
    seen.push(event.payload);
  });
  const stream = sources[0];
  expect(stream).toBeDefined();

  stream?.fire("open");
  expect(seen).toEqual([]);

  stream?.fire("open");
  expect(seen).toEqual([{ kind: "invalidate_all" }]);
});

it("resets when the first connection succeeds after a failed attempt", async () => {
  const sources = stubEventSource();
  const { listen } = await transport();

  const seen: unknown[] = [];
  await listen("notice", (event) => {
    seen.push(event.payload);
  });
  const stream = sources[0];

  stream?.fire("error");
  stream?.fire("open");
  expect(seen).toEqual([{ kind: "invalidate_all" }]);
});
