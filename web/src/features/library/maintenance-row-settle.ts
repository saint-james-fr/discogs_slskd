import type { DuplicateDto, HealthRowDto } from "@/shared/ipc";

export const ROW_SETTLE_MS = import.meta.env.MODE === "test" ? 0 : 2_200;

export const auditRowKey = (row: HealthRowDto): string =>
  `${String(row.release)}:${row.position}:${row.class}`;

export const missingRowKey = (path: string): string => `missing:${path}`;

export const untrackedRowKey = (path: string): string => `untracked:${path}`;

export const orphanRowKey = (folder: string): string => `orphan:${folder}`;

export const dupeGroupRowKey = (group: DuplicateDto): string =>
  `dupe:${String(group.release)}:${group.title}`;
