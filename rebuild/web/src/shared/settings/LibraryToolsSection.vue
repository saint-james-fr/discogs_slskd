<script setup lang="ts">
/**
 * Library tools: the bulk pass over filed music, and nothing else. Duplicates are listed on Library health, per-row
 * fixes live there too, and Repoint sits beside the folder it points at.
 */
import { useMutation } from "@tanstack/vue-query";
import { computed } from "vue";

import { commands, errorMessage } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiSettingsGroup from "@/shared/ui/UiSettingsGroup.vue";
import UiSettingsRow from "@/shared/ui/UiSettingsRow.vue";

const enrich = useMutation({
  mutationFn: (apply: boolean) => commands.enrichLibrary(apply),
});

const enrichLine = computed(() => {
  const result = enrich.data.value;
  if (result === undefined) {
    return undefined;
  }
  if (result.tagged > 0 || result.deleted > 0) {
    return `Retagged ${String(result.tagged)}, deleted ${String(result.deleted)}, ${String(result.failed.length)} failed.`;
  }
  return `${String(result.releases)} releases, ${String(result.tagChanges)} tag changes, ${String(result.deletions)} files to delete.`;
});

const error = computed(() => (enrich.error.value ? errorMessage(enrich.error.value) : undefined));
</script>

<template>
  <section class="section" aria-labelledby="tools-title">
    <header class="section-head">
      <h2 id="tools-title">Library tools</h2>
      <p class="section-note">
        Bulk maintenance over files darksoulseek filed into your library. Dry runs and reports change nothing
        on disk.
      </p>
    </header>

    <p v-if="error" class="error" role="alert">{{ error }}</p>

    <UiSettingsGroup
      title="Clean up"
      title-id="enrich-title"
      description="Writes Discogs album, artist, style, label, and catalog number tags into filed audio, and removes lower-quality duplicate copies when a better format sits in the same folder. It never moves a file."
    >
      <UiSettingsRow
        label="Cleanup pass"
        description="Write a dry-run report first to review proposed tag updates and deletions before applying them."
      >
        <div class="actions">
          <UiButton size="sm" :busy="enrich.isPending.value" @click="enrich.mutate(false)">
            Write the report
          </UiButton>
          <!-- It deletes lower-quality duplicate copies, so it is the danger variant despite being the main action. -->
          <UiButton variant="danger" size="sm" :busy="enrich.isPending.value" @click="enrich.mutate(true)">
            Retag and clean up
          </UiButton>
        </div>
      </UiSettingsRow>
      <UiSettingsRow v-if="enrich.data.value" layout="stacked">
        <p v-if="enrichLine" class="status" role="status">{{ enrichLine }}</p>
        <p class="muted">{{ enrich.data.value.reportPath }}</p>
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

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-sm);
}

.muted {
  margin: 0;
  color: var(--color-fg-3);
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
