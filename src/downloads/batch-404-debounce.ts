// slskd can return 404 for a batch briefly after a restart. One miss must not fail every row in the batch.

export const BATCH_404_FAIL_AFTER = 3;

const misses = new Map<string, number>();

export const batch404ShouldFail = (batchId: string): boolean => {
  const next = (misses.get(batchId) ?? 0) + 1;
  misses.set(batchId, next);
  return next >= BATCH_404_FAIL_AFTER;
};

export const clearBatch404 = (batchId: string): void => {
  misses.delete(batchId);
};

export const resetBatch404DebounceForTests = (): void => {
  misses.clear();
};
