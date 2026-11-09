// What the HTTP API returns in { error: ... }. The web runs these through userFacingFailure too, but the JSON should
// already read like the rest of the product.
export const API_ERROR = {
  soulseekNotConfigured: "Soulseek is not set up yet. Open Settings and finish Connections.",
  discogsNotConfigured: "Discogs is not connected yet. Add your username and token in Settings.",
  releaseNotFound: "That release is not in your collection.",
  libraryFolderNotSet: "No library folder is set. Choose one in Settings.",
} as const;
