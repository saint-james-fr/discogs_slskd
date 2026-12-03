<script setup lang="ts">
import { computed } from "vue";

import type { ReleaseRow } from "@/shared/ipc";
import { trackBar } from "@/shared/track-progress";
import UiTrackBar from "@/shared/ui/UiTrackBar.vue";

/** One release's track bar, as the Library and Hunt rows show it. The page decides where it sits, not how it reads. */
const props = defineProps<{ release: ReleaseRow }>();

const bar = computed(() => trackBar(props.release));
</script>

<template>
  <UiTrackBar :segments="bar.segments" :total="bar.total" :label="bar.label" :legend="bar.legend" />
</template>
