// Shapes confirmed against the slskd 0.26 swagger and a real search (see docs/plans/slskd-api-notes.md).

export type SlskdFile = {
  filename: string;
  size: number;
  extension: string;
  bitRate: number | null;
  bitDepth: number | null;
  sampleRate: number | null;
  length: number | null;
  isLocked: boolean;
};

export type SlskdSearchResponse = {
  username: string;
  token: number;
  files: SlskdFile[];
  lockedFiles: SlskdFile[];
  hasFreeUploadSlot: boolean;
  queueLength: number;
  uploadSpeed: number;
};

export type SlskdSearchState = {
  id: string;
  state: string;
  isComplete: boolean;
  responseCount: number;
  fileCount: number;
  lockedFileCount: number;
};

// Download batches. slskd's batch endpoint takes one username and a file list, and writes
// the files to `destination` under its download directory.
export type SlskdTransfer = {
  id: string;
  batchId: string | null;
  username: string;
  filename: string;
  size: number;
  // slskd joins flags with commas, for example "Completed, Succeeded" or "InProgress".
  state: string;
  bytesTransferred: number;
  percentComplete: number;
  exception: { message?: string } | null;
};

export type SlskdBatch = {
  id: string;
  username: string;
  createdAt: string;
  transfers: SlskdTransfer[];
  options: { destination: string | null; externalId: string | null } | null;
};

export type EnqueueBatchRequest = {
  id: string;
  username: string;
  files: { filename: string; size: number }[];
  options: { destination: string; externalId: string };
};

// GET /api/v0/server. The app's link check: isConnected and isLoggedIn must both be true.
export type SlskdServer = {
  isConnected: boolean;
  isLoggedIn: boolean;
  state: string;
};

export type EnqueueBatchResponse = {
  batch: SlskdBatch;
  failures: { filename: string | null; message: string | null }[] | null;
};
