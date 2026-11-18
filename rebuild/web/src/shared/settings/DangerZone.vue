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
    <h2 id="danger-title">Danger zone</h2>
    <p class="note">
      Stop what is running when something is stuck. Nothing already in your library is deleted, and a hunt you
      clear keeps the sources it found.
    </p>
    <p v-if="result" role="status">{{ result }}</p>
    <p v-if="failure" role="alert">{{ failure }}</p>

    <div v-if="view" class="card">
      <h3 id="cleared-title">Clear search queue</h3>
      <p class="count">
        <UiPill :tone="view.hunts === 0 ? 'neutral' : 'accent'">{{ view.hunts }} hunting</UiPill>
      </p>
      <p class="note">Releases go back to not hunted. Waiting searches are cancelled.</p>
      <template v-if="confirming !== 'hunts'">
        <UiButton size="sm" :disabled="view.hunts === 0 || busy" @click="confirming = 'hunts'">
          Clear search queue
        </UiButton>
      </template>
      <div v-else class="confirm">
        <p>Clear {{ view.hunts }} hunts now?</p>
        <UiButton variant="danger" size="sm" :busy="busy" @click="clearHunts.mutate()"> Yes, clear </UiButton>
        <UiButton size="sm" :disabled="busy" @click="confirming = null">Back</UiButton>
      </div>
    </div>

    <div v-if="view" class="card">
      <h3 id="cancel-title">Cancel all downloads</h3>
      <p class="count">
        <UiPill :tone="view.transfers === 0 ? 'neutral' : 'accent'">{{ view.transfers }} downloading</UiPill>
      </p>
      <p class="note">
        Each transfer is cancelled in Soulseek first. Those tracks go back to missing, and can be queued
        again.
      </p>
      <template v-if="confirming !== 'downloads'">
        <UiButton size="sm" :disabled="view.transfers === 0 || busy" @click="confirming = 'downloads'">
          Cancel all downloads
        </UiButton>
      </template>
      <div v-else class="confirm">
        <p>Stop every active transfer?</p>
        <UiButton variant="danger" size="sm" :busy="busy" @click="cancelDownloads.mutate()">
          Yes, cancel
        </UiButton>
        <UiButton size="sm" :disabled="busy" @click="confirming = null">Back</UiButton>
      </div>
    </div>

    <div v-if="view" class="card">
      <h3 id="automation-title">Stop all automation</h3>
      <p class="count">
        Auto search {{ view.autoSearch ? "on" : "off" }} · auto download
        {{ view.autoTransfer ? "on" : "off" }}
      </p>
      <p class="note">Turns both automatic stages off and clears the search queue.</p>
      <template v-if="confirming !== 'automation'">
        <UiCheckbox
          :model-value="alsoDownloads"
          label="Also cancel active downloads"
          :disabled="view.transfers === 0 || busy"
          @update:model-value="(on) => (alsoDownloads = on === true)"
        />
        <UiButton size="sm" :disabled="busy" @click="confirming = 'automation'">
          Stop all automation
        </UiButton>
      </template>
      <div v-else class="confirm">
        <p>Turn auto off, clear searches, and cancel downloads?</p>
        <UiButton variant="danger" size="sm" :busy="busy" @click="stopAutomation.mutate()">
          Yes, stop
        </UiButton>
        <UiButton size="sm" :disabled="busy" @click="confirming = null">Back</UiButton>
      </div>
    </div>
  </section>
</template>

<style scoped>
.section {
  display: grid;
  gap: var(--space-md);
}

.card {
  display: grid;
  gap: var(--space-sm);
  padding: var(--space-md);
  border: var(--border-hairline) solid var(--color-hairline);
  border-radius: var(--radius-md);
  background-color: var(--color-panel);
}

.card h3 {
  margin: 0;
  font-size: var(--font-size-title-3);
  line-height: var(--line-height-title-3);
  font-weight: var(--font-weight-medium);
}

.note,
.count {
  margin: 0;
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
}

.note {
  color: var(--color-fg-3);
}

.count {
  color: var(--color-fg-2);
}

.confirm {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-sm);
}

.confirm p {
  flex: 1 1 12rem;
  margin: 0;
  font-size: var(--font-size-callout);
}
</style>
