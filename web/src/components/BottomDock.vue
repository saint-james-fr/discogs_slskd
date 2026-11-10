<script setup lang="ts">
import { computed } from "vue";

import type { ActiveDownload } from "../../../src/downloads/active-downloads.ts";
import type { BulkWorkSummary } from "../../../src/bulk/bulk-work-runner.ts";
import type { IconName } from "../icons.ts";

import ActivityFooter from "./ActivityFooter.vue";

const props = defineProps<{
  downloads: ActiveDownload[];
  dockVisible: boolean;
  selectionCount: number;
  selectionLabel: string;
  queueLabel: string;
  bulk: BulkWorkSummary;
  queueProgressPercent: number;
  showQueueProgress: boolean;
  primaryLabel: string;
  primaryIcon: IconName;
  primaryDisabled: boolean;
  showPrimary: boolean;
  showCancelBulk: boolean;
}>();

const emit = defineEmits<{
  clear: [];
  primary: [];
  cancelBulk: [];
}>();

const showTransport = computed(() =>
  props.downloads.some((row) => row.status === "downloading" || row.status === "queued"),
);
</script>

<template>
  <div
    v-if="dockVisible || showTransport"
    class="bottom-dock"
    role="complementary"
    aria-label="Downloads and background work"
  >
    <TransportBar
      v-if="showTransport"
      class="bottom-dock__transports"
      :rows="downloads"
    />
    <ActivityFooter
      v-if="dockVisible"
      class="bottom-dock__activity"
      :class="{ 'bottom-dock__activity--solo': !showTransport }"
      :visible="dockVisible"
      :selection-count="selectionCount"
      :selection-label="selectionLabel"
      :queue-label="queueLabel"
      :bulk="bulk"
"
      :queue-progress-percent="queueProgressPercent"
      :show-queue-progress="showQueueProgress"
      :primary-label="primaryLabel"
      :primary-icon="primaryIcon"
      :primary-disabled="primaryDisabled"
      :show-primary="showPrimary"
      :show-cancel-bulk="showCancelBulk"
      @clear="emit('clear')"
      @primary="emit('primary')"
      @cancel-bulk="emit('cancelBulk')"
    />
  </div>
</template>

<style scoped>
.bottom-dock {
  position: fixed;
  left: 50%;
  bottom: 0;
  z-index: 40;
  display: flex;
  flex-direction: column;
  width: min(420px, calc(100vw - 24px));
  padding: 0 12px calc(10px + env(safe-area-inset-bottom, 0px));
  transform: translateX(-50%);
  pointer-events: none;
}
.bottom-dock > * {
  pointer-events: auto;
}
</style>
