import type { DatabaseSync } from "node:sqlite";

// Releases shown per page in the Collection and Downloads lists. Chosen in Settings.
export const PAGE_SIZES = [25, 50, 100, 200] as const;
export type PageSize = (typeof PAGE_SIZES)[number];
export const DEFAULT_PAGE_SIZE: PageSize = 100;

export const isPageSize = (value: unknown): value is PageSize =>
  (PAGE_SIZES as readonly unknown[]).includes(value);

export const loadPageSize = (db: DatabaseSync): PageSize => {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'page_size'").get() as
    | { value: string }
    | undefined;
  const parsed = Number(row?.value);
  return isPageSize(parsed) ? parsed : DEFAULT_PAGE_SIZE;
};

export const savePageSize = (db: DatabaseSync, pageSize: PageSize): void => {
  db.prepare(
    "INSERT INTO settings (key, value) VALUES ('page_size', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(String(pageSize));
};
