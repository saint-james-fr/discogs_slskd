import { describe, expect, it } from "vitest";

import { engineView, issueCount } from "./engine-issue";

const fail = (detail: string) =>
  engineView({ ready: false, severity: "fail", detail, listenPort: 50300 }, false);

/** The exact `detail` strings `crates/core/src/engine/state.rs` sends, so a new one cannot silently lose its fix. */
describe("engineView", () => {
  it("names a problem and keeps its fix reachable for every failure the core sends", () => {
    const cases = [
      "Soulseek is not set up yet. Add your Soulseek account.",
      "slskd is running but not signed in to Soulseek (idle). Check the Soulseek username and password in Settings.",
      "slskd refused the API key. Check the key in Settings.",
      "slskd is not answering: connection refused",
    ];
    for (const detail of cases) {
      const view = fail(detail);
      expect(view.severity).toBe("fail");
      expect(view.severity === "fail" && view.issues[0]?.title).toBeTruthy();
      expect(issueCount(view)).toBeGreaterThan(0);
    }
  });

  it("does not offer a Settings fix when the fix is quitting another app", () => {
    const view = fail(
      "Another slskd is already running on this computer, maybe the previous darksoulseek. Quit it, or connect to it as your own slskd in Settings.",
    );
    expect(view.severity === "fail" && view.issues[0]?.fix).toBeNull();
  });

  it("lists a detail it has never seen instead of hiding it, and counts nothing when it is healthy", () => {
    const unknown = fail("Something new broke");
    expect(unknown.severity === "fail" && unknown.issues[0]?.title).toBe("Something new broke");
    expect(issueCount({ severity: "pending", line: "Starting Soulseek…" })).toBe(0);
    expect(issueCount(engineView({ ready: true, severity: "ok", detail: "", listenPort: 1 }, false))).toBe(0);
  });
});
