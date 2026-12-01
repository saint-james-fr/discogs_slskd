<script setup lang="ts">
/**
 * Library tools: the bulk pass over filed music, and nothing else. Two steps, in order — read, then apply — because
 * the second one writes tags and deletes copies, and the report is the only place those deletions are listed.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed, ref, watch } from "vue";

import { commands, errorMessage, pickSavePath, type ReportFileDto } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiProgress from "@/shared/ui/UiProgress.vue";
import UiSettingsGroup from "@/shared/ui/UiSettingsGroup.vue";
import UiSettingsRow from "@/shared/ui/UiSettingsRow.vue";

const client = useQueryClient();

const reports = useQuery({
  queryKey: ["library-reports"] as const,
  queryFn: () => commands.listLibraryReports(),
});

const enrich = useMutation({
  mutationFn: (apply: boolean) => commands.enrichLibrary(apply),
  // A run writes a new pair, so the list below is stale the moment it lands.
  onSuccess: () => {
    void client.invalidateQueries({ queryKey: ["library-reports"] });
  },
});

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
  const count = reports.data.value?.length ?? 0;
  const confirmed = window.confirm(
    `Delete ${plural(count, "report", "reports")}? Both files of every run are removed from the app's data folder.`,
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
  let destination: string | undefined;
  try {
    destination = await pickSavePath(
      format === "md" ? "Save the report as Markdown" : "Save the report as JSON",
      format === "md" ? "library-report.md" : "library-report.json",
    );
  } catch (error) {
    saveError.value = errorMessage(error);
    return;
  }
  if (destination === undefined) {
    return;
  }
  saving.value = `${report.id}-${format}`;
  saveLine.value = undefined;
  saveError.value = undefined;
  try {
    saveLine.value = `Saved to ${await commands.saveReportCopy(report.id, format, destination)}`;
  } catch (error) {
    saveError.value = errorMessage(error);
  } finally {
    saving.value = undefined;
  }
};

/** "Dec 1, 01:15": the list never prints raw milliseconds. */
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

/** The dry run's numbers, only while they are still the plan: after an apply the fields mean what was done. */
const planned = computed(() => (enrich.variables.value === false ? enrich.data.value : undefined));

const enrichLine = computed(() => {
  const result = enrich.data.value;
  if (result === undefined) {
    return undefined;
  }
  if (result.canceled) {
    return "Stopped before the end. Nothing was written.";
  }
  if (result.tagged > 0 || result.deleted > 0) {
    return `Retagged ${plural(result.tagged, "file", "files")}, deleted ${plural(result.deleted, "copy", "copies")}, ${String(result.failed.length)} failed.`;
  }
  return `${String(result.releases)} releases, ${String(result.tagChanges)} tag changes, ${String(result.deletions)} files to delete.`;
});

/** The button names the consequence, so "what will happen if I click" is answered before the click. */
const applyLabel = computed(() => {
  const plan = planned.value;
  if (plan === undefined) {
    return "Retag and delete copies";
  }
  if (plan.tagChanges === 0 && plan.deletions === 0) {
    return "Nothing to apply";
  }
  if (plan.deletions === 0) {
    return `Retag ${plural(plan.tagChanges, "file", "files")}`;
  }
  if (plan.tagChanges === 0) {
    return `Delete ${plural(plan.deletions, "copy", "copies")}`;
  }
  return `Retag ${plural(plan.tagChanges, "file", "files")} and delete ${plural(plan.deletions, "copy", "copies")}`;
});

const apply = () => {
  const plan = planned.value;
  const detail =
    plan === undefined
      ? "This retags the files and deletes the lower-quality duplicate copies the pass finds. Write the report first to see exactly which files would change."
      : `This retags ${plural(plan.tagChanges, "file", "files")} and deletes ${plural(plan.deletions, "copy", "copies")}.`;
  const confirmed = window.confirm(
    `${detail}\n\nDeleted copies leave your library for good; the report lists every one.\n\nApply?`,
  );
  if (confirmed) {
    enrich.mutate(true);
  }
};

const error = computed(() => (enrich.error.value ? errorMessage(enrich.error.value) : undefined));

const runningLabel = computed(() =>
  enrich.variables.value === true ? "Applying the changes" : "Reading the library",
);

/** Stop is offered for the dry run only: once step 2 starts writing, a stop would leave the pass half-applied. */
const stopping = ref(false);

watch(
  () => enrich.isPending.value,
  (pending) => {
    if (!pending) {
      stopping.value = false;
    }
  },
);

const stop = () => {
  stopping.value = true;
  void commands.cancelCleanup();
};
</script>

<template>
  <section class="section" aria-labelledby="tools-title">
    <header class="section-head">
      <h2 id="tools-title">Library tools</h2>
      <p class="section-note">
        Bulk maintenance over the files darksoulseek filed. Read the report first, then apply — nothing on
        disk changes until you do.
      </p>
    </header>

    <p v-if="error" class="error" role="alert">{{ error }}</p>

    <UiSettingsGroup>
      <UiSettingsRow
        label="1 · Write the report"
        description="Reads every filed file's tags against Discogs and lists the lower-quality copies it would delete. You get a markdown report; nothing is written to your music."
      >
        <UiButton size="sm" :busy="enrich.isPending.value" @click="enrich.mutate(false)">
          Write the report
        </UiButton>
      </UiSettingsRow>

      <!-- One call that can take minutes over a share: say it is working, for how long, and that it is safe to wait. -->
      <UiSettingsRow v-if="enrich.isPending.value" layout="stacked">
        <UiProgress :label="runningLabel" />
        <div class="running">
          <p class="path">
            Tags and folders are read over the share, one by one. A big library takes a few minutes; nothing
            is written to your music until the second step.
          </p>
          <UiButton v-if="enrich.variables.value === false" size="sm" :disabled="stopping" @click="stop">
            {{ stopping ? "Stopping…" : "Stop" }}
          </UiButton>
        </div>
      </UiSettingsRow>
      <UiSettingsRow v-else-if="enrichLine" layout="stacked">
        <p class="status" role="status">{{ enrichLine }}</p>
        <p v-if="!enrich.data.value?.canceled" class="path">Report: {{ enrich.data.value?.reportPath }}</p>
      </UiSettingsRow>

      <UiSettingsRow
        label="2 · Apply"
        description="Writes those tags and deletes those copies. It only deletes copies its own pass finds, and it never moves a file."
      >
        <!-- It deletes files from the library, so the danger variant is the honest one. -->
        <UiButton
          variant="danger"
          size="sm"
          :busy="enrich.isPending.value"
          :disabled="planned !== undefined && planned.tagChanges === 0 && planned.deletions === 0"
          @click="apply"
        >
          {{ applyLabel }}
        </UiButton>
      </UiSettingsRow>
    </UiSettingsGroup>

    <UiSettingsGroup
      title="Past reports"
      title-id="reports-title"
      description="Health checks and cleanup passes, one markdown and one JSON each, in the app's data folder. Read the markdown; hand the JSON to a script or a model."
    >
      <template #header>
        <UiButton
          v-if="(reports.data.value ?? []).length > 0"
          size="sm"
          :busy="clear.isPending.value"
          @click="clearAll"
        >
          Clear all
        </UiButton>
      </template>

      <UiSettingsRow v-if="reports.isPending.value" layout="stacked">
        <p class="path">Reading the reports folder…</p>
      </UiSettingsRow>
      <UiSettingsRow v-else-if="(reports.data.value ?? []).length === 0" layout="stacked">
        <p class="path">No reports yet. Write one above and it appears here, markdown and JSON.</p>
      </UiSettingsRow>
      <template v-else>
        <UiSettingsRow
          v-for="report in reports.data.value ?? []"
          :key="report.id"
          :label="`${report.kind === 'health' ? 'Health' : 'Cleanup'} · ${when(report.at)}`"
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

.report-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-sm);
}

.running {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-md);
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
