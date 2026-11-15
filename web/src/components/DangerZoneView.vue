<script setup lang="ts">
import { computed, onMounted, ref } from "vue";

import type { PendingWorkSnapshot } from "../../../src/maintenance/pending-work.ts";
import type { FlushSearchQueueResult } from "../../../src/batches/batch-runner.ts";
import type { CancelAllDownloadsResult } from "../../../src/downloads/cancel-all-downloads.ts";
import type { StopAutomationResult } from "../../../src/maintenance/stop-automation.ts";
import {
  cancelAllDownloads,
  clearSearchQueue,
  fetchPendingWork,
  stopAutomation,
} from "../api.ts";
import { errorMessageFor } from "../format.ts";
import AppIcon from "./AppIcon.vue";

const pending = ref<PendingWorkSnapshot | null>(null);
const loadError = ref<string | null>(null);
const actionError = ref<string | null>(null);
const notice = ref<string | null>(null);
const busy = ref(false);

const confirmClearSearch = ref(false);
const confirmCancelDownloads = ref(false);
const confirmStopAll = ref(false);
const stopAllAlsoDownloads = ref(false);

const searchTotal = computed(
  () => (pending.value?.searchQueued ?? 0) + (pending.value?.searching ?? 0),
);
const downloadsActive = computed(
  () => (pending.value?.downloadsQueued ?? 0) + (pending.value?.downloadsDownloading ?? 0),
);
const canClearSearch = computed(
  () =>
    pending.value?.slskdConfigured === true &&
    (searchTotal.value > 0 || (pending.value?.batchesQueued ?? 0) > 0),
);
const canCancelDownloads = computed(
  () => pending.value?.slskdConfigured === true && downloadsActive.value > 0,
);
const canStopAutomation = computed(
  () =>
    pending.value?.slskdConfigured === true &&
    (pending.value?.autoHuntEnabled === true || canClearSearch.value || canCancelDownloads.value),
);

const load = async (): Promise<void> => {
  try {
    pending.value = await fetchPendingWork();
    loadError.value = null;
  } catch (error) {
    loadError.value = errorMessageFor(error);
  }
};

const run = async (work: () => Promise<unknown>): Promise<void> => {
  busy.value = true;
  actionError.value = null;
  notice.value = null;
  try {
    const result = await work();
    notice.value = summarizeResult(result);
    confirmClearSearch.value = false;
    confirmCancelDownloads.value = false;
    confirmStopAll.value = false;
    stopAllAlsoDownloads.value = false;
    await load();
  } catch (error) {
    actionError.value = errorMessageFor(error);
  } finally {
    busy.value = false;
  }
};

const summarizeResult = (result: unknown): string => {
  if (isFlush(result)) {
    const parts: string[] = [];
    if (result.flushedReleases > 0) parts.push(`${result.flushedReleases} returned to the collection`);
    if (result.cancelledBatches > 0) parts.push(`${result.cancelledBatches} waiting batches cancelled`);
    return parts.length > 0 ? parts.join(". ") + "." : "Nothing was waiting in the search queue.";
  }
  if (isCancelAll(result)) {
    if (result.attempted === 0) return "No active downloads to cancel.";
    const tail =
      result.failures.length > 0 ? ` ${result.failures.length} could not be fully cancelled.` : "";
    return `Stopped downloads on ${result.succeeded} of ${result.attempted} releases.${tail}`;
  }
  if (isStopAll(result)) {
    const parts: string[] = [];
    if (result.autoHuntDisabled) parts.push("Auto hunt is off");
    if (result.flush.flushedReleases > 0) parts.push(`${result.flush.flushedReleases} releases left the hunt queue`);
    if (result.flush.cancelledBatches > 0) parts.push(`${result.flush.cancelledBatches} batches cancelled`);
    if (result.downloads !== null && result.downloads.succeeded > 0) {
      parts.push(`downloads stopped on ${result.downloads.succeeded} releases`);
    }
    return parts.length > 0 ? `${parts.join("; ")}.` : "Nothing was running.";
  }
  return "Done.";
};

const isFlush = (value: unknown): value is FlushSearchQueueResult =>
  typeof value === "object" && value !== null && "flushedReleases" in value;

const isCancelAll = (value: unknown): value is CancelAllDownloadsResult =>
  typeof value === "object" && value !== null && "attempted" in value;

const isStopAll = (value: unknown): value is StopAutomationResult =>
  typeof value === "object" && value !== null && "autoHuntDisabled" in value;

onMounted(() => void load());
</script>

<template>
  <section class="settings-page danger-zone">
    <h2 id="settings-danger"><AppIcon name="alert" /> Danger zone</h2>
    <p class="when">
      Stop pending hunts, searches, and transfers when something is stuck or you want a clean slate. These cannot be
      undone, but nothing already in your library is deleted.
    </p>

    <p v-if="loadError" class="error" role="alert">{{ loadError }}</p>
    <p v-if="actionError" class="error" role="alert">{{ actionError }}</p>
    <p v-if="notice" class="notice success" role="status">{{ notice }}</p>
    <p v-if="!pending && !loadError" class="muted">Loading…</p>

    <div v-if="pending" class="block danger-card">
      <h3 class="block-title">Clear search queue</h3>
      <p class="muted small">
        {{ searchTotal }} waiting or in-flight
        <template v-if="pending.batchesQueued > 0"> · {{ pending.batchesQueued }} batches not started</template>
        <template v-if="pending.batchesRunning > 0"> · {{ pending.batchesRunning }} batches running</template>
      </p>
      <p class="small">
        Releases return to the collection. Running searches drop their results when they finish; waiting batches are
        cancelled.
      </p>
      <template v-if="!confirmClearSearch">
        <button type="button" class="danger compact" :disabled="!canClearSearch || busy" @click="confirmClearSearch = true">
          Clear search queue
        </button>
      </template>
      <div v-else class="confirm-row">
        <p class="small">Clear the hunt queue now?</p>
        <button type="button" class="danger compact" :disabled="busy" @click="run(() => clearSearchQueue())">Yes, clear</button>
        <button type="button" class="compact" :disabled="busy" @click="confirmClearSearch = false">Back</button>
      </div>
    </div>

    <div v-if="pending" class="block danger-card">
      <h3 class="block-title">Cancel all active downloads</h3>
      <p class="muted small">
        {{ downloadsActive }} queued or downloading
        <span v-if="pending.downloadsQueued > 0"> ({{ pending.downloadsQueued }} waiting)</span>
        <span v-if="pending.downloadsDownloading > 0"> ({{ pending.downloadsDownloading }} transferring)</span>
      </p>
      <p class="small">Each transfer is cancelled in Soulseek first. Releases with sources ready go back to “sources found”.</p>
      <template v-if="!confirmCancelDownloads">
        <button type="button" class="danger compact" :disabled="!canCancelDownloads || busy" @click="confirmCancelDownloads = true">
          Cancel all downloads
        </button>
      </template>
      <div v-else class="confirm-row">
        <p class="small">Stop every active transfer?</p>
        <button type="button" class="danger compact" :disabled="busy" @click="run(() => cancelAllDownloads())">Yes, cancel</button>
        <button type="button" class="compact" :disabled="busy" @click="confirmCancelDownloads = false">Back</button>
      </div>
    </div>

    <div v-if="pending" class="block danger-card">
      <h3 class="block-title">Stop all automation</h3>
      <p class="muted small">
        Auto hunt {{ pending.autoHuntEnabled ? "is on" : "is off" }}
      </p>
      <p class="small">
        Turns auto hunt off and clears the search queue. Optionally cancels active downloads in the same step.
      </p>
      <label v-if="!confirmStopAll" class="checkbox">
        <input v-model="stopAllAlsoDownloads" type="checkbox" :disabled="!canCancelDownloads" />
        Also cancel active downloads
      </label>
      <template v-if="!confirmStopAll">
        <button type="button" class="danger compact" :disabled="!canStopAutomation || busy" @click="confirmStopAll = true">
          Stop all automation
        </button>
      </template>
      <div v-else class="confirm-row">
        <p class="small">
          Turn auto off, clear searches<template v-if="stopAllAlsoDownloads">, and cancel downloads</template>?
        </p>
        <button
          type="button"
          class="danger compact"
          :disabled="busy"
          @click="run(() => stopAutomation({ cancelDownloads: stopAllAlsoDownloads }))"
        >
          Yes, stop
        </button>
        <button type="button" class="compact" :disabled="busy" @click="confirmStopAll = false">Back</button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.danger-zone {
  margin-top: 0;
}
.danger-card {
  margin-bottom: 12px;
}
.small {
  font-size: 12px;
}
.danger-card .block-title {
  margin: 0 0 6px;
  font-size: 13px;
  font-weight: 600;
}
.confirm-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
}
.confirm-row p {
  margin: 0;
  flex: 1 1 160px;
}
.checkbox {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 8px 0;
  font-size: 13px;
}
button.danger {
  border-color: var(--danger-border);
  background: var(--danger-bg);
  color: var(--danger);
}
button.danger:hover:not(:disabled) {
  background: color-mix(in srgb, var(--danger-bg) 70%, var(--danger) 30%);
}
</style>
