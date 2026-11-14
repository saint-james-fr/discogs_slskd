<script setup lang="ts">
import { useListDensity } from "../use-list-density.ts";

withDefaults(defineProps<{ rows?: number }>(), { rows: 6 });

// Same density the lists use, so the placeholder is as tall as the rows it stands in for.
const { listCompact } = useListDensity();
</script>

<template>
  <div class="page-skeleton" :class="{ compact: listCompact }" role="status" aria-label="Loading">
    <div v-for="row in rows" :key="row" class="page-skeleton-row">
      <span class="skel-cell skel-check" />
      <span class="skel-cell skel-cover" />
      <span class="skel-cell skel-rec">
        <span class="skel-bar skel-title" />
        <span v-show="!listCompact" class="skel-bar skel-meta" />
      </span>
      <span v-show="!listCompact" class="skel-cell skel-state">
        <span class="skel-bar" />
        <span class="skel-bar skel-detail" />
      </span>
      <span class="skel-cell skel-act">
        <span class="skel-bar skel-button" />
      </span>
    </div>
  </div>
</template>
