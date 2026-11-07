<script setup lang="ts">
import type { ReleaseStatus } from "../../../src/db/schema.ts";
import { STATUS_ICONS, STATUS_LABELS, STATUS_TONES } from "../status-labels.ts";
import AppIcon from "./AppIcon.vue";

defineProps<{
  status: ReleaseStatus;
  // Paints the pill red for a status that needs a look even though nothing failed.
  alert?: boolean;
  // Why it is red. Empty shows the plain status.
  alertNote?: string;
}>();
</script>

<template>
  <span
    class="pill"
    :class="alert === true ? 'tone-failed' : `tone-${STATUS_TONES[status]}`"
    :data-status="status"
    :title="alert === true ? alertNote : undefined"
    :aria-label="alert === true ? `${STATUS_LABELS[status]}. ${alertNote}` : undefined"
  >
    <AppIcon :name="STATUS_ICONS[status]" />
    {{ STATUS_LABELS[status] }}
  </span>
</template>
