import { userFacingFailure } from "../releases/failure-reason.ts";

// What the HTTP API returns in { error: ... }. The web runs these through errorMessageFor too, but the JSON should
// already read like the rest of the product.
export const API_ERROR = {
  soulseekNotConfigured: "Soulseek is not set up yet. Open Settings and finish Connections.",
  discogsNotConfigured: "Discogs is not connected yet. Add your username and token in Settings.",
  releaseNotFound: "That release is not in your collection.",
  libraryFolderNotSet: "No library folder is set. Choose one in Settings.",
  batchNotFound: "That hunt batch is no longer here.",
  batchNotQueued: "Only a hunt that is still waiting can be cancelled.",
  noFilterMatches: "No release matches what you asked for.",
  searchTooShort: (max: number): string => `Search terms must be between 1 and ${max} characters.`,
} as const;

export const apiErrorOf = (error: unknown, fallback: string): string => {
  if (error instanceof Error) return userFacingFailure(error.message);
  return fallback;
};
