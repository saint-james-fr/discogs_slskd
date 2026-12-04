<script setup lang="ts">
/**
 * The danger zone (story 14.5): the three "stop it now" actions, each confirmed twice because none of them can be
 * undone. They are the escape hatch for a stuck hunt or a dying peer, not a way to tidy the library: nothing on disk
 * is ever deleted.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed, ref } from "vue";

import { commands, errorMessage, type StoppedDto } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiCheckbox from "@/shared/ui/UiCheckbox.vue";
import UiPill from "@/shared/ui/UiPill.vue";
import UiSettingsGroup from "@/shared/ui/UiSettingsGroup.vue";
import UiSettingsRow from "@/shared/ui/UiSettingsRow.vue";

const client = useQueryClient();

const running = useQuery({
  queryKey: ["running"] as const,
  queryFn: () => commands.getRunning(),
});

const view = computed(() => running.data.value);

/** Which button is asking "are you sure": only one at a time, so the page never has two confirmations open. */
const confirming = ref<"hunts" | "downloads" | "automation" | null>(null);
const alsoDownloads = ref(false);

const result = ref<string | null>(null);
const failure = ref<string | null>(null);

const describe = (stopped: StoppedDto): string => {
  const parts: string[] = [];
  if (stopped.automationOff) {
    parts.push("Automatic stages are off");
  }
  if (stopped.hunts > 0) {
    parts.push(`${String(stopped.hunts)} ${stopped.hunts === 1 ? "hunt" : "hunts"} cleared`);
  }
  if (stopped.transfers > 0) {
    parts.push(`${String(stopped.transfers)} ${stopped.transfers === 1 ? "download" : "downloads"} stopped`);
  }
  const done =
    parts.length > 0 ? `${parts.join("; ")}. Nothing in your library was deleted.` : "Nothing was running.";
  return stopped.failures.length > 0
    ? `${done} ${String(stopped.failures.length)} could not be stopped.`
    : done;
};

const after = async (stopped: StoppedDto) => {
  result.value = describe(stopped);
  failure.value = null;
  confirming.value = null;
  alsoDownloads.value = false;
  await client.invalidateQueries();
};

const failed = (error: unknown) => {
  failure.value = errorMessage(error);
  result.value = null;
};

const clearHunts = useMutation({
  mutationFn: () => commands.clearSearchQueue(),
  onSuccess: after,
  onError: failed,
});
const cancelDownloads = useMutation({
  mutationFn: () => commands.cancelAllDownloads(),
  onSuccess: after,
  onError: failed,
});
const stopAutomation = useMutation({
  mutationFn: () => commands.stopAllAutomation(alsoDownloads.value),
  onSuccess: after,
  onError: failed,
});

const busy = computed(
  () => clearHunts.isPending.value || cancelDownloads.isPending.value || stopAutomation.isPending.value,
);
</script>

<template>
  <section class="section" aria-labelledby="danger-title">
    <header class="section-head">
      <h2 id="danger-title">Danger zone</h2>
      <p class="section-note">
        Emergency controls to stop active work when something is stuck. Nothing already filed in your library
        is ever deleted, and cleared hunts keep the sources they already found.
      </p>
    </header>

    <p v-if="result" class="status" role="status">{{ result }}</p>
    <p v-if="failure" class="error" role="alert">{{ failure }}</p>

    <UiSettingsGroup v-if="view">
      <UiSettingsRow
        label="Clear search queue"
        description="Cancels waiting searches and returns hunting releases to not hunted."
        hint="Sources already discovered are preserved, so re-hunting later does not lose them."
      >
        <template #meta>
          <UiPill :tone="view.hunts === 0 ? 'neutral' : 'accent'">{{ view.hunts }} hunting</UiPill>
        </template>
        <template v-if="confirming !== 'hunts'">
          <UiButton
            variant="danger"
            size="sm"
            :disabled="view.hunts === 0 || busy"
            @click="confirming = 'hunts'"
          >
            Clear search queue
          </UiButton>
        </template>
        <div v-else class="confirm">
          <p>Clear {{ view.hunts }} hunts now?</p>
          <UiButton variant="danger" size="sm" :busy="busy" @click="clearHunts.mutate()">Yes, clear</UiButton>
          <UiButton
            variant="plain"
            size="sm"
            class="max-shell:min-h-(--size-tap)"
            :disabled="busy"
            @click="confirming = null"
            >Back</UiButton
          >
        </div>
      </UiSettingsRow>

      <UiSettingsRow
        label="Cancel all downloads"
        description="Cancels every active transfer in Soulseek and returns those tracks to missing so they can be queued again."
        hint="Finished files already in your library are untouched."
      >
        <template #meta>
          <UiPill :tone="view.transfers === 0 ? 'neutral' : 'accent'">
            {{ view.transfers }} downloading
          </UiPill>
        </template>
        <template v-if="confirming !== 'downloads'">
          <UiButton
            variant="danger"
            size="sm"
            :disabled="view.transfers === 0 || busy"
            @click="confirming = 'downloads'"
          >
            Cancel all downloads
          </UiButton>
        </template>
        <div v-else class="confirm">
          <p>Stop every active transfer?</p>
          <UiButton variant="danger" size="sm" :busy="busy" @click="cancelDownloads.mutate()">
            Yes, cancel
          </UiButton>
          <UiButton
            variant="plain"
            size="sm"
            class="max-shell:min-h-(--size-tap)"
            :disabled="busy"
            @click="confirming = null"
            >Back</UiButton
          >
        </div>
      </UiSettingsRow>

      <UiSettingsRow
        label="Stop all automation"
        description="Turns off both Auto search and Auto download and clears the search queue in one step."
        :hint="`Currently: Auto search ${view.autoSearch ? 'on' : 'off'} · Auto download ${view.autoTransfer ? 'on' : 'off'}.`"
      >
        <div v-if="confirming !== 'automation'" class="auto-stop">
          <UiCheckbox
            :model-value="alsoDownloads"
            label="Also cancel active downloads"
            :disabled="view.transfers === 0 || busy"
            @update:model-value="(on) => (alsoDownloads = on === true)"
          />
          <div>
            <UiButton variant="danger" size="sm" :disabled="busy" @click="confirming = 'automation'">
              Stop all automation
            </UiButton>
          </div>
        </div>
        <div v-else class="confirm">
          <p>Turn auto off, clear searches, and cancel downloads?</p>
          <UiButton variant="danger" size="sm" :busy="busy" @click="stopAutomation.mutate()">
            Yes, stop
          </UiButton>
          <UiButton
            variant="plain"
            size="sm"
            class="max-shell:min-h-(--size-tap)"
            :disabled="busy"
            @click="confirming = null"
            >Back</UiButton
          >
        </div>
      </UiSettingsRow>
    </UiSettingsGroup>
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

.auto-stop {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-md);
}

/* The confirmation is a compact block in the row's action column: question, then its two answers. */
.confirm {
  display: grid;
  justify-items: end;
  gap: var(--space-sm);
}

.confirm p {
  margin: 0;
  color: var(--color-fg);
  font-size: var(--font-size-callout);
}

.status {
  margin: 0;
  color: var(--color-fg);
  font-size: var(--font-size-callout);
  font-weight: var(--font-weight-medium);
}

.error {
  margin: 0;
  color: var(--color-bad);
  font-size: var(--font-size-callout);
}
</style>
