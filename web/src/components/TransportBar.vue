<script setup lang="ts">
import { computed } from "vue";

import type { ActiveDownload } from "../../../src/downloads/active-downloads.ts";
import { formatSpeed } from "../format.ts";

const props = defineProps<{
  rows: ActiveDownload[];
}>();

const emit = defineEmits<{
  open: [];
}>();

const active = computed(() => props.rows.filter((row) => row.status === "downloading"));
const queued = computed(() => props.rows.filter((row) => row.status === "queued"));

// Totals, never one release's title: the rows carry no stable order, so naming the first one made the footer flip
// between releases on every poll.
const headline = computed(() => {
  const parts: string[] = [];
  if (active.value.length > 0) {
    const done = active.value.reduce((sum, row) => sum + row.filesDone, 0);
    const total = active.value.reduce((sum, row) => sum + row.filesTotal, 0);
    parts.push(`${active.value.length} downloading · ${done} of ${total} files`);
  }
  if (queued.value.length > 0) parts.push(`${queued.value.length} waiting to start`);
  return parts.join(" · ");
});

const speed = computed(() => {
  const bps = active.value.reduce((sum, row) => sum + (row.speedBps ?? 0), 0);
  return bps > 0 ? formatSpeed(bps) : "";
});
</script>

<template>
  <button
    v-if="headline"
    type="button"
    class="transport"
    :title="`Show ${headline} in Transfers`"
    @click="emit('open')"
  >
    <span class="transport-main">{{ headline }}</span>
    <span v-if="speed" class="transport-speed">{{ speed }}</span>
  </button>
</template>
