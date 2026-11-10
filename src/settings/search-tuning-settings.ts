import type { DatabaseSync } from "node:sqlite";

import { readSetting, writeSetting } from "./store.ts";

// slskd stops answering past this many peers. 100 was low enough that a common title (an album name many people
// share) hit the cap and dropped answers before matching could see them.
export const DEFAULT_SEARCH_RESPONSE_LIMIT = 250;
export const DEFAULT_SEARCH_FILE_LIMIT = 10_000;
export const MIN_SEARCH_RESPONSE_LIMIT = 25;
export const MAX_SEARCH_RESPONSE_LIMIT = 2_000;
export const MIN_SEARCH_FILE_LIMIT = 100;
export const MAX_SEARCH_FILE_LIMIT = 50_000;

export type SearchTuningSettings = {
  responseLimit: number;
  fileLimit: number;
};

const readLimit = (value: string | null, fallback: number, min: number, max: number): number => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
};

export const loadSearchTuningSettings = (db: DatabaseSync): SearchTuningSettings => ({
  responseLimit: readLimit(
    readSetting(db, "search_response_limit"),
    DEFAULT_SEARCH_RESPONSE_LIMIT,
    MIN_SEARCH_RESPONSE_LIMIT,
    MAX_SEARCH_RESPONSE_LIMIT,
  ),
  fileLimit: readLimit(
    readSetting(db, "search_file_limit"),
    DEFAULT_SEARCH_FILE_LIMIT,
    MIN_SEARCH_FILE_LIMIT,
    MAX_SEARCH_FILE_LIMIT,
  ),
});

export const saveSearchTuningSettings = (
  db: DatabaseSync,
  patch: Partial<SearchTuningSettings>,
): SearchTuningSettings => {
  if (patch.responseLimit !== undefined) {
    if (
      !Number.isInteger(patch.responseLimit) ||
      patch.responseLimit < MIN_SEARCH_RESPONSE_LIMIT ||
      patch.responseLimit > MAX_SEARCH_RESPONSE_LIMIT
    ) {
      throw new Error(
        `responseLimit must be an integer from ${MIN_SEARCH_RESPONSE_LIMIT} to ${MAX_SEARCH_RESPONSE_LIMIT}.`,
      );
    }
    writeSetting(db, "search_response_limit", String(patch.responseLimit));
  }
  if (patch.fileLimit !== undefined) {
    if (
      !Number.isInteger(patch.fileLimit) ||
      patch.fileLimit < MIN_SEARCH_FILE_LIMIT ||
      patch.fileLimit > MAX_SEARCH_FILE_LIMIT
    ) {
      throw new Error(`fileLimit must be an integer from ${MIN_SEARCH_FILE_LIMIT} to ${MAX_SEARCH_FILE_LIMIT}.`);
    }
    writeSetting(db, "search_file_limit", String(patch.fileLimit));
  }
  return loadSearchTuningSettings(db);
};
