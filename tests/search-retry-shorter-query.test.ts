import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { createSchema } from "../src/db/schema.ts";
import { searchRelease } from "../src/search/run-release-search.ts";
import { DEFAULT_MATCH_SETTINGS } from "../src/settings/match-settings.ts";
import { createSlskdClient } from "../src/slskd/client.ts";
import type { SlskdFile, SlskdSearchResponse } from "../src/slskd/types.ts";

// A slskd that answers nothing to the first query and records every query it was asked, so the retry is visible.
const startRecordingSlskd = async (
  answer: (searchText: string) => SlskdFile[],
): Promise<{ baseUrl: string; queries: string[]; close: () => Promise<void> }> => {
  const { createServer } = await import("node:http");
  const queries: string[] = [];
  const searches = new Map<string, string>();
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      res.setHeader("Content-Type", "application/json");
      if (req.method === "POST" && url.pathname === "/api/v0/searches") {
        const body = JSON.parse(Buffer.concat(chunks).toString()) as { id: string; searchText: string };
        queries.push(body.searchText);
        searches.set(body.id, body.searchText);
        res.writeHead(201).end("{}");
        return;
      }
      const match = /^\/api\/v0\/searches\/([^/]+)(\/responses)?$/.exec(url.pathname);
      if (match !== null) {
        const id = match[1] ?? "";
        const searchText = searches.get(id) ?? "";
        if (match[2] !== undefined) {
          const files = answer(searchText);
          const responses: SlskdSearchResponse[] = [
            {
              username: "peer",
              hasFreeUploadSlot: true,
              uploadSpeed: 100,
              queueLength: 0,
              files,
              lockedFiles: [],
              token: 1,
            },
          ];
          res.writeHead(200).end(JSON.stringify(files.length === 0 ? [] : responses));
          return;
        }
        res.writeHead(200).end(JSON.stringify({ id, state: "Completed, TimedOut", isComplete: true, responseCount: 1 }));
        return;
      }
      res.writeHead(404).end("{}");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    queries,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
};

const release = {
  releaseId: 1,
  artistNormalized: "Alex Attias & Ed Motta",
  title: "Patinete / Sus 4 Jam",
  catalogNumber: "",
};

const deps = (baseUrl: string, db: DatabaseSync) => ({
  db,
  client: createSlskdClient({ baseUrl, apiKey: "key" }),
  searchTimeoutMs: 200,
  responseLimit: 100,
  fileLimit: 1000,
  pollIntervalMs: 5,
});

const seedRelease = (db: DatabaseSync): void => {
  db.prepare(
    `INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, in_collection, status,
                           created_at, updated_at)
     VALUES (1, '', 'Alex Attias & Ed Motta', 'Alex Attias & Ed Motta', 'Patinete / Sus 4 Jam', 1, 'searching',
             '2026-11-10T00:00:00.000Z', '2026-11-10T00:00:00.000Z')`,
  ).run();
};

describe("searchRelease retry with a shorter query", () => {
  it("retries the A side under the first artist when nobody answers the full name", async () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    seedRelease(db);
    const fake = await startRecordingSlskd((searchText) =>
      searchText === "alex attias patinete"
        ? [{ filename: "Music\\Alex Attias\\01 Patinete.flac", size: 30_000_000, extension: "flac" } as SlskdFile]
        : [],
    );
    try {
      const outcome = await searchRelease(deps(fake.baseUrl, db), release, "batch-1", DEFAULT_MATCH_SETTINGS);
      expect(fake.queries).toEqual(["alex attias ed motta patinete sus 4 jam", "alex attias patinete"]);
      expect(outcome.status).toBe("candidates_found");

      // One search row for the release, naming the query that answered.
      const rows = db.prepare("SELECT query, state, response_count FROM searches").all() as {
        query: string;
        state: string;
        response_count: number;
      }[];
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ query: "alex attias patinete", state: "completed", response_count: 1 });
    } finally {
      await fake.close();
      db.close();
    }
  });

  it("does not retry when the full name already got answers", async () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    seedRelease(db);
    const fake = await startRecordingSlskd((searchText) =>
      searchText === "alex attias ed motta patinete sus 4 jam"
        ? [{ filename: "Music\\Alex Attias Ed Motta\\01 Patinete.flac", size: 30_000_000, extension: "flac" } as SlskdFile]
        : [],
    );
    try {
      const outcome = await searchRelease(deps(fake.baseUrl, db), release, "batch-1", DEFAULT_MATCH_SETTINGS);
      expect(fake.queries).toHaveLength(1);
      expect(outcome.status).toBe("candidates_found");
    } finally {
      await fake.close();
      db.close();
    }
  });
});
