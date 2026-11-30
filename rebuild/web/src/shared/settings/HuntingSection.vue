<script setup lang="ts">
/**
 * Hunting rules: how hard the app tries on its own. The switches for the two automatic stages, and the scope they
 * may touch. Separate from Quality — one is "what is good enough", this is "go ahead".
 */
import { computed } from "vue";

import { commands, type PreferencesDto } from "@/shared/ipc";
import UiSettingsGroup from "@/shared/ui/UiSettingsGroup.vue";
import UiSettingsRow from "@/shared/ui/UiSettingsRow.vue";
import UiSwitch from "@/shared/ui/UiSwitch.vue";

import { useSettingsMutation } from "./settings-mutation";

const { preferences } = defineProps<{ preferences: PreferencesDto }>();

const save = useSettingsMutation(
  (patch: Partial<PreferencesDto>, cached) =>
    commands.savePreferences({ ...(cached?.preferences ?? preferences), ...patch }),
  (settings, patch) => ({ ...settings, preferences: { ...settings.preferences, ...patch } }),
);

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
    <header class="section-head">
      <h2 id="hunting-title">Hunting rules</h2>
      <p class="section-note">
        Control what the app starts on its own in the background. Hunts and downloads you trigger manually
        always run regardless of these switches.
      </p>
    </header>

    <UiSettingsGroup>
      <UiSettingsRow
        label="Download the best match automatically"
        description="Queues the top verified source at or above your quality floor as soon as a hunt finds candidates."
        hint="Releases below your floor, with disagreeing sources, or with fuzzy matches still wait in Needs you."
      >
        <UiSwitch v-model="autoTransfer" label="Download the best match automatically" hide-label />
      </UiSettingsRow>

      <UiSettingsRow
        label="Always include the Discogs wantlist"
        description="Widens automatic hunting and downloading to your Discogs Wantlist in addition to your Collection."
        hint="Off by default: only your Collection is hunted on its own."
      >
        <UiSwitch v-model="includeWantlist" label="Always include the Discogs wantlist" hide-label />
      </UiSettingsRow>
    </UiSettingsGroup>

    <p v-if="save.message()" class="error" role="alert">{{ save.message() }}</p>
  </section>
</template>

<style scoped>
.section {
  display: grid;
  gap: var(--space-lg);
}

.section-head {
  display: grid;
  gap: var(--space-2xs);
}

.section-head h2 {
  margin: 0;
  color: var(--color-fg);
  font-size: var(--font-size-title-2);
  font-weight: var(--font-weight-semibold);
  line-height: var(--line-height-title-2);
}

.section-note {
  max-width: 60ch;
  margin: 0;
  color: var(--color-fg-2);
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
}

.error {
  margin: 0;
  color: var(--color-bad);
  font-size: var(--font-size-callout);
}
</style>
