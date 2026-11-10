import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { LiveChange } from "../src/live/events.ts";
import { registerLiveSocket, type LiveSocket } from "../src/live/socket.ts";
import { createRedis, createStreamPublisher, startStreamReader, STREAM_KEY } from "../src/live/stream.ts";
import { connectTestRedis } from "./helpers/redis-test.ts";

// Real Redis. Uses database 15 so the dev stream is never touched.
const TEST_REDIS_URL = process.env["REDIS_TEST_URL"] ?? "redis://localhost:6380/15";

type Message = { type: string; id?: string; change?: LiveChange };

const nextMessage = (socket: WebSocket): Promise<Message> =>
  new Promise((resolve) => {
    socket.addEventListener("message", (event: MessageEvent<string>) => resolve(JSON.parse(event.data) as Message), { once: true });
  });

const collect = (socket: WebSocket, count: number): Promise<Message[]> =>
  new Promise((resolve) => {
    const received: Message[] = [];
    socket.addEventListener("message", (event: MessageEvent<string>) => {
      received.push(JSON.parse(event.data) as Message);
      if (received.length === count) resolve(received);
    });
  });

describe("live socket", () => {
  const redis = createRedis(TEST_REDIS_URL);
  const publish = createStreamPublisher(redis);
  let app: FastifyInstance;
  let live: LiveSocket;
  let stopReader: () => void;
  let url: string;
  const sockets: WebSocket[] = [];

  beforeAll(async () => {
    await connectTestRedis(redis);
  });

  beforeEach(async () => {
    await redis.flushdb();
    app = Fastify();
    live = await registerLiveSocket(app, redis);
    // A fresh reader per test: stopping one disconnects its connection.
    const reader = createRedis(TEST_REDIS_URL);
    await connectTestRedis(reader);
    stopReader = startStreamReader({ redis: reader, onChange: live.broadcast, onRecovered: live.resyncAll });
    await app.listen({ host: "127.0.0.1", port: 0 });
    const address = app.server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    url = `ws://127.0.0.1:${port}/api/live`;
    // Give the reader a moment to reach its first XREAD before the test writes.
    await new Promise((resolve) => setTimeout(resolve, 100));
  });

  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.close();
    stopReader();
    live.close();
    await app.close();
  });

  afterAll(async () => {
    await redis.quit().catch(() => undefined);
  });

  const open = async (): Promise<WebSocket> => {
    const socket = new WebSocket(url);
    sockets.push(socket);
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve(), { once: true });
      socket.addEventListener("error", () => reject(new Error("socket failed")), { once: true });
    });
    return socket;
  };

  it("delivers a change published after the client said hello", async () => {
    const socket = await open();
    socket.send(JSON.stringify({ type: "hello" }));
    await new Promise((resolve) => setTimeout(resolve, 50));

    const received = nextMessage(socket);
    await publish({ kind: "release", releaseId: 42 });

    const message = await received;
    expect(message.type).toBe("change");
    expect(message.change).toEqual({ kind: "release", releaseId: 42 });
    expect(message.id).toMatch(/^\d+-\d+$/);
  });

  it("replays only the events after the client's last id, in order", async () => {
    await publish({ kind: "release", releaseId: 1 });
    const [first] = await redis.xrange(STREAM_KEY, "-", "+", "COUNT", 1);
    const firstId = first?.[0] ?? "";
    await publish({ kind: "batch", batchId: "b1" });
    await publish({ kind: "release", releaseId: 2 });

    const socket = await open();
    const replayed = collect(socket, 2);
    socket.send(JSON.stringify({ type: "hello", lastId: firstId }));

    const messages = await replayed;
    expect(messages.map((message) => message.change)).toEqual([
      { kind: "batch", batchId: "b1" },
      { kind: "release", releaseId: 2 },
    ]);
  });

  it("asks for a resync when the stream no longer reaches back to the client's last id", async () => {
    await publish({ kind: "release", releaseId: 1 });
    const [first] = await redis.xrange(STREAM_KEY, "-", "+", "COUNT", 1);
    const firstId = first?.[0] ?? "";
    await publish({ kind: "release", releaseId: 2 });
    const entries = await redis.xrange(STREAM_KEY, "-", "+", "COUNT", 2);
    const secondId = entries[1]?.[0] ?? "";
    // Trim the first event away. The client's lastId is now older than the stream start.
    await redis.xtrim(STREAM_KEY, "MINID", secondId);

    const socket = await open();
    const reply = nextMessage(socket);
    socket.send(JSON.stringify({ type: "hello", lastId: firstId }));

    expect((await reply).type).toBe("resync");
  });

  it("does not send an event twice when it arrives during the replay", async () => {
    await publish({ kind: "release", releaseId: 1 });
    const [first] = await redis.xrange(STREAM_KEY, "-", "+", "COUNT", 1);
    const firstId = first?.[0] ?? "";

    const socket = await open();
    const messages: Message[] = [];
    socket.addEventListener("message", (event: MessageEvent<string>) => messages.push(JSON.parse(event.data) as Message));
    socket.send(JSON.stringify({ type: "hello", lastId: firstId }));
    await publish({ kind: "release", releaseId: 2 });
    await publish({ kind: "release", releaseId: 3 });
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(messages.map((message) => message.change)).toEqual([
      { kind: "release", releaseId: 2 },
      { kind: "release", releaseId: 3 },
    ]);
  });
});
