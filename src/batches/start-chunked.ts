import type { BatchRunner, StartBatchResult } from "./batch-runner.ts";

export const MAX_BATCH_CHUNK = 2000;

const chunkReleaseIds = (ids: number[], chunkSize: number): number[][] => {
  const chunks: number[][] = [];
  for (let index = 0; index < ids.length; index += chunkSize) {
    chunks.push(ids.slice(index, index + chunkSize));
  }
  return chunks;
};

const mergeStartBatchResults = (results: StartBatchResult[]): StartBatchResult => {
  const skipped = results.flatMap((result) => result.skipped);
  const started = results.filter((result): result is Extract<StartBatchResult, { kind: "started" }> => result.kind === "started");
  const first = started[0];
  if (first === undefined) {
    return { kind: "nothing_eligible", skipped };
  }
  return {
    kind: "started",
    batchId: first.batchId,
    accepted: started.flatMap((result) => result.accepted),
    skipped,
    batchesAhead: first.batchesAhead,
  };
};

export const startBatchesChunked = (runner: BatchRunner, releaseIds: number[], chunkSize = MAX_BATCH_CHUNK): StartBatchResult => {
  if (releaseIds.length === 0) {
    return { kind: "nothing_eligible", skipped: [] };
  }
  const chunks = chunkReleaseIds(releaseIds, chunkSize);
  return mergeStartBatchResults(chunks.map((chunk) => runner.start(chunk)));
};
