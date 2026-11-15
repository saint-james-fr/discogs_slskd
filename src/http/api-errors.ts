import { userFacingFailure } from "../releases/failure-reason.ts";

// What the HTTP API returns in { error: ... }. The web runs these through errorMessageFor too, but the JSON should
// already read like the rest of the product.
export const API_ERROR = {
  soulseekNotConfigured: "Soulseek is not set up yet. Open Settings and finish Connections.",
  discogsNotConfigured: "Discogs is not connected yet. Add your username and token in Settings.",
  releaseNotFound: "That release is not in your collection.",
  activityNotFound: "That log entry is no longer here.",
  libraryFolderNotSet: "No library folder is set. Choose one in Settings.",
  batchNotFound: "That hunt batch is no longer here.",
  batchNotQueued: "Only a hunt that is still waiting can be cancelled.",
  noFilterMatches: "No release matches what you asked for.",
  releaseSelectionInvalid: "Choose at least one release from your collection.",
  discogsUnavailable: "Could not reach Discogs.",
  downloadActionFailed: "That download could not be started.",
  searchQueryNotText: "Type what to search for.",
  invalidMatchMode: "Choose strict or loose matching.",
  invalidCatalogSignal: "Turn catalog matching on or off.",
  invalidTierOrder: "Include every quality tier once, in your preferred order.",
  invalidQualityTier: "Choose a quality tier from the list, or turn the floor off.",
  pageSizeInvalid: (sizes: readonly number[]): string => `Choose a page size: ${sizes.join(", ")}.`,
  autoRetryMinutesInvalid: (min: number, max: number): string =>
    `Retry delay must be a whole number of minutes between ${min} and ${max}.`,
  diskReserveInvalid: (min: number, max: number): string => `Keep between ${min} and ${max} GB of free disk space.`,
  invalidLibraryFolder: "Enter a folder path.",
  invalidDownloadsFolder: "Enter the downloads folder path.",
  invalidIncompleteFolder: "Enter the incomplete downloads folder path.",
  discogsCredentialsShape: "Enter a Discogs username and token.",
  releaseFolderMissing: "That folder is not on disk.",
  invalidSearchMode: "Choose how to search: pick a release, search Discogs, or type a query.",
  invalidDownloadPicks: "Choose which files to download.",
  invalidAutoRetryShape: "Retry settings are incomplete.",
  invalidAutoRetryEnabled: "Turn auto-retry on or off.",
  invalidDiskGuardShape: "Disk space settings are incomplete.",
  invalidDiskGuardEnabled: "Turn the disk space guard on or off.",
  invalidSetupPreferences: "Check your setup choices and try again.",
  invalidCoverApplyFlag: "Choose whether to apply changes or preview only.",
  invalidBatchFilter: "That hunt filter is not valid.",
  autoHuntFilterWhileOn: "Turn auto hunt off before changing the filter.",
  invalidAutoHuntShape: "Auto hunt settings are incomplete.",
  invalidGapScoutShape: "Still missing settings are incomplete.",
  invalidTransferSettingsShape: "Transfer timeout settings are incomplete.",
  invalidSearchTuningShape: "Search limit settings are incomplete.",
  invalidStatusFilter: "That status filter is not recognized.",
  invalidLaneFilter: "That lane is not recognized.",
  invalidListSort: "That sort order is not recognized.",
  invalidListLetter: "Browse by A–Z or # only.",
  invalidDownloadFiles: "Choose which files to download.",
  searchTooShort: (max: number): string => `Search terms must be between 1 and ${max} characters.`,
  searchTooLong: (max: number): string => `Search can be at most ${max} characters.`,
} as const;

export const apiErrorOf = (error: unknown, fallback: string): string => {
  if (error instanceof Error) return userFacingFailure(error.message);
  return fallback;
};
