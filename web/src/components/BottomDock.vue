<script setup lang="ts">
import { computed, useTemplateRef, watch } from "vue";
import { useResizeObserver } from "@vueuse/core";

import type { ActiveDownload } from "../../../src/downloads/active-downloads.ts";
import type { BulkWorkSummary } from "../../../src/bulk/bulk-work-runner.ts";
import type { IconName } from "../icons.ts";

import ActivityFooter from "./ActivityFooter.vue";
import TransportBar from "./TransportBar.vue";

const props = defineProps<{
  downloads: ActiveDownload[];
  /** Selection / hunt queue bar — not the download transport strip. */
  activityVisible: boolean;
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
  openTransfers: [];
  layout: [height: number];
}>();

const dockEl = useTemplateRef<HTMLElement>("dockEl");

useResizeObserver(dockEl, (entries) => {
  const height = entries[0]?.contentRect.height ?? 0;
  emit("layout", height);
});

watch(dockEl, (el) => {
  if (!el) emit("layout", 0);
});

const showTransport = computed(() =>
  props.downloads.some((row) => row.status === "downloading" || row.status === "queued"),
);
</script>

<template>
  <div
    v-if="activityVisible || showTransport"
    ref="dockEl"
    class="bottom-dock"
    role="complementary"
    aria-label="Downloads and background work"
  >
    <TransportBar
      v-if="showTransport"
      class="bottom-dock__transports"
      :rows="downloads"
      @open="emit('openTransfers')"
    />
    <ActivityFooter
      v-if="activityVisible"
      class="bottom-dock__activity"
      :class="{ 'bottom-dock__activity--solo': !showTransport }"
      :visible="activityVisible"
      :selection-count="selectionCount"
      :selection-label="selectionLabel"
      :queue-label="queueLabel"
      :bulk="bulk"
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
/* One bar, not two stacked cards: the dock owns the chrome, transport and activity are plain rows inside it. */
.bottom-dock {
  position: fixed;
  left: 50%;
  bottom: calc(10px + env(safe-area-inset-bottom, 0px));
  z-index: 50;
  display: flex;
  flex-direction: column;
  width: min(420px, calc(100vw - 24px));
  box-sizing: border-box;
  border: 0.5px solid var(--hairline-strong);
  border-radius: 10px;
  background: var(--vibrancy-bar);
  backdrop-filter: saturate(180%) blur(20px);
  box-shadow: var(--shadow-lg);
  overflow: hidden;
  transform: translateX(-50%);
  pointer-events: none;
}
.bottom-dock > * {
  pointer-events: auto;
}
.bottom-dock :deep(.transport) {
  border: 0;
  border-bottom: 0.5px solid var(--hairline);
  border-radius: 0;
  background: transparent;
  margin: 0;
}
.bottom-dock :deep(.activity-footer) {
  border: 0;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
  backdrop-filter: none;
  margin: 0;
  width: 100%;
}
</style>
