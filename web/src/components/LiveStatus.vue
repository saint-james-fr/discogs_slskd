<script setup lang="ts">
import { computed } from "vue";

import { useLiveApi } from "../live/use-live.ts";

// Shows nothing while the live connection is up. Says so when it is retrying or has given up.
const { status } = useLiveApi();
const label = computed(() => (status.value === "offline" ? "Live updates off" : "Reconnecting"));
const isShown = computed(() => status.value === "reconnecting" || status.value === "offline");
</script>

<template>
  <span v-if="isShown" class="live-status" :class="{ off: status === 'offline' }" role="status">{{ label }}</span>
</template>

<style scoped>
.live-status {
  margin-left: 8px;
  color: var(--warning);
  font-size: 13px;
}
.live-status.off {
  color: var(--danger);
}
</style>
