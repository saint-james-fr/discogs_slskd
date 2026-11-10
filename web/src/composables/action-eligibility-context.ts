import type { ComputedRef, InjectionKey } from "vue";

import type { ReleaseListItem } from "../../../src/releases/list-releases.ts";
import {
  emptyPendingByKind,
  partitionReleaseIdsForAction,
  releaseActionEligibility,
  type ActionEligibilityContext,
  type ActionEligibilityInput,
  type ActionEligibilityResult,
  type PartitionedEligibility,
  type ReleaseActionKind,
} from "../../../src/releases/action-eligibility.ts";
import type { WorkQueueSnapshot } from "../api.ts";

export type ActionEligibilitySurface = {
  pendingByKind: ActionEligibilityContext["pendingByKind"];
  onHandlingView: boolean;
};

export const actionEligibilityKey: InjectionKey<ComputedRef<ActionEligibilitySurface>> =
  Symbol("actionEligibility");

export const pendingFromWorkQueue = (workQueue: WorkQueueSnapshot): ActionEligibilityContext["pendingByKind"] =>
  workQueue.bulk.pendingByKind ?? emptyPendingByKind();

export const inputFromListItem = (item: ReleaseListItem): ActionEligibilityInput => ({
  releaseId: item.releaseId,
  status: item.status,
  hasCandidates: item.hasCandidates,
  autoRetryCount: item.autoRetryCount,
  inCollection: true,
});

export const rowKindToAction = (kind: ReleaseListItem["next"]["kind"]): ReleaseActionKind | null => {
  switch (kind) {
    case "hunt":
    case "hunt_again":
    case "fix_terms":
      return "manual_hunt";
    case "try_peer":
      return "retry";
    case "take_copy":
    case "take_anyway":
      return "download_best";
    default:
      return null;
  }
};

export const eligibilityForItem = (
  item: ReleaseListItem,
  action: ReleaseActionKind,
  surface: ActionEligibilitySurface,
): ActionEligibilityResult =>
  releaseActionEligibility(inputFromListItem(item), action, { pendingByKind: surface.pendingByKind }, {
    onHandlingView: surface.onHandlingView,
  });

export const itemsById = (items: ReleaseListItem[]): Map<number, ReleaseListItem> =>
  new Map(items.map((item) => [item.releaseId, item]));

export const partitionItems = (
  items: ReleaseListItem[],
  action: ReleaseActionKind,
  surface: ActionEligibilitySurface,
): PartitionedEligibility =>
  partitionSelectedReleases(
    items.map((item) => item.releaseId),
    itemsById(items),
    action,
    surface,
  );

export const emptyPartition = (): PartitionedEligibility => ({ eligible: [], blocked: [] });

export const partitionWithSurface = (
  items: ReleaseListItem[],
  action: ReleaseActionKind,
  surface: ComputedRef<ActionEligibilitySurface> | null,
): PartitionedEligibility => {
  if (surface === null) {
    return { eligible: items.map((item) => item.releaseId), blocked: [] };
  }
  return partitionItems(items, action, surface.value);
};

export const laneActionLabel = (verb: string, partition: PartitionedEligibility): string => {
  const eligible = partition.eligible.length;
  const blocked = partition.blocked.length;
  if (eligible === 0 && blocked === 0) return verb;
  if (blocked > 0) return `${verb} (${eligible}, ${blocked} busy)`;
  return `${verb} (${eligible})`;
};

export const partitionSelectedReleases = (
  releaseIds: number[],
  itemsById: Map<number, ReleaseListItem>,
  action: ReleaseActionKind,
  surface: ActionEligibilitySurface,
) => {
  const releases = new Map<number, ActionEligibilityInput>();
  for (const releaseId of releaseIds) {
    const item = itemsById.get(releaseId);
    if (item === undefined) continue;
    releases.set(releaseId, inputFromListItem(item));
  }
  return partitionReleaseIdsForAction(releases, releaseIds, action, { pendingByKind: surface.pendingByKind }, {
    onHandlingView: surface.onHandlingView,
  });
};
