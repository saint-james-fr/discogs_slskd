import { DatabaseSync } from "node:sqlite";

import { fillMissingCovers } from "../src/library/cover-art.ts";
import { fillMissingTags } from "../src/library/file-tags.ts";
import { createDiscogsClient } from "../src/discogs/client.ts";

// Read the same file the app reads. `loadConfig` alone resolves the data directory against the cwd, which is not
// where a script's process starts, so the env is loaded first and only the two paths this pass needs are taken.
const env = Object.fromEntries(
  (await import("node:fs")).readFileSync(new URL("../.env", import.meta.url), "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#") && line.includes("="))
    .map((line) => {
      const at = line.indexOf("=");
      return [line.slice(0, at), line.slice(at + 1).replace(/^["']|["']$/g, "")];
    }),
);

const db = new DatabaseSync(new URL("../data/app.db", import.meta.url).pathname);
const libraryDir = env["LIBRARY_DIR"] ?? "";
const client =
  env["DISCOGS_USERNAME"] && env["DISCOGS_TOKEN"]
    ? createDiscogsClient({ username: env["DISCOGS_USERNAME"], token: env["DISCOGS_TOKEN"] })
    : null;

const main = async (): Promise<void> => {
  const startedAt = Date.now();
  const say = (message: string): void => console.log(`[pass] ${message} (${Math.round((Date.now() - startedAt) / 1000)}s)`);
  say(`library: ${libraryDir}`);
  if (libraryDir.trim() === "") throw new Error("LIBRARY_DIR is empty in .env");

  say("covers: starting");
  const covers = await fillMissingCovers(db, { libraryDir });
  say(`covers: ${JSON.stringify(covers)}`);

  say("tags: starting");
  const tags = await fillMissingTags(db, { libraryDir, discogsClient: client });
  say(`tags: ${JSON.stringify(tags)}`);

  db.close();
};

main().catch((error) => {
  console.error("[pass] failed:", error);
  db.close();
  process.exit(1);
});
