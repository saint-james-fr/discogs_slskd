import { describe, expect, it } from "vitest";

import { RELEASE_STATUS } from "../src/db/schema.ts";
import {
  emptyPendingByKind,
  partitionReleaseIdsForAction,
  releaseActionEligibility,
  type ActionEligibilityInput,
} from "../src/releases/action-eligibility.ts";

const ctx = (retry: number[] = [], downloadBest: number[] = []) => ({
  pendingByKind: { retry, download_best: downloadBest },
});

const base = (overrides: Partial<ActionEligibilityInput> = {}): ActionEligibilityInput => ({
  releaseId: 1,
  status: RELEASE_STATUS.failed,
  inCollection: true,
  ...overrides,
});

describe("releaseActionEligibility", () => {
  it("blocks busy statuses for retry", () => {
    const result = releaseActionEligibility(
      base({ status: RELEASE_STATUS.downloading }),
      "retry",
      ctx(),
    );
    expect(result.allowed).toBe(false);
    expect(result.reasonKey).toBe("busy_downloading");
    expect(result.reason).toBe("Downloading now.");
  });

  it("blocks bulk pending retry", () => {
    const result = releaseActionEligibility(base(), "retry", ctx([1], []));
    expect(result.allowed).toBe(false);
    expect(result.reasonKey).toBe("in_bulk_retry");
    expect(result.reason).toBe("Already waiting in a bulk retry.");
  });

  it("allows failed retry when idle", () => {
    expect(releaseActionEligibility(base(), "retry", ctx()).allowed).toBe(true);
  });

  it("marks auto search queued on handling view", () => {
    const result = releaseActionEligibility(
      base({ status: RELEASE_STATUS.search_queued, autoRetryCount: 2 }),
      "retry",
      ctx(),
      { onHandlingView: true },
    );
    expect(result.allowed).toBe(false);
    expect(result.reasonKey).toBe("busy_search_queued_auto");
    expect(result.reason).toBe("Queued for search, by auto-hunt.");
  });

  it("partitions selection", () => {
    const releases = new Map<number, ActionEligibilityInput>([
      [1, base({ releaseId: 1 })],
      [2, base({ releaseId: 2, status: RELEASE_STATUS.downloading })],
      [3, base({ releaseId: 3 })],
    ]);
    const { eligible, blocked } = partitionReleaseIdsForAction(
      releases,
      [1, 2, 3, 3],
      "retry",
      ctx(),
    );
    expect(eligible).toEqual([1, 3]);
    expect(blocked).toHaveLength(1);
    expect(blocked[0]?.releaseId).toBe(2);
  });
});

describe("emptyPendingByKind", () => {
  it("starts empty", () => {
    expect(emptyPendingByKind()).toEqual({ retry: [], download_best: [] });
  });
});
