<script setup lang="ts">
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";

import { settingsQuery } from "@/app/queries";
import { commands, errorMessage, type AutoScopeDto } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiCheckbox from "@/shared/ui/UiCheckbox.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiSkeleton from "@/shared/ui/UiSkeleton.vue";
import UiTextField from "@/shared/ui/UiTextField.vue";

import ConnectionsPanel from "@/shared/settings/ConnectionsPanel.vue";
import DangerZone from "@/shared/settings/DangerZone.vue";
import DiagnosticsSection from "@/shared/settings/DiagnosticsSection.vue";
import DiscogsSection from "@/shared/settings/DiscogsSection.vue";
import FoldersSection from "@/shared/settings/FoldersSection.vue";
import HuntingSection from "@/shared/settings/HuntingSection.vue";
import QualitySection from "@/shared/settings/QualitySection.vue";
import SoulseekSection from "@/shared/settings/SoulseekSection.vue";

const route = useRoute();
const router = useRouter();
const client = useQueryClient();
const settings = useQuery(settingsQuery);
const view = computed(() => settings.data.value);

/**
 * One section at a time behind a vertical subnav, with an `Advanced` divider before the two that can break things.
 * This is the draft's shape (`07-settings.html`), and it is better than both apps had: the reference wraps its
 * sections into two rows of tabs, which is the "everything stacked" complaint in a different form, and the rebuild
 * had one long column with no way to see what else there was.
 */
const SECTIONS = [
  { key: "connections", label: "Connections" },
  { key: "discogs", label: "Discogs" },
  { key: "soulseek", label: "Soulseek" },
  { key: "hunting", label: "Hunting rules" },
  { key: "quality", label: "Quality" },
  { key: "folders", label: "Folders" },
  { key: "scope", label: "Auto scope" },
  { key: "tools", label: "Library tools" },
] as const;

const ADVANCED = [
  { key: "diagnostics", label: "Diagnostics" },
  { key: "danger", label: "Danger zone" },
] as const;

type SectionKey = (typeof SECTIONS)[number]["key"] | (typeof ADVANCED)[number]["key"];

const isSection = (value: unknown): value is SectionKey =>
  typeof value === "string" && [...SECTIONS, ...ADVANCED].some((section) => section.key === value);

/** Which section is open. In the address, so a link to "the hunting rules" or to Diagnostics is a real link. */
const open = computed((): SectionKey => {
  const named = route.query.section;
  return isSection(named) ? named : "connections";
});

const show = (key: SectionKey) => {
  void router.push({ query: { ...route.query, section: key } });
};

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

// A Settings page opened on another section drops a half-edited scope: the copy belongs to the section it was made
// in, and keeping it would make the next visit to "Auto scope" start from something the user cannot see.
watch(open, () => {
  scope.value = null;
});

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

const enrich = useMutation({
  mutationFn: ({ apply, rename }: { apply: boolean; rename: boolean }) =>
    commands.enrichLibrary(apply, rename),
});

/// Off by default: a rename moves a path, and every other app holding the old one stops resolving it.
const renameFiles = ref(false);

const enrichLine = computed(() => {
  const result = enrich.data.value;
  if (result === undefined) {
    return undefined;
  }
  if (result.tagged > 0 || result.deleted > 0 || result.moved > 0) {
    return `Retagged ${String(result.tagged)}, renamed ${String(result.moved)}, deleted ${String(result.deleted)}, ${String(result.failed.length)} failed.`;
  }
  return `${String(result.releases)} releases, ${String(result.tagChanges)} tag changes, ${String(result.deletions)} files to delete.`;
});

const repointFrom = ref("");
const repointTo = ref("");

const error = computed(() => {
  for (const failure of [
    saveScope.error.value,
    rename.error.value,
    enrich.error.value,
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
    <div v-else class="layout">
      <!-- Vertical, one section at a time, `Advanced` marked off: the draft's subnav, which neither app had. -->
      <nav class="subnav" aria-label="Settings sections">
        <button
          v-for="section in SECTIONS"
          :key="section.key"
          type="button"
          class="subnav-item"
          :aria-current="open === section.key ? 'page' : undefined"
          @click="show(section.key)"
        >
          {{ section.label }}
        </button>
        <p class="subnav-divider">Advanced</p>
        <button
          v-for="section in ADVANCED"
          :key="section.key"
          type="button"
          class="subnav-item"
          :aria-current="open === section.key ? 'page' : undefined"
          @click="show(section.key)"
        >
          {{ section.label }}
        </button>
      </nav>

      <div class="panels">
        <p v-if="error" role="alert">{{ error }}</p>
        <ConnectionsPanel v-if="open === 'connections'" />
        <DiscogsSection
          v-else-if="open === 'discogs'"
          :connected="view.discogsConnected"
          :username="view.discogsUsername"
        />
        <SoulseekSection v-else-if="open === 'soulseek'" :settings="view" />
        <HuntingSection v-else-if="open === 'hunting'" :preferences="view.preferences" />
        <QualitySection v-else-if="open === 'quality'" :preferences="view.preferences" />
        <FoldersSection v-else-if="open === 'folders'" :saved="view.folders" />

        <!-- The auto scope: the library's own filter vocabulary (story 7.2). -->
        <section v-else-if="open === 'scope'" class="section" aria-labelledby="scope-title">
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
        <section v-else-if="open === 'tools'" class="section" aria-labelledby="tools-title">
          <h2 id="tools-title">Library tools</h2>
          <p class="note">These read the files the app filed. A dry run changes nothing.</p>

          <h3 id="duplicates-title">Duplicate copies</h3>
          <p v-if="duplicates.data.value && duplicates.data.value.length === 0" class="note">
            No track is filed twice.
          </p>
          <ul v-else-if="duplicates.data.value" class="findings" aria-labelledby="duplicates-title">
            <li v-for="group in duplicates.data.value" :key="`${String(group.release)}-${group.title}`">
              <span>{{ group.title }}</span>
              <span class="muted">
                {{ group.copies }} copies
                <template v-if="group.creditedVariant"> · paired by name and length</template>
              </span>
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

          <h3 id="enrich-title">Tags and duplicate copies</h3>
          <p class="note">
            Writes the Discogs album, artist, style, label and catalog number into each file, and removes a
            copy whose track the folder also holds in a better format. The dry run writes a report; nothing is
            deleted until you have read it.
          </p>
          <p v-if="enrichLine" role="status">{{ enrichLine }}</p>
          <p v-if="enrich.data.value" class="muted">{{ enrich.data.value.reportPath }}</p>
          <p v-if="enrich.data.value && renameFiles" class="muted">
            Renames are logged to {{ enrich.data.value.renameLogPath }} so other apps can be updated.
          </p>
          <div class="actions">
            <UiButton
              size="sm"
              :busy="enrich.isPending.value"
              @click="enrich.mutate({ apply: false, rename: renameFiles })"
            >
              Write the report
            </UiButton>
            <UiButton
              variant="primary"
              size="sm"
              :busy="enrich.isPending.value"
              @click="enrich.mutate({ apply: true, rename: renameFiles })"
              >Retag and clean up</UiButton
            >
          </div>
          <p class="note">
            <UiCheckbox
              :model-value="renameFiles"
              label="Also rename files to their Discogs title"
              @update:model-value="(on) => (renameFiles = on === true)"
            />
            A rename moves the file, so any playlist, cue sheet or DJ library holding the old path stops
            resolving it. Off by default.
          </p>

          <h3 id="repoint-title">Repoint the library root</h3>
          <p class="note">
            After moving the library folder yourself: the files are where you put them, and this makes the
            store agree.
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

        <DiagnosticsSection v-else-if="open === 'diagnostics'" />
        <DangerZone v-else-if="open === 'danger'" />
      </div>
    </div>
  </section>
</template>

<style scoped>
.settings-page {
  display: grid;
  gap: var(--space-lg);
}

.layout {
  display: grid;
  grid-template-columns: 12rem minmax(0, 40rem);
  align-items: start;
  gap: var(--space-2xl);
}

.subnav {
  position: sticky;
  inset-block-start: var(--space-lg);
  display: grid;
  gap: var(--space-2xs);
}

.subnav-item {
  padding: var(--space-2xs) var(--space-md);
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-fg-2);
  font: inherit;
  text-align: start;
  cursor: pointer;
}

.subnav-item:hover {
  background-color: var(--color-hover);
}

.subnav-item[aria-current="page"] {
  background-color: var(--color-selected);
  color: var(--color-fg);
  font-weight: var(--font-weight-medium);
}

/* The divider is a label, not a heading: it names a group of buttons and nothing in the page's outline turns on it. */
.subnav-divider {
  margin: var(--space-md) 0 var(--space-2xs);
  padding-block-start: var(--space-md);
  border-block-start: var(--border-hairline) solid var(--color-hairline);
  color: var(--color-fg-3);
  font-size: var(--font-size-caption);
  font-weight: var(--font-weight-semibold);
  letter-spacing: var(--tracking-caps);
  text-transform: uppercase;
}

.panels {
  display: grid;
  gap: var(--space-2xl);
  min-width: 0;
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
