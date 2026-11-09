<script setup lang="ts">
import { computed, useSlots } from "vue";

import ListDensityToggle from "./ListDensityToggle.vue";

const props = defineProps<{
  hint?: string | null;
  hintClass?: string | Record<string, boolean>;
  density?: boolean;
}>();

const slots = useSlots();
const hasHint = computed(() => Boolean(props.hint) || Boolean(slots.hint));
const hasActions = computed(() => Boolean(slots.default));
const hasBar = computed(() => hasActions.value || props.density);
</script>

<template>
  <div class="list-head">
    <div v-if="hasHint" class="list-head-hint">
      <slot name="hint">
        <p v-if="hint" class="hint" :class="hintClass" :title="hint">{{ hint }}</p>
      </slot>
    </div>
    <div v-if="hasBar" class="list-head-bar">
      <ListDensityToggle v-if="density" class="list-density" />
      <div v-if="hasActions" class="list-actions">
        <slot />
      </div>
    </div>
  </div>
</template>
