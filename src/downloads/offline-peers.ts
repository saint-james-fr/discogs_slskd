import { loadOfflineSkipMinutes } from "../settings/offline-skip-settings.ts";
import { SlskdError } from "../slskd/client.ts";
import type { ClockStore } from "./clock-store.ts";
import type { DownloadDeps } from "./deps.ts";

// slskd's answer for a peer that is not connected: HTTP 404, body "User <name> appears to be offline" (confirmed live).
const OFFLINE_TEXT = "appears to be offline";

// Every error_message of a file whose peer is offline starts with this, so other code can tell offline from other failures.
export const OFFLINE_ERROR_PREFIX = "Peer offline";

export const isOfflineMessage = (message: string): boolean => message.includes(OFFLINE_TEXT);

export const isOfflineError = (error: unknown): boolean =>
  error instanceof SlskdError && error.status === 404 && isOfflineMessage(error.message);

export const offlineErrorMessage = (username: string): string => `${OFFLINE_ERROR_PREFIX}: ${username} ${OFFLINE_TEXT}`;

export const isOfflineFailure = (errorMessage: string | null): boolean =>
  errorMessage !== null && errorMessage.startsWith(OFFLINE_ERROR_PREFIX);

// Remaining skip time for each of the given peers that is skipped now. Peers not skipped are left out.
export const skippedPeersAmong = async (
  clock: ClockStore | undefined,
  usernames: string[],
): Promise<Map<string, number>> => {
  const skipped = new Map<string, number>();
  if (clock === undefined) return skipped;
  const unique = [...new Set(usernames)];
  const remaining = await Promise.all(unique.map((username) => clock.remainingSkipMs(username)));
  unique.forEach((username, index) => {
    const ms = remaining[index] ?? 0;
    if (ms > 0) skipped.set(username, ms);
  });
  return skipped;
};

// Skips a peer that answered offline, for the window in settings. With Redis down the store logs it and nothing is stored.
export const skipOfflinePeer = async (deps: DownloadDeps, username: string): Promise<void> => {
  await deps.clock?.skipPeer(username, loadOfflineSkipMinutes(deps.db) * 60_000);
};

// "3 min" for a remaining time. Rounds up, so a skip never reads as already over.
export const formatMinutes = (ms: number): string => `${Math.max(1, Math.ceil(ms / 60_000))} min`;
