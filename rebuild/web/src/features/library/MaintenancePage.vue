<script setup lang="ts">
import UiButton from "@/shared/ui/UiButton.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiProgress from "@/shared/ui/UiProgress.vue";
import UiSummaryStrip from "@/shared/ui/UiSummaryStrip.vue";
import UiTabRow, { type TabItem } from "@/shared/ui/UiTabRow.vue";

import MaintenanceLanePanels from "./MaintenanceLanePanels.vue";
import { useMaintenancePage } from "./use-maintenance-page";

const page = useMaintenancePage();
</script>

<template>
  <section class="maintenance" role="region" aria-labelledby="maintenance-title">
    <UiPageHeader title="Maintenance" title-id="maintenance-title">
      <template #status>
        <span v-if="page.maintenanceReports.value.length > 0" class="note"
          >{{ page.maintenanceReports.value.length }} past reports on disk</span
        >
        <span v-else class="note">One scan for row fixes and bulk tag or copy cleanup.</span>
      </template>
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
    <div v-else-if="page.maintenance.isFetching.value && !page.view.value" class="scan">
      <UiProgress label="Scanning the library" detail="Tags, folders, and bulk plan" />
      <UiButton size="sm" :busy="page.scanStopping.value" @click="page.stopScan">Stop</UiButton>
    </div>
    <UiEmptyState
      v-else-if="page.scanResult.value?.canceled"
      icon="alert"
      title="Scan stopped"
      body="Nothing was saved. Scan again when you are ready."
    />
    <UiEmptyState
      v-else-if="!page.view.value"
      icon="search"
      title="Nothing scanned yet"
      body="Scan the filed library: row fixes, rescue paths, and the bulk tag and copy plan."
    />
    <template v-else>
      <div v-if="page.maintenance.isFetching.value" class="scan">
        <UiProgress label="Scanning again" detail="Tags, folders, and bulk plan" />
        <UiButton size="sm" :busy="page.scanStopping.value" @click="page.stopScan">Stop</UiButton>
      </div>
      <p v-if="page.scope.value !== null" class="note" role="status">
        Showing one release. Scan the library to check the rest.
      </p>

      <UiSummaryStrip :cells="page.summaryCells.value" />

      <p v-if="page.scanResult.value?.reportPath" class="note" role="status">
        Saved {{ page.scanResult.value.reportPath }} and {{ page.scanResult.value.jsonPath }}.
      </p>

      <p v-if="page.fixedSinceScan.value > 0" class="note" role="status">
        {{ page.fixedSinceScan.value }} fixed since the scan; scan again to verify.
      </p>
      <p v-if="page.actionLine.value" class="status" role="status">{{ page.actionLine.value }}</p>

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
    </template>
  </section>
</template>

<style scoped>
.maintenance {
  display: grid;
  gap: var(--space-lg);
}

.scan,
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
