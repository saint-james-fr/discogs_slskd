<script setup lang="ts">
/**
 * Quality: the floor, and the order formats rank in. The Electron app keeps this apart from its hunting rules for a
 * reason — the floor and the tier order are judgements about the music, while hunting rules are about how hard the
 * app tries. Splitting them means a reader looking for "what counts as good enough" is not walking past switches.
 */
import { computed } from "vue";

import { commands, type PreferencesDto } from "@/shared/ipc";
import { TIERS, tierLabel } from "@/shared/quality-tier";
import UiIconButton from "@/shared/ui/UiIconButton.vue";
import UiSelect, { type SelectOption } from "@/shared/ui/UiSelect.vue";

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
    <h2 id="quality-title">Quality</h2>
    <UiSelect v-model="floor" class="floor" label="Lowest quality to download" :options="floorOptions" />
    <p class="note">
      Below this, the app asks instead of downloading. Automation never crosses it; Take anyway on a release
      is yours to click.
    </p>
    <h3 id="tier-order-title">Format order</h3>
    <p id="tier-order-help">Candidates holding the same tracks rank by format, in this order, best first.</p>
    <ol class="tiers" aria-labelledby="tier-order-title" aria-describedby="tier-order-help">
      <li v-for="(tier, index) in preferences.tierOrder" :key="tier" class="tier">
        <span>{{ tierLabel[tier] }}</span>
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

.floor {
  max-width: 280px;
}

.tiers {
  display: grid;
  gap: var(--space-2xs);
  max-width: 280px;
}

.tier {
  display: grid;
  grid-template-columns: 1fr auto auto;
  align-items: center;
  gap: var(--space-xs);
}
</style>
