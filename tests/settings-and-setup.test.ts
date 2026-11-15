import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createSchema } from "../src/db/schema.ts";
import type { AppConfig } from "../src/config.ts";
import {
  setEnvValues,
  readEnvValues,
  generateApiKey,
  applySetup,
  readOnboardingState,
  patchSoulseekSignIn,
  readSoulseekSignIn,
} from "../src/onboarding/setup.ts";
import { loadRuntimeConfig, saveRuntimeSettings, seedRuntimeSettings } from "../src/settings/runtime-settings.ts";
import { clearInitialSync, loadInitialSyncPending, markInitialSyncPending } from "../src/settings/startup-sync.ts";
import { loadMatchSettings } from "../src/settings/match-settings.ts";
import { readSetting, writeSetting } from "../src/settings/store.ts";

const BASE: AppConfig = {
  host: "127.0.0.1",
  port: 3000,
  dbPath: ":memory:",
  batchSize: 25,
  searchConcurrency: 2,
  searchTimeoutMs: 15_000,
  slskd: { baseUrl: "http://127.0.0.1:5030", apiKey: "key" },
  downloadsDir: "/downloads",
  incompleteDir: "/incomplete",
  libraryDir: "/library-from-env",
  discogs: null,
};

describe("setEnvValues", () => {
  it("replaces a value in place and keeps every other line, comments included", () => {
    const before = "# a comment\nPUID=1000\nSLSKD_API_KEY=\nPGID=1000\n";
    const after = setEnvValues(before, { SLSKD_API_KEY: "generated" });
    expect(after.split("\n")).toEqual(["# a comment", "PUID=1000", "SLSKD_API_KEY=generated", "PGID=1000", ""]);
  });

  it("appends a key that is not there yet, without leaving a blank line above it", () => {
    const after = setEnvValues("A=1\n\n", { B: "2" });
    expect(after).toBe("A=1\nB=2\n");
  });

  it("writes a path with spaces bare, because loadEnvFile does not strip quotes", () => {
    // Quoting this used to look like the safe choice. It is not: process.loadEnvFile hands the quotes through
    // verbatim, so a quoted path reaches statSync as `"/Users/me/Soulseek Downloads/x"` and fails with ENOENT —
    // which is every Windows path, and any mac path with a space.
    const after = setEnvValues("", { PATH_WITH_SPACES: "/Users/me/Soulseek Downloads/x" });
    expect(after).toBe("PATH_WITH_SPACES=/Users/me/Soulseek Downloads/x\n");
    expect(readEnvValues(after).get("PATH_WITH_SPACES")).toBe("/Users/me/Soulseek Downloads/x");
  });

  it("round-trips a Windows path without mangling its backslashes", () => {
    const path = "C:\\Users\\me\\Music\\slskd\\downloads";
    const values = readEnvValues(setEnvValues("", { SLSKD_DOWNLOADS_HOST_DIR: path }));
    expect(values.get("SLSKD_DOWNLOADS_HOST_DIR")).toBe(path);
  });

  it("round-trips through readEnvValues", () => {
    const text = setEnvValues("# header\nA=1\n", { A: "2", B: "with space" });
    const values = readEnvValues(text);
    expect(values.get("A")).toBe("2");
    expect(values.get("B")).toBe("with space");
  });
});

describe("generateApiKey", () => {
  it("makes 43 URL-safe characters, inside slskd's 16 to 255 range", () => {
    const key = generateApiKey();
    expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(generateApiKey()).not.toBe(key);
  });
});

describe("readOnboardingState", () => {
  let db: DatabaseSync;
  let repoRoot: string;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    createSchema(db);
    repoRoot = mkdtempSync(join(tmpdir(), "onboarding-"));
  });

  afterEach(() => {
    db.close();
    rmSync(repoRoot, { recursive: true, force: true });
  });

  // The regression: an existing install with a filled .env was sent back through first-run.
  it("does not ask a configured install, even with no onboarding_done row", () => {
    expect(readOnboardingState(db, repoRoot, { base: BASE }).needsSetup).toBe(false);
  });

  it("asks when .env has no slskd key, which is a real first run", () => {
    const empty: AppConfig = { ...BASE, slskd: null, downloadsDir: "", incompleteDir: "" };
    expect(readOnboardingState(db, repoRoot, { base: empty }).needsSetup).toBe(true);
  });

  it("does not ask once the flag is set, even if .env is empty afterwards", () => {
    const empty: AppConfig = { ...BASE, slskd: null, downloadsDir: "", incompleteDir: "" };
    writeSetting(db, "onboarding_done", "1");
    expect(readOnboardingState(db, repoRoot, { base: empty }).needsSetup).toBe(false);
  });

  it("prefills an existing install's real folders rather than the generic defaults", () => {
    const state = readOnboardingState(db, repoRoot, { base: BASE });
    expect(state.defaults.downloadsDir).toBe("/downloads");
    expect(state.defaults.incompleteDir).toBe("/incomplete");
    expect(state.defaults.libraryDir).toBe("/library-from-env");
  });
});

describe("runtime settings", () => {  let db: DatabaseSync;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    createSchema(db);
  });

  afterEach(() => {
    db.close();
  });

  it("reads .env when the database is empty", () => {
    expect(loadRuntimeConfig(db, BASE).libraryDir).toBe("/library-from-env");
  });

  it("lets a stored value win over .env, so a stale .env cannot undo a change", () => {
    saveRuntimeSettings(db, { libraryDir: "/library-from-browser" });
    expect(loadRuntimeConfig(db, BASE).libraryDir).toBe("/library-from-browser");
  });

  it("ignores a stored search_concurrency row and always uses the fixed limit", () => {
    writeSetting(db, "search_concurrency", "10");
    seedRuntimeSettings(db, BASE);
    expect(loadRuntimeConfig(db, BASE).searchConcurrency).toBe(2);
    expect(readSetting(db, "search_concurrency")).toBeNull();
  });

  it("seeds from .env once and never overwrites what is stored", () => {
    seedRuntimeSettings(db, BASE);
    expect(loadRuntimeConfig(db, BASE).batchSize).toBe(25);

    saveRuntimeSettings(db, { batchSize: 40 });
    // A second boot with the same .env must keep the stored 40, not reset it to the .env 25.
    seedRuntimeSettings(db, BASE);
    expect(loadRuntimeConfig(db, BASE).batchSize).toBe(40);
  });

  it("turns Discogs on only when both fields are present", () => {
    saveRuntimeSettings(db, { discogs: { username: "me", token: "t" } });
    expect(loadRuntimeConfig(db, BASE).discogs).toEqual({ username: "me", token: "t" });

    saveRuntimeSettings(db, { discogs: null });
    expect(loadRuntimeConfig(db, BASE).discogs).toBeNull();
  });

  it("rejects an invalid number instead of storing it", () => {
    expect(() => saveRuntimeSettings(db, { batchSize: 0 })).toThrow(/batchSize/);
    // Nothing was written, so the previous value still stands.
    expect(loadRuntimeConfig(db, BASE).batchSize).toBe(25);
  });
});

describe("applySetup", () => {
  let db: DatabaseSync;
  let repoRoot: string;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    createSchema(db);
    repoRoot = mkdtempSync(join(tmpdir(), "setup-"));
  });

  afterEach(() => {
    db.close();
    rmSync(repoRoot, { recursive: true, force: true });
  });

  const input = (root: string) => ({
    downloadsDir: join(root, "downloads"),
    incompleteDir: join(root, "incomplete"),
    libraryDir: join(root, "library"),
    soulseekUsername: "user",
    soulseekPassword: "pass",
    discogs: null,
  });

  it("writes the keys Compose needs and creates the folders", async () => {
    const dirs = join(repoRoot, "media");
    const result = await applySetup(db, input(dirs), { repoRoot });

    expect(result.ok).toBe(true);
    for (const name of ["downloads", "incomplete", "library"]) {
      expect(existsSync(join(dirs, name))).toBe(true);
    }
    const values = readEnvValues(readFileSync(result.envPath, "utf8"));
    expect(values.get("SLSKD_SLSK_USERNAME")).toBe("user");
    expect(values.get("SLSKD_API_KEY")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(values.get("SLSKD_DOWNLOADS_HOST_DIR")).toBe(join(dirs, "downloads"));
  });

  it("keeps the API key on a re-run, so slskd does not start rejecting the app", async () => {
    const dirs = join(repoRoot, "media");
    const first = await applySetup(db, input(dirs), { repoRoot });
    const originalKey = readEnvValues(readFileSync(first.envPath, "utf8")).get("SLSKD_API_KEY");

    const second = await applySetup(db, input(dirs), { repoRoot });
    const reRunKey = readEnvValues(readFileSync(second.envPath, "utf8")).get("SLSKD_API_KEY");

    expect(reRunKey).toBe(originalKey);
  });

  it("stores the library folder in the database so Settings can change it later", async () => {
    const dirs = join(repoRoot, "media");
    await applySetup(db, input(dirs), { repoRoot });
    expect(loadRuntimeConfig(db, BASE).libraryDir).toBe(join(dirs, "library"));
  });

  it("refuses a relative path before touching anything", async () => {
    await expect(
      applySetup(db, { ...input(repoRoot), downloadsDir: "relative/downloads" }, { repoRoot }),
    ).rejects.toThrow(/must be a full path/);
    expect(existsSync(join(repoRoot, ".env"))).toBe(false);
  });

  // The Windows wizard sends drive-letter paths, which isAbsolute() rejects on macOS. Validating with it here would
  // make a fresh Windows install impossible to complete, since every folder would be refused.
  it("accepts a Windows drive-letter path", async () => {
    const result = await applySetup(
      db,
      {
        ...input(repoRoot),
        downloadsDir: "C:\\Users\\me\\Music\\slskd\\downloads",
        incompleteDir: "C:\\Users\\me\\Music\\slskd\\incomplete",
        libraryDir: "C:\\Users\\me\\Music\\slskd\\library",
      },
      { repoRoot },
    );
    expect(result.ok).toBe(true);
    const values = readEnvValues(readFileSync(result.envPath, "utf8"));
    expect(values.get("SLSKD_DOWNLOADS_HOST_DIR")).toBe("C:\\Users\\me\\Music\\slskd\\downloads");
  });

  it("probes slskd after saving .env", async () => {
    const result = await applySetup(db, input(repoRoot), {
      repoRoot,
      probe: async () => ({ reachable: true, loggedIn: true, connecting: false, state: "Connected, LoggedIn" }),
    });
    expect(result.slskdReachable).toBe(true);
  });

  it("patches only Soulseek sign-in in .env", async () => {
    const dirs = join(repoRoot, "media-signin");
    await applySetup(db, input(dirs), { repoRoot });
    patchSoulseekSignIn(repoRoot, { username: "user", password: "new-secret" });
    expect(readSoulseekSignIn(repoRoot)).toEqual({ username: "user", passwordConfigured: true });
    const values = readEnvValues(readFileSync(join(repoRoot, ".env"), "utf8"));
    expect(values.get("SLSKD_SLSK_PASSWORD")).toBe("new-secret");
  });

  it("refuses to replace a different account in a running install without confirmation", async () => {
    const dirs = join(repoRoot, "media");
    await applySetup(db, input(dirs), { repoRoot });
    const before = readFileSync(join(repoRoot, ".env"), "utf8");

    await expect(
      applySetup(db, { ...input(dirs), soulseekUsername: "someone-else" }, { repoRoot }),
    ).rejects.toThrow(/already set up/);
    // Nothing was written, so the running container keeps working.
    expect(readFileSync(join(repoRoot, ".env"), "utf8")).toBe(before);
  });

  it("replaces the account once that is confirmed", async () => {
    const dirs = join(repoRoot, "media");
    await applySetup(db, input(dirs), { repoRoot });
    await applySetup(db, { ...input(dirs), soulseekUsername: "someone-else", confirmReplace: true }, { repoRoot });

    const values = readEnvValues(readFileSync(join(repoRoot, ".env"), "utf8"));
    expect(values.get("SLSKD_SLSK_USERNAME")).toBe("someone-else");
  });

  it("does not need confirmation to re-save the same account, which is what a retry does", async () => {
    const dirs = join(repoRoot, "media");
    await applySetup(db, input(dirs), { repoRoot });
    await expect(applySetup(db, input(dirs), { repoRoot })).resolves.toMatchObject({ ok: true });
  });

  // The wizard's last step. Both settings are optional, so their absence must leave the defaults alone.
  it("stores the quality floor and the one-shot sync request chosen in the wizard", async () => {
    const dirs = join(repoRoot, "media");
    await applySetup(
      db,
      { ...input(dirs), preferences: { floorTier: "mp3_320", syncDiscogsNow: true } },
      { repoRoot },
    );
    expect(loadMatchSettings(db).floorTier).toBe("mp3_320");
    expect(loadInitialSyncPending(db)).toBe(true);
  });

  it("leaves both preferences at their defaults when the wizard sends none", async () => {
    const dirs = join(repoRoot, "media");
    await applySetup(db, input(dirs), { repoRoot });
    expect(loadMatchSettings(db).floorTier).toBeNull();
    // No pending sync: an install that was not asked to sync must not walk Discogs on its own.
    expect(loadInitialSyncPending(db)).toBe(false);
  });

  it("accepts an explicit null floor, which is how 'anything' is stored", async () => {
    const dirs = join(repoRoot, "media");
    await applySetup(db, { ...input(dirs), preferences: { floorTier: null } }, { repoRoot });
    expect(loadMatchSettings(db).floorTier).toBeNull();
  });

  // A one-shot means once: the flag is cleared after the run, so the next launch does not repeat it.
  it("requests the first sync at most once", () => {
    const dirs = join(repoRoot, "media");
    markInitialSyncPending(db);
    expect(loadInitialSyncPending(db)).toBe(true);
    clearInitialSync(db);
    expect(loadInitialSyncPending(db)).toBe(false);
  });
});
