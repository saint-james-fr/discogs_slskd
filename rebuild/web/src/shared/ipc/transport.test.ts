import { afterEach, expect, it, vi } from "vitest";

/** A fresh module per test: the SSE hub remembers its stream. */
const transport = async () => {
  vi.resetModules();
  return import("./transport");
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
  class Source {
    readonly listeners = new Map<string, (event: MessageEvent<string>) => void>();
    constructor(readonly url: string) {}
    addEventListener(name: string, callback: (event: MessageEvent<string>) => void) {
      this.listeners.set(name, callback);
    }
  }
  const sources: Source[] = [];
  vi.stubGlobal(
    "EventSource",
    class extends Source {
      constructor(url: string) {
        super(url);
        sources.push(this);
      }
    },
  );
  const { listen } = await transport();

  const seen: unknown[] = [];
  const off = await listen("notice", (event) => {
    seen.push(event.payload);
  });
  const stream = sources[0];
  expect(stream?.url).toBe("/events");
  stream?.listeners.get("notice")?.({
    data: JSON.stringify({ kind: "engine_changed" }),
  } as MessageEvent<string>);
  expect(seen).toEqual([{ kind: "engine_changed" }]);

  off();
  stream?.listeners.get("notice")?.({
    data: JSON.stringify({ kind: "ranking_changed" }),
  } as MessageEvent<string>);
  expect(seen).toEqual([{ kind: "engine_changed" }]);
});
