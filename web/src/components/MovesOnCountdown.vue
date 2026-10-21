<script setup lang="ts">
import { useIntervalFn, useNow } from "@vueuse/core";
import { computed } from "vue";

import type { MovesOn } from "../../../src/downloads/moves-on.ts";
import { movesOnText } from "../countdown.ts";

const props = defineProps<{
  movesOn: MovesOn;
}>();

// Ticks locally once a second. The server sends the deadline once, not a message per second.
// The default scheduler runs every frame, which is far more often than a countdown needs.
const now = useNow({ scheduler: (update) => useIntervalFn(update, 1000) });
const text = computed(() => movesOnText(props.movesOn, now.value.getTime()));
</script>

<template>
  <span class="countdown">{{ text }}</span>
</template>
