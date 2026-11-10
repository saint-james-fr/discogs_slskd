import type { BulkJobKind, BulkPendingByKind } from "../bulk/bulk-work-runner.ts";
import { RELEASE_STATUS, type ReleaseStatus } from "../db/schema.ts";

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
  reason: string | null;
};

const humanStatus = (status: ReleaseStatus): string => {
  switch (status) {
    case RELEASE_STATUS.search_queued:
      return "Search queued";
    case RELEASE_STATUS.searching:
      return "Searching";
    case RELEASE_STATUS.queued:
      return "Queued for download";
    case RELEASE_STATUS.downloading:
      return "Downloading";
    default:
      return `Status is ${status}`;
  }
};

const busyReason = (status: ReleaseStatus, autoRetryCount: number | undefined, onHandling: boolean): string => {
  const base = humanStatus(status);
  if (onHandling && status === RELEASE_STATUS.search_queued && (autoRetryCount ?? 0) > 0) {
    return `${base} (auto)`;
  }
  return base;
};

const isPendingBulk = (ctx: ActionEligibilityContext, releaseId: number, kind: BulkJobKind): boolean =>
  ctx.pendingByKind[kind].includes(releaseId);

export const releaseActionEligibility = (
  input: ActionEligibilityInput,
  action: ReleaseActionKind,
  ctx: ActionEligibilityContext,
  options?: { onHandlingView?: boolean },
): ActionEligibilityResult => {
  if (input.inCollection === false) {
    return { allowed: false, reason: "Not in the collection." };
  }

  if (isPendingBulk(ctx, input.releaseId, "retry") && (action === "retry" || action === "hunt")) {
    return { allowed: false, reason: "In bulk retry." };
  }

  if (isPendingBulk(ctx, input.releaseId, "download_best") && action === "download_best") {
    return { allowed: false, reason: "In bulk download queue." };
  }

  if (RELEASE_BUSY_STATUSES.includes(input.status)) {
    return {
      allowed: false,
      reason: busyReason(input.status, input.autoRetryCount, options?.onHandlingView === true),
    };
  }

  switch (action) {
    case "hunt":
      if (!SEARCHABLE_STATUSES.includes(input.status)) {
        return { allowed: false, reason: `Status is ${input.status}` };
      }
      return { allowed: true, reason: null };
    case "manual_hunt":
      return { allowed: true, reason: null };
    case "retry":
      if (input.status !== RELEASE_STATUS.failed && input.status !== RELEASE_STATUS.no_good_match) {
        return { allowed: false, reason: `Status is ${input.status}` };
      }
      return { allowed: true, reason: null };
    case "download_best":
      if (input.status !== RELEASE_STATUS.candidates_found) {
        return { allowed: false, reason: `Status is ${input.status}` };
      }
      if (input.hasCandidates === false) {
        return { allowed: false, reason: "No candidates in the latest search." };
      }
      return { allowed: true, reason: null };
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
