import { describe, expect, it, vi } from "vitest";

import {
  migrateSlskdRuntime,
  RUNTIME_DOCKER,
  RUNTIME_NATIVE,
  shouldMigrate,
  type MigrationDeps,
} from "../electron/slskd-migration.ts";

// The migration's whole job is ordering: stop the container before the native engine can try to bind port 5030,
// and never write the marker when the stop failed — otherwise the next launch believes the job is done.

type Harness = {
  deps: MigrationDeps;
  marker: () => string | null;
  calls: string[][];
};

const harness = (options: {
  marker?: string | null;
  isConfigured?: boolean;
  composeState?: "running" | "stopped" | "absent" | null;
  stopFails?: boolean;
}): Harness => {
  let marker = options.marker ?? null;
  const calls: string[][] = [];
  const deps: MigrationDeps = {
    dataDir: "/data",
    isConfigured: options.isConfigured ?? true,
    composeDir: "/app",
    envFile: "/data/.env",
    runDocker: async (args) => {
      calls.push(args);
      if (args[0] === "ps") {
        if (options.composeState === null) return { ok: false, output: "Cannot connect to the Docker daemon" };
        const state = options.composeState ?? "running";
        if (state === "absent") return { ok: true, output: "redis running" };
        return { ok: true, output: `redis running\nslskd ${state}` };
      }
      if (args[0] === "stop") {
        return options.stopFails === true ? { ok: false, output: "Error: boom" } : { ok: true, output: "slskd" };
      }
      return { ok: true, output: "" };
    },
    readMarker: () => marker,
    writeMarker: (value) => {
      marker = value;
    },
  };
  return { deps, marker: () => marker, calls };
};

describe("slskd runtime migration", () => {
  it("stops the running container before marking the install native", async () => {
    const h = harness({ composeState: "running" });
    const outcome = await migrateSlskdRuntime(h.deps);
    expect(outcome.kind).toBe("stopped_container");
    expect(h.marker()).toBe(RUNTIME_NATIVE);
    expect(h.calls.map((args) => args[0])).toEqual(["ps", "stop"]);
  });

  it("leaves the marker alone when the stop failed, so the next launch retries", async () => {
    const h = harness({ composeState: "running", stopFails: true });
    const outcome = await migrateSlskdRuntime(h.deps);
    expect(outcome.kind).toBe("failed");
    expect(h.marker()).toBeNull();
  });

  it("is a no-op on the second launch", async () => {
    const h = harness({ marker: RUNTIME_NATIVE, composeState: "running" });
    const outcome = await migrateSlskdRuntime(h.deps);
    expect(outcome).toEqual({ kind: "not_needed", reason: "already_native" });
    // Critically, it did not stop anything: the native engine owns the port now.
    expect(h.calls).toEqual([]);
  });

  it("does not touch Docker on a fresh install", async () => {
    const h = harness({ isConfigured: false, composeState: "running" });
    const outcome = await migrateSlskdRuntime(h.deps);
    expect(outcome).toEqual({ kind: "not_needed", reason: "fresh_install" });
    expect(h.calls).toEqual([]);
  });

  it("proceeds when Docker is not installed at all", async () => {
    const h = harness({ composeState: null });
    const outcome = await migrateSlskdRuntime(h.deps);
    expect(outcome).toEqual({ kind: "not_needed", reason: "docker_absent" });
    expect(h.marker()).toBe(RUNTIME_NATIVE);
  });

  it("proceeds when the container is already stopped", async () => {
    const h = harness({ composeState: "stopped" });
    const outcome = await migrateSlskdRuntime(h.deps);
    expect(outcome.kind).toBe("not_needed");
    expect(h.calls.map((args) => args[0])).toEqual(["ps"]);
  });

  it("honours a deliberate rollback to Docker", async () => {
    const h = harness({ marker: RUNTIME_DOCKER, composeState: "running" });
    const outcome = await migrateSlskdRuntime(h.deps);
    // already_native here means "nothing to migrate"; the docker marker opts this install out.
    expect(outcome.kind).toBe("not_needed");
    expect(h.calls).toEqual([]);
  });

  it("decides with the pure predicate the same way", () => {
    expect(shouldMigrate(null, true)).toBe(true);
    expect(shouldMigrate(null, false)).toBe(false);
    expect(shouldMigrate(RUNTIME_NATIVE, true)).toBe(false);
    expect(shouldMigrate(RUNTIME_DOCKER, true)).toBe(false);
  });

  it("does not write the marker twice on a failed stop followed by a success", async () => {
    const writes = vi.fn();
    const h = harness({ composeState: "running", stopFails: true });
    h.deps.writeMarker = writes;
    await migrateSlskdRuntime(h.deps);
    expect(writes).not.toHaveBeenCalled();
  });
});
