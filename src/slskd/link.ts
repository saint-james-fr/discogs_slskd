import type { SlskdClient } from "./client.ts";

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
