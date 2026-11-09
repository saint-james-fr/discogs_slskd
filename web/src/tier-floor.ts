import type { QualityTier } from "../../src/search/audio.ts";

// Same rule as src/search/audio.ts isBelowFloor — duplicated because web must not import server runtime.
const tierRank = (order: readonly QualityTier[], tier: QualityTier): number => {
  const at = order.indexOf(tier);
  return at === -1 ? order.length : at;
};

export const isTierBelowFloor = (
  order: readonly QualityTier[],
  tier: QualityTier,
  floor: QualityTier | null,
): boolean => floor !== null && tierRank(order, tier) > tierRank(order, floor);
