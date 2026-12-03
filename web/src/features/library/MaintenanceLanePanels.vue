<script setup lang="ts">
import UiButton from "@/shared/ui/UiButton.vue";
import UiCheckbox from "@/shared/ui/UiCheckbox.vue";
import UiChoiceCard from "@/shared/ui/UiChoiceCard.vue";
import UiCover from "@/shared/ui/UiCover.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiListRow from "@/shared/ui/UiListRow.vue";
import UiMiniWaveform from "@/shared/ui/UiMiniWaveform.vue";
import UiProgress from "@/shared/ui/UiProgress.vue";
import UiSettingsGroup from "@/shared/ui/UiSettingsGroup.vue";
import UiSettingsRow from "@/shared/ui/UiSettingsRow.vue";

import MaintenanceDiscogsPick from "./MaintenanceDiscogsPick.vue";
import MaintenanceRowDone from "./MaintenanceRowDone.vue";

import {
  deletePlanLine,
  maintenanceAuditPresentation,
  pathFileName,
  retagPlanLine,
} from "./maintenance-display";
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

/**
 * Maintenance has six kinds of lane but one row grammar. The page owns each lane's tracks: pick (some lanes), a
 * reserved art column (the audit lanes), the record and the action. Reserving the art column even for a release
 * without art is what keeps the head over the record instead of over the gap.
 */
const rowGrid = (options: { pick: boolean; cover: boolean }): string => {
  if (options.pick && options.cover) {
    return "grid-cols-[auto_var(--size-row)_minmax(0,1fr)_max-content]";
  }
  if (options.pick) {
    return "grid-cols-[auto_minmax(0,1fr)_max-content]";
  }
  if (options.cover) {
    return "grid-cols-[var(--size-row)_minmax(0,1fr)_max-content]";
  }
  return "grid-cols-[minmax(0,1fr)_max-content]";
};

const PICK_COVER_HEAD = "grid-cols-[auto_var(--size-row)_minmax(0,1fr)_max-content]";
const PICK_HEAD = "grid-cols-[auto_minmax(0,1fr)_max-content]";
const LANE_HEAD = "lane-head mb-sm grid min-h-[3.25rem] gap-2xs";
const LIST_HEAD = "list-head flex flex-wrap items-center justify-between gap-sm";
const ROW_HEAD = "rows-head grid items-center gap-md py-xs text-callout text-fg-3";
const LANE_LIST =
  "library-rows m-0 grid list-none divide-y divide-line p-0 [&>li[data-settling=true]]:opacity-(--opacity-dimmed)";
const NOTE = "note m-0 text-callout text-fg-3";
const REPORT_LINK =
  "report-link cursor-pointer border-0 bg-transparent p-0 text-callout text-accent underline [font:inherit]";
const ACT_STACK = "act-stack flex flex-col items-end gap-xs";
const ROW_LEAVE_ACTIVE =
  "overflow-hidden transition-[opacity,max-height] duration-(--duration-fast) ease-out";
const ROW_LEAVE_TO = "max-h-0 opacity-0";
</script>

<template>
  <template v-if="lane === 'names'">
    <div :class="LANE_HEAD">
      <div :class="LIST_HEAD">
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
      <p :class="NOTE">Rename files or write tags so disk matches Discogs. Select rows for bulk actions.</p>
    </div>
    <UiEmptyState
      v-if="page.rows.value.length === 0"
      icon="check"
      title="Names look good"
      body="No rename or tag fixes in this scan."
    />
    <div v-else :class="[ROW_HEAD, PICK_COVER_HEAD]">
      <span class="pick flex justify-center">
        <UiCheckbox
          :model-value="page.allSelected.value"
          label="Select every row"
          hide-label
          @update:model-value="(on) => page.toggleAllSelected(on === true)"
        />
      </span>
      <span class="w-(--size-row)" aria-hidden="true" />
      <span aria-hidden="true">Release</span>
      <span aria-hidden="true" />
    </div>
    <TransitionGroup
      v-if="page.rows.value.length > 0"
      tag="ul"
      :class="LANE_LIST"
      name="maintenance-row"
      :leave-active-class="ROW_LEAVE_ACTIVE"
      :leave-to-class="ROW_LEAVE_TO"
      aria-labelledby="findings-title"
    >
      <li
        v-for="row in page.rows.value"
        :key="row.path"
        :data-settling="page.isRowSettling(page.auditRowKey(row)) ? 'true' : undefined"
      >
        <UiListRow
          compact
          :artist="row.artist"
          :title="row.album"
          v-bind="maintenanceAuditPresentation(row, page.libraryRoot.value)"
          :class="rowGrid({ pick: true, cover: true })"
        >
          <template #pick>
            <UiCheckbox
              :model-value="page.isSelected(page.auditRowKey(row))"
              :label="`Select ${row.artist} — ${row.album}`"
              hide-label
              @update:model-value="(on) => page.toggleSelected(page.auditRowKey(row), on === true)"
            />
          </template>
          <template #cover>
            <UiCover v-if="page.thumbUrlFor(row.release)" :url="page.thumbUrlFor(row.release)" size="sm" />
          </template>
          <template #trailing>
            <MaintenanceRowDone :done="page.isRowSettling(page.auditRowKey(row))">
              <UiButton
                v-if="page.isName(row)"
                size="sm"
                :busy="page.rename.isPending.value && page.rename.variables.value?.position === row.position"
                @click="page.rename.mutate(row)"
                >Rename</UiButton
              >
              <UiButton
                v-else-if="page.isTag(row)"
                size="sm"
                :busy="page.tag.isPending.value && page.tag.variables.value?.position === row.position"
                @click="page.tag.mutate(row)"
                >Write tag</UiButton
              >
            </MaintenanceRowDone>
          </template>
        </UiListRow>
      </li>
    </TransitionGroup>
  </template>

  <template v-if="lane === 'broken'">
    <div :class="LANE_HEAD">
      <h2 id="broken-title">Broken filed paths</h2>
      <p :class="NOTE">The store points at a path that is missing or unreadable on disk.</p>
    </div>
    <UiEmptyState
      v-if="page.brokenRows.value.length === 0"
      icon="check"
      title="No broken paths"
      body="Every filed path in this scan is readable on disk."
    />
    <div v-if="page.brokenRows.value.length > 0" :class="[ROW_HEAD, PICK_COVER_HEAD]">
      <span class="pick flex justify-center">
        <UiCheckbox
          :model-value="page.allSelected.value"
          label="Select every row"
          hide-label
          @update:model-value="(on) => page.toggleAllSelected(on === true)"
        />
      </span>
      <span class="w-(--size-row)" aria-hidden="true" />
      <span aria-hidden="true">Release</span>
      <span aria-hidden="true" />
    </div>
    <TransitionGroup
      v-if="page.brokenRows.value.length > 0"
      tag="ul"
      :class="LANE_LIST"
      name="maintenance-row"
      :leave-active-class="ROW_LEAVE_ACTIVE"
      :leave-to-class="ROW_LEAVE_TO"
      aria-labelledby="broken-title"
    >
      <li
        v-for="row in page.brokenRows.value"
        :key="row.path"
        :data-settling="page.isRowSettling(page.auditRowKey(row)) ? 'true' : undefined"
      >
        <UiListRow
          compact
          :artist="row.artist"
          :title="row.album"
          v-bind="maintenanceAuditPresentation(row, page.libraryRoot.value)"
          :class="rowGrid({ pick: true, cover: true })"
        >
          <template #pick>
            <UiCheckbox
              :model-value="page.isSelected(page.auditRowKey(row))"
              :label="`Select ${row.artist} — ${row.album}`"
              hide-label
              @update:model-value="(on) => page.toggleSelected(page.auditRowKey(row), on === true)"
            />
          </template>
          <template #cover>
            <UiCover v-if="page.thumbUrlFor(row.release)" :url="page.thumbUrlFor(row.release)" size="sm" />
          </template>
          <template #trailing>
            <MaintenanceRowDone :done="page.isRowSettling(page.auditRowKey(row))">
              <UiButton
                size="sm"
                :busy="
                  page.clearStale.isPending.value &&
                  page.clearStale.variables.value?.position === row.position
                "
                @click="page.clearStale.mutate(row)"
              >
                Clear reference
              </UiButton>
            </MaintenanceRowDone>
          </template>
        </UiListRow>
      </li>
    </TransitionGroup>
  </template>

  <template v-if="lane === 'missing'">
    <div :class="LANE_HEAD">
      <div :class="LIST_HEAD">
        <h2 id="missing-title">Rescue missing tracks</h2>
        <UiButton
          v-if="page.rescuedCount.value > 1"
          size="sm"
          :disabled="page.running.value"
          @click="emit('fileAll')"
        >
          File all {{ page.files(page.rescuedCount.value) }}
        </UiButton>
      </div>
      <p :class="NOTE">
        Audio already in the album folder for a track still marked missing in your catalog. Link it so hunts
        and transfers can see the file. Also check <strong>Extra in folder</strong> when the rescue list is
        empty.
      </p>
    </div>
    <UiEmptyState
      v-if="page.missingOnDisk.value.length === 0"
      icon="check"
      title="Nothing to rescue"
      body="Scan again after you add or move audio in an album folder. Check Extra in folder if files sit beside tracked tracks."
    />
    <div v-if="page.missingOnDisk.value.length > 0" :class="[ROW_HEAD, PICK_COVER_HEAD]">
      <span class="pick flex justify-center">
        <UiCheckbox
          :model-value="page.allSelected.value"
          label="Select every row"
          hide-label
          @update:model-value="(on) => page.toggleAllSelected(on === true)"
        />
      </span>
      <span class="w-(--size-row)" aria-hidden="true" />
      <span aria-hidden="true">Track</span>
      <span aria-hidden="true" />
    </div>
    <TransitionGroup
      v-if="page.missingOnDisk.value.length > 0"
      tag="ul"
      :class="LANE_LIST"
      name="maintenance-row"
      :leave-active-class="ROW_LEAVE_ACTIVE"
      :leave-to-class="ROW_LEAVE_TO"
      aria-labelledby="missing-title"
    >
      <li
        v-for="row in page.missingOnDisk.value"
        :key="row.path"
        :data-settling="page.isRowSettling(page.missingRowKey(row.path)) ? 'true' : undefined"
      >
        <UiListRow
          compact
          :title="row.title"
          :meta="`${row.position} · ${page.displayPath(row.path)}`"
          :class="rowGrid({ pick: true, cover: true })"
        >
          <template #pick>
            <UiCheckbox
              :model-value="page.isSelected(page.missingRowKey(row.path))"
              :label="`Select ${row.title}`"
              hide-label
              @update:model-value="(on) => page.toggleSelected(page.missingRowKey(row.path), on === true)"
            />
          </template>
          <template #cover>
            <UiCover v-if="page.thumbUrlFor(row.release)" :url="page.thumbUrlFor(row.release)" size="sm" />
          </template>
          <template #trailing>
            <MaintenanceRowDone :done="page.isRowSettling(page.missingRowKey(row.path))">
              <UiButton
                size="sm"
                variant="primary"
                :busy="page.filingPath.value === row.path"
                @click="page.fileIt.mutate(row)"
              >
                Link to catalog
              </UiButton>
            </MaintenanceRowDone>
          </template>
        </UiListRow>
      </li>
    </TransitionGroup>
  </template>

  <template v-if="lane === 'untracked'">
    <div :class="LANE_HEAD">
      <h2 id="untracked-title">Files no track points at</h2>
      <p :class="NOTE">
        Loose audio inside album folders you already use — not tied to any track on that release. For whole
        folders with zero filed tracks, see <strong>Orphan folders</strong>. Deletions are written to the
        <button type="button" :class="REPORT_LINK" @click="void page.openPathLog('deletes')">
          deletion log</button
        >.
      </p>
    </div>
    <UiEmptyState
      v-if="page.untracked.value.length === 0"
      icon="check"
      title="No loose files"
      body="Every audio file inside used album folders is tied to a track."
    />
    <div v-else :class="[ROW_HEAD, PICK_HEAD]">
      <span class="pick flex justify-center">
        <UiCheckbox
          :model-value="page.allSelected.value"
          label="Select every row"
          hide-label
          @update:model-value="(on) => page.toggleAllSelected(on === true)"
        />
      </span>
      <span aria-hidden="true">File</span>
      <span aria-hidden="true" />
    </div>
    <TransitionGroup
      v-if="page.untracked.value.length > 0"
      tag="ul"
      :class="LANE_LIST"
      name="maintenance-row"
      :leave-active-class="ROW_LEAVE_ACTIVE"
      :leave-to-class="ROW_LEAVE_TO"
      aria-labelledby="untracked-title"
    >
      <li
        v-for="row in page.untracked.value"
        :key="row.path"
        :data-settling="page.isRowSettling(page.untrackedRowKey(row.path)) ? 'true' : undefined"
      >
        <UiListRow
          compact
          :title="pathFileName(row.path)"
          :meta="page.displayPath(row.path)"
          :class="rowGrid({ pick: true, cover: false })"
        >
          <template #pick>
            <UiCheckbox
              :model-value="page.isSelected(page.untrackedRowKey(row.path))"
              :label="`Select ${pathFileName(row.path)}`"
              hide-label
              @update:model-value="(on) => page.toggleSelected(page.untrackedRowKey(row.path), on === true)"
            />
          </template>
          <template #trailing>
            <MaintenanceRowDone :done="page.isRowSettling(page.untrackedRowKey(row.path))">
              <UiButton
                size="sm"
                variant="danger"
                :busy="page.remove.isPending.value && page.remove.variables.value === row.path"
                @click="emit('confirmDelete', row.path)"
                >Delete</UiButton
              >
            </MaintenanceRowDone>
          </template>
        </UiListRow>
      </li>
    </TransitionGroup>
  </template>

  <template v-if="lane === 'orphans' && page.view.value">
    <div :class="LANE_HEAD">
      <h2 id="orphans-title">Album folders with no filed tracks</h2>
      <p :class="NOTE">
        Entire album folders on disk with no catalog track filed yet (legacy rips or imports). Unlike
        <strong>Untracked</strong>, these are whole folders — not stray files inside a release you already
        use.
      </p>
    </div>
    <UiEmptyState
      v-if="page.orphanFolders.value.length === 0"
      icon="check"
      title="No orphan folders"
      body="Every album folder on disk has at least one filed track."
    />
    <ul v-else :class="LANE_LIST" aria-labelledby="orphans-title">
      <li
        v-for="folder in page.orphanFolders.value"
        :key="folder.folder"
        :data-settling="page.isRowSettling(page.orphanRowKey(folder.folder)) ? 'true' : undefined"
      >
        <UiListRow
          compact
          :title="pathFileName(folder.folder)"
          :meta="page.displayPath(folder.folder)"
          :class="rowGrid({ pick: false, cover: false })"
        >
          <template #trailing>
            <MaintenanceRowDone :done="page.isRowSettling(page.orphanRowKey(folder.folder))">
              <UiButton
                size="sm"
                variant="primary"
                @click="page.openOrphanInspector(folder.folder, folder.paths)"
              >
                Map to Discogs
              </UiButton>
            </MaintenanceRowDone>
          </template>
        </UiListRow>
      </li>
    </ul>
  </template>

  <template v-if="lane === 'extra' && page.view.value">
    <div :class="LANE_HEAD">
      <h2 id="extra-title">Folders holding more than the index knows</h2>
      <p :class="NOTE">
        More audio on disk than the catalog tracks for that album. Review files, or check the Discogs
        tracklist.
      </p>
    </div>
    <UiEmptyState
      v-if="page.view.value.extraCopies.length === 0"
      icon="check"
      title="No extra copies"
      body="Folder file counts match what the catalog tracks for each album."
    />
    <ul v-else :class="LANE_LIST" aria-labelledby="extra-title">
      <li v-for="row in page.view.value.extraCopies" :key="row.folder">
        <UiListRow
          compact
          :title="pathFileName(row.folder)"
          :meta="`${row.onDisk} on disk · ${row.indexed} tracked · ${row.untracked} untracked · ${page.displayPath(row.folder)}`"
          :class="rowGrid({ pick: false, cover: false })"
        >
          <template #trailing>
            <div :class="ACT_STACK">
              <UiButton
                v-if="(row.untrackedPaths?.length ?? 0) > 0"
                size="sm"
                variant="primary"
                @click="page.openExtraInspector(row.release, row.folder, row.untrackedPaths ?? [])"
              >
                Review files
              </UiButton>
              <UiButton size="sm" :busy="page.check.isPending.value" @click="page.check.mutate(row.release)">
                Check tracklist
              </UiButton>
              <UiButton
                v-if="
                  page.check.data.value !== undefined &&
                  page.check.variables.value === row.release &&
                  (!page.check.data.value.positionsMatch || !page.check.data.value.titlesMatch)
                "
                size="sm"
                :busy="page.refreshTracklist.isPending.value"
                @click="page.refreshTracklist.mutate(row.release)"
              >
                Refresh tracklist
              </UiButton>
            </div>
          </template>
        </UiListRow>
        <p
          v-if="page.check.data.value !== undefined && page.check.variables.value === row.release"
          :class="[NOTE, 'extra-check px-md pb-sm']"
        >
          Store {{ page.check.data.value.stored }} · Discogs {{ page.check.data.value.discogs }}
          <template v-if="!page.check.data.value.positionsMatch"> · positions differ</template>
          <template v-if="!page.check.data.value.titlesMatch"> · titles differ</template>
        </p>
      </li>
    </ul>
    <p v-if="page.refreshTracklist.isSuccess.value" role="status">
      Tracklist refreshed: files followed their titles to the new positions.
    </p>
  </template>

  <template v-if="lane === 'dupes' && page.view.value">
    <div :class="LANE_HEAD">
      <h2 id="duplicates-title">Duplicate copies</h2>
      <p :class="NOTE">
        One track, more than one filed file. Open a group, choose the keeper, then drop the rest in one step —
        not part of bulk apply.
      </p>
    </div>
    <UiEmptyState
      v-if="page.duplicateGroups.value.length === 0"
      icon="check"
      title="No duplicate copies"
      body="Each track in this scan points at a single filed file."
    />
    <ul v-else :class="LANE_LIST" aria-labelledby="duplicates-title">
      <li
        v-for="group in page.duplicateGroups.value"
        :key="`${group.release}-${group.title}`"
        :data-settling="page.isRowSettling(page.dupeGroupRowKey(group)) ? 'true' : undefined"
      >
        <UiListRow
          compact
          :title="group.title"
          :meta="
            group.creditedVariant
              ? `${String(group.copyPaths.length)} copies · matched by name`
              : `${String(group.copyPaths.length)} copies`
          "
          :class="rowGrid({ pick: false, cover: false })"
        >
          <template #trailing>
            <MaintenanceRowDone :done="page.isRowSettling(page.dupeGroupRowKey(group))">
              <UiButton size="sm" variant="primary" @click="page.openDupeInspector(group)">
                Review copies
              </UiButton>
            </MaintenanceRowDone>
          </template>
        </UiListRow>
      </li>
    </ul>
  </template>

  <template v-if="lane === 'plan'">
    <div :class="LANE_HEAD">
      <h2 id="plan-title">Bulk plan</h2>
      <p :class="NOTE">
        Bulk reads the <strong>saved scan JSON</strong> from your last library scan. It retags or deletes only
        what that file lists; rescue, dupes, and orphans stay on their own tabs. Apply updates the catalog and
        this session’s counts — it does not rewrite the report until you <strong>Scan again</strong>.
      </p>
    </div>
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
          :disabled="page.running.value || page.applyInFlight.value"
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
          :disabled="page.running.value || page.applyInFlight.value"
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
          :disabled="page.running.value || page.applyInFlight.value || page.bulkStaleClears.value === 0"
          @change="page.setApplyClearStale(($event.target as HTMLInputElement).checked)"
        />
      </UiSettingsRow>
      <UiSettingsRow :label="page.applyLabel.value" description="Runs only the checkboxes you left on.">
        <MaintenanceRowDone :done="page.applySettled.value">
          <UiButton
            v-if="!page.applyInFlight.value"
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
        </MaintenanceRowDone>
      </UiSettingsRow>
    </UiSettingsGroup>
    <div
      v-if="
        page.applyInFlight.value ||
        page.applyProgress.value?.status === 'done' ||
        page.applyProgress.value?.status === 'canceled'
      "
      class="apply-progress"
      role="status"
      aria-live="polite"
    >
      <UiProgress
        :label="page.applyProgressLabel.value"
        :detail="page.applyProgressDetail.value"
        :value="page.applyProgress.value?.done"
        :max="page.applyProgress.value?.total"
      />
    </div>
    <p v-if="page.applyNote.value" :class="NOTE" role="status">{{ page.applyNote.value }}</p>
    <p v-if="page.scanResult.value?.jsonPath" :class="NOTE">
      Saved scan (same data Apply uses):
      <button type="button" :class="REPORT_LINK" @click="void page.openMaintenanceReport('json')">
        {{ page.scanResult.value.jsonPath.split("/").at(-1) }}
      </button>
      · Human summary:
      <button type="button" :class="REPORT_LINK" @click="void page.openMaintenanceReport('md')">Open</button>
    </p>
  </template>

  <MaintenanceInspectorPane
    :open="page.dupeInspector.value !== null"
    :title="page.dupeInspector.value?.title ?? 'Duplicate copies'"
    subtitle="Choose one keeper, then drop every other copy in one step."
    @close="page.closeDupeInspector()"
  >
    <ul v-if="page.dupeInspector.value" class="inspector-list dupe-copies">
      <li
        v-for="copy in page.dupeInspector.value.copyPaths ?? []"
        :key="copy.path"
        class="dupe-copy"
        :class="{ 'dupe-copy-keeper': page.dupeKeeper(page.dupeInspector.value) === copy.path }"
      >
        <span class="dupe-copy-pick">
          <UiCheckbox
            :model-value="page.dupeKeeper(page.dupeInspector.value) === copy.path"
            :label="`Keep ${page.displayPath(copy.path)}`"
            hide-label
            @update:model-value="
              (on) => on && page.dupeInspector.value && page.pickDupeKeeper(page.dupeInspector.value, copy)
            "
          />
        </span>
        <div class="dupe-copy-body">
          <span class="dupe-copy-path">{{ copy.position }} · {{ page.displayPath(copy.path) }}</span>
          <UiMiniWaveform :src="libraryAudioUrl(copy.path)" :label="pathFileName(copy.path)" />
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
        :busy="page.droppingDupes.value"
        @click="void page.dropOtherDuplicateCopies(page.dupeInspector.value)"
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
        <MaintenanceRowDone
          v-if="page.missingForPath(path)"
          :done="page.isRowSettling(page.missingRowKey(path))"
        >
          <UiButton
            size="sm"
            variant="primary"
            :busy="page.filingPath.value === path"
            @click="page.fileIt.mutate(page.missingForPath(path)!)"
          >
            Link to catalog
          </UiButton>
        </MaintenanceRowDone>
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
      <p class="folder-path">{{ page.displayPath(page.orphanInspector.value.folder) }}</p>
      <MaintenanceDiscogsPick
        :model-value="page.orphanInspector.value.title"
        :artist="page.orphanInspector.value.artist"
        :selected="page.orphanInspector.value.selected"
        @update:model-value="page.setOrphanTitle"
        @select="page.selectOrphanDiscogs"
      />
      <div class="scope-field" role="radiogroup" aria-label="Where shall this land?">
        <p class="scope-legend">Where shall this land?</p>
        <div class="scope-choices">
          <UiChoiceCard
            v-for="scope in [
              { value: 'collection' as const, title: 'Collection' },
              { value: 'wantlist' as const, title: 'Wantlist' },
              { value: 'other' as const, title: 'Other' },
            ]"
            :key="scope.value"
            role="radio"
            :title="scope.title"
            :selected="page.orphanInspector.value.scope === scope.value"
            :aria-checked="page.orphanInspector.value.scope === scope.value"
            @select="page.setOrphanScope(scope.value)"
          />
        </div>
      </div>
    </template>
    <template v-if="page.orphanInspector.value" #footer>
      <UiButton
        size="sm"
        variant="primary"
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
/* Boundary: the lanes and their rows are rebuilt on UiListRow and Tailwind utilities; what remains here is the
   inspector / duplicate-pick UI, which is not a list row and waits for its own pass. */
.inspector-list {
  display: grid;
  gap: var(--space-md);
  margin: 0;
  padding: 0;
  list-style: none;
}

.dupe-copies {
  gap: var(--space-sm);
}

.dupe-copy {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: var(--space-md);
  align-items: start;
  padding: var(--space-sm);
  border-bottom: var(--border-hairline) solid var(--color-hairline);
}

.dupe-copy-keeper {
  border-radius: var(--radius-md);
  background: var(--color-selected);
}

.dupe-copy-pick {
  display: flex;
  align-items: center;
  align-self: start;
  padding-block-start: var(--space-2xs);
}

.dupe-copy-body {
  display: grid;
  gap: var(--space-xs);
  min-width: 0;
}

.dupe-copy-path {
  overflow: hidden;
  color: var(--color-fg-3);
  font-size: var(--font-size-callout);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dupe-copy-body :deep(.mini-wave) {
  width: 100%;
  max-width: 100%;
}

.inspector-list li:not(.dupe-copy) {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-md);
  padding: var(--space-sm) 0;
  border-bottom: var(--border-hairline) solid var(--color-hairline);
}

.folder-path {
  margin: 0;
  color: var(--color-fg-2);
  font-size: var(--font-size-callout);
  line-height: var(--line-height-body);
  overflow-wrap: anywhere;
}

.scope-field {
  display: grid;
  gap: var(--space-sm);
  margin: 0;
}

.scope-legend {
  margin: 0;
  color: var(--color-fg);
  font-size: var(--font-size-callout);
  font-weight: var(--font-weight-medium);
  line-height: var(--line-height-body);
}

.scope-choices {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--space-sm);
}

.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}

.apply-progress {
  display: grid;
  gap: var(--space-sm);
  width: 100%;
}

.apply-progress :deep(.progress),
.apply-progress :deep(.rail) {
  width: 100%;
}
</style>
