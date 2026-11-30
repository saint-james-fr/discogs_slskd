<script setup lang="ts">
/**
 * Library tools (story 14.3): bulk maintenance over filed music. Read first, then act — every destructive
 * or path-moving pass offers a dry run or report before touching disk.
 */
import { useMutation, useQuery } from "@tanstack/vue-query";
import { computed, ref } from "vue";

import { commands, errorMessage, type MissingOnDiskDto } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiCheckbox from "@/shared/ui/UiCheckbox.vue";
import UiSettingsGroup from "@/shared/ui/UiSettingsGroup.vue";
import UiSettingsRow from "@/shared/ui/UiSettingsRow.vue";
import UiTextField from "@/shared/ui/UiTextField.vue";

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

/** Files already filed from this report, so the row disappears without re-scanning the share. */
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

/** Off by default: a rename moves a path, and every other app holding the old one stops resolving it. */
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
      title="Duplicate copies"
      title-id="duplicates-title"
      description="Finds tracks that have more than one filed audio copy across your library."
    >
      <UiSettingsRow
        label="Scan for duplicates"
        description="Read-only check across filed tracks. Lists any track with multiple copies."
      >
        <UiButton size="sm" :busy="duplicates.isFetching.value" @click="duplicates.refetch()">
          Find duplicates
        </UiButton>
      </UiSettingsRow>
      <UiSettingsRow v-if="duplicates.data.value" layout="stacked">
        <p v-if="duplicates.data.value.length === 0" class="note">No track is filed twice.</p>
        <ul v-else class="findings" aria-labelledby="duplicates-title">
          <li v-for="group in duplicates.data.value" :key="`${String(group.release)}-${group.title}`">
            <span>{{ group.title }}</span>
            <span class="muted">
              {{ group.copies }} copies
              <template v-if="group.creditedVariant"> · paired by name and length</template>
            </span>
          </li>
        </ul>
      </UiSettingsRow>
    </UiSettingsGroup>

    <UiSettingsGroup
      title="Retag and rename"
      title-id="rename-title"
      description="Fills audio tags and standardizes filenames using Discogs track titles."
    >
      <UiSettingsRow
        label="Rename filed tracks"
        description="Run a dry run first to see which filenames differ from Discogs before moving any files."
        hint="Renaming changes file paths on disk."
      >
        <div class="actions">
          <UiButton size="sm" :busy="rename.isPending.value" @click="rename.mutate(false)">Dry run</UiButton>
          <UiButton variant="primary" size="sm" :busy="rename.isPending.value" @click="rename.mutate(true)">
            Rename {{ String(rename.data.value?.wouldMove ?? 0) }} files
          </UiButton>
        </div>
      </UiSettingsRow>
      <UiSettingsRow v-if="renameLine" layout="stacked">
        <p class="status" role="status">{{ renameLine }}</p>
        <ul v-if="rename.data.value && rename.data.value.examples.length > 0" class="findings">
          <li v-for="file in rename.data.value.examples" :key="file">
            <span class="muted">{{ file }}</span>
          </li>
        </ul>
      </UiSettingsRow>
    </UiSettingsGroup>

    <UiSettingsGroup
      title="Tags and duplicate copies"
      title-id="enrich-title"
      description="Writes Discogs album, artist, style, label, and catalog number tags into filed audio, and removes lower-quality duplicate copies when a better format sits in the same folder."
    >
      <UiSettingsRow
        label="Cleanup pass"
        description="Write a dry-run report first to review proposed tag updates and deletions before applying them."
      >
        <div class="actions">
          <UiButton
            size="sm"
            :busy="enrich.isPending.value"
            @click="enrich.mutate({ apply: false, rename: renameFiles })"
          >
            Write the report
          </UiButton>
          <!-- It also deletes lower-quality duplicate copies, so it is the danger variant despite being the main
               action of this group. -->
          <UiButton
            variant="danger"
            size="sm"
            :busy="enrich.isPending.value"
            @click="enrich.mutate({ apply: true, rename: renameFiles })"
          >
            Retag and clean up
          </UiButton>
        </div>
      </UiSettingsRow>
      <UiSettingsRow
        label="Filename handling"
        description="Off by default: renaming moves the file, so external playlists, cue sheets, or DJ libraries holding the old path stop resolving it."
      >
        <UiCheckbox
          :model-value="renameFiles"
          label="Also rename files to their Discogs title"
          @update:model-value="(on) => (renameFiles = on === true)"
        />
      </UiSettingsRow>
      <UiSettingsRow v-if="enrich.data.value" layout="stacked">
        <p v-if="enrichLine" class="status" role="status">{{ enrichLine }}</p>
        <p class="muted">{{ enrich.data.value.reportPath }}</p>
        <p v-if="renameFiles" class="muted">
          Renames are logged to {{ enrich.data.value.renameLogPath }} so other apps can be updated.
        </p>
      </UiSettingsRow>
    </UiSettingsGroup>

    <UiSettingsGroup
      v-if="enrich.data.value"
      title="Files the folder holds for missing tracks"
      title-id="missing-title"
      description="The scan paired a missing track with a file in the album folder whose name starts with its position. Filing tags the file from Discogs and marks the track filed without moving it."
    >
      <UiSettingsRow layout="stacked">
        <p v-if="filedLine" class="status" role="status">{{ filedLine }}</p>
        <p v-else-if="fileIt.error.value" class="error" role="alert">
          {{ errorMessage(fileIt.error.value) }}
        </p>
        <ul v-if="missingOnDisk.length > 0" class="findings" aria-labelledby="missing-title">
          <li v-for="row in missingOnDisk" :key="row.path">
            <span>{{ row.title }}</span>
            <span class="muted">{{ row.position }} · {{ row.path }}</span>
            <UiButton size="sm" :busy="fileIt.isPending.value" @click="fileIt.mutate(row)">File it</UiButton>
          </li>
        </ul>
        <p v-else class="note">None: every such file has been filed.</p>
      </UiSettingsRow>
    </UiSettingsGroup>

    <UiSettingsGroup
      title="Repoint the library root"
      title-id="repoint-title"
      description="After moving your library folder to a new drive or path yourself, this rewrites saved file paths so darksoulseek finds your existing albums there."
    >
      <UiSettingsRow
        label="Old and new root paths"
        description="Replaces the old root prefix on every filed track without moving files on disk."
        hint="Also update the Library path under Settings → Folders for future downloads."
        layout="stacked"
      >
        <p v-if="repointLine" class="status" role="status">{{ repointLine }}</p>
        <div class="repoint-fields">
          <UiTextField v-model="repointFrom" label="Old root" size="sm" placeholder="/old/library" />
          <UiTextField v-model="repointTo" label="New root" size="sm" placeholder="/new/library" />
        </div>
        <div class="form-actions">
          <UiButton
            variant="primary"
            size="sm"
            :disabled="repointFrom === '' || repointTo === ''"
            :busy="repoint.isPending.value"
            @click="repoint.mutate({ from: repointFrom, to: repointTo })"
          >
            Repoint
          </UiButton>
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

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-sm);
}

/* A form's action is still a row action: it sits at the trailing edge. */
.form-actions {
  display: flex;
  justify-content: flex-end;
}

.findings {
  display: grid;
  gap: var(--space-xs);
  margin: 0;
  padding: 0;
  list-style: none;
  font-size: var(--font-size-callout);
}

.findings li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-md);
}

.repoint-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-md);
}

.note,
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

@media (width <= 640px) {
  .repoint-fields {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
