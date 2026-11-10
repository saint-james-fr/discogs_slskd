import websocket from "@fastify/websocket";
import type { FastifyInstance } from "fastify";
import type { WebSocket } from "ws";

import type { LiveChange } from "./events.ts";
import type { LiveJournal } from "./journal.ts";

const OPEN = 1; // WebSocket.OPEN
const HEARTBEAT_MS = 30_000;
const NO_EVENTS = "0";

export type LiveSocket = {
  // Called for every event the reader delivers, in stream order.
  broadcast: (id: string, change: LiveChange) => void;
  // Tells every connected browser to refetch what it shows. Used after a Redis outage.
  resyncAll: () => void;
  close: () => void;
};

type Client = {
  socket: WebSocket;
  // False until the hello replay has been sent. Live events wait in pending until then.
  ready: boolean;
  // Highest event id this client has been sent. Live events at or below it are skipped, so nothing is sent twice.
  sentUpTo: string;
  pending: { id: string; change: LiveChange }[];
  alive: boolean;
};

type ClientMessage = { type: "hello"; lastId?: string };

const parseClientMessage = (raw: string): ClientMessage | null => {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed === "object" && parsed !== null && (parsed as { type?: unknown }).type === "hello") {
      const lastId = (parsed as { lastId?: unknown }).lastId;
      return { type: "hello", lastId: typeof lastId === "string" && lastId !== "" ? lastId : undefined };
    }
    return null;
  } catch {
    return null;
  }
};

// Registers /api/live. Each browser says hello with the last event id it saw. The server replays what it missed,
// or asks the browser to refetch (resync) when the journal no longer reaches back that far.
export const registerLiveSocket = async (app: FastifyInstance, journal: LiveJournal): Promise<LiveSocket> => {
  await app.register(websocket);
  const clients = new Set<Client>();

  const send = (client: Client, message: object): void => {
    if (client.socket.readyState === OPEN) client.socket.send(JSON.stringify(message));
  };

  const sendChange = (client: Client, id: string, change: LiveChange): void => {
    send(client, { type: "change", id, change });
    client.sentUpTo = id;
  };

  const replay = async (client: Client, lastId: string | undefined): Promise<void> => {
    if (lastId === undefined) {
      // A fresh page loads its own data, so it needs no replay. It still gets live events from now on.
      client.sentUpTo = journal.newestId();
      return;
    }
    // The journal no longer reaches back to lastId, so some events were trimmed. Ask for a full refetch.
    if (journal.isBeyondHorizon(lastId)) {
      send(client, { type: "resync" });
      client.sentUpTo = journal.newestId();
      return;
    }
    client.sentUpTo = lastId;
    for (const { id, change } of journal.since(lastId)) {
      sendChange(client, id, change);
    }
  };

  const startClient = async (client: Client, lastId: string | undefined): Promise<void> => {
    try {
      await replay(client, lastId);
    } catch {
      // Storage is unreachable. The browser refetches, and live events resume when it returns.
      send(client, { type: "resync" });
      client.sentUpTo = "0";
    }
    for (const { id, change } of client.pending) {
      if (Number(id) > Number(client.sentUpTo)) sendChange(client, id, change);
    }
    client.pending = [];
    client.ready = true;
  };

  app.route({
    method: "GET",
    url: "/api/live",
    websocket: true,
    handler: (socket) => {
      const client: Client = { socket, ready: false, sentUpTo: NO_EVENTS, pending: [], alive: true };
      let joined = false;

      socket.on("pong", () => {
        client.alive = true;
      });
      socket.on("message", (raw) => {
        const message = parseClientMessage(raw.toString());
        if (message === null || joined) return;
        joined = true;
        clients.add(client);
        void startClient(client, message.lastId);
      });
      socket.on("close", () => {
        clients.delete(client);
      });
    },
  });

  const heartbeat = setInterval(() => {
    for (const client of clients) {
      if (!client.alive) {
        client.socket.terminate();
        clients.delete(client);
        continue;
      }
      client.alive = false;
      client.socket.ping();
    }
  }, HEARTBEAT_MS);

  return {
    broadcast: (id, change) => {
      for (const client of clients) {
        if (!client.ready) {
          client.pending.push({ id, change });
        } else if (Number(id) > Number(client.sentUpTo)) {
          sendChange(client, id, change);
        }
      }
    },
    resyncAll: () => {
      for (const client of clients) {
        if (client.ready) send(client, { type: "resync" });
      }
    },
    close: () => {
      clearInterval(heartbeat);
      for (const client of clients) client.socket.terminate();
      clients.clear();
    },
  };
};
