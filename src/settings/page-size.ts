import type { DatabaseSync } from "node:sqlite";

import { readSetting, writeSetting } from "./store.ts";

// Releases shown per page in the Collection and Downloads lists. Chosen in Settings.
export const PAGE_SIZES = [25, 50, 100, 200] as const;
export type PageSize = (typeof PAGE_SIZES)[number];
export const DEFAULT_PAGE_SIZE: PageSize = 100;

export const isPageSize = (value: unknown): value is PageSize =>
  (PAGE_SIZES as readonly unknown[]).includes(value);

export const loadPageSize = (db: DatabaseSync): PageSize => {
  const parsed = Number(readSetting(db, "page_size"));
  return isPageSize(parsed) ? parsed : DEFAULT_PAGE_SIZE;
};

export const savePageSize = (db: DatabaseSync, pageSize: PageSize): void => {
  writeSetting(db, "page_size", String(pageSize));
};
