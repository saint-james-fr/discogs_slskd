<script setup lang="ts">
/**
 * Quality: the floor, and the order formats rank in. Separate from hunting rules — this is "what counts as good
 * enough", while hunting rules are "go ahead".
 */
import { computed } from "vue";

import QualityBadge from "@/shared/QualityBadge.vue";
import { commands, type PreferencesDto } from "@/shared/ipc";
import { TIERS, qualityBand, tierLabel } from "@/shared/quality-tier";
import UiIconButton from "@/shared/ui/UiIconButton.vue";
import UiSelect, { type SelectOption } from "@/shared/ui/UiSelect.vue";
import UiSettingsGroup from "@/shared/ui/UiSettingsGroup.vue";
import UiSettingsRow from "@/shared/ui/UiSettingsRow.vue";

import { useSettingsMutation } from "./settings-mutation";

const { preferences } = defineProps<{ preferences: PreferencesDto }>();

const tiers = TIERS.map((value) => ({ value, label: tierLabel[value] }));

const floorOptions: SelectOption<string>[] = [{ value: "", label: "No minimum" }, ...tiers];

const save = useSettingsMutation(
  (patch: Partial<PreferencesDto>, cached) =>
    commands.savePreferences({ ...(cached?.preferences ?? preferences), ...patch }),
  (settings, patch) => ({ ...settings, preferences: { ...settings.preferences, ...patch } }),
);

const floor = computed({
  get: () => preferences.qualityFloor ?? "",
  set: (value: string) => {
    save.mutate({ qualityFloor: tiers.find((tier) => tier.value === value)?.value ?? null });
  },
});

/** Moves one tier a place up (-1) or down (+1) in the order candidates rank by. */
const move = (index: number, step: -1 | 1) => {
  const order = [...preferences.tierOrder];
  const [tier] = order.splice(index, 1);
  if (tier) {
    order.splice(index + step, 0, tier);
    save.mutate({ tierOrder: order });
  }
};
</script>

<template>
  <section class="section" aria-labelledby="quality-title">
    <header class="section-head">
      <h2 id="quality-title">Quality</h2>
      <p class="section-note">
        Define the lowest audio format acceptable for automatic downloads and how equal-coverage sources break
        ties.
      </p>
    </header>

    <UiSettingsGroup>
      <UiSettingsRow
        label="Quality floor"
        description="Holds back any copy below this format instead of downloading it automatically."
        hint="Auto never crosses this floor. You can always click Take anyway on a release page."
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
      description="When two sources hold the same number of Discogs tracks, the format higher in this list wins."
    >
      <ol class="tiers" aria-labelledby="tier-order-title" aria-describedby="tier-order-help">
        <li v-for="(tier, index) in preferences.tierOrder" :key="tier" class="tier">
          <span class="rank">{{ index + 1 }}</span>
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
          Track coverage always comes first: a complete album ranks above a partial rip in a higher format.
        </p>
      </template>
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
  list-style: none;
}

.tier {
  display: grid;
  grid-template-columns: 20px 1fr auto auto;
  align-items: center;
  gap: var(--space-sm);
  padding: var(--space-md) var(--space-xl);
}

.tier + .tier {
  border-block-start: var(--border-hairline) solid var(--color-hairline);
}

.rank {
  color: var(--color-fg-3);
  font-size: var(--font-size-caption);
  font-weight: var(--font-weight-medium);
  font-variant-numeric: tabular-nums;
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
