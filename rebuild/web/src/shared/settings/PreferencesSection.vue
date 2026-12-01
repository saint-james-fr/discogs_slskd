<script setup lang="ts">
import { computed } from "vue";

import QualityBadge from "@/shared/QualityBadge.vue";
import { commands, type PreferencesDto } from "@/shared/ipc";
import { TIERS, qualityBand, tierLabel } from "@/shared/quality-tier";
import UiIconButton from "@/shared/ui/UiIconButton.vue";
import UiSelect, { type SelectOption } from "@/shared/ui/UiSelect.vue";
import UiSettingsGroup from "@/shared/ui/UiSettingsGroup.vue";
import UiSettingsRow from "@/shared/ui/UiSettingsRow.vue";
import UiSwitch from "@/shared/ui/UiSwitch.vue";

import { useSettingsMutation } from "./settings-mutation";

const { preferences } = defineProps<{ preferences: PreferencesDto }>();

const tiers = TIERS.map((value) => ({ value, label: tierLabel[value] }));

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

/** Moves one tier a place up (-1) or down (+1) in the order candidates rank by. */
const move = (index: number, step: -1 | 1) => {
  const order = [...preferences.tierOrder];
  const [tier] = order.splice(index, 1);
  if (tier) {
    order.splice(index + step, 0, tier);
    change({ tierOrder: order });
  }
};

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
    <header class="section-head">
      <h2 id="preferences-title">Quality and automation</h2>
      <p class="section-note">
        These apply as soon as you change them, and stay editable anytime in Settings.
      </p>
    </header>

    <UiSettingsGroup>
      <UiSettingsRow
        label="Quality floor"
        description="Lowest format the app will download automatically. Copies below this wait for your approval."
      >
        <UiSelect
          v-model="floor"
          class="floor"
          label="Lowest quality to download"
          hide-label
          size="sm"
          :options="floorOptions"
        />
      </UiSettingsRow>
    </UiSettingsGroup>

    <UiSettingsGroup
      title="Format order"
      title-id="tier-order-title"
      description="Sources holding the same tracks rank by format, in this order, best first."
    >
      <ol class="tiers" aria-labelledby="tier-order-title" aria-describedby="tier-order-help">
        <li v-for="(tier, index) in preferences.tierOrder" :key="tier" class="tier">
          <span class="tier-name"
            ><QualityBadge
              :tier="tier"
              :band="qualityBand(preferences.tierOrder, tier, preferences.qualityFloor)"
          /></span>
          <UiIconButton
            icon="chevron-up"
            size="sm"
            :label="`Move ${tierLabel[tier]} up`"
            :disabled="index === 0"
            @click="move(index, -1)"
          />
          <UiIconButton
            icon="chevron-down"
            size="sm"
            :label="`Move ${tierLabel[tier]} down`"
            :disabled="index === preferences.tierOrder.length - 1"
            @click="move(index, 1)"
          />
        </li>
      </ol>
      <template #footer>
        <p id="tier-order-help" class="help-line">
          Sources holding the same tracks rank by format, in this order, best first.
        </p>
      </template>
    </UiSettingsGroup>

    <UiSettingsGroup title="Automatic stages" title-id="onboarding-auto-title">
      <UiSettingsRow
        label="Search for wanted releases automatically"
        description="Starts Soulseek hunts in the background for unhunted releases in your collection."
      >
        <UiSwitch v-model="autoSearch" label="Search for wanted releases automatically" hide-label />
      </UiSettingsRow>
      <UiSettingsRow
        label="Download the best match automatically"
        description="Queues the top verified source at or above your quality floor once found."
      >
        <UiSwitch v-model="autoTransfer" label="Download the best match automatically" hide-label />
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

.floor {
  min-width: 180px;
}

.tiers {
  display: grid;
  margin: 0;
  padding: 0;
  counter-reset: tier;
  list-style: none;
}

.tier {
  display: grid;
  grid-template-columns: 20px 1fr auto auto;
  align-items: center;
  gap: var(--space-sm);
  padding: var(--space-md) var(--space-xl);
  counter-increment: tier;
}

.tier::before {
  color: var(--color-fg-3);
  font-size: var(--font-size-caption);
  font-weight: var(--font-weight-medium);
  font-variant-numeric: tabular-nums;
  content: counter(tier);
}

.tier + .tier {
  border-block-start: var(--border-hairline) solid var(--color-hairline);
}

.tier-name {
  color: var(--color-fg);
  font-size: var(--font-size-body);
  font-weight: var(--font-weight-medium);
}

.help-line {
  margin: 0;
}

.error {
  margin: 0;
  color: var(--color-bad);
  font-size: var(--font-size-callout);
}
</style>
