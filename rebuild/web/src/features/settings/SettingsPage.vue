<script setup lang="ts">
import { useMutation, useQuery } from "@tanstack/vue-query";
import { computed, ref } from "vue";
import { useRoute, useRouter } from "vue-router";

import { settingsQuery } from "@/app/queries";
import { commands, errorMessage } from "@/shared/ipc";
import type { MissingOnDiskDto } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiCheckbox from "@/shared/ui/UiCheckbox.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiSkeleton from "@/shared/ui/UiSkeleton.vue";
import UiTextField from "@/shared/ui/UiTextField.vue";

import AutoScopePanel from "@/shared/settings/AutoScopePanel.vue";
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

/// The files already filed from this report, so the row disappears without re-scanning the share.
const filed = ref<string[]>([]);
const fileIt = useMutation({
  mutationFn: (row: MissingOnDiskDto) => commands.fileLocalFile(row.release, row.position, row.path),
  onSuccess: (_result, row) => {
    filed.value = [...filed.value, row.path];
  },
});
const missingOnDisk = computed(() =>
  (enrich.data.value?.missingOnDisk ?? []).filter((row) => !filed.value.includes(row.path)),
);
const filedLine = computed(() =>
  fileIt.isSuccess.value ? "Filed. The track now points at that file." : undefined,
);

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
    rename.error.value,
    enrich.error.value,
    fileIt.error.value,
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
          <AutoScopePanel :scope="view.autoScope" />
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

          <template v-if="enrich.data.value">
            <h3 id="missing-title">Files the folder holds for missing tracks</h3>
            <p class="note">
              The scan pairs a missing track with a file whose name starts with its position. Filing it tags
              the file from Discogs and marks the track filed; nothing moves.
            </p>
            <p v-if="filedLine" role="status">{{ filedLine }}</p>
            <p v-else-if="fileIt.error.value" role="alert">{{ errorMessage(fileIt.error.value) }}</p>
            <ul v-if="missingOnDisk.length > 0" class="findings" aria-labelledby="missing-title">
              <li v-for="row in missingOnDisk" :key="row.path">
                <span>{{ row.title }}</span>
                <span class="muted">{{ row.position }} · {{ row.path }}</span>
                <UiButton size="sm" :busy="fileIt.isPending.value" @click="fileIt.mutate(row)"
                  >File it</UiButton
                >
              </li>
            </ul>
            <p v-else class="note">None: every such file has been filed.</p>
          </template>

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
