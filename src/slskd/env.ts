import type { AppConfig } from "../config.ts";

// The environment slskd reads when it runs as a native child process.
//
// slskd maps SLSKD_* environment variables onto its configuration, so the values the setup wizard already writes
// to .env are enough: no generated YAML, no second source of truth to keep in sync. The mapping was verified
// against slskd 0.26.2 (SLSKD_API_KEY grants a key with the administrator role, which /api/v0/server requires).
//
// The Docker-only keys from .env are deliberately dropped: they name bind mounts and a container uid that mean
// nothing to a process running on the host.

export type SlskdChildEnv = Record<string, string>;

// Ports the app and slskd agree on. Fixed rather than configurable: the API client, the wizard's probe and the
// container all hard-code them today.
export const SLSKD_HTTP_PORT = 5030;
export const SLSKD_HTTPS_PORT = 5031;
export const SLSKD_LISTEN_PORT = 50300;

export type SlskdEnvInput = {
  username: string;
  password: string;
  apiKey: string;
  downloadsDir: string;
  incompleteDir: string;
};

// A slskd that starts with an empty password or key logs in as nobody and answers 401 to every call, which
// looks like a network fault. Failing here names the real problem at boot instead.
export const validateSlskdEnv = (input: SlskdEnvInput): void => {
  if (input.username.trim() === "") throw new Error("slskd cannot start: the Soulseek username is empty.");
  if (input.password === "") throw new Error("slskd cannot start: the Soulseek password is empty.");
  if (input.apiKey.trim() === "") throw new Error("slskd cannot start: the API key is empty.");
  if (input.downloadsDir.trim() === "") throw new Error("slskd cannot start: the downloads folder is unset.");
  if (input.incompleteDir.trim() === "") throw new Error("slskd cannot start: the incomplete folder is unset.");
};

export const slskdEnvFromConfig = (config: AppConfig): SlskdEnvInput => ({
  username: process.env["SLSKD_SLSK_USERNAME"] ?? "",
  password: process.env["SLSKD_SLSK_PASSWORD"] ?? "",
  apiKey: config.slskd?.apiKey ?? "",
  downloadsDir: config.downloadsDir,
  incompleteDir: config.incompleteDir,
});
// The full child environment. `base` is the app's own process.env, so PATH and HOME survive; the SLSKD_* keys are
// overwritten with the ones the app has actually resolved.
export const slskdChildEnv = (input: SlskdEnvInput, base: NodeJS.ProcessEnv = process.env): SlskdChildEnv => {
  validateSlskdEnv(input);
  const env: SlskdChildEnv = {};
  for (const [key, value] of Object.entries(base)) {
    // Electron passes its own flags to children; the server child already strips them the same way.
    if (value === undefined) continue;
    if (key.startsWith("ELECTRON_")) continue;
    env[key] = value;
  }
  env["SLSKD_SLSK_USERNAME"] = input.username.trim();
  env["SLSKD_SLSK_PASSWORD"] = input.password;
  env["SLSKD_API_KEY"] = input.apiKey.trim();
  // The host-side names (SLSKD_DOWNLOADS_HOST_DIR) exist only for Docker's bind mounts; a native process reads the
  // plain keys. Verified against slskd 0.26.2: DIR binds, HOST_DIR is ignored.
  env["SLSKD_DOWNLOADS_DIR"] = input.downloadsDir;
  env["SLSKD_INCOMPLETE_DIR"] = input.incompleteDir;
  env["SLSKD_HTTP_PORT"] = String(SLSKD_HTTP_PORT);
  env["SLSKD_HTTPS_PORT"] = String(SLSKD_HTTPS_PORT);
  env["SLSKD_SLSK_LISTEN_PORT"] = String(SLSKD_LISTEN_PORT);
  // The app writes its own covers and tags; slskd's remote file management is not used and its API surface is
  // readwrite-only.
  env["SLSKD_REMOTE_FILE_MANAGEMENT"] = "false";
  return env;
};

// slskd's own message when a folder is on a volume the process may not touch. It is specific enough to act on,
// unlike a generic startup failure, so callers surface it verbatim.
export const SLSKD_NOT_WRITEABLE = "is not writeable";

export const slskdRefusedFolders = (stderr: string): string[] =>
  stderr
    .split(/\r?\n/)
    .filter((line) => line.includes(SLSKD_NOT_WRITEABLE))
    .map((line) => line.trim());
