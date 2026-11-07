import { describe, expect, it } from "vitest";

import { pickFolder } from "../src/onboarding/folder-picker.ts";
import { readPrerequisites } from "../src/onboarding/prerequisites.ts";

// The dialog itself needs a human, so what is tested here is the mapping around it: which platform gets
// which command, and that every way a dialog can end is reported as one of three outcomes rather than a throw.
describe("pickFolder", () => {
  it("reports no dialog on a platform without one, instead of throwing", async () => {
    const result = await pickFolder("/tmp", "aix");
    expect(result.kind).toBe("unavailable");
  });

  // A server with no desktop session is the case that must not break setup: it has to fall back to typing.
  it("reports unavailable rather than throwing when the helper program is missing", async () => {
    const result = await pickFolder("/tmp", "linux");
    // zenity is usually absent on this machine, but if it is present the dialog would block, so only
    // assert the shape: never a rejected promise, always one of the three outcomes.
    expect(["picked", "cancelled", "unavailable"]).toContain(result.kind);
  }, 10_000);
});

describe("readPrerequisites", () => {
  it("names Docker, the daemon and the image, and links a download when one is missing", async () => {
    const result = await readPrerequisites();
    expect(result.checks.map((check) => check.id)).toEqual(["docker", "daemon", "image"]);
    for (const check of result.checks) {
      expect(check.label).not.toBe("");
      expect(check.detail).not.toBe("");
      // A failing check must tell the user where to go.
      if (!check.ok) expect(check.url).toMatch(/^https:\/\//);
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
});
