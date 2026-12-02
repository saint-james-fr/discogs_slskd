<script setup lang="ts">
import UiButton from "@/shared/ui/UiButton.vue";
import UiPill from "@/shared/ui/UiPill.vue";
import UiSettingsGroup from "@/shared/ui/UiSettingsGroup.vue";
import UiSettingsRow from "@/shared/ui/UiSettingsRow.vue";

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
    <table
      v-if="page.brokenRows.value.length > 0"
      class="findings"
      aria-labelledby="broken-title"
    >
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
          <td class="file">{{ row.path }}</td>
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
    <h2 id="missing-title">Files the folder holds for missing tracks</h2>
    <div class="list-head">
      <p class="note">A file is on disk for a track the store still marks missing.</p>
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
        <span class="note">{{ row.position }} · {{ row.path }}</span>
        <UiButton size="sm" :busy="page.filingPath.value === row.path" @click="page.fileIt.mutate(row)"
          >File it</UiButton
        >
      </li>
    </ul>
  </template>

  <template v-if="lane === 'untracked'">
    <h2 id="untracked-title">Files no track points at</h2>
    <p v-if="page.view.value" class="note">
      Deletions are logged to {{ page.view.value.deleteLogPath }} so another app can drop the same paths.
    </p>
    <ul class="rows" aria-labelledby="untracked-title">
      <li v-for="row in page.untracked.value" :key="row.path">
        <span class="file">{{ row.path }}</span>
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
        <span class="file">{{ folder.folder }}</span>
        <span class="note">{{ page.files(folder.paths.length) }}</span>
      </li>
    </ul>
  </template>

  <template v-if="lane === 'extra' && page.view.value">
    <h2 id="extra-title">Folders holding more than the index knows</h2>
    <ul class="rows" aria-labelledby="extra-title">
      <li v-for="row in page.view.value.extraCopies" :key="row.folder">
        <span class="file">{{ row.folder }}</span>
        <span class="note"
          >{{ row.onDisk }} on disk · {{ row.indexed }} tracked · {{ row.untracked }} untracked</span
        >
        <UiButton size="sm" :busy="page.check.isPending.value" @click="page.check.mutate(row.release)"
          >Check tracklist</UiButton
        >
        <ul v-if="(row.untrackedPaths?.length ?? 0) > 0" class="nested">
          <li v-for="path in row.untrackedPaths ?? []" :key="path">
            <span class="file">{{ path }}</span>
            <UiButton
              v-if="page.missingForPath(path)"
              size="sm"
              :busy="page.filingPath.value === path"
              @click="page.fileIt.mutate(page.missingForPath(path)!)"
            >
              File it
            </UiButton>
            <UiButton size="sm" :busy="page.remove.isPending.value" @click="emit('confirmDelete', path)"
              >Delete</UiButton
            >
          </li>
        </ul>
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
      One track, more than one filed file. Pick a keeper per group, then drop each extra copy — not part of bulk
      apply.
    </p>
    <ul class="rows" aria-labelledby="duplicates-title">
      <li v-for="group in page.duplicateGroups.value" :key="`${group.release}-${group.title}`">
        <span>{{ group.title }}</span>
        <span class="note">
          {{ group.copyPaths.length }} copies
          <template v-if="group.creditedVariant"> · paired by name and length</template>
        </span>
        <ul class="nested">
          <li v-for="copy in group.copyPaths" :key="copy.path">
            <span class="file">{{ copy.position }} · {{ copy.path }}</span>
            <UiButton
              v-if="page.dupeKeeper(group) !== copy.path"
              size="sm"
              @click="page.pickDupeKeeper(group, copy)"
            >
              Keep
            </UiButton>
            <UiPill v-else tone="ok">Keeper</UiPill>
            <UiButton
              v-if="page.dupeKeeper(group) !== undefined && page.dupeKeeper(group) !== copy.path"
              size="sm"
              variant="danger"
              :busy="
                page.dropDuplicate.isPending.value &&
                page.dropDuplicate.variables.value?.dropPath === copy.path
              "
              @click="page.confirmDropDupe(group, copy)"
            >
              Drop
            </UiButton>
          </li>
        </ul>
      </li>
    </ul>
  </template>

  <template v-if="lane === 'plan'">
    <h2 id="plan-title">Bulk plan</h2>
    <p class="note">
      Deletions come only from the saved report JSON. Tag retags follow the same live rules as Settings
      cleanup apply.
    </p>
    <UiSettingsGroup>
      <UiSettingsRow
        label="Retag files"
        :description="
          page.scanResult.value
            ? `Up to ${page.scanResult.value.tagChanges} tag writes from the saved plan.`
            : 'Run a scan first.'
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
          page.scanResult.value
            ? `${page.scanResult.value.deletions} paths named in the report JSON only.`
            : 'Run a scan first.'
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
        :label="page.applyLabel.value"
        :description="
          page.scanResult.value
            ? page.scanResult.value.jsonPath
            : 'Run a scan first.'
        "
      >
        <UiButton
          v-if="!page.apply.isPending.value"
          size="sm"
          variant="danger"
          :disabled="page.laneCounts.value.plan === 0"
          @click="emit('applyBulk')"
        >
          Apply selected
        </UiButton>
        <UiButton
          v-else
          size="sm"
          :busy="page.applyStopping.value"
          @click="page.stopApply()"
        >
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

.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}
</style>
