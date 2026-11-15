import type { DatabaseSync } from "node:sqlite";

import { gapQueuePlanOf, type GapQueuePlan } from "./gap-queue.ts";

export type GapReadiness = {
  gapCount: number;
  missingOnNetwork: number;
  queueableAboveFloor: number;
  belowFloorOnly: number;
  fullyReady: boolean;
};

export type GapQueueFilePick = { position: string; fileId: number };

const readinessFromPlan = (plan: GapQueuePlan): GapReadiness => {
  const gapCount = plan.wantedPositions.length;
  const missingOnNetwork = plan.missingOnNetwork.length;
  let queueableAboveFloor = 0;
  let belowFloorOnly = 0;
  for (const position of plan.wantedPositions) {
    const options = plan.optionsByPosition[position] ?? [];
    if (options.length === 0) continue;
    const aboveFloor = options.some((option) => !option.belowFloor);
    if (aboveFloor) queueableAboveFloor += 1;
    else belowFloorOnly += 1;
  }
  const fullyReady =
    gapCount > 0 &&
    missingOnNetwork === 0 &&
    belowFloorOnly === 0 &&
    queueableAboveFloor === gapCount;
  return { gapCount, missingOnNetwork, queueableAboveFloor, belowFloorOnly, fullyReady };
};

export const gapReadinessOf = (db: DatabaseSync, releaseId: number): GapReadiness | null => {
  const plan = gapQueuePlanOf(db, releaseId);
  if (plan === null) return null;
  if (plan.wantedPositions.length === 0) {
    return {
      gapCount: 0,
      missingOnNetwork: 0,
      queueableAboveFloor: 0,
      belowFloorOnly: 0,
      fullyReady: false,
    };
  }
  return readinessFromPlan(plan);
};

export const gapReadinessForReleaseIds = (
  db: DatabaseSync,
  releaseIds: readonly number[],
): Map<number, GapReadiness> => {
  const out = new Map<number, GapReadiness>();
  for (const releaseId of releaseIds) {
    const readiness = gapReadinessOf(db, releaseId);
    if (readiness !== null) out.set(releaseId, readiness);
  }
  return out;
};

export const gapQueuePicksAboveFloor = (plan: GapQueuePlan): { positions: string[]; picks: GapQueueFilePick[] } => {
  const positions: string[] = [];
  const picks: GapQueueFilePick[] = [];
  for (const position of plan.wantedPositions) {
    const options = plan.optionsByPosition[position] ?? [];
    const best = options.find((option) => !option.belowFloor);
    if (best === undefined) continue;
    positions.push(position);
    picks.push({ position, fileId: best.fileId });
  }
  return { positions, picks };
};