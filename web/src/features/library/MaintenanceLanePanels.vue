<script setup lang="ts">
import UiButton from "@/shared/ui/UiButton.vue";
import UiCheckbox from "@/shared/ui/UiCheckbox.vue";
import UiMiniWaveform from "@/shared/ui/UiMiniWaveform.vue";
import UiPill from "@/shared/ui/UiPill.vue";
import UiSettingsGroup from "@/shared/ui/UiSettingsGroup.vue";
import UiSettingsRow from "@/shared/ui/UiSettingsRow.vue";

import { deletePlanLine, pathFileName, retagPlanLine } from "./maintenance-display";
import { libraryAudioUrl } from "./library-audio-url";
import MaintenanceInspectorPane from "./MaintenanceInspectorPane.vue";
import type { MaintenanceLane } from "./maintenance-lanes";
import type { MaintenancePageContext } from "./use-maintenance-page";

defineProps<{
  lane: MaintenanceLane;
  page: MaintenancePageContext;
}>();

const emit = defineEmits<{
  renameAll: [];
  fileAll: [];
  applyBulk: [];
  confirmDelete: [path: string];
}>();
</script>

<template>
  <div v-if="lane === 'names'" class="list-head">
    <h2 id="findings-title">Name and tag fixes</h2>
    <UiButton
      v-if="page.nameCount.value > 0"
      size="sm"
      :disabled="page.running.value"
      @click="emit('renameAll')"
    >
      Rename all {{ page.files(page.nameCount.value) }}
    </UiButton>
  </div>
  <table
    v-if="lane === 'names' && page.rows.value.length > 0"
    class="findings"
    aria-labelledby="findings-title"
  >
    <thead>
      <tr>
        <th scope="col">Release</th>
        <th scope="col">Pos</th>
        <th scope="col">Store title</th>
        <th scope="col">Tag title</th>
        <th scope="col">File</th>
        <th scope="col">Class</th>
        <th scope="col"><span class="visually-hidden">Fix</span></th>
      </tr>
    </thead>
    <tbody>
      <tr v-for="row in page.rows.value" :key="row.path">
        <td>{{ row.artist }} — {{ row.album }}</td>
        <td>{{ row.position }}</td>
        <td>{{ row.stored }}</td>
        <td>{{ row.tagTitle ?? "—" }}</td>
        <td class="file">{{ row.file }}</td>
        <td>
          <UiPill :tone="page.classTone(row.class)">{{ page.classLabel(row.class) }}</UiPill>
        </td>
        <td class="fix">
          <UiButton
            v-if="page.isName(row)"
            size="sm"
            :busy="page.rename.isPending.value && page.rename.variables.value?.path === row.path"
            @click="page.rename.mutate(row)"
            >Rename</UiButton
          >
          <UiButton
            v-else-if="page.isTag(row)"
            size="sm"
            :busy="page.tag.isPending.value && page.tag.variables.value?.path === row.path"
            @click="page.tag.mutate(row)"
            >Write tag</UiButton
          >
        </td>
      </tr>
    </tbody>
  </table>

  <template v-if="lane === 'broken'">
    <h2 id="broken-title">Broken filed paths</h2>
    <p class="note">The store points at a path that is missing or unreadable on disk.</p>
    <table v-if="page.brokenRows.value.length > 0" class="findings" aria-labelledby="broken-title">
      <thead>
        <tr>
          <th scope="col">Release</th>
          <th scope="col">Pos</th>
          <th scope="col">Store title</th>
          <th scope="col">File</th>
          <th scope="col">Class</th>
          <th scope="col"><span class="visually-hidden">Fix</span></th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in page.brokenRows.value" :key="row.path">
          <td>{{ row.artist }} — {{ row.album }}</td>
          <td>{{ row.position }}</td>
          <td>{{ row.stored }}</td>
          <td class="file">{{ page.displayPath(row.path) }}</td>
          <td>
            <UiPill :tone="page.classTone(row.class)">{{ page.classLabel(row.class) }}</UiPill>
          </td>
          <td class="fix">
            <UiButton
              size="sm"
              :busy="page.clearStale.isPending.value && page.clearStale.variables.value?.path === row.path"
              @click="page.clearStale.mutate(row)"
            >
              Clear reference
            </UiButton>
          </td>
        </tr>
      </tbody>
    </table>
  </template>

  <template v-if="lane === 'missing'">
    <h2 id="missing-title">Rescue missing tracks</h2>
    <div class="list-head">
      <p class="note">
        Audio already in the album folder for a track still marked missing in your catalog. Link it so hunts
        and transfers can see the file.
      </p>
      <UiButton
        v-if="page.rescuedCount.value > 1"
        size="sm"
        :disabled="page.running.value"
        @click="emit('fileAll')"
      >
        File all {{ page.files(page.rescuedCount.value) }}
      </UiButton>
    </div>
    <ul class="rows" aria-labelledby="missing-title">
      <li v-for="row in page.missingOnDisk.value" :key="row.path">
        <span>{{ row.title }}</span>
        <span class="note">{{ row.position }} · {{ page.displayPath(row.path) }}</span>
        <UiButton size="sm" :busy="page.filingPath.value === row.path" @click="page.fileIt.mutate(row)">
          Link to catalog
        </UiButton>
      </li>
    </ul>
  </template>

  <template v-if="lane === 'untracked'">
    <h2 id="untracked-title">Files no track points at</h2>
    <p v-if="page.view.value" class="note">
      Deletions are logged so playlists and DJ tools can stay in sync.
    </p>
    <ul class="rows" aria-labelledby="untracked-title">
      <li v-for="row in page.untracked.value" :key="row.path">
        <span class="file">{{ page.displayPath(row.path) }}</span>
        <UiButton size="sm" :busy="page.remove.isPending.value" @click="emit('confirmDelete', row.path)"
          >Delete</UiButton
        >
      </li>
    </ul>
  </template>

  <template v-if="lane === 'orphans' && page.view.value">
    <h2 id="orphans-title">Album folders with no filed tracks</h2>
    <p class="note">Skipped or legacy rips on disk; the store never filed a track in these folders.</p>
    <ul class="rows" aria-labelledby="orphans-title">
      <li v-for="folder in page.view.value.orphanFolders ?? []" :key="folder.folder">
        <span class="file">{{ page.displayPath(folder.folder) }}</span>
        <span class="note">{{ page.files(folder.paths.length) }}</span>
      </li>
    </ul>
  </template>

  <template v-if="lane === 'extra' && page.view.value">
    <h2 id="extra-title">Folders holding more than the index knows</h2>
    <ul class="rows" aria-labelledby="extra-title">
      <li v-for="row in page.view.value.extraCopies" :key="row.folder">
        <span class="file">{{ page.displayPath(row.folder) }}</span>
        <span class="note"
          >{{ row.onDisk }} on disk · {{ row.indexed }} tracked · {{ row.untracked }} untracked</span
        >
        <UiButton
          v-if="(row.untrackedPaths?.length ?? 0) > 0"
          size="sm"
          @click="page.openExtraInspector(row.release, row.folder, row.untrackedPaths ?? [])"
        >
          Review files
        </UiButton>
        <UiButton size="sm" :busy="page.check.isPending.value" @click="page.check.mutate(row.release)"
          >Check tracklist</UiButton
        >
        <template
          v-if="
            page.check.data.value !== undefined &&
            page.check.variables.value !== undefined &&
            page.check.variables.value === row.release
          "
        >
          <span class="note">
            Store {{ page.check.data.value.stored }} · Discogs {{ page.check.data.value.discogs }}
            <template v-if="!page.check.data.value.positionsMatch"> · positions differ</template>
            <template v-if="!page.check.data.value.titlesMatch"> · titles differ</template>
          </span>
          <UiButton
            v-if="!page.check.data.value.positionsMatch || !page.check.data.value.titlesMatch"
            size="sm"
            :busy="page.refreshTracklist.isPending.value"
            @click="page.refreshTracklist.mutate(row.release)"
            >Refresh tracklist</UiButton
          >
        </template>
      </li>
    </ul>
    <p v-if="page.refreshTracklist.isSuccess.value" role="status">
      Tracklist refreshed: files followed their titles to the new positions.
    </p>
  </template>

  <template v-if="lane === 'dupes' && page.view.value">
    <h2 id="duplicates-title">Duplicate copies</h2>
    <p class="note">
      One track, more than one filed file. Pick a keeper per group, then drop each extra copy — not part of
      bulk apply.
    </p>
    <ul class="rows" aria-labelledby="duplicates-title">
      <li v-for="group in page.duplicateGroups.value" :key="`${group.release}-${group.title}`">
        <span>{{ group.title }}</span>
        <span class="note">
          {{ group.copyPaths.length }} copies
          <template v-if="group.creditedVariant"> · matched by name</template>
        </span>
        <UiButton size="sm" @click="page.openDupeInspector(group)">Review copies</UiButton>
      </li>
    </ul>
  </template>

  <template v-if="lane === 'plan'">
    <h2 id="plan-title">Bulk plan</h2>
    <p class="note">Bulk actions use only what this scan saved — nothing outside the report.</p>
    <UiSettingsGroup>
      <UiSettingsRow
        label="Retag files"
        :description="
          page.scanResult.value ? retagPlanLine(page.scanResult.value.tagChanges) : 'Run a scan first.'
        "
      >
        <input
          type="checkbox"
          :checked="page.applyRetag.value"
          :disabled="page.running.value || page.apply.isPending.value"
          @change="page.setApplyRetag(($event.target as HTMLInputElement).checked)"
        />
      </UiSettingsRow>
      <UiSettingsRow
        label="Delete listed copies"
        :description="
          page.scanResult.value ? deletePlanLine(page.scanResult.value.deletions) : 'Run a scan first.'
        "
      >
        <input
          type="checkbox"
          :checked="page.applyDelete.value"
          :disabled="page.running.value || page.apply.isPending.value"
          @change="page.setApplyDelete(($event.target as HTMLInputElement).checked)"
        />
      </UiSettingsRow>
      <UiSettingsRow :label="page.applyLabel.value" description="Runs only the checkboxes you left on.">
        <UiButton
          v-if="!page.apply.isPending.value"
          size="sm"
          variant="danger"
          :disabled="page.laneCounts.value.plan === 0"
          @click="emit('applyBulk')"
        >
          Apply selected
        </UiButton>
        <UiButton v-else size="sm" :busy="page.applyStopping.value" @click="page.stopApply()">
          Stop apply
        </UiButton>
      </UiSettingsRow>
    </UiSettingsGroup>
    <p v-if="page.apply.isSuccess.value" class="note" role="status">
      <template v-if="page.apply.data.value?.canceled">Apply stopped early.</template>
      <template v-else>
        Retagged {{ page.apply.data.value?.tagged }}, deleted {{ page.apply.data.value?.deleted }}.
      </template>
    </p>
  </template>

  <MaintenanceInspectorPane
    :open="page.dupeInspector.value !== null"
    :title="page.dupeInspector.value?.title ?? 'Duplicate copies'"
    subtitle="Listen, pick one keeper, then drop the rest."
    @close="page.closeDupeInspector()"
  >
    <ul v-if="page.dupeInspector.value" class="inspector-list">
      <li v-for="copy in page.dupeInspector.value.copyPaths" :key="copy.path">
        <div class="inspector-main">
          <UiMiniWaveform :src="libraryAudioUrl(copy.path)" :label="pathFileName(copy.path)" />
          <span class="meta">{{ copy.position }} · {{ page.displayPath(copy.path) }}</span>
        </div>
        <div class="inspector-actions">
          <UiButton
            v-if="page.dupeKeeper(page.dupeInspector.value) !== copy.path"
            size="sm"
            @click="page.pickDupeKeeper(page.dupeInspector.value, copy)"
          >
            Keep
          </UiButton>
          <UiPill v-else tone="ok">Keeper</UiPill>
          <UiButton
            v-if="
              page.dupeKeeper(page.dupeInspector.value) !== undefined &&
              page.dupeKeeper(page.dupeInspector.value) !== copy.path
            "
            size="sm"
            variant="danger"
            :busy="
              page.dropDuplicate.isPending.value && page.dropDuplicate.variables.value?.dropPath === copy.path
            "
            @click="page.confirmDropDupe(page.dupeInspector.value, copy)"
          >
            Drop
          </UiButton>
        </div>
      </li>
    </ul>
  </MaintenanceInspectorPane>

  <MaintenanceInspectorPane
    :open="page.extraInspector.value !== null"
    title="Extra files in folder"
    subtitle="Select untracked files to remove. Link to catalog when the file belongs on a missing track."
    @close="page.closeExtraInspector()"
  >
    <ul v-if="page.extraInspector.value" class="inspector-list">
      <li v-for="path in page.extraInspector.value.paths" :key="path">
        <UiCheckbox
          :model-value="page.extraSelection.value.has(path)"
          :label="page.displayPath(path)"
          @update:model-value="(on) => page.setExtraSelected(path, on)"
        />
        <UiButton
          v-if="page.missingForPath(path)"
          size="sm"
          :busy="page.filingPath.value === path"
          @click="page.fileIt.mutate(page.missingForPath(path)!)"
        >
          Link to catalog
        </UiButton>
      </li>
    </ul>
    <template v-if="page.extraInspector.value" #footer>
      <UiButton
        size="sm"
        variant="danger"
        :disabled="page.extraSelection.value.size === 0"
        @click="page.deleteExtraSelection()"
      >
        Delete selected
      </UiButton>
    </template>
  </MaintenanceInspectorPane>
</template>

<style scoped>
.note {
  margin: 0;
  color: var(--color-fg-3);
  font-size: var(--font-size-callout);
}

.list-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-sm);
}

.findings {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--font-size-callout);
}

.findings th,
.findings td {
  padding: var(--space-sm) var(--space-md);
  border-bottom: var(--border-hairline) solid var(--color-hairline);
  text-align: left;
  vertical-align: top;
}

.findings th {
  color: var(--color-fg-3);
  font-weight: var(--font-weight-medium);
}

.file {
  word-break: break-all;
}

.rows {
  display: grid;
  gap: var(--space-sm);
  margin: 0;
  padding: 0;
  list-style: none;
}

.rows li {
  display: flex;
  align-items: center;
  gap: var(--space-md);
  justify-content: space-between;
}

.inspector-list {
  display: grid;
  gap: var(--space-md);
  margin: 0;
  padding: 0;
  list-style: none;
}

.inspector-list li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-md);
  padding: var(--space-sm) 0;
  border-bottom: var(--border-hairline) solid var(--color-hairline);
}

.inspector-main {
  display: grid;
  gap: var(--space-xs);
  min-width: 0;
}

.inspector-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-sm);
}

.meta {
  color: var(--color-fg-3);
  font-size: var(--font-size-callout);
  word-break: break-all;
}

.inspector-check {
  display: flex;
  flex: 1;
  min-width: 0;
}

.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}
</style>
