import Fastify, { type FastifyInstance } from "fastify";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createSchema } from "../src/db/schema.ts";
import type { LiveChange } from "../src/live/events.ts";
import { createLiveJournal, MAX_EVENTS, type LiveJournal } from "../src/live/journal.ts";
import { registerLiveSocket, type LiveSocket } from "../src/live/socket.ts";

// The live socket used to be fed by a Redis stream reader. The journal is in-process now, so these assert the same
// three contracts the browser depends on: live delivery, exact replay from a last id, and resync when the gap is
// too old to replay.

type Message = { type: string; id?: string; change?: LiveChange };

const nextMessage = (socket: WebSocket): Promise<Message> =>
  new Promise((resolve) => {
    socket.addEventListener("message", (event: MessageEvent<string>) => resolve(JSON.parse(event.data) as Message), {
      once: true,
    });
  });

const collect = (socket: WebSocket, count: number): Promise<Message[]> =>
  new Promise((resolve) => {
    const received: Message[] = [];
    socket.addEventListener("message", (event: MessageEvent<string>) => {
      received.push(JSON.parse(event.data) as Message);
      if (received.length === count) resolve(received);
    });
  });

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("live socket", () => {
  let db: DatabaseSync;
  let journal: LiveJournal;
  let app: FastifyInstance;
  let live: LiveSocket;
  let url: string;
  const sockets: WebSocket[] = [];

  beforeEach(async () => {
    db = new DatabaseSync(":memory:");
    createSchema(db);
    journal = createLiveJournal(db);
    app = Fastify();
    live = await registerLiveSocket(app, journal);
    journal.subscribe(({ id, change }) => live.broadcast(id, change));
    await app.listen({ host: "127.0.0.1", port: 0 });
    const address = app.server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    url = `ws://127.0.0.1:${port}/api/live`;
  });

  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.close();
    live.close();
    await app.close();
    db.close();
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
    await wait(50);

    const received = nextMessage(socket);
    const id = journal.publish({ kind: "release", releaseId: 42 });

    const message = await received;
    expect(message.type).toBe("change");
    expect(message.change).toEqual({ kind: "release", releaseId: 42 });
    // Ids stay opaque strings on the wire, so the browser's resume logic did not change with the transport.
    expect(message.id).toBe(id);
    expect(message.id).toMatch(/^\d+$/);
  });

  it("replays only the events after the client's last id, in order", async () => {
    const firstId = journal.publish({ kind: "release", releaseId: 1 });
    journal.publish({ kind: "batch", batchId: "b1" });
    journal.publish({ kind: "release", releaseId: 2 });

    const socket = await open();
    const replayed = collect(socket, 2);
    socket.send(JSON.stringify({ type: "hello", lastId: firstId }));

    const messages = await replayed;
    expect(messages.map((message) => message.change)).toEqual([
      { kind: "batch", batchId: "b1" },
      { kind: "release", releaseId: 2 },
    ]);
  });

  it("asks for a resync when the journal no longer reaches back to the client's last id", async () => {
    const firstId = journal.publish({ kind: "release", releaseId: 1 });
    journal.publish({ kind: "release", releaseId: 2 });
    // Drop the event the client says it last saw. Its lastId is now older than anything in the journal.
    db.prepare("DELETE FROM live_events WHERE id = ?").run(Number(firstId));

    const socket = await open();
    const reply = nextMessage(socket);
    socket.send(JSON.stringify({ type: "hello", lastId: firstId }));

    expect((await reply).type).toBe("resync");
  });

  it("does not send an event twice when it arrives during the replay", async () => {
    const firstId = journal.publish({ kind: "release", releaseId: 1 });

    const socket = await open();
    const messages: Message[] = [];
    socket.addEventListener("message", (event: MessageEvent<string>) =>
      messages.push(JSON.parse(event.data) as Message),
    );
    socket.send(JSON.stringify({ type: "hello", lastId: firstId }));
    journal.publish({ kind: "release", releaseId: 2 });
    journal.publish({ kind: "release", releaseId: 3 });
    await wait(300);

    expect(messages.map((message) => message.change)).toEqual([
      { kind: "release", releaseId: 2 },
      { kind: "release", releaseId: 3 },
    ]);
  });

  it("resyncs a fresh page only when it is beyond the horizon", () => {
    // A page that never said hello does its own load, so it must not be told to resync on connect.
    expect(journal.isBeyondHorizon("0")).toBe(false);
    const ids: string[] = [];
    for (let index = 0; index < MAX_EVENTS + 5; index += 1) ids.push(journal.publish({ kind: "collection" }));
    journal.trim();
    // The very first event is long gone; the newest is still replayable.
    expect(journal.isBeyondHorizon(ids[0] ?? "0")).toBe(true);
    expect(journal.isBeyondHorizon(ids[ids.length - 1] ?? "0")).toBe(false);
  });
});
