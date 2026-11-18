<script setup lang="ts">
/**
 * Hunting rules: how hard the app tries on its own. The switches for the two automatic stages, and the scope they
 * may touch. Separate from Quality, as the Electron app has it — one is "what is good enough", this is "go ahead".
 */
import { computed } from "vue";

import { commands, type PreferencesDto } from "@/shared/ipc";
import UiSwitch from "@/shared/ui/UiSwitch.vue";

import { useSettingsMutation } from "./settings-mutation";

const { preferences } = defineProps<{ preferences: PreferencesDto }>();

const save = useSettingsMutation(
  (patch: Partial<PreferencesDto>, cached) =>
    commands.savePreferences({ ...(cached?.preferences ?? preferences), ...patch }),
  (settings, patch) => ({ ...settings, preferences: { ...settings.preferences, ...patch } }),
);

const autoSearch = computed({
  get: () => preferences.autoSearch,
  set: (value: boolean) => {
    save.mutate({ autoSearch: value });
  },
});

const autoTransfer = computed({
  get: () => preferences.autoTransfer,
  set: (value: boolean) => {
    save.mutate({ autoTransfer: value });
  },
});

const includeWantlist = computed({
  get: () => preferences.autoIncludeWantlist,
  set: (value: boolean) => {
    save.mutate({ autoIncludeWantlist: value });
  },
});
</script>

<template>
  <section class="section" aria-labelledby="hunting-title">
    <h2 id="hunting-title">Hunting rules</h2>
    <p class="note">
      Both stages start off. A hunt you start yourself always runs; these govern what the app starts on its
      own.
    </p>
    <UiSwitch v-model="autoSearch" label="Search for wanted releases automatically" />
    <UiSwitch v-model="autoTransfer" label="Download the best match automatically" />
    <UiSwitch v-model="includeWantlist" label="Let the automatic stages hunt the wantlist too" />
    <p v-if="save.message()" role="alert">{{ save.message() }}</p>
  </section>
</template>

<style scoped>
.section {
  display: grid;
  gap: var(--space-md);
}

.note {
  max-width: 60ch;
  margin: 0;
  font-size: var(--font-size-callout);
  color: var(--color-fg-3);
}
</style>
