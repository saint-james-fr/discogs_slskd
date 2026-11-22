import type { EngineStatusDto } from "@/shared/ipc";

/**
 * What a failed engine status is *called* and where its fix lives. The status text is prose written for a person, so
 * the title and the link come from the detail the core already sends; an unrecognised detail still lists.
 */
type EngineIssue = {
  /** Stable per kind, so the list can key a row and the page can count distinct problems. */
  key: string;
  title: string;
  /** The fix, when there is one in this app. `null` means the user acts outside it (quit a copy, wait for a port). */
  fix: { label: string; to: { name: string; query: Record<string, string> } } | null;
};

export type EngineView = { severity: "pending"; line: string } | { severity: "fail"; issues: EngineIssue[] };

const fixInSettings = (section: string, label = "Open Settings"): EngineIssue["fix"] => ({
  label,
  to: { name: "settings", query: { section } },
});

const fail = (key: string, title: string, fix: EngineIssue["fix"]): EngineView => ({
  severity: "fail",
  issues: [{ key, title, fix }],
});

/**
 * The page lists the whole state, so every `detail` that `crates/core/src/engine/state.rs` can send gets a row.
 * A detail this build does not recognise still lists rather than disappearing.
 */
export const engineView = (status: EngineStatusDto | undefined, unreadable: boolean): EngineView => {
  if (unreadable) {
    return fail("unreadable", "The app could not read the Soulseek status", null);
  }
  if (status === undefined || status.severity === "ok") {
    return { severity: "pending", line: "Checking Soulseek…" };
  }
  if (status.severity === "pending") {
    return { severity: "pending", line: status.detail };
  }
  const { detail } = status;
  if (detail.includes("Soulseek account") || detail.includes("download folders")) {
    return fail("setup", detail, fixInSettings("connections", "Finish setup"));
  }
  if (detail.includes("username and password")) {
    return fail("sign-in", "Not signed in to Soulseek", fixInSettings("connections"));
  }
  // Before the API-key and generic tests: its wording mentions "Settings" but its fix is quitting the other app.
  if (detail.includes("Another slskd")) {
    return fail("another-slskd", "Another slskd is running", null);
  }
  if (detail.includes("refused the API key")) {
    return fail("api-key", "slskd refused the API key", fixInSettings("connections"));
  }
  if (detail.includes("Port")) {
    return fail("port-taken", "Soulseek's port is in use", fixInSettings("connections"));
  }
  if (detail.includes("not answering")) {
    return fail("unreachable", "slskd is not answering", fixInSettings("connections"));
  }
  if (detail.includes("address of your slskd") || detail.includes("key of your slskd")) {
    return fail("external", detail, fixInSettings("connections"));
  }
  return fail("other", detail, fixInSettings("connections"));
};

/** What the rail counts: unresolved problems, so a healthy engine carries no badge. */
export const issueCount = (view: EngineView): number => (view.severity === "fail" ? view.issues.length : 0);
