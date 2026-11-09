import type { DatabaseSync } from "node:sqlite";

import { RELEASE_STATUS } from "../db/schema.ts";
import { logActivity } from "../monitor/activity-log.ts";
import type { DownloadService } from "./download-service.ts";
import { DownloadError } from "./queue-downloads.ts";

export type CancelAllDownloadsResult = {
  attempted: number;
  succeeded: number;
  filesCancelled: number;
  failures: { releaseId: number; message: string }[];
};

export const cancelAllActiveDownloads = async (
  db: DatabaseSync,
  downloads: DownloadService,
): Promise<CancelAllDownloadsResult> => {
  const rows = db
    .prepare(
      `SELECT release_id FROM releases WHERE in_collection = 1 AND status IN (?, ?) ORDER BY release_id`,
    )
    .all(RELEASE_STATUS.queued, RELEASE_STATUS.downloading) as { release_id: number }[];

  let filesCancelled = 0;
  let succeeded = 0;
  const failures: CancelAllDownloadsResult["failures"] = [];

  for (const row of rows) {
    try {
      const result = await downloads.cancel(row.release_id);
      filesCancelled += result.cancelled;
      succeeded += 1;
    } catch (error) {
      const message =
        error instanceof DownloadError
          ? error.message
          : error instanceof Error
            ? error.message
            : "Unknown error";
      failures.push({ releaseId: row.release_id, message });
    }
  }

  if (succeeded > 0) {
    logActivity(db, {
      level: "warn",
      scope: "download",
      releaseId: null,
      message: `Cancelled active downloads on ${succeeded} ${succeeded === 1 ? "release" : "releases"} (${filesCancelled} ${filesCancelled === 1 ? "file" : "files"}).`,
    });
  }

  return {
    attempted: rows.length,
    succeeded,
    filesCancelled,
    failures,
  };
};
