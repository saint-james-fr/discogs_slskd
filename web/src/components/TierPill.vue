<script setup lang="ts">
import { computed } from "vue";

import type { QualityTier } from "../../../src/search/audio.ts";
import { TIER_LABELS } from "../format.ts";
import { isTierBelowFloor } from "../tier-floor.ts";

const props = defineProps<{
  tier: string;
  // When the server already judged the tier against Settings.
  belowFloor?: boolean;
  tierOrder?: readonly QualityTier[];
  floorTier?: QualityTier | null;
}>();

const below = computed(() => {
  if (props.belowFloor !== undefined) return props.belowFloor;
  if (props.tierOrder === undefined || props.floorTier === undefined) return false;
  return isTierBelowFloor(props.tierOrder, props.tier as QualityTier, props.floorTier);
});

const label = computed(() => TIER_LABELS[props.tier] ?? props.tier);
</script>

<template>
  <span class="pill tier" :class="below ? 'tone-attention' : 'tone-neutral'">{{ label }}</span>
</template>
