<script setup lang="ts">
import UiButton from "@/shared/ui/UiButton.vue";
import UiCheckbox from "@/shared/ui/UiCheckbox.vue";
import UiMiniWaveform from "@/shared/ui/UiMiniWaveform.vue";
import UiPill from "@/shared/ui/UiPill.vue";
import UiSettingsGroup from "@/shared/ui/UiSettingsGroup.vue";
import UiSettingsRow from "@/shared/ui/UiSettingsRow.vue";

import MaintenanceDiscogsPick from "./MaintenanceDiscogsPick.vue";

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
    <p v-if="page.brokenRows.value.length === 0" class="status" role="status">
      No broken filed paths in this session.
    </p>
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
        and transfers can see the file. Also check <strong>Extra in folder</strong> when the rescue list is
        empty.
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
    <p v-if="page.missingOnDisk.value.length === 0" class="note" role="status">
      Nothing to rescue in this report. Run <strong>Scan again</strong> after you add or move audio in an
      album folder.
    </p>
    <ul v-else class="rows" aria-labelledby="missing-title">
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
      Loose audio inside album folders you already use — not tied to any track on that release. For whole
      folders with zero filed tracks, see <strong>Orphan folders</strong>. Deletions are logged for DJ tools.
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
    <p class="note">
      Entire album folders on disk with no catalog track filed yet (legacy rips or imports). Unlike
      <strong>Untracked</strong>, these are whole folders — not stray files inside a release you already use.
    </p>
    <ul class="rows" aria-labelledby="orphans-title">
      <li v-for="folder in page.orphanFolders.value" :key="folder.folder">
        <span class="file">{{ page.displayPath(folder.folder) }}</span>
        <span class="note">{{ page.files(folder.paths.length) }}</span>
        <UiButton size="sm" @click="page.openOrphanInspector(folder.folder, folder.paths)">
          Map to Discogs
        </UiButton>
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
      One track, more than one filed file. Open a group, choose the keeper with the radio control, then drop
      the rest in one step — not part of bulk apply.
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
    <p class="note">
      Bulk uses only this scan’s saved report. Opt in to retags, deletions, and clearing broken references;
      rescue, dupes, and orphan mapping stay on their lanes.
    </p>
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
      <UiSettingsRow
        label="Clear broken references"
        :description="
          page.bulkStaleClears.value > 0
            ? `${String(page.bulkStaleClears.value)} ghost or unreadable filed paths in this report`
            : 'No broken filed paths in this report.'
        "
      >
        <input
          type="checkbox"
          :checked="page.applyClearStale.value"
          :disabled="page.running.value || page.apply.isPending.value || page.bulkStaleClears.value === 0"
          @change="page.setApplyClearStale(($event.target as HTMLInputElement).checked)"
        />
      </UiSettingsRow>
      <UiSettingsRow :label="page.applyLabel.value" description="Runs only the checkboxes you left on.">
        <UiButton
          v-if="!page.apply.isPending.value"
          size="sm"
          variant="danger"
          :disabled="!page.canApplySelected.value"
          @click="emit('applyBulk')"
        >
          Apply selected
        </UiButton>
        <UiButton v-else size="sm" :busy="page.applyStopping.value" @click="page.stopApply()">
          Stop apply
        </UiButton>
      </UiSettingsRow>
    </UiSettingsGroup>
    <p v-if="page.scanResult.value?.jsonPath" class="note">
      Machine-readable plan:
      <button
        type="button"
        class="report-link"
        @click="page.openMaintenanceReport('json').catch(() => undefined)"
      >
        {{ page.scanResult.value.jsonPath.split("/").at(-1) }}
      </button>
    </p>
  </template>

  <MaintenanceInspectorPane
    :open="page.dupeInspector.value !== null"
    :title="page.dupeInspector.value?.title ?? 'Duplicate copies'"
    subtitle="Choose one keeper, then drop every other copy in one step."
    @close="page.closeDupeInspector()"
  >
    <ul v-if="page.dupeInspector.value" class="inspector-list">
      <li
        v-for="copy in page.dupeInspector.value.copyPaths ?? []"
        :key="copy.path"
        class="keeper-row"
        :class="{ 'is-keeper': page.dupeKeeper(page.dupeInspector.value) === copy.path }"
      >
        <label class="keeper-choice">
          <input
            type="radio"
            class="keeper-radio"
            :name="`dupe-${page.dupeKey(page.dupeInspector.value)}`"
            :checked="page.dupeKeeper(page.dupeInspector.value) === copy.path"
            @change="page.pickDupeKeeper(page.dupeInspector.value, copy)"
          />
          <span class="visually-hidden">Keep {{ page.displayPath(copy.path) }}</span>
        </label>
        <div class="inspector-main">
          <UiMiniWaveform :src="libraryAudioUrl(copy.path)" :label="pathFileName(copy.path)" />
          <span class="meta">
            {{ copy.position }} · {{ page.displayPath(copy.path) }}
            <UiPill v-if="page.dupeKeeper(page.dupeInspector.value) === copy.path" tone="ok">Keeper</UiPill>
          </span>
        </div>
      </li>
    </ul>
    <template
      v-if="page.dupeInspector.value && (page.dupeInspector.value.copyPaths?.length ?? 0) > 1"
      #footer
    >
      <UiButton
        size="sm"
        variant="danger"
        :disabled="page.dupeKeeper(page.dupeInspector.value) === undefined"
        :busy="page.dropDuplicate.isPending.value"
        @click="page.dropOtherDuplicateCopies(page.dupeInspector.value)"
      >
        Drop other copies
      </UiButton>
    </template>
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

  <MaintenanceInspectorPane
    :open="page.orphanInspector.value !== null"
    title="Map orphan folder"
    subtitle="Search Discogs, pick where the release lives, then file the audio already in this folder."
    @close="page.closeOrphanInspector()"
  >
    <template v-if="page.orphanInspector.value">
      <p class="note file">{{ page.displayPath(page.orphanInspector.value.folder) }}</p>
      <MaintenanceDiscogsPick
        :model-value="page.orphanInspector.value.title"
        :artist="page.orphanInspector.value.artist"
        :selected="page.orphanInspector.value.selected"
        @update:model-value="page.setOrphanTitle"
        @select="page.selectOrphanDiscogs"
      />
      <fieldset class="scope-field">
        <legend class="note">Shelf</legend>
        <label
          v-for="scope in ['collection', 'wantlist', 'other'] as const"
          :key="scope"
          class="scope-choice"
        >
          <input
            type="radio"
            name="orphan-scope"
            :value="scope"
            :checked="page.orphanInspector.value.scope === scope"
            @change="page.setOrphanScope(scope)"
          />
          {{ scope === "other" ? "Other" : scope === "collection" ? "Collection" : "Wantlist" }}
        </label>
      </fieldset>
    </template>
    <template v-if="page.orphanInspector.value" #footer>
      <UiButton
        size="sm"
        :disabled="page.orphanInspector.value.selected === null"
        :busy="page.adoptOrphan.isPending.value"
        @click="
          page.orphanInspector.value.selected !== null &&
          page.adoptOrphan.mutate({
            folder: page.orphanInspector.value.folder,
            discogsRelease: page.orphanInspector.value.selected.discogs,
            scope: page.orphanInspector.value.scope,
          })
        "
      >
        Adopt folder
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

.status {
  margin: 0;
  color: var(--color-ok);
  font-size: var(--font-size-callout);
  font-weight: var(--font-weight-medium);
}

.report-link {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--color-accent);
  font: inherit;
  font-size: var(--font-size-callout);
  text-decoration: underline;
  cursor: pointer;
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

.keeper-row {
  align-items: flex-start;
}

.keeper-row.is-keeper {
  background: var(--color-selected);
  margin-inline: calc(-1 * var(--space-sm));
  padding-inline: var(--space-sm);
  border-radius: var(--radius-md);
}

.keeper-choice {
  display: flex;
  align-items: center;
  padding-block-start: var(--space-sm);
}

.keeper-radio {
  width: 1rem;
  height: 1rem;
  accent-color: var(--color-accent);
}

.scope-field {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-md);
  margin: 0;
  padding: 0;
  border: 0;
}

.scope-choice {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
  font-size: var(--font-size-callout);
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
