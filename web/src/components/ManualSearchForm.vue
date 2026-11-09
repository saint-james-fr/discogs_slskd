<script setup lang="ts">
import { computed, ref } from "vue";

import AppIcon from "./AppIcon.vue";

// Same limit as the server. Longer terms are rejected there.
const MAX_QUERY_LENGTH = 200;

const props = defineProps<{
  // The terms of the last search. The user edits a copy of them.
  initialQuery: string;
  busy: boolean;
}>();

const emit = defineEmits<{
  submit: [query: string];
  cancel: [];
}>();

// Created when the form opens, so each opening starts from the latest terms.
const draft = ref(props.initialQuery);
const trimmed = computed(() => draft.value.trim());
const canSubmit = computed(
  () => !props.busy && trimmed.value !== "" && trimmed.value.length <= MAX_QUERY_LENGTH,
);

const submit = (): void => {
  if (canSubmit.value) emit("submit", trimmed.value);
};
</script>

<template>
  <form class="manual" @submit.prevent="submit">
    <input
      v-model="draft"
      type="text"
      :maxlength="MAX_QUERY_LENGTH"
      aria-label="Search terms"
      placeholder="Artist and title, or any other words to try"
    />
    <button type="submit" class="primary" :disabled="!canSubmit">
      <AppIcon name="search" />
      Search
    </button>
    <button type="button" @click="emit('cancel')">
      <AppIcon name="x" />
      Cancel
    </button>
  </form>
</template>

<style scoped>
.manual {
  display: flex;
  gap: 8px;
  margin-top: 8px;
}
.manual input {
  flex: 1;
  min-width: 0;
  min-height: 28px;
  padding: 0 12px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  font-size: 14px;
  background: var(--surface);
  color: var(--text);
}
.manual button {
  min-height: 28px;
  padding: 6px 12px;
  font-size: 13px;
}
</style>
