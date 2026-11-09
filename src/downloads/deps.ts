import type { DatabaseSync } from "node:sqlite";

import type { SlskdClient } from "../slskd/client.ts";
import type { ClockStore } from "./clock-store.ts";
import type { FreeSpaceReader } from "./disk-guard.ts";
import type { TelemetryStore } from "./telemetry-store.ts";
import type { TransferTimeouts } from "./transfer-progress.ts";

export type DownloadDeps = {
  db: DatabaseSync;
  client: SlskdClient;
  // Live progress per download (KTD5). Null from a read means Redis is down, so progress and stall checks pause.
  telemetry: TelemetryStore;
  // Offline peer memory (R1). Without it no peer is ever skipped, and the app behaves as it did before U3.
  clock?: ClockStore;
  // slskd's download directory on this machine. Files land in <downloadsDir>/<staging_dir>/.
  downloadsDir: string;
  // slskd's incomplete directory on this machine. A cancelled transfer's partial file is removed from
  // <incompleteDir>/<username>/. Without it, a partial is left in place.
  incompleteDir?: string;
  libraryDir: string;
  // Defaults to DEFAULT_TRANSFER_TIMEOUTS. Tests shorten them.
  timeouts?: TransferTimeouts;
  // How long a queued file waits before a hedge is sent to a second source. Defaults to HEDGE_AFTER_MS.
  hedgeAfterMs?: number;
  // Free space per volume. Defaults to statfs on the real folders; tests inject a fixed answer.
  freeSpace?: FreeSpaceReader;
};
