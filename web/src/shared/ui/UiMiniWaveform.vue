<script setup lang="ts">
import { computed, ref, watch } from "vue";

import UiIconButton from "@/shared/ui/UiIconButton.vue";

const { src, label } = defineProps<{
  src: string;
  label: string;
}>();

const audio = ref<HTMLAudioElement | null>(null);
const playing = ref(false);

const bars = computed(() => {
  const seed = label.length * 7 + src.length;
  return Array.from({ length: 24 }, (_, index) => 30 + ((seed + index * 13) % 55));
});

const toggle = async () => {
  const element = audio.value;
  if (!element) {
    return;
  }
  if (playing.value) {
    element.pause();
    playing.value = false;
    return;
  }
  try {
    await element.play();
    playing.value = true;
  } catch {
    playing.value = false;
  }
};

watch(
  () => src,
  () => {
    playing.value = false;
    audio.value?.pause();
  },
);
</script>

<template>
  <div class="mini-wave" :aria-label="`${label} preview`">
    <UiIconButton
      :icon="playing ? 'pause' : 'play'"
      size="sm"
      :label="playing ? `Pause ${label}` : `Play ${label}`"
      @click="toggle"
    />
    <div class="bars" aria-hidden="true">
      <span v-for="(height, index) in bars" :key="index" class="bar" :style="{ height: `${height}%` }" />
    </div>
    <audio ref="audio" :src="src" preload="none" @ended="playing = false" @pause="playing = false" />
  </div>
</template>

<style scoped>
.mini-wave {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  min-width: 0;
}

.bars {
  display: flex;
  align-items: flex-end;
  gap: var(--space-2xs);
  width: 5.5rem;
  height: 1.75rem;
  padding-inline: var(--space-2xs);
}

.bar {
  flex: 1;
  min-width: 2px;
  border-radius: var(--radius-xs);
  background: linear-gradient(to top, var(--color-accent-soft), var(--color-accent));
}
</style>
