<script setup lang="ts">
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed, ref } from "vue";

import { settingsQuery } from "@/app/queries";
import { commands, errorMessage, type AutoScopeDto } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiCheckbox from "@/shared/ui/UiCheckbox.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiSkeleton from "@/shared/ui/UiSkeleton.vue";
import UiTextField from "@/shared/ui/UiTextField.vue";

import DiscogsSection from "@/shared/settings/DiscogsSection.vue";
import FoldersSection from "@/shared/settings/FoldersSection.vue";
import HuntingSection from "@/shared/settings/HuntingSection.vue";
import QualitySection from "@/shared/settings/QualitySection.vue";
import SoulseekSection from "@/shared/settings/SoulseekSection.vue";
import ConnectionsPanel from "@/shared/settings/ConnectionsPanel.vue";
import DangerZone from "@/shared/settings/DangerZone.vue";

const client = useQueryClient();
const settings = useQuery(settingsQuery);
const view = computed(() => settings.data.value);

/** The auto scope, edited on a copy like the schedule: nothing changes until Save. */
const scope = ref<AutoScopeDto | null>(null);
const editingScope = computed(() => scope.value !== null);

const resetScope = () => {
  const current = view.value?.autoScope;
  scope.value =
    current === null || current === undefined
      ? { status: null, genre: null, decade: null, unknownDecade: false, letter: null }
      : { ...current };
};

const saveScope = useMutation({
  mutationFn: (next: AutoScopeDto) => commands.saveAutoScope(next),
  onSuccess: () => {
    scope.value = null;
    void client.invalidateQueries({ queryKey: settingsQuery.queryKey });
  },
});

const duplicates = useQuery({
  queryKey: ["duplicates"] as const,
  queryFn: () => commands.findDuplicates(),
  enabled: false,
});

const rename = useMutation({
  mutationFn: (apply: boolean) => commands.retagAndRename(apply),
});

const repoint = useMutation({
  mutationFn: ({ from, to }: { from: string; to: string }) => commands.repointLibraryRoot(from, to),
});

const repointFrom = ref("");
const repointTo = ref("");

const error = computed(() => {
  for (const failure of [
    saveScope.error.value,
    rename.error.value,
    repoint.error.value,
    duplicates.error.value,
  ]) {
    if (failure) {
      return errorMessage(failure);
    }
  }
  return undefined;
});

const renameLine = computed(() => {
  const report = rename.data.value;
  if (report === undefined) {
    return undefined;
  }
  if (report.moved > 0 || report.failed.length > 0) {
    return `Moved ${String(report.moved)}, ${String(report.failed.length)} failed.`;
  }
  return report.wouldMove === 0
    ? "Every filed track is named as Discogs says."
    : `${String(report.wouldMove)} files would be renamed; ${String(report.alreadyNamed)} are already right.`;
});

const repointLine = computed(() => {
  const updated = repoint.data.value;
  return updated === undefined ? undefined : `Rewrote ${String(updated)} filed paths.`;
});
</script>

<template>
  <section class="settings-page" aria-labelledby="settings-title" :aria-busy="settings.isPending.value">
    <UiPageHeader title="Settings" title-id="settings-title" />
    <UiSkeleton v-if="settings.isPending.value" shape="text" :lines="6" />
    <UiEmptyState
      v-else-if="!view"
      icon="alert"
      role="alert"
      title="Could not read the settings"
      body="The app's store did not answer."
    />
    <template v-else>
      <p v-if="error" role="alert">{{ error }}</p>
      <!-- The draft's order: what the app is connected to, then the collection, then how hard it tries, then what
           counts as good, then where files go. Connections first because it answers "is anything broken at all". -->
      <ConnectionsPanel />
      <DiscogsSection :connected="view.discogsConnected" :username="view.discogsUsername" />
      <SoulseekSection :settings="view" />
      <HuntingSection :preferences="view.preferences" />
      <QualitySection :preferences="view.preferences" />
      <FoldersSection :saved="view.folders" />

      <!-- The auto scope: the library's own filter vocabulary (story 7.2). -->
      <section class="section" aria-labelledby="scope-title">
        <h2 id="scope-title">Auto scope</h2>
        <p class="note">Which releases the automatic stages may start work on.</p>
        <template v-if="!editingScope">
          <p v-if="view.autoScope === null" class="note">Every release in the collection.</p>
          <p v-else class="note">
            Filtered:
            {{
              [
                view.autoScope.genre,
                view.autoScope.decade ? `${String(view.autoScope.decade)}s` : null,
                view.autoScope.status,
              ]
                .filter(Boolean)
                .join(" · ") || "no fields set"
            }}
          </p>
          <div>
            <UiButton size="sm" @click="resetScope">Edit the filter</UiButton>
          </div>
        </template>
        <template v-else-if="scope">
          <UiTextField
            :model-value="scope.genre ?? ''"
            label="Genre"
            size="sm"
            placeholder="Any genre"
            @update:model-value="(value) => (scope = { ...scope!, genre: value || null })"
          />
          <UiTextField
            :model-value="scope.decade === null ? '' : String(scope.decade)"
            label="Decade (first year)"
            size="sm"
            placeholder="Any decade"
            @update:model-value="(value) => (scope = { ...scope!, decade: value ? Number(value) : null })"
          />
          <UiCheckbox
            :model-value="scope.unknownDecade"
            label="Only releases with an unknown year"
            @update:model-value="(on) => (scope = { ...scope!, unknownDecade: on === true })"
          />
          <div class="actions">
            <UiButton
              variant="primary"
              size="sm"
              :busy="saveScope.isPending.value"
              @click="saveScope.mutate(scope)"
              >Save filter</UiButton
            >
            <UiButton size="sm" @click="scope = null">Cancel</UiButton>
          </div>
        </template>
      </section>

      <!-- Library tools (14.3): read first, then act. -->
      <section class="section" aria-labelledby="tools-title">
        <h2 id="tools-title">Library tools</h2>
        <p class="note">These read the files the app filed. A dry run changes nothing.</p>

        <h3 id="duplicates-title">Duplicate copies</h3>
        <p v-if="duplicates.data.value && duplicates.data.value.length === 0" class="note">
          No track is filed twice.
        </p>
        <ul v-else-if="duplicates.data.value" class="findings" aria-labelledby="duplicates-title">
          <li v-for="group in duplicates.data.value" :key="`${String(group.release)}-${group.title}`">
            <span>{{ group.title }}</span>
            <span class="muted">{{ group.copies }} copies</span>
          </li>
        </ul>
        <div>
          <UiButton size="sm" :busy="duplicates.isFetching.value" @click="duplicates.refetch()">
            Find duplicates
          </UiButton>
        </div>

        <h3 id="rename-title">Retag and rename</h3>
        <p class="note">Names files and fills tags from Discogs data.</p>
        <p v-if="renameLine" role="status">{{ renameLine }}</p>
        <ul v-if="rename.data.value && rename.data.value.examples.length > 0" class="findings">
          <li v-for="file in rename.data.value.examples" :key="file">
            <span class="muted">{{ file }}</span>
          </li>
        </ul>
        <div class="actions">
          <UiButton size="sm" :busy="rename.isPending.value" @click="rename.mutate(false)">
            Dry run
          </UiButton>
          <UiButton variant="primary" size="sm" :busy="rename.isPending.value" @click="rename.mutate(true)"
            >Rename {{ String(rename.data.value?.wouldMove ?? 0) }} files</UiButton
          >
        </div>

        <h3 id="repoint-title">Repoint the library root</h3>
        <p class="note">
          After moving the library folder yourself: the files are where you put them, and this makes the store
          agree.
        </p>
        <p v-if="repointLine" role="status">{{ repointLine }}</p>
        <UiTextField v-model="repointFrom" label="Old root" size="sm" />
        <UiTextField v-model="repointTo" label="New root" size="sm" />
        <div>
          <UiButton
            size="sm"
            :disabled="repointFrom === '' || repointTo === ''"
            :busy="repoint.isPending.value"
            @click="repoint.mutate({ from: repointFrom, to: repointTo })"
            >Repoint</UiButton
          >
        </div>
      </section>

      <DangerZone />
    </template>
  </section>
</template>

<style scoped>
.settings-page {
  display: grid;
  gap: var(--space-2xl);
  max-width: 640px;
}

.section {
  display: grid;
  gap: var(--space-md);
}

.note {
  margin: 0;
  font-size: var(--font-size-callout);
  color: var(--color-fg-3);
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-sm);
}

.findings {
  display: grid;
  gap: var(--space-2xs);
  margin: 0;
  padding: 0;
  list-style: none;
  font-size: var(--font-size-callout);
}

.findings li {
  display: flex;
  justify-content: space-between;
  gap: var(--space-md);
}

.muted {
  color: var(--color-fg-3);
}
</style>
