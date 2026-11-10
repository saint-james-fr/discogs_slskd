import type { BulkJobKind, BulkPendingByKind } from "../bulk/bulk-work-runner.ts";
import { RELEASE_STATUS, type ReleaseStatus } from "../db/schema.ts";
import { BLOCK_REASON, blockReasonSentence, busyBlockReason, type BlockReason } from "./reason-labels.ts";

export const RELEASE_BUSY_STATUSES: readonly ReleaseStatus[] = [
  RELEASE_STATUS.search_queued,
  RELEASE_STATUS.searching,
  RELEASE_STATUS.queued,
  RELEASE_STATUS.downloading,
];

export const SEARCHABLE_STATUSES: readonly ReleaseStatus[] = [
  RELEASE_STATUS.not_searched,
  RELEASE_STATUS.candidates_found,
  RELEASE_STATUS.no_good_match,
  RELEASE_STATUS.failed,
];

export type ReleaseActionKind = "hunt" | "manual_hunt" | "retry" | "download_best";

export type ActionEligibilityContext = {
  pendingByKind: BulkPendingByKind;
};

export type ActionEligibilityInput = {
  releaseId: number;
  status: ReleaseStatus;
  hasCandidates?: boolean;
  autoRetryCount?: number;
  inCollection?: boolean;
};

export type ActionEligibilityResult = {
  allowed: boolean;
  /** The sentence to show. Null when allowed. */
  reason: string | null;
  /** The same reason as a stable key, for callers that need to branch rather than display. */
  reasonKey: BlockReason | null;
};

const refuse = (reasonKey: BlockReason): ActionEligibilityResult => ({
  allowed: false,
  reason: blockReasonSentence(reasonKey),
  reasonKey,
});

const allow = (): ActionEligibilityResult => ({ allowed: true, reason: null, reasonKey: null });

const isPendingBulk = (ctx: ActionEligibilityContext, releaseId: number, kind: BulkJobKind): boolean =>
  ctx.pendingByKind[kind].includes(releaseId);

export const releaseActionEligibility = (
  input: ActionEligibilityInput,
  action: ReleaseActionKind,
  ctx: ActionEligibilityContext,
  options?: { onHandlingView?: boolean },
): ActionEligibilityResult => {
  if (input.inCollection === false) return refuse(BLOCK_REASON.not_in_collection);

  if (isPendingBulk(ctx, input.releaseId, "retry") && (action === "retry" || action === "hunt")) {
    return refuse(BLOCK_REASON.in_bulk_retry);
  }

  if (isPendingBulk(ctx, input.releaseId, "download_best") && action === "download_best") {
    return refuse(BLOCK_REASON.in_bulk_download);
  }

  if (RELEASE_BUSY_STATUSES.includes(input.status)) {
    const busy = busyBlockReason(input.status, input.autoRetryCount, options?.onHandlingView === true);
    return refuse(busy ?? BLOCK_REASON.not_huntable);
  }

  switch (action) {
    case "hunt":
      if (!SEARCHABLE_STATUSES.includes(input.status)) return refuse(BLOCK_REASON.cannot_hunt_in_library);
      return allow();
    case "manual_hunt":
      return allow();
    case "retry":
      if (input.status !== RELEASE_STATUS.failed && input.status !== RELEASE_STATUS.no_good_match) {
        return refuse(BLOCK_REASON.nothing_stopped);
      }
      return allow();
    case "download_best":
      if (input.status !== RELEASE_STATUS.candidates_found) {
        return refuse(BLOCK_REASON.wait_for_sources);
      }
      if (input.hasCandidates === false) {
        return refuse(BLOCK_REASON.wait_for_sources);
      }
      return allow();
    default: {
      const _exhaustive: never = action;
      throw new Error(`Unexpected action: ${JSON.stringify(_exhaustive)}`);
    }
  }
};

export type PartitionedEligibility = {
  eligible: number[];
  blocked: { releaseId: number; reason: string }[];
};

export const partitionReleaseIdsForAction = (
  releases: Map<number, ActionEligibilityInput>,
  releaseIds: number[],
  action: ReleaseActionKind,
  ctx: ActionEligibilityContext,
  options?: { onHandlingView?: boolean },
): PartitionedEligibility => {
  const eligible: number[] = [];
  const blocked: { releaseId: number; reason: string }[] = [];
  const seen = new Set<number>();
  for (const releaseId of releaseIds) {
    if (seen.has(releaseId)) continue;
    seen.add(releaseId);
    const input = releases.get(releaseId);
    if (input === undefined) {
      blocked.push({ releaseId, reason: "Not in the collection." });
      continue;
    }
    const result = releaseActionEligibility(input, action, ctx, options);
    if (result.allowed) eligible.push(releaseId);
    else blocked.push({ releaseId, reason: result.reason ?? "Not eligible." });
  }
  return { eligible, blocked };
};

export const emptyPendingByKind = (): BulkPendingByKind => ({
  retry: [],
  download_best: [],
});
