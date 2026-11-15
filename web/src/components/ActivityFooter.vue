<script setup lang="ts">
import { computed } from "vue";

import type { BulkWorkSummary } from "../../../src/bulk/bulk-work-runner.ts";
import type { IconName } from "../icons.ts";
import AppIcon from "./AppIcon.vue";

const props = defineProps<{
  visible: boolean;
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

const bulkLabel = computed(() => {
  const active = props.bulk.active;
  if (active === null) return "";
  const verb = active.kind === "retry" ? "Retrying" : "Queuing downloads";
  return `${verb} · ${active.done} of ${active.total}`;
});

const bulkProgressPercent = computed(() => {
  const active = props.bulk.active;
  if (active === null || active.total === 0) return 0;
  return Math.min(100, Math.round((active.done / active.total) * 100));
});

const showBulkProgress = computed(
  () => props.bulk.active !== null && props.bulk.active.done < props.bulk.active.total,
);

type StatusRow = { id: string; icon: IconName; text: string; progress?: number; showProgress: boolean };

const statusRows = computed((): StatusRow[] => {
  const rows: StatusRow[] = [];
  if (props.selectionCount > 0) {
    rows.push({ id: "selection", icon: "check", text: props.selectionLabel, showProgress: false });
  }
  if (props.queueLabel) {
    rows.push({
      id: "search",
      icon: "search",
      text: props.queueLabel,
      progress: props.queueProgressPercent,
      showProgress: props.showQueueProgress,
    });
  }
  if (bulkLabel.value) {
    rows.push({
      id: "bulk",
      icon: props.bulk.active?.kind === "retry" ? "refresh" : "download",
      text: bulkLabel.value,
      progress: bulkProgressPercent.value,
      showProgress: showBulkProgress.value,
    });
  }
  return rows;
});

const compactLayout = computed(
  () => statusRows.value.length <= 1 && !showBulkProgress.value && !props.showQueueProgress,
);

// The compact branch shows the one row it has. It used to show `selectionLabel`, which is empty whenever that
// single row is a bulk job -- a finished job drew an empty pill.
const compactLabel = computed(() => statusRows.value[0]?.text ?? "");

// Nothing to say, nothing to draw: `visible` alone let the empty pill through.
const hasContent = computed(
  () =>
    statusRows.value.length > 0 ||
    props.showCancelBulk ||
    props.selectionCount > 0 ||
    props.showPrimary,
);
</script>

<template>
  <div
    v-if="visible && hasContent"
    class="activity-footer"
    :class="{ 'activity-footer--compact': compactLayout }"
    role="region"
    aria-label="Activity"
  >
    <div v-if="!compactLayout" class="activity-footer__status">
      <div v-for="row in statusRows" :key="row.id" class="activity-footer__row">
        <span class="activity-footer__icon" aria-hidden="true">
          <AppIcon :name="row.icon" />
        </span>
        <div class="activity-footer__row-text">
          <span class="activity-footer__label">{{ row.text }}</span>
          <div
            v-if="row.showProgress && row.progress !== undefined"
            class="activity-footer__row-progress"
            role="progressbar"
            :aria-valuenow="row.progress"
            aria-valuemin="0"
            aria-valuemax="100"
          >
            <div class="activity-footer__row-progress-fill" :style="{ width: `${row.progress}%` }" />
          </div>
        </div>
      </div>
    </div>
    <p v-else class="activity-footer__compact-label selection-count" role="status">{{ compactLabel }}</p>

    <div v-if="showPrimary || showCancelBulk || selectionCount > 0" class="activity-footer__actions">
      <button v-if="showCancelBulk" type="button" class="compact" @click="emit('cancelBulk')">
        <AppIcon name="minus-circle" />
        Stop bulk
      </button>
      <button v-if="selectionCount > 0" type="button" :disabled="primaryDisabled" @click="emit('clear')">
        <AppIcon name="x" />
        Clear
      </button>
      <button
        v-if="showPrimary"
        type="button"
        class="primary"
        :disabled="primaryDisabled"
        @click="emit('primary')"
      >
        <AppIcon :name="primaryIcon" />
        {{ primaryLabel }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.activity-footer {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 10px;
  width: 100%;
  box-sizing: border-box;
  margin: 0;
  padding: 10px 14px;
  font-size: 13px;
  border: 0.5px solid var(--hairline-strong);
  border-radius: 10px;
  background: var(--vibrancy-bar);
  backdrop-filter: saturate(180%) blur(20px);
  box-shadow: var(--shadow-lg);
}

/* One short status line can share a row with actions; anything with progress or multiple rows stacks. */
.activity-footer--compact {
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
}

.activity-footer__status {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.activity-footer__row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.activity-footer__icon {
  display: inline-flex;
  flex-shrink: 0;
  color: var(--accent-text);
  opacity: 0.9;
}

.activity-footer__row-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.activity-footer__label {
  font-weight: 600;
  line-height: 1.35;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.activity-footer__row-progress {
  height: 3px;
  border-radius: 2px;
  background: color-mix(in srgb, var(--muted) 28%, transparent);
  overflow: hidden;
}

.activity-footer__row-progress-fill {
  height: 100%;
  border-radius: 2px;
  background: var(--accent);
  transition: width 0.25s ease;
}

.activity-footer__compact-label {
  flex: 1;
  min-width: 0;
  text-align: left;
  margin: 0;
  font-weight: 600;
}

.activity-footer__actions {
  display: flex;
  flex-shrink: 0;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  width: 100%;
}

.activity-footer--compact .activity-footer__actions {
  width: auto;
}
</style>
