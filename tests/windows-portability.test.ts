import { describe, expect, it } from "vitest";

import { defaultDataDir } from "../src/paths.ts";
import { SLSKD_BINARY_NAME, slskdOutDir, slskdTargetForElectronPlatform } from "../scripts/fetch-slskd.ts";

// The Windows payload is cross-built from macOS, so nothing here runs on Windows in this repo. These are the pure
// decisions that decide what a Windows install looks like, which is why they are testable at all.

describe("slskd target", () => {
  it("maps an Electron platform onto the release it ships", () => {
    expect(slskdTargetForElectronPlatform("darwin", "arm64")).toBe("darwin-arm64");
    expect(slskdTargetForElectronPlatform("darwin", "x64")).toBe("darwin-x64");
    // Windows arm64 runs the x64 build under emulation; there is no pinned arm64 Windows release.
    expect(slskdTargetForElectronPlatform("win32", "arm64")).toBe("win32-x64");
  });

  it("names the executable per platform", () => {
    expect(SLSKD_BINARY_NAME["darwin-arm64"]).toBe("slskd");
    expect(SLSKD_BINARY_NAME["win32-x64"]).toBe("slskd.exe");
  });

  // electron-builder's extraResources maps exactly one folder onto <resources>/slskd. If both targets shared a
  // folder, a mac build and a Windows build in the same checkout would overwrite each other's engine.
  it("keeps one folder per target so the two builds cannot collide", () => {
    expect(slskdOutDir("/repo/dist", "darwin-arm64")).toBe("/repo/dist/slskd-darwin-arm64");
    expect(slskdOutDir("/repo/dist", "win32-x64")).toBe("/repo/dist/slskd-win32-x64");
  });
});

describe("defaultDataDir", () => {
  it("uses the macOS convention on darwin", () => {
    expect(defaultDataDir("darwin", {})).toMatch(/Library\/Application Support\/darksoulseek$/);
  });

  // %APPDATA% is where Windows keeps per-user app data. %USERPROFILE%\Library\... is not a directory that exists.
  it("uses %APPDATA% on win32", () => {
    const dir = defaultDataDir("win32", { APPDATA: "C:\\Users\\me\\AppData\\Roaming" });
    expect(dir.endsWith("darksoulseek")).toBe(true);
    expect(dir).toContain("AppData");
    expect(dir).not.toContain("Library");
  });

  it("falls back to the home directory when APPDATA is unset", () => {
    const dir = defaultDataDir("win32", {});
    expect(dir.endsWith("darksoulseek")).toBe(true);
  });
});
