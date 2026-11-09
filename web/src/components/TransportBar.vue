<script setup lang="ts">
import { computed } from "vue";

import type { ActiveDownload } from "../../../src/downloads/active-downloads.ts";
import { formatSpeed } from "../format.ts";

const props = defineProps<{
  rows: ActiveDownload[];
}>();

const emit = defineEmits<{
  expand: [];
}>();

const active = computed(() => props.rows.filter((row) => row.status === "downloading"));
const headline = computed(() => {
  const first = active.value[0];
  if (first === undefined) {
    const queued = props.rows.filter((row) => row.status === "queued").length;
    return queued > 0 ? `${queued} waiting at peers` : "";
  }
  const more = active.value.length - 1;
  const tail = more > 0 ? ` · ${more} more arriving` : "";
  return `${first.label} · ${first.filesDone} of ${first.filesTotal} files${tail}`;
});

const speed = computed(() => {
  const bps = active.value.reduce((sum, row) => sum + (row.speedBps ?? 0), 0);
  return bps > 0 ? formatSpeed(bps) : "";
});

const shown = computed(() => props.rows.length > 0 && headline.value !== "");
</script>

<template>
  <div v-if="shown" class="transport" role="status">
    <span class="transport-main">{{ headline }}</span>
    <span v-if="speed" class="transport-speed">{{ speed }}</span>
    <button type="button" class="link compact" @click="emit('expand')">Show {{ rows.length }}</button>
  </div>
</template>

