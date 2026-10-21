import type { DatabaseSync } from "node:sqlite";

import type { SlskdClient } from "../slskd/client.ts";
import type { TransferTimeouts } from "./transfer-progress.ts";

export type DownloadDeps = {
  db: DatabaseSync;
  client: SlskdClient;
  // slskd's download directory on this machine. Files land in <downloadsDir>/<staging_dir>/.
  downloadsDir: string;
  libraryDir: string;
  // Defaults to DEFAULT_TRANSFER_TIMEOUTS. Tests shorten them.
  timeouts?: TransferTimeouts;
};
