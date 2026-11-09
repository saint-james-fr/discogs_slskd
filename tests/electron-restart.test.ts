import { spawn } from "node:child_process";

import { describe, expect, it } from "vitest";

import { waitForExit } from "../electron/server.ts";

// electron/server.ts imports `electron` at module load, which vitest cannot resolve, so this file exercises the
// one piece that has no Electron dependency. Both assertions fail on the pre-review code: it raced an `exit`
// listener on a value stopServer had already set to null, so every restart burned its full timeout and started a
// second process while the first still held the port.

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("waitForExit", () => {
  it("returns as soon as the process is gone, not after the timeout", async () => {
    const child = spawn("sleep", ["30"]);
    const pid = child.pid ?? 0;
    expect(pid).toBeGreaterThan(0);
    child.kill("SIGTERM");
    const started = Date.now();
    await waitForExit(pid, 5_000);
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(isAlive(pid)).toBe(false);
  }, 10_000);

  it("returns immediately when there was nothing to wait for", async () => {
    const started = Date.now();
    await waitForExit(null, 5_000);
    expect(Date.now() - started).toBeLessThan(200);
  });

  // A pid that never exits must not hang the caller: the app would look frozen instead of failing.
  it("gives up at the timeout when the process stays alive", async () => {
    const child = spawn("sleep", ["30"]);
    const pid = child.pid ?? 0;
    const started = Date.now();
    await waitForExit(pid, 400);
    const elapsed = Date.now() - started;
    expect(elapsed).toBeGreaterThanOrEqual(400);
    expect(elapsed).toBeLessThan(3_000);
    child.kill("SIGKILL");
  }, 10_000);
});
