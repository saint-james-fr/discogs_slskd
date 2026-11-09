<script setup lang="ts">
import { useListDensity } from "../use-list-density.ts";

const { listCompact, setListDensity } = useListDensity();
</script>

<template>
  <div class="density" role="radiogroup" aria-label="Row density">
    <button
      type="button"
      :class="{ active: !listCompact }"
      :aria-pressed="!listCompact"
      @click="setListDensity(false)"
    >
      Comfortable
    </button>
    <button
      type="button"
      :class="{ active: listCompact }"
      :aria-pressed="listCompact"
      @click="setListDensity(true)"
    >
      Compact
    </button>
  </div>
</template>
