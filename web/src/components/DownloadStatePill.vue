<script setup lang="ts">
import type { DownloadState } from "../../../src/db/schema.ts";
import { DOWNLOAD_STATE_PILL } from "../status-labels.ts";
import AppIcon from "./AppIcon.vue";

defineProps<{
  state: DownloadState;
}>();
</script>

<template>
  <span class="pill" :class="`tone-${DOWNLOAD_STATE_PILL[state].tone}`" :data-status="state">
    <AppIcon :name="DOWNLOAD_STATE_PILL[state].icon" />
    {{ DOWNLOAD_STATE_PILL[state].label }}
  </span>
</template>
