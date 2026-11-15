<script setup lang="ts">
import type { GapSourceOption } from "../../../src/releases/gap-queue.ts";
import type { QualityTier } from "../../../src/search/audio.ts";
import { FILE_CHECK_LABELS } from "../format.ts";
import TierPill from "./TierPill.vue";

const props = defineProps<{
  position: string;
  title: string;
  options: readonly GapSourceOption[];
  optionTotal: number;
  selectedFileId: number | null;
  tierOrder: readonly QualityTier[];
  floorTier: QualityTier | null;
}>();

const emit = defineEmits<{
  select: [fileId: number];
  close: [];
}>();

const optionLabel = (option: GapSourceOption): string => {
  const parts = [option.username, option.fileName];
  if (option.bitRate !== null) parts.push(`${option.bitRate} kbps`);
  const check = FILE_CHECK_LABELS[option.verdict];
  if (check !== "") parts.push(check);
  return parts.join(" · ");
};
</script>

<template>
  <div class="missing-source-picker" role="region" :aria-label="`Sources for ${position} ${title}`">
    <div class="picker-head">
      <p class="small">
        Pick a file for <strong>{{ position }}</strong> — {{ title }}
      </p>
      <button type="button" class="compact link" @click="emit('close')">Close</button>
    </div>
    <ul class="picker-options">
      <li v-for="option in options" :key="option.fileId">
        <label class="picker-option" :class="{ selected: selectedFileId === option.fileId }">
          <input
            type="radio"
            :name="`gap-source-${position}`"
            :value="option.fileId"
            :checked="selectedFileId === option.fileId"
            @change="emit('select', option.fileId)"
          />
          <span class="picker-option-body">
            <span class="picker-option-label">{{ optionLabel(option) }}</span>
            <TierPill :tier="option.tier" :below-floor="option.belowFloor" />
          </span>
        </label>
      </li>
    </ul>
    <p v-if="optionTotal > options.length" class="muted small">
      Showing {{ options.length }} of {{ optionTotal }} sources from the last hunt, best ranked first.
    </p>
    <p v-else-if="options.length > 1" class="muted small">{{ options.length }} sources from the last hunt.</p>
  </div>
</template>

<style scoped>
.missing-source-picker {
  margin: 0.35rem 0 0.5rem;
  padding: 0.5rem 0.65rem;
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.08));
  border-radius: 6px;
  background: var(--surface-raised, rgba(0, 0, 0, 0.15));
}
.picker-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.75rem;
  margin-bottom: 0.35rem;
}
.picker-options {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}
.picker-option {
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
  padding: 0.35rem 0.4rem;
  border-radius: 4px;
  cursor: pointer;
}
.picker-option:hover,
.picker-option.selected {
  background: rgba(255, 255, 255, 0.04);
}
.picker-option input {
  margin-top: 0.2rem;
}
.picker-option-body {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem 0.5rem;
  min-width: 0;
}
.picker-option-label {
  font-size: var(--text-small, 0.8125rem);
  line-height: 1.35;
}
</style>