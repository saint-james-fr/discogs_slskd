<script setup lang="ts">
import type { ActiveDownload } from "../../../src/downloads/active-downloads.ts";
import { formatSpeed } from "../format.ts";
import AppIcon from "./AppIcon.vue";
import StatusPill from "./StatusPill.vue";

const props = defineProps<{
  rows: ActiveDownload[];
  // True while a cancel or retry request is in flight. Disables the row buttons.
  busy: boolean;
  // Releases picked in the Failed view, so Choose can be offered where it belongs.
  selected: ReadonlySet<number>;
}>();

const emit = defineEmits<{
  cancel: [releaseId: number];
  retry: [releaseId: number];
  review: [releaseId: number];
  toggle: [releaseId: number];
}>();

// Only queued and downloading rows can be cancelled. A failed one is retried or replaced.
const isCancelable = (status: string): boolean => status === "queued" || status === "downloading";

const peerDetail = (peer: ActiveDownload["peer"]): string => {
  if (peer === null) return "";
  const slot = peer.hasFreeUploadSlot ? "ready now" : "busy";
  const queue = peer.queueLength === null ? "" : ` · ${peer.queueLength} waiting`;
  return `${slot}${queue}`;
};

// Retry applies to a failed download. A failed search is retried from the Failed page, where the terms live.
const canRetry = (row: ActiveDownload): boolean => row.status === "failed" && row.filesFailed > 0;

// A release mid-download has other sources to look at, so Choose is useful there too.
const canChoose = (row: ActiveDownload): boolean => row.status !== "failed";
</script>

<template>
  <div class="table-wrap">
    <table class="table">
      <thead>
        <tr>
          <th class="pick"></th>
          <th>Release</th>
          <th>Status</th>
          <th>Files</th>
          <th>Speed</th>
          <th>Source</th>
          <th>Why</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="row.releaseId" :class="{ 'is-selected': props.selected.has(row.releaseId) }">
          <td class="pick">
            <input
              type="checkbox"
              :name="`transfer-select-${row.releaseId}`"
              :checked="props.selected.has(row.releaseId)"
              :aria-label="`Select ${row.label}`"
              @change="emit('toggle', row.releaseId)"
            />
          </td>
          <td class="release">
            <!-- Opens the release panel, so source and track detail is one click from the row (R35). -->
            <button type="button" class="link" @click="emit('review', row.releaseId)">{{ row.label }}</button>
          </td>
          <td><StatusPill :status="row.status" /></td>
          <td class="mono nowrap">
            {{ row.filesDone }}/{{ row.filesTotal }}
            <span v-if="row.filesFailed > 0" class="bad">· {{ row.filesFailed }} failed</span>
          </td>
          <td class="mono nowrap" :class="{ muted: row.speedBps === 0 }">
            {{ row.speedBps > 0 ? formatSpeed(row.speedBps) : "—" }}
          </td>
          <td class="peer">
            <template v-if="row.peer">
              <span class="peer-name">{{ row.peer.username }}</span>
              <span class="peer-detail" :class="{ warn: !row.peer.hasFreeUploadSlot }">{{ peerDetail(row.peer) }}</span>
            </template>
            <span v-else class="muted">—</span>
          </td>
          <td class="small reason">{{ row.reason }}</td>
          <td class="actions">
            <button
              v-if="canRetry(row)"
              type="button"
              class="compact"
              :aria-label="`Retry ${row.label}`"
              :disabled="busy"
              @click="emit('retry', row.releaseId)"
            >
              <AppIcon name="refresh" />
              Retry
            </button>
            <button
              type="button"
              class="compact"
              :aria-label="`Choose a source for ${row.label}`"
              @click="emit('review', row.releaseId)"
            >
              <AppIcon name="list" />
              Choose
            </button>
            <button
              v-if="isCancelable(row.status)"
              type="button"
              class="danger compact"
              :aria-label="`Cancel download of ${row.label}`"
              :disabled="busy"
              @click="emit('cancel', row.releaseId)"
            >
              <AppIcon name="x" />
              Cancel
            </button>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
.table-wrap {
  overflow-x: auto;
  max-width: 100%;
  min-width: 0;
}
.table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}
.table th,
.table td {
  text-align: left;
  padding: 8px;
  border-bottom: 1px solid var(--border);
  vertical-align: top;
}
.table th {
  font-weight: 600;
  font-size: 12px;
  color: var(--muted);
  white-space: nowrap;
}
.table tr.is-selected {
  background: var(--accent-soft);
}
.pick {
  width: 24px;
}
.release {
  min-width: 0;
  max-width: 280px;
}
.release .link {
  display: block;
  max-width: 100%;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: left;
}
.mono {
  font-family: ui-monospace, monospace;
  font-variant-numeric: tabular-nums;
}
.nowrap {
  white-space: nowrap;
}
.bad {
  color: var(--danger);
}
.warn {
  color: var(--warning);
}
.peer {
  min-width: 160px;
}
.peer-name {
  display: block;
  min-width: 0;
  overflow-wrap: anywhere;
}
.peer-detail {
  display: block;
  font-size: 12px;
  color: var(--fg-2);
}
.reason {
  min-width: 0;
  max-width: 260px;
  overflow-wrap: anywhere;
}
.small {
  font-size: 12px;
}
.actions {
  width: 1%;
  white-space: nowrap;
  vertical-align: top;
}
.actions button {
  flex-shrink: 0;
}
.actions > * + * {
  margin-left: 6px;
}
</style>
