<script setup lang="ts">
import { computed } from "vue";

import { commands, type PreferencesDto, type QualityTierDto } from "@/shared/ipc";
import UiSelect, { type SelectOption } from "@/shared/ui/UiSelect.vue";
import UiSwitch from "@/shared/ui/UiSwitch.vue";

import { useSettingsMutation } from "./settings-mutation";

const { preferences } = defineProps<{ preferences: PreferencesDto }>();

const tiers = [
  { value: "wav", label: "WAV" },
  { value: "flac", label: "FLAC" },
  { value: "alac", label: "ALAC" },
  { value: "mp3_320", label: "MP3 320" },
  { value: "mp3_low", label: "MP3 below 320" },
  { value: "other", label: "Any other format" },
] as const satisfies readonly SelectOption<QualityTierDto>[];

const floorOptions: SelectOption<string>[] = [{ value: "", label: "No minimum" }, ...tiers];

const save = useSettingsMutation(
  (patch: Partial<PreferencesDto>, cached) =>
    commands.savePreferences({ ...(cached?.preferences ?? preferences), ...patch }),
  (settings, patch) => ({ ...settings, preferences: { ...settings.preferences, ...patch } }),
);

const change = (patch: Partial<PreferencesDto>) => {
  save.mutate(patch);
};

const floor = computed({
  get: () => preferences.qualityFloor ?? "",
  set: (value: string) => {
    change({ qualityFloor: tiers.find((tier) => tier.value === value)?.value ?? null });
  },
});

const autoSearch = computed({
  get: () => preferences.autoSearch,
  set: (value: boolean) => {
    change({ autoSearch: value });
  },
});

const autoTransfer = computed({
  get: () => preferences.autoTransfer,
  set: (value: boolean) => {
    change({ autoTransfer: value });
  },
});
</script>

<template>
  <section class="section" aria-labelledby="preferences-title">
    <h2 id="preferences-title">Preferences</h2>
    <p>These apply as soon as you change them, and stay editable in Settings.</p>
    <UiSelect v-model="floor" class="floor" label="Lowest quality to download" :options="floorOptions" />
    <UiSwitch v-model="autoSearch" label="Search for wanted releases automatically" />
    <UiSwitch v-model="autoTransfer" label="Download the best match automatically" />
    <p v-if="save.message()" role="alert">{{ save.message() }}</p>
  </section>
</template>

<style scoped>
.section {
  display: grid;
  gap: var(--space-md);
}

.floor {
  max-width: 280px;
}
</style>
