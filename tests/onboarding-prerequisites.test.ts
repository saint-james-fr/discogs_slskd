import { describe, expect, it } from "vitest";

import { readPrerequisites } from "../src/onboarding/prerequisites.ts";

// Soulseek is no longer a prerequisite: slskd ships inside the app. Docker is still needed, but only for Redis,
// so a missing Docker must still be reported with a download link and numbered steps.

describe("readPrerequisites", () => {
  it("names Docker and its daemon, and links a download when one is missing", async () => {
    const result = await readPrerequisites();
    expect(result.checks.map((check) => check.id)).toEqual(["docker", "daemon"]);
    for (const check of result.checks) {
      expect(check.label).not.toBe("");
      expect(check.detail).not.toBe("");
      expect(Array.isArray(check.steps)).toBe(true);
      // A failing check must tell the user where to go, and a fixable one must say how, step by step.
      if (!check.ok) {
        expect(check.url).toMatch(/^https:\/\//);
        expect(check.steps.length).toBeGreaterThan(0);
      }
    }
  }, 30_000);

  it("no longer asks for a slskd image, because Soulseek runs natively", async () => {
    const result = await readPrerequisites();
    expect(result.checks.map((check) => check.id)).not.toContain("image");
    // The wizard's shape changed with it: there is no pull to report progress for.
    expect("pull" in result).toBe(false);
  }, 30_000);

  it("reports ok only when every remaining check passes", async () => {
    const result = await readPrerequisites();
    expect(result.ok).toBe(result.checks.every((check) => check.ok));
  }, 30_000);
});
