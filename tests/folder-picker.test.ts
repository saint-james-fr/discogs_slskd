import { describe, expect, it } from "vitest";

import { pickFolder } from "../src/onboarding/folder-picker.ts";

// pickFolder shells out to a platform dialog. The parse of what comes back is the fragile part: a stray warning
// line would turn a picked path into "<path>\n<warning>", which then fails every fs call downstream.

describe("pickFolder", () => {
  it("reports unavailable on a platform with no dialog", async () => {
    const result = await pickFolder("/tmp", "aix" as NodeJS.Platform);
    expect(result.kind).toBe("unavailable");
  });

  // The Windows and Linux pickers spawn a real dialog, so the shape of their command is all that can be checked
  // here without a desktop session.
  it("does not throw when the helper program is missing", async () => {
    // zenity is not installed on macOS, which is the ENOENT path a bare Linux would hit.
    const result = await pickFolder("/tmp", "linux");
    expect(result.kind === "unavailable" || result.kind === "cancelled").toBe(true);
  });
});
