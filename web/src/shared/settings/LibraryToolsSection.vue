<script setup lang="ts">
/**
 * Scan reports: open Maintenance for scans and row fixes; keep past maintenance reports here.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed, ref } from "vue";
import { RouterLink } from "vue-router";

import {
  commands,
  downloadTextFile,
  errorMessage,
  inShell,
  pickSavePath,
  type ReportFileDto,
} from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiSettingsGroup from "@/shared/ui/UiSettingsGroup.vue";
import UiSettingsRow from "@/shared/ui/UiSettingsRow.vue";

const client = useQueryClient();

const reports = useQuery({
  queryKey: ["library-reports"] as const,
  queryFn: () => commands.listLibraryReports(),
});

const maintenanceReports = computed((): ReportFileDto[] =>
  (reports.data.value ?? []).filter((report) => report.kind === "maintenance"),
);

const clear = useMutation({
  mutationFn: () => commands.clearLibraryReports(),
  onSuccess: () => {
    void client.invalidateQueries({ queryKey: ["library-reports"] });
  },
});

const clearLine = computed(() =>
  clear.data.value === undefined ? undefined : `Cleared ${plural(clear.data.value, "report", "reports")}.`,
);

const clearAll = () => {
  const count = maintenanceReports.value.length;
  const confirmed = window.confirm(
    `Delete ${plural(count, "maintenance report", "maintenance reports")}? Both files of every run are removed from the app's data folder.`,
  );
  if (confirmed) {
    clear.mutate();
  }
};

const saving = ref<string>();
const saveLine = ref<string>();
const saveError = ref<string>();

const saveOne = async (report: ReportFileDto, format: "md" | "json") => {
  saveError.value = undefined;
  saveLine.value = undefined;
  saving.value = `${report.id}-${format}`;
  const extension = format === "md" ? "md" : "json";
  const filename = `${report.id}.${extension}`;
  try {
    if (!inShell()) {
      const text = await commands.readLibraryReport(report.id, format);
      const mime = format === "md" ? "text/markdown;charset=utf-8" : "application/json;charset=utf-8";
      downloadTextFile(filename, text, mime);
      saveLine.value = `Downloaded ${filename}`;
      return;
    }
    const destination = await pickSavePath(
      format === "md" ? "Save the report as Markdown" : "Save the report as JSON",
      filename,
    );
    if (destination === undefined) {
      return;
    }
    saveLine.value = `Saved to ${await commands.saveReportCopy(report.id, format, destination)}`;
  } catch (error) {
    saveError.value = errorMessage(error);
  } finally {
    saving.value = undefined;
  }
};

const when = (at: number | null): string =>
  at === null
    ? "Unknown time"
    : new Date(at).toLocaleString(undefined, {
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        month: "short",
      });

const bytes = (size: number): string =>
  size < 1024 ? `${String(size)} B` : `${String(Math.round(size / 1024))} KB`;

const plural = (count: number, one: string, many: string): string =>
  `${count.toLocaleString()} ${count === 1 ? one : many}`;
</script>

<template>
  <section class="section" aria-labelledby="tools-title">
    <header class="section-head">
      <h2 id="tools-title">Scan reports</h2>
      <p class="section-note">
        Row fixes and bulk tag or copy cleanup live on Maintenance — one scan, one report pair on disk.
      </p>
    </header>

    <UiSettingsGroup>
      <UiSettingsRow
        label="Maintenance"
        description="Scan the filed library, fix rows lane by lane, apply bulk changes from the saved JSON."
      >
        <RouterLink class="link-btn" :to="{ name: 'library-maintenance' }">
          <UiButton size="sm" variant="primary">Open Maintenance</UiButton>
        </RouterLink>
      </UiSettingsRow>
    </UiSettingsGroup>

    <UiSettingsGroup
      title="Past maintenance reports"
      title-id="reports-title"
      description="Each scan writes maintenance-*.md and .json in the app's data folder."
    >
      <template #header>
        <UiButton
          v-if="maintenanceReports.length > 0"
          size="sm"
          variant="danger"
          :busy="clear.isPending.value"
          @click="clearAll"
        >
          Clear all
        </UiButton>
      </template>

      <UiSettingsRow v-if="reports.isPending.value" layout="stacked">
        <p class="path">Reading the reports folder…</p>
      </UiSettingsRow>
      <UiSettingsRow v-else-if="maintenanceReports.length === 0" layout="stacked">
        <p class="path">No maintenance reports yet. Run a scan on Maintenance and they appear here.</p>
      </UiSettingsRow>
      <template v-else>
        <UiSettingsRow
          v-for="report in maintenanceReports"
          :key="report.id"
          :label="`Maintenance · ${when(report.at)}`"
          :description="`${bytes(report.markdownBytes)} markdown · ${bytes(report.jsonBytes)} JSON`"
        >
          <div class="report-actions">
            <UiButton size="sm" :busy="saving === `${report.id}-md`" @click="saveOne(report, 'md')">
              Markdown
            </UiButton>
            <UiButton size="sm" :busy="saving === `${report.id}-json`" @click="saveOne(report, 'json')">
              JSON
            </UiButton>
          </div>
        </UiSettingsRow>
      </template>

      <template v-if="clearLine || saveLine || saveError" #footer>
        <p v-if="clearLine" class="status" role="status">{{ clearLine }}</p>
        <p v-if="saveLine" class="status" role="status">{{ saveLine }}</p>
        <p v-if="saveError" class="error" role="alert">{{ saveError }}</p>
      </template>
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

.link-btn {
  text-decoration: none;
}

.report-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-sm);
}

.path {
  margin: 0;
  color: var(--color-fg-3);
  font-size: var(--font-size-callout);
  overflow-wrap: anywhere;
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
</style>
