import { describe, expect, it } from "vitest";

import {
  slskdChildEnv,
  slskdEnvFromConfig,
  slskdRefusedFolders,
  validateSlskdEnv,
  type SlskdEnvInput,
} from "../src/slskd/env.ts";
import type { AppConfig } from "../src/config.ts";

const input = (patch: Partial<SlskdEnvInput> = {}): SlskdEnvInput => ({
  username: "someone",
  password: "secret",
  apiKey: "key-0123456789012345678901234567890",
  downloadsDir: "/Volumes/storage/downloads",
  incompleteDir: "/Volumes/storage/incomplete",
  ...patch,
});

describe("slskd child environment", () => {
  it("maps the folder paths onto the keys slskd actually reads", () => {
    // SLSKD_DOWNLOADS_HOST_DIR is a Docker-only name. A native slskd ignores it and would fall back to its own
    // default folder, silently downloading somewhere the library never looks.
    const env = slskdChildEnv(input(), {});
    expect(env["SLSKD_DOWNLOADS_DIR"]).toBe("/Volumes/storage/downloads");
    expect(env["SLSKD_INCOMPLETE_DIR"]).toBe("/Volumes/storage/incomplete");
    expect(env["SLSKD_DOWNLOADS_HOST_DIR"]).toBeUndefined();
  });

  it("sets the credentials, the API key and the fixed ports", () => {
    const env = slskdChildEnv(input(), {});
    expect(env["SLSKD_SLSK_USERNAME"]).toBe("someone");
    expect(env["SLSKD_SLSK_PASSWORD"]).toBe("secret");
    expect(env["SLSKD_API_KEY"]).toBe("key-0123456789012345678901234567890");
    expect(env["SLSKD_HTTP_PORT"]).toBe("5030");
    expect(env["SLSKD_SLSK_LISTEN_PORT"]).toBe("50300");
    expect(env["SLSKD_REMOTE_FILE_MANAGEMENT"]).toBe("false");
  });

  it("keeps the parent environment but drops Electron's own flags", () => {
    const env = slskdChildEnv(input(), { PATH: "/usr/bin", ELECTRON_RUN_AS_NODE: "1", HOME: "/Users/x" });
    expect(env["PATH"]).toBe("/usr/bin");
    expect(env["HOME"]).toBe("/Users/x");
    expect(env["ELECTRON_RUN_AS_NODE"]).toBeUndefined();
  });

  it("refuses to start with an empty credential instead of logging in as nobody", () => {
    expect(() => validateSlskdEnv(input({ password: "" }))).toThrow(/password is empty/);
    expect(() => validateSlskdEnv(input({ apiKey: "  " }))).toThrow(/API key is empty/);
    expect(() => validateSlskdEnv(input({ username: "" }))).toThrow(/username is empty/);
    expect(() => validateSlskdEnv(input({ downloadsDir: "" }))).toThrow(/downloads folder is unset/);
  });

  it("reads the credentials from the app config and the .env the wizard wrote", () => {
    const config = {
      slskd: { baseUrl: "http://127.0.0.1:5030", apiKey: "key-from-config" },
      downloadsDir: "/d",
      incompleteDir: "/i",
    } as AppConfig;
    const previous = process.env["SLSKD_SLSK_USERNAME"];
    process.env["SLSKD_SLSK_USERNAME"] = "from-env";
    try {
      expect(slskdEnvFromConfig(config)).toMatchObject({
        username: "from-env",
        apiKey: "key-from-config",
        downloadsDir: "/d",
        incompleteDir: "/i",
      });
    } finally {
      if (previous === undefined) delete process.env["SLSKD_SLSK_USERNAME"];
      else process.env["SLSKD_SLSK_USERNAME"] = previous;
    }
  });
});

describe("slskdRefusedFolders", () => {
  it("picks out the folder lines worth showing the user", () => {
    const stderr = [
      "  Directories:",
      "    The Downloads field specifies a directory '/Volumes/x' that exists, but is not writeable.",
      "    The Incomplete field specifies a directory '/Volumes/y' that exists, but is not writeable.",
      "Something unrelated.",
    ].join("\n");
    const folders = slskdRefusedFolders(stderr);
    expect(folders).toHaveLength(2);
    expect(folders[0]).toContain("/Volumes/x");
  });

  it("returns nothing for a clean startup log", () => {
    expect(slskdRefusedFolders("Logged in to the Soulseek server")).toEqual([]);
  });
});
