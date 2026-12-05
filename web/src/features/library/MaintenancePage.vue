<script setup lang="ts">
import UiButton from "@/shared/ui/UiButton.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiProgress from "@/shared/ui/UiProgress.vue";
import UiSelectionBar from "@/shared/ui/UiSelectionBar.vue";
import UiSummaryStrip from "@/shared/ui/UiSummaryStrip.vue";
import UiTabRow, { type TabItem } from "@/shared/ui/UiTabRow.vue";

import MaintenanceLanePanels from "./MaintenanceLanePanels.vue";
import { useMaintenancePage } from "./use-maintenance-page";

const page = useMaintenancePage();
</script>

<template>
  <section class="maintenance" role="region" aria-labelledby="maintenance-title">
    <UiPageHeader
      eyebrow="Library"
      title="Maintenance"
      title-id="maintenance-title"
      description="Scan the filed library and fix what it finds."
    >
      <template #actions>
        <UiButton
          :busy="page.maintenance.isFetching.value"
          @click="
            page.view.value && page.scope.value === null
              ? page.refresh()
              : page.scope.value !== null && page.view.value
                ? page.scanAll()
                : void page.maintenance.refetch()
          "
        >
          {{ page.view.value && page.scope.value === null ? "Scan again" : "Scan the library" }}
        </UiButton>
      </template>
    </UiPageHeader>

    <UiEmptyState
      v-if="page.maintenance.isError.value"
      icon="alert"
      role="alert"
      title="The scan could not run"
      :body="page.errorMessage(page.maintenance.error.value)"
    />
    <template v-else>
      <div
        v-if="page.maintenance.isFetching.value || page.scanProgress.value?.status === 'running'"
        class="scan-overlay"
        role="status"
        aria-live="polite"
      >
        <UiProgress
          :label="page.scanProgressLabel.value"
          :detail="page.scanProgressDetail.value"
          :value="page.scanProgress.value?.done"
          :max="page.scanProgress.value?.total"
        />
        <UiButton size="sm" :busy="page.scanStopping.value" @click="page.stopScan">Stop</UiButton>
      </div>

      <UiEmptyState
        v-if="page.scanResult.value?.canceled && !page.view.value"
        icon="alert"
        title="Scan stopped"
        body="Nothing was saved. Scan again when you are ready."
      />
      <UiEmptyState
        v-else-if="!page.view.value && !page.maintenance.isFetching.value"
        icon="search"
        title="Nothing scanned yet"
        body="Scan the filed library: row fixes, rescue paths, and the bulk tag and copy plan."
      />

      <template v-if="page.view.value">
        <p v-if="page.scanResult.value?.canceled" class="note" role="status">
          Last scan was stopped; showing the previous session until you scan again.
        </p>
        <p v-if="page.scope.value !== null" class="note" role="status">
          Showing one release. Scan the library to check the rest.
        </p>

        <UiSummaryStrip :cells="page.summaryCells.value" />

        <p v-if="page.view.value" class="path-logs" role="note">
          Deletion and path-change logs:
          <button type="button" @click="void page.openPathLog('deletes')">Deletions</button>
          ·
          <button type="button" @click="void page.openPathLog('renames')">Renames</button>
        </p>

        <p v-if="page.fixedSinceScan.value > 0" class="note" role="status">
          {{ page.fixedSinceScan.value }} fixed since the scan; scan again to verify.
        </p>
        <p v-if="page.reportOpenError.value" class="failure" role="alert">
          {{ page.reportOpenError.value }}
        </p>

        <div v-if="page.progress.value" class="batch">
          <p class="note" role="status">{{ page.progress.value }}</p>
          <UiButton v-if="page.running.value" size="sm" @click="page.stop">Stop</UiButton>
        </div>
        <p v-if="page.logError.value" class="error" role="alert">
          The files moved, but the rename log could not be written: {{ page.logError.value }}
        </p>
        <p v-if="page.batchError.value" class="error" role="alert">{{ page.batchError.value }}</p>
        <p v-if="page.failure.value" class="failure" role="alert">
          {{ page.errorMessage(page.failure.value) }}
        </p>

        <UiTabRow
          v-if="page.resolvedLane.value"
          :tabs="page.tabItems.value as TabItem[]"
          :current="page.resolvedLane.value"
          label="Maintenance"
        />

        <MaintenanceLanePanels
          v-if="page.resolvedLane.value && page.view.value"
          :lane="page.resolvedLane.value"
          :page="page"
          @rename-all="page.startRename"
          @file-all="page.startFileAll"
          @apply-bulk="page.applyBulk"
          @confirm-delete="page.confirmDelete"
        />

        <UiSelectionBar :count="page.selected.value.size" @clear="page.clearSelection()">
          <template v-if="page.resolvedLane.value === 'names'">
            <UiButton size="sm" :disabled="page.running.value" @click="page.runSelectedNames('rename')">
              Rename
            </UiButton>
            <UiButton
              variant="primary"
              size="sm"
              :disabled="page.running.value"
              @click="page.runSelectedNames('tag')"
            >
              Write tags
            </UiButton>
          </template>
          <UiButton
            v-else-if="page.resolvedLane.value === 'broken'"
            variant="primary"
            size="sm"
            @click="page.runSelectedBroken()"
          >
            Clear references
          </UiButton>
          <UiButton
            v-else-if="page.resolvedLane.value === 'missing'"
            variant="primary"
            size="sm"
            :disabled="page.running.value"
            @click="page.runSelectedMissing()"
          >
            Link
          </UiButton>
          <UiButton
            v-else-if="page.resolvedLane.value === 'untracked'"
            variant="danger"
            size="sm"
            @click="page.runSelectedUntracked()"
          >
            Delete
          </UiButton>
        </UiSelectionBar>
      </template>
    </template>
  </section>
</template>

<style scoped>
.maintenance {
  display: grid;
  gap: var(--space-lg);
}

.path-logs {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-xs);
  margin: 0;
  color: var(--color-fg-3);
  font-size: var(--font-size-callout);
}

.path-logs button {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--color-accent);
  font: inherit;
  text-decoration: underline;
  cursor: pointer;
}

.scan-overlay {
  display: grid;
  gap: var(--space-sm);
  width: 100%;
}

.scan-overlay :deep(.progress) {
  width: 100%;
}

.scan-overlay :deep(.rail) {
  width: 100%;
}

.scan-overlay :deep(.flame) {
  width: 55%;
}

.batch {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-md);
}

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

.error,
.failure {
  margin: 0;
  color: var(--color-bad);
  font-size: var(--font-size-callout);
}
</style>
