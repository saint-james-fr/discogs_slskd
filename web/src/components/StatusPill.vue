<script setup lang="ts">
import type { ReleaseStatus } from "../../../src/db/schema.ts";
import { STATUS_ICONS, STATUS_LABELS, STATUS_TONES } from "../status-labels.ts";
import AppIcon from "./AppIcon.vue";

defineProps<{
  status: ReleaseStatus;
}>();
</script>

<template>
  <span class="pill" :class="`tone-${STATUS_TONES[status]}`" :data-status="status">
    <AppIcon :name="STATUS_ICONS[status]" />
    {{ STATUS_LABELS[status] }}
  </span>
</template>
