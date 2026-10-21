<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useDebounceFn, useDocumentVisibility } from "@vueuse/core";

import type { ActivityLevel } from "../../../src/monitor/activity-log.ts";
import type { MonitorSnapshot, PeerInfo } from "../../../src/monitor/monitor-snapshot.ts";
import { cancelBatch, cancelDownloads, fetchMonitor } from "../api.ts";
import { formatSpeed } from "../format.ts";
import { useLiveSubscription } from "../live/use-live.ts";
import AppIcon from "./AppIcon.vue";
import StatusPill from "./StatusPill.vue";

const snapshot = ref<MonitorSnapshot | null>(null);
const errorMessage = ref<string | null>(null);
// Off shows every line. On shows only warnings and errors.
const problemsOnly = ref(false);

const load = async (): Promise<void> => {
  try {
    snapshot.value = await fetchMonitor();
    errorMessage.value = null;
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : "Unknown error";
  }
};

// Why the last cancel failed, and which cancel is in flight so its button waits.
const actionError = ref<string | null>(null);
const cancelingKey = ref<string | null>(null);

const runCancel = async (key: string, cancel: () => Promise<unknown>): Promise<void> => {
  cancelingKey.value = key;
  actionError.value = null;
  try {
    await cancel();
  } catch (error) {
    actionError.value = error instanceof Error ? error.message : "Unknown error";
  } finally {
    cancelingKey.value = null;
    await load();
  }
};

const cancelQueuedBatch = (batchId: string): Promise<void> =>
  runCancel(`batch-${batchId}`, () => cancelBatch(batchId));

const cancelRelease = (releaseId: number): Promise<void> =>
  runCancel(`release-${releaseId}`, () => cancelDownloads(releaseId));

const isCancelable = (status: string): boolean => status === "queued" || status === "downloading";


// The log lines come with activity events. Searches and downloads come from release and batch events,
// so the Monitor reloads on all three. Bursts are coalesced into one reload.
const reloadSoon = useDebounceFn(load, 150, { maxWait: 500 });
useLiveSubscription(["activity", "release", "batch"], () => void reloadSoon(), () => void reloadSoon());

// A hidden tab may have missed some events while it was throttled. Reload once when it is shown again.
const visibility = useDocumentVisibility();
watch(visibility, (state) => {
  if (state === "visible") void load();
});
onMounted(load);

const searches = computed(() => snapshot.value?.searches ?? null);
const downloads = computed(() => snapshot.value?.downloads ?? []);
const visibleLogs = computed(() => {
  const logs = snapshot.value?.logs ?? [];
  return problemsOnly.value ? logs.filter((entry) => entry.level !== "info") : logs;
});

const countDownloads = (status: "queued" | "downloading" | "failed"): number =>
  downloads.value.filter((item) => item.status === status).length;

const shortId = (batchId: string): string => batchId.slice(0, 8);

const timeOf = (at: string): string =>
  new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

// Slot and queue position for a peer. The username gets its own line in the table.
const peerDetail = (peer: PeerInfo): string => {
  const slot = peer.hasFreeUploadSlot ? "free slot" : "no free slot";
  const queue = peer.queueLength === null ? "" : ` · queue ${peer.queueLength}`;
  return `${slot}${queue}`;
};

const levelLabel: Record<ActivityLevel, string> = { info: "Info", warn: "Warning", error: "Error" };

// A queued batch has no search slot yet. Slots are shared, so it waits for the next one to free up.
const queuedSummary = (total: number): string => `${total} releases · waiting for a free search slot`;
</script>

<template>
  <section class="monitor">
    <p v-if="errorMessage" class="error" role="alert">{{ errorMessage }}</p>
    <p v-if="actionError" class="error" role="alert">{{ actionError }}</p>
    <p v-if="!snapshot && !errorMessage" class="muted">Loading…</p>

    <div v-if="snapshot" class="chips" aria-label="Summary">
      <span class="chip" :class="{ on: (searches?.searchingCount ?? 0) > 0 }">
        <AppIcon name="search" />
        Searching {{ searches?.searchingCount ?? 0 }}
      </span>
      <span class="chip">
        <AppIcon name="list" />
        Search queue {{ searches?.queued.length ?? 0 }}
      </span>
      <span class="chip">
        <AppIcon name="clock" />
        Waiting for search {{ searches?.waitingReleases ?? 0 }}
      </span>
      <span class="chip" :class="{ on: countDownloads('downloading') > 0 }">
        <AppIcon name="download" />
        Downloading {{ countDownloads("downloading") }}
      </span>
      <span class="chip">
        <AppIcon name="clock" />
        Queued {{ countDownloads("queued") }}
      </span>
      <span class="chip" :class="{ bad: countDownloads('failed') > 0 }">
        <AppIcon name="x-circle" />
        Failed {{ countDownloads("failed") }}
      </span>
    </div>

    <section v-if="snapshot" class="block" aria-labelledby="monitor-searches">
      <h2 id="monitor-searches"><AppIcon name="search" /> Searches</h2>
      <template v-if="searches">
        <ul v-if="searches.running.length > 0" class="rows">
          <li v-for="batch in searches.running" :key="batch.id">
            <StatusPill status="searching" />
            <span class="mono">Batch {{ shortId(batch.id) }}</span>
            <progress :value="batch.completed" :max="batch.total" aria-label="Batch progress" />
            <span class="mono">
              {{ batch.completed }}/{{ batch.total }}
              <span v-if="batch.failed > 0" class="bad">· {{ batch.failed }} failed</span>
            </span>
          </li>
        </ul>
        <p v-else class="muted small">Nothing is searching.</p>

        <ul v-if="searches.queued.length > 0" class="rows">
          <li v-for="batch in searches.queued" :key="batch.id">
            <StatusPill status="search_queued" />
            <span class="mono">Batch {{ shortId(batch.id) }}</span>
            <span class="small">{{ queuedSummary(batch.total) }}</span>
            <button
              type="button"
              class="danger compact"
              :aria-label="`Cancel batch ${shortId(batch.id)}`"
              :disabled="cancelingKey !== null"
              @click="cancelQueuedBatch(batch.id)"
            >
              <AppIcon name="x" />
              Cancel batch
            </button>
          </li>
        </ul>

        <p class="small muted">
          {{ searches.waitingReleases }} releases waiting for their search to start.
          <template v-if="searches.searchingNow.length > 0">
            Searching now: {{ searches.searchingNow.join(", ") }}.
          </template>
        </p>
      </template>
      <p v-else class="muted small">slskd is not configured. Searches are off.</p>
    </section>

    <section v-if="snapshot" class="block" aria-labelledby="monitor-downloads">
      <h2 id="monitor-downloads">
        <AppIcon name="download" />
        Downloads <span class="count">{{ downloads.length }}</span>
      </h2>
      <div v-if="downloads.length > 0" class="table-wrap">
        <table class="table">
          <thead>
            <tr>
              <th>Release</th>
              <th>Status</th>
              <th>Files</th>
              <th>Speed</th>
              <th>Peer</th>
              <th>Why</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in downloads" :key="item.releaseId">
              <td class="release">{{ item.label }}</td>
              <td><StatusPill :status="item.status" /></td>
              <td class="mono nowrap">
                {{ item.filesDone }}/{{ item.filesTotal }}
                <span v-if="item.filesFailed > 0" class="bad">· {{ item.filesFailed }} failed</span>
              </td>
              <td class="mono nowrap" :class="{ muted: item.speedBps === 0 }">
                {{ item.speedBps > 0 ? formatSpeed(item.speedBps) : "—" }}
              </td>
              <td class="peer">
                <template v-if="item.peer">
                  <span class="peer-name">{{ item.peer.username }}</span>
                  <span class="peer-detail" :class="{ warn: !item.peer.hasFreeUploadSlot }">
                    {{ peerDetail(item.peer) }}
                  </span>
                </template>
                <span v-else class="muted">—</span>
              </td>
              <td class="small reason">{{ item.reason }}</td>
              <td class="actions">
                <button
                  v-if="isCancelable(item.status)"
                  type="button"
                  class="danger compact"
                  :aria-label="`Cancel download of ${item.label}`"
                  :disabled="cancelingKey !== null"
                  @click="cancelRelease(item.releaseId)"
                >
                  <AppIcon name="x" />
                  Cancel
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else class="muted small">No downloads are queued, running or failed.</p>
    </section>

    <section v-if="snapshot" class="block" aria-labelledby="monitor-log">
      <div class="block-head">
        <h2 id="monitor-log"><AppIcon name="list" /> Log</h2>
        <div class="filters" role="group" aria-label="Log filter">
          <button type="button" :class="{ active: !problemsOnly }" :aria-pressed="!problemsOnly" @click="problemsOnly = false">
            All
          </button>
          <button type="button" :class="{ active: problemsOnly }" :aria-pressed="problemsOnly" @click="problemsOnly = true">
            Problems
          </button>
        </div>
      </div>
      <ul v-if="visibleLogs.length > 0" class="log">
        <li v-for="entry in visibleLogs" :key="entry.id" :class="entry.level">
          <time class="mono muted">{{ timeOf(entry.at) }}</time>
          <span class="level" :title="levelLabel[entry.level]" aria-hidden="true" />
          <span class="scope">{{ entry.scope }}</span>
          <span v-if="entry.releaseLabel" class="release-name">{{ entry.releaseLabel }}</span>
          <span class="message">{{ entry.message }}</span>
        </li>
      </ul>
      <p v-else class="muted small">Nothing logged yet.</p>
    </section>
  </section>
</template>

<style scoped>
.monitor {
  margin-top: 16px;
}
.muted {
  color: var(--muted);
}
.small {
  font-size: 12px;
}
.mono {
  font-family: ui-monospace, monospace;
  font-size: 12px;
}
.bad {
  color: var(--danger);
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 4px;
}
.chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--surface);
  padding: 3px 10px;
  font-size: 12px;
  color: var(--muted);
}
.chip.on {
  border-color: var(--accent-border);
  background: var(--accent-bg);
  color: var(--accent-text);
}
.chip.bad {
  border-color: var(--danger-border);
  background: var(--danger-bg);
  color: var(--danger);
}
.block {
  margin-top: 18px;
}
.block h2 {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0 0 6px;
  font-size: 15px;
  font-weight: 600;
}
.block-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.block-head h2 {
  margin: 0;
}
.rows progress {
  width: 160px;
}
.rows {
  list-style: none;
  margin: 8px 0 0;
  padding: 0;
  font-size: 13px;
}
.rows li {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 3px 0;
}
.table-wrap {
  overflow-x: auto;
}
.table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
  border-top: 1px solid var(--border);
}
.table th {
  text-align: left;
  font-weight: 600;
  font-size: 12px;
  color: var(--muted);
  padding: 6px 8px 6px 0;
  border-bottom: 1px solid var(--border);
}
.table td {
  padding: 6px 8px 6px 0;
  border-bottom: 1px solid var(--border);
  vertical-align: top;
}
.table .release {
  max-width: 260px;
  font-weight: 500;
}
.table .nowrap {
  white-space: nowrap;
}
.table .peer {
  min-width: 160px;
}
.table .peer-name {
  display: block;
  font-size: 13px;
}
.table .peer-detail {
  display: block;
  margin-top: 2px;
  font-size: 12px;
  color: var(--muted);
}
.table .peer-detail.warn {
  color: var(--warning);
}
.table .reason {
  max-width: 380px;
  line-height: 1.45;
  color: var(--text);
}
.table .actions {
  width: 1%;
  padding-right: 0;
  text-align: right;
  white-space: nowrap;
}
.filters {
  display: flex;
  gap: 4px;
}
.filters button {
  padding: 2px 8px;
  font-size: 12px;
}
.filters button.active {
  background: var(--accent-bg);
  border-color: var(--accent-border);
  color: var(--accent-text);
  font-weight: 600;
}
.log {
  list-style: none;
  margin: 6px 0 0;
  padding: 0;
  font-family: ui-monospace, monospace;
  font-size: 12px;
  max-height: 420px;
  overflow-y: auto;
  border-top: 1px solid var(--border);
}
.log li {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 3px 0;
  border-bottom: 1px solid var(--border);
}
.log .level {
  flex-shrink: 0;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #c3c9d4;
  align-self: center;
}
.log li.warn .level {
  background: var(--warning);
}
.log li.error .level {
  background: var(--danger);
}
.log li.warn .message {
  color: var(--warning);
}
.log li.error .message {
  color: var(--danger);
}
.log time {
  flex-shrink: 0;
}
.log .scope {
  flex-shrink: 0;
  width: 56px;
  color: var(--muted);
}
.log .release-name {
  flex-shrink: 0;
  max-width: 200px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text);
}
.log .message {
  min-width: 0;
  word-break: break-word;
}
</style>
