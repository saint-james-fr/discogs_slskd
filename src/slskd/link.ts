import type { SlskdConnection } from "../config.ts";
import type { SlskdClient } from "./client.ts";

export type SlskdLinkStatus = {
  reachable: boolean;
  loggedIn: boolean;
  connecting: boolean;
  state: string;
};

type SlskdServerBody = {
  isConnected?: boolean;
  isLoggedIn?: boolean;
  isLoggingIn?: boolean;
  isConnecting?: boolean;
  isTransitioning?: boolean;
  state?: string;
};

const statusFromServerBody = (body: SlskdServerBody): Pick<SlskdLinkStatus, "loggedIn" | "connecting" | "state"> => {
  const state = body.state ?? "unknown";
  const loggedIn = body.isConnected === true && body.isLoggedIn === true;
  const connecting =
    body.isLoggingIn === true ||
    body.isConnecting === true ||
    (body.isTransitioning === true && state !== "Disconnecting" && !loggedIn);
  return { loggedIn, connecting, state };
};

// Polls slskd's /api/v0/server. HTTP 200 with loggedIn false still counts as reachable: the engine is up but
// Soulseek is not signed in.
export const fetchSlskdLinkStatus = async (
  connection: SlskdConnection,
  options?: { attempts?: number; gapMs?: number; timeoutMs?: number; fetchFn?: typeof fetch },
): Promise<SlskdLinkStatus> => {
  const attempts = options?.attempts ?? 1;
  const gapMs = options?.gapMs ?? 0;
  const timeoutMs = options?.timeoutMs ?? 5_000;
  const fetchFn = options?.fetchFn ?? fetch;
  const url = `${connection.baseUrl.replace(/\/$/, "")}/api/v0/server`;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetchFn(url, {
        headers: { "X-API-Key": connection.apiKey },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        if (attempt + 1 < attempts) {
          await new Promise((resolve) => setTimeout(resolve, gapMs));
          continue;
        }
        return { reachable: false, loggedIn: false, connecting: false, state: `http-${response.status}` };
      }
      const body = (await response.json()) as SlskdServerBody;
      return { reachable: true, ...statusFromServerBody(body) };
    } catch {
      if (attempt + 1 < attempts) {
        await new Promise((resolve) => setTimeout(resolve, gapMs));
        continue;
      }
    }
  }
  return { reachable: false, loggedIn: false, connecting: false, state: "unreachable" };
};

// The app's link to slskd works when slskd answers and both the Soulseek connection and the login are up (KTD3).
// Any error, or a 5xx, counts as down. A login that dropped counts as down too.
export const isSlskdLinkUp = async (client: SlskdClient): Promise<boolean> => {
  try {
    const server = await client.getServer();
    return server.isConnected && server.isLoggedIn;
  } catch {
    return false;
  }
};

// A dead engine reports itself two ways: nothing listening ("fetch failed") or slskd's own 500 "the server connection
// must be connected and logged in". To a caller both mean the same thing — no search can run right now — so a release
// that failed to search is not a failed release. Marking it failed tells the user a peer refused them, which never
// happened: one slskd crash at 03:46 marked 772 releases failed in 85 seconds that way.
const LINK_DOWN_PATTERNS = [
  "fetch failed",
  "econnrefused",
  "econnreset",
  "not connected",
  "must be connected",
  "logging in",
  "logged in",
  "unreachable",
];

export const isLinkDownError = (error: unknown): boolean => {
  const text = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return LINK_DOWN_PATTERNS.some((pattern) => text.includes(pattern));
};
