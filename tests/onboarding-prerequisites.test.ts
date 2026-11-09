import { describe, expect, it, beforeEach } from "vitest";

import { readPrerequisites, readPullLine, readPullState, resetImagePull } from "../src/onboarding/prerequisites.ts";

// The pull parser is the only part of prerequisites.ts with real branch logic: Docker rewrites one line per
// layer with \r, and the percentage comes from summing the sizes across layers. It runs against a real docker
// here, so the assertions are on properties (a percentage in range) rather than a fixed number.

describe("readPrerequisites", () => {
  it("names Docker, the daemon and the image, and links a download when one is missing", async () => {
    const result = await readPrerequisites();
    expect(result.checks.map((check) => check.id)).toEqual(["docker", "daemon", "image"]);
    for (const check of result.checks) {
      expect(check.label).not.toBe("");
      expect(check.detail).not.toBe("");
      expect(Array.isArray(check.steps)).toBe(true);
      // A failing check must tell the user where to go, and a fixable one must say how, step by step.
      if (!check.ok) {
        expect(check.url).toMatch(/^https:\/\//);
        if (check.id !== "image") expect(check.steps.length).toBeGreaterThan(0);
      }
    }
  }, 30_000);

  // The image is pulled by compose on first start, so its absence must not block the wizard.
  it("does not treat a missing image as blocking", async () => {
    const result = await readPrerequisites();
    const image = result.checks.find((check) => check.id === "image");
    if (image?.ok === false) {
      const others = result.checks.filter((check) => check.id !== "image");
      expect(result.ok).toBe(others.every((check) => check.ok));
    }
  }, 30_000);

  // The regression that made the progress bar dead on first load: the pull was started after the checks were
  // read, so the first response said "idle" and the wizard never began polling.
  it("reports the pull already moving on the very first read", async () => {
    resetImagePull();
    const result = await readPrerequisites();
    const image = result.checks.find((check) => check.id === "image");
    const dockerOk = result.checks.find((check) => check.id === "daemon")?.ok === true;
    if (dockerOk && image?.ok === false) {
      expect(result.pull.state).toBe("pulling");
    } else {
      // Already on disk, or no Docker here: idle is correct, and there is nothing to watch.
      expect(["idle", "done"]).toContain(result.pull.state);
    }
  }, 30_000);

  // The wizard renders a bar from this, so it must always be one of four states with a sane percentage.
  it("reports a pull state the wizard can render", async () => {
    const result = await readPrerequisites();
    expect(["idle", "pulling", "done", "failed"]).toContain(result.pull.state);
    if (result.pull.percent !== null) {
      expect(result.pull.percent).toBeGreaterThanOrEqual(0);
      expect(result.pull.percent).toBeLessThanOrEqual(100);
    }
  }, 30_000);
});

// The image check's wording depends on the pull, and the parser is the branchy part: Docker rewrites one line
// per layer with \r, and the percentage is the sum of bytes downloaded over bytes total, across layers.
describe("pull progress parsing", () => {
  beforeEach(() => {
    resetImagePull();
  });

  it("adds up layer sizes into a percentage", () => {
    readPullLine("a1b2c3d4e5f6: Downloading  50MB/100MB");
    readPullLine("b1b2c3d4e5f6: Downloading  0MB/100MB");
    expect(readPullState()).toMatchObject({ state: "idle", percent: 25 });
  });

  // Docker prints units in both SI and binary form depending on the layer, so both must parse.
  it("understands every unit Docker prints", () => {
    readPullLine("a1b2c3d4e5f6: Downloading  512kB/1MB");
    expect(readPullState().percent).toBe(51);
    readPullLine("a1b2c3d4e5f6: Downloading  512KiB/1MiB");
    expect(readPullState().percent).toBe(50);
  });

  it("counts a finished layer as complete, and ignores lines it cannot read", () => {
    readPullLine("a1b2c3d4e5f6: Downloading  10MB/100MB");
    readPullLine("a1b2c3d4e5f6: Pull complete");
    readPullLine("Pulling from slskd/slskd");
    readPullLine("no layer id on this line");
    // One layer, now complete, is the whole image.
    expect(readPullState().percent).toBe(100);
  });

  // A pull where nothing parseable arrived yet must stay null, so the bar renders indeterminate instead of 0%.
  it("reports no percentage when no layer has a size yet", () => {
    readPullLine("Pulling from slskd/slskd");
    expect(readPullState().percent).toBeNull();
  });
});
