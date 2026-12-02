<script setup lang="ts">
import { computed, ref, watch } from "vue";

import UiIconButton from "@/shared/ui/UiIconButton.vue";

const { src, label } = defineProps<{
  src: string;
  label: string;
}>();

const audio = ref<HTMLAudioElement | null>(null);
const playing = ref(false);

/** Dense midline bars — closer to a SoundCloud strip than a few chunky pipes. */
const bars = computed(() => {
  const seed = label.length * 17 + src.length * 3;
  return Array.from({ length: 72 }, (_, index) => {
    const wave = Math.sin((index + seed) * 0.35) * 0.35;
    const noise = ((seed * (index + 3)) % 37) / 100;
    const mid = 0.42 + wave + noise;
    return Math.max(0.12, Math.min(0.95, mid));
  });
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
  <div class="mini-wave" :data-playing="playing ? '' : undefined" :aria-label="`${label} preview`">
    <UiIconButton
      :icon="playing ? 'pause' : 'play'"
      size="sm"
      :label="playing ? `Pause ${label}` : `Play ${label}`"
      @click="toggle"
    />
    <div class="bars" aria-hidden="true">
      <span
        v-for="(amp, index) in bars"
        :key="index"
        class="bar"
        :style="{ height: `${Math.round(amp * 100)}%` }"
      />
    </div>
    <audio ref="audio" :src="src" preload="none" @ended="playing = false" @pause="playing = false" />
  </div>
</template>

<style scoped>
.mini-wave {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  width: 100%;
  min-width: 0;
}

.bars {
  display: flex;
  flex: 1;
  align-items: center;
  gap: var(--border-hairline);
  min-width: 0;
  height: 2.5rem;
}

.bar {
  flex: 1 1 0;
  min-width: var(--border-hairline);
  max-width: var(--space-2xs);
  border-radius: var(--border-hairline);
  background: var(--color-accent-line);
}

.mini-wave[data-playing] .bar {
  background: var(--color-accent);
}
</style>
