import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";

import type { SlskdFile } from "../../src/slskd/types.ts";

export const FAKE_API_KEY = "test-key";

export type EnqueuedBatch = {
  id: string;
  username: string;
  destination: string;
  files: string[];
};

export type FakeSlskdOptions = {
  // Search results for a search text, per peer. Defaults to no results.
  respond?: (searchText: string, username: string) => SlskdFile[];
  // Keeps a search open for this many state polls.
  pendingPolls?: number;
  // Answers the first N search POSTs with 429.
  rateLimitedPosts?: number;
  // Where finished downloads are written: <downloadsDir>/<destination>/<basename>.
  downloadsDir?: string;
};

export type FakeSlskd = {
  baseUrl: string;
  close: () => Promise<void>;
  // Remote filenames that finish with an error instead of success. Change it between polls.
  failingFiles: Set<string>;
  // Peers that answer every search with the same files. Change it between searches.
  peers: string[];
  // Peers that accept a batch and then refuse every file, as slskd reports "Completed, Rejected".
  bannedPeers: Set<string>;
  // Peers that accept a batch but never send it: "queued" waits at the peer, "stalled" starts and moves no bytes.
  holdPeers: Map<string, "queued" | "stalled">;
  // Every batch the app enqueued, in order.
  enqueued: EnqueuedBatch[];
  // Transfer ids the app cancelled, in order.
  cancelled: string[];
  // Search ids the app stopped, in order.
  stopped: string[];
};

const readBody = (req: IncomingMessage): Promise<string> =>
  new Promise((resolve) => {
    let data = "";
    req.on("data", (chunk: Buffer) => {
      data += chunk.toString();
    });
    req.on("end", () => resolve(data));
  });

const sendJson = (res: ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
};

const baseNameOf = (remoteFilename: string): string => remoteFilename.split(/[\\/]/).pop() ?? remoteFilename;

export const startFakeSlskd = async (options: FakeSlskdOptions = {}): Promise<FakeSlskd> => {
  const searches = new Map<string, { searchText: string; polls: number; stopped: boolean }>();
  const stopped: string[] = [];
  const batches = new Map<
    string,
    { destination: string; transferIds: Map<string, string>; written: Set<string>; errored: Set<string> }
  >();
  const enqueued: EnqueuedBatch[] = [];
  const cancelled: string[] = [];
  const failingFiles = new Set<string>();
  const bannedPeers = new Set<string>();
  const holdPeers = new Map<string, "queued" | "stalled">();
  const peers = ["peer-a"];
  let rateLimitLeft = options.rateLimitedPosts ?? 0;

  const respondWith = options.respond ?? (() => []);

  const handleSearch = async (req: IncomingMessage, res: ServerResponse, url: URL, body: string): Promise<boolean> => {
    if (req.method === "POST" && url.pathname === "/api/v0/searches") {
      if (rateLimitLeft > 0) {
        rateLimitLeft -= 1;
        res.writeHead(429, { "Content-Type": "text/plain" });
        res.end("Too many searches");
        return true;
      }
      const parsed = JSON.parse(body) as { id: string; searchText: string };
      searches.set(parsed.id, { searchText: parsed.searchText, polls: 0, stopped: false });
      sendJson(res, 201, { id: parsed.id });
      return true;
    }

    const match = /^\/api\/v0\/searches\/([^/]+)(\/responses)?$/.exec(url.pathname);
    if (!match) return false;
    const searchId = match[1] ?? "";
    const search = searches.get(searchId);
    if (search === undefined) {
      res.writeHead(404).end();
      return true;
    }
    if (req.method === "DELETE") {
      searches.delete(searchId);
      res.writeHead(204).end();
      return true;
    }
    if (req.method === "PUT") {
      search.stopped = true;
      stopped.push(searchId);
      res.writeHead(204).end();
      return true;
    }
    if (match[2]) {
      sendJson(
        res,
        200,
        peers.map((username, index) => ({
          username,
          token: index + 1,
          files: respondWith(search.searchText, username),
          lockedFiles: [],
          hasFreeUploadSlot: true,
          queueLength: 0,
          uploadSpeed: 1000,
        })),
      );
      return true;
    }
    search.polls += 1;
    const isComplete = search.stopped || search.polls > (options.pendingPolls ?? 0);
    sendJson(res, 200, {
      id: searchId,
      state: isComplete ? "Completed, ResponseLimitReached" : "InProgress",
      isComplete,
      responseCount: 1,
      fileCount: 1,
      lockedFileCount: 0,
    });
    return true;
  };

  const handleBatches = (req: IncomingMessage, res: ServerResponse, url: URL, body: string): boolean => {
    if (req.method === "POST" && url.pathname === "/api/v0/transfers/downloads/batches") {
      const parsed = JSON.parse(body) as {
        id: string;
        username: string;
        files: { filename: string; size: number }[];
        options: { destination: string };
      };
      const transfers = parsed.files.map((file) => ({
        id: `${parsed.id}-${baseNameOf(file.filename)}`,
        batchId: parsed.id,
        username: parsed.username,
        direction: "Download",
        filename: file.filename,
        size: file.size,
        state: "Requested",
        bytesTransferred: 0,
        percentComplete: 0,
      }));
      batches.set(parsed.id, {
        destination: parsed.options.destination,
        transferIds: new Map(transfers.map((transfer) => [transfer.filename, transfer.id])),
        written: new Set(),
        errored: new Set(),
      });
      enqueued.push({
        id: parsed.id,
        username: parsed.username,
        destination: parsed.options.destination,
        files: parsed.files.map((file) => file.filename),
      });
      sendJson(res, 201, {
        batch: {
          id: parsed.id,
          username: parsed.username,
          direction: "Download",
          createdAt: new Date().toISOString(),
          transfers,
          options: { destination: parsed.options.destination },
        },
        failures: null,
      });
      return true;
    }

    const cancelMatch = /^\/api\/v0\/transfers\/downloads\/([^/]+)\/([^/]+)$/.exec(url.pathname);
    if (req.method === "DELETE" && cancelMatch) {
      const transferId = decodeURIComponent(cancelMatch[2] ?? "");
      const known = [...batches.values()].some((batch) => [...batch.transferIds.values()].includes(transferId));
      if (!known) {
        res.writeHead(404).end();
        return true;
      }
      cancelled.push(transferId);
      res.writeHead(204).end();
      return true;
    }

    const match = /^\/api\/v0\/transfers\/downloads\/batches\/([^/]+)$/.exec(url.pathname);
    if (req.method === "GET" && match) {
      const batchId = match[1] ?? "";
      const batch = batches.get(batchId);
      if (batch === undefined) {
        res.writeHead(404).end();
        return true;
      }
      const entry = enqueued.find((item) => item.id === batchId);
      const transfers =
        entry?.files.map((filename) => {
          // A transfer that errored keeps its error, as slskd does. Only a new batch can succeed.
          if (failingFiles.has(filename)) batch.errored.add(filename);
          const rejected = bannedPeers.has(entry.username);
          const failing = rejected || batch.errored.has(filename);
          const held = holdPeers.get(entry.username);
          const finished = !failing && held === undefined;
          const state = rejected
            ? "Completed, Rejected"
            : failing
              ? "Completed, Errored"
              : held === "queued"
                ? "Queued, Remotely"
                : held === "stalled"
                  ? "InProgress"
                  : "Completed, Succeeded";
          if (finished && !batch.written.has(filename) && options.downloadsDir !== undefined) {
            const target = join(options.downloadsDir, batch.destination, baseNameOf(filename));
            mkdirSync(dirname(target), { recursive: true });
            writeFileSync(target, "audio");
            batch.written.add(filename);
          }
          const message = rejected ? "Transfer rejected: Banned" : "Remote peer closed the connection";
          return {
            id: batch.transferIds.get(filename) ?? "",
            batchId,
            username: entry.username,
            filename,
            size: 1000,
            state,
            bytesTransferred: finished ? 1000 : 0,
            percentComplete: finished ? 100 : 0,
            exception: failing ? { message } : null,
          };
        }) ?? [];
      sendJson(res, 200, { id: batchId, username: "", createdAt: "", transfers, options: { destination: batch.destination } });
      return true;
    }
    return false;
  };

  const server: Server = createServer(async (req, res) => {
    if (req.headers["x-api-key"] !== FAKE_API_KEY) {
      res.writeHead(401).end();
      return;
    }
    const url = new URL(req.url ?? "/", "http://localhost");
    const body = await readBody(req);
    if (await handleSearch(req, res, url, body)) return;
    if (handleBatches(req, res, url, body)) return;
    res.writeHead(404).end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
    failingFiles,
    peers,
    bannedPeers,
    holdPeers,
    enqueued,
    cancelled,
    stopped,
  };
};

// One FLAC file in a folder named after the search text, so every search matches.
export const flacFor = (searchText: string): SlskdFile[] => [
  {
    filename: `Music\\${searchText}\\01 Track.flac`,
    size: 30_000_000,
    extension: "flac",
    bitRate: null,
    bitDepth: 16,
    sampleRate: 44100,
    length: 240,
    isLocked: false,
  },
];

// Three FLAC tracks in one folder, for queueing whole folders and single tracks.
export const albumFor = (searchText: string): SlskdFile[] =>
  ["01 One", "02 Two", "03 Three"].map((track) => ({
    filename: `Music\\${searchText}\\${track}.flac`,
    size: 20_000_000,
    extension: "flac",
    bitRate: null,
    bitDepth: 16,
    sampleRate: 44100,
    length: 240,
    isLocked: false,
  }));
