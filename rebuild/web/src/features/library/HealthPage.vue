<script setup lang="ts">
import { useMutation, useQuery } from "@tanstack/vue-query";
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";

import {
  commands,
  errorMessage,
  type BatchResultDto,
  type BatchRowDto,
  type HealthDto,
  type HealthRowDto,
} from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiPill from "@/shared/ui/UiPill.vue";
import UiProgress from "@/shared/ui/UiProgress.vue";
import type { PillTone } from "@/shared/ui/UiPill.vue";

import { reportMarkdown } from "./report";

type HealthSection = "findings" | "missing" | "untracked" | "extra" | "duplicates";

const route = useRoute();
const router = useRouter();

/**
 * One release is the release page's "check these files": the same scan, over one album folder. The route seeds it so
 * the action is a link rather than a second findings screen; the header button always scans everything.
 */
const fromRoute = (): number | null => {
  const value = route.query.release;
  const text = Array.isArray(value) ? value[0] : value;
  if (typeof text !== "string") {
    return null;
  }
  const id = Number(text);
  return Number.isInteger(id) && id > 0 ? id : null;
};

const scope = ref<number | null>(fromRoute());

const health = useQuery({
  queryKey: ["library-health"] as const,
  queryFn: () => commands.libraryHealth(scope.value),
  enabled: false,
});

onMounted(() => {
  if (scope.value !== null) {
    void health.refetch();
  }
});

const view = computed(() => health.data.value);

const openSection = ref<HealthSection | null>(null);
const actionLine = ref<string>();

const refresh = () => {
  openSection.value = null;
  actionLine.value = undefined;
  void health.refetch();
};

/** The header action means the library, not the one release the route asked for. */
const scanAll = () => {
  scope.value = null;
  openSection.value = null;
  actionLine.value = undefined;
  void router.replace({ query: {} });
  void health.refetch();
};

/**
 * A fix settles its row in place. The scan reads every filed file over the share, so asking it to redo 15k of them to
 * drop one row makes the cheapest action the most expensive one. `settled` keeps the summary arithmetic right without
 * a rescan: a fixed name or tag row is an agreeing row.
 */
const settled = ref<Record<string, number>>({});
const fixed = ref<string[]>([]);
const filed = ref<string[]>([]);
const deleted = ref<string[]>([]);

const markFixed = (row: HealthRowDto) => {
  fixed.value = [...fixed.value, row.path];
  settled.value = { ...settled.value, [row.class]: (settled.value[row.class] ?? 0) + 1 };
};

const rows = computed(() => (view.value?.rows ?? []).filter((row) => !fixed.value.includes(row.path)));
const missingOnDisk = computed(() =>
  (view.value?.missingOnDisk ?? []).filter((row) => !filed.value.includes(row.path)),
);
const untracked = computed(() =>
  (view.value?.untracked ?? []).filter((row) => !deleted.value.includes(row.path)),
);

const summary = computed(() => {
  const base = view.value?.summary;
  if (base === undefined) {
    return undefined;
  }
  const gone = (cls: string) => settled.value[cls] ?? 0;
  return {
    ...base,
    agree: base.agree + gone("name_wrong") + gone("tag_wrong") + gone("no_title_tag"),
    nameWrong: base.nameWrong - gone("name_wrong"),
    tagWrong: base.tagWrong - gone("tag_wrong"),
    noTitleTag: base.noTitleTag - gone("no_title_tag"),
  };
});

const fixedSinceScan = computed(() => fixed.value.length + filed.value.length + deleted.value.length);

/** What the report should say: the scan the page is showing, minus the rows a fix already removed. */
const currentReport = computed<HealthDto | undefined>(() => {
  const base = view.value;
  const current = summary.value;
  if (base === undefined || current === undefined) {
    return undefined;
  }
  return {
    ...base,
    summary: current,
    rows: rows.value,
    missingOnDisk: missingOnDisk.value,
    untracked: untracked.value,
  };
});

const save = useMutation({
  mutationFn: (report: HealthDto) =>
    commands.saveLibraryReport(reportMarkdown(report), JSON.stringify(report, null, 2)),
});

const saveReport = () => {
  if (currentReport.value !== undefined) {
    save.mutate(currentReport.value);
  }
};

const maybeCloseSection = (section: HealthSection, empty: boolean) => {
  if (empty && openSection.value === section) {
    openSection.value = null;
  }
};

const rename = useMutation({
  mutationFn: (row: HealthRowDto) => commands.renameTrack(row.release, row.position),
  onSuccess: (path, row) => {
    markFixed(row);
    actionLine.value = `Renamed to ${path}`;
    maybeCloseSection("findings", rows.value.length === 0);
  },
});
const tag = useMutation({
  mutationFn: (row: HealthRowDto) => commands.writeTrackTags(row.release, row.position),
  onSuccess: (_result, row) => {
    markFixed(row);
    actionLine.value = `Wrote tags for ${row.stored} (${row.position}).`;
    maybeCloseSection("findings", rows.value.length === 0);
  },
});
const fileIt = useMutation({
  mutationFn: (row: { release: number; position: string; path: string; title: string }) =>
    commands.fileLocalFile(row.release, row.position, row.path),
  onSuccess: (_result, row) => {
    filed.value = [...filed.value, row.path];
    actionLine.value = `Filed ${row.title} (${row.position}).`;
    maybeCloseSection("missing", missingOnDisk.value.length === 0);
  },
});
const remove = useMutation({
  mutationFn: (path: string) => commands.deleteUntracked(path),
  onSuccess: (_result, path) => {
    deleted.value = [...deleted.value, path];
    actionLine.value = "Deleted untracked file.";
    maybeCloseSection("untracked", untracked.value.length === 0);
  },
});

const filingPath = computed(() => (fileIt.isPending.value ? fileIt.variables.value?.path : undefined));
/**
 * Bulk fixes, one chunk at a time. The page sends 25 rows per call so progress moves and Stop lands between chunks
 * rather than after the whole library. Rename goes through the same path as one row (`rename_filed_track`), which
 * picks a free name and tells the store before the log row is written.
 */
const BATCH_CHUNK = 25;

const nameCount = computed(() => rows.value.filter((row) => isName(row)).length);
const rescuedCount = computed(() => missingOnDisk.value.length);

const running = ref(false);
const stopRequested = ref<boolean>(false);
const progress = ref<string>();
const batchError = ref<string>();
const logError = ref<string>();

const files = (count: number): string => `${String(count)} ${count === 1 ? "file" : "files"}`;

const toBatchRow = (row: { release: number; position: string; path: string }): BatchRowDto => ({
  release: row.release,
  position: row.position,
  path: row.path,
});

const runBatch = async <T extends { release: number; position: string; path: string }>(
  kind: "rename" | "file",
  targets: T[],
  call: (rows: BatchRowDto[]) => Promise<BatchResultDto>,
  settle: (row: T) => void,
) => {
  running.value = true;
  stopRequested.value = false;
  batchError.value = undefined;
  logError.value = undefined;
  let changed = 0;
  let failed = 0;
  const verb = kind === "rename" ? "Renaming" : "Filing";
  progress.value = `${verb} ${files(targets.length)}…`;

  for (let index = 0; index < targets.length; index += BATCH_CHUNK) {
    if (shouldStop()) {
      break;
    }
    const chunk = targets.slice(index, index + BATCH_CHUNK);
    try {
      const result = await call(chunk.map(toBatchRow));
      for (const done of result.done) {
        const row = chunk.find((each) => each.release === done.release && each.position === done.position);
        if (row !== undefined) {
          settle(row);
        }
      }
      changed += result.done.length;
      failed += result.failed.length;
      if (result.logError !== null) {
        logError.value = result.logError;
      }
      progress.value = `${verb} ${String(changed + failed)} of ${String(targets.length)}…`;
    } catch (failure) {
      batchError.value = errorMessage(failure);
      break;
    }
  }

  running.value = false;
  progress.value =
    kind === "rename"
      ? `Renamed ${files(changed)}${failed > 0 ? `, ${files(failed)} failed` : ""}.`
      : `Filed ${files(changed)}${failed > 0 ? `, ${files(failed)} failed` : ""}.`;
  if (shouldStop()) {
    progress.value += " Stopped before the end.";
  }
};

const renameAll = async () => {
  const targets = rows.value.filter((row) => isName(row));
  if (targets.length === 0) {
    return;
  }
  const ok = window.confirm(
    `Rename ${files(targets.length)} to their Discogs titles?\n\nEvery app holding the old paths — Rekordbox, playlists, cue sheets — stops resolving them. Each move is logged so they can be reconciled.`,
  );
  if (!ok) {
    return;
  }
  await runBatch(
    "rename",
    targets,
    (rows) => commands.renameTracks(rows),
    (row) => {
      markFixed(row);
    },
  );
};

const fileAll = async () => {
  const targets = missingOnDisk.value;
  if (targets.length === 0) {
    return;
  }
  await runBatch(
    "file",
    targets,
    (rows) => commands.fileTracks(rows),
    (row) => {
      filed.value = [...filed.value, row.path];
    },
  );
};

const startRename = () => {
  void renameAll();
};

const startFileAll = () => {
  void fileAll();
};

const stop = () => {
  stopRequested.value = true;
};

// Read through a call so control-flow narrowing does not conclude the flag it set to false above is still false.
const shouldStop = (): boolean => stopRequested.value;

const check = useMutation({
  mutationFn: (release: number) => commands.checkTracklist(release),
});
const refreshTracklist = useMutation({
  mutationFn: (release: number) => commands.refreshTracklist(release),
  onSuccess: refresh,
});

const failure = computed(
  () =>
    health.error.value ?? rename.error.value ?? tag.error.value ?? fileIt.error.value ?? remove.error.value,
);

const isName = (row: HealthRowDto) => row.class === "name_wrong";
const isTag = (row: HealthRowDto) => row.class === "tag_wrong" || row.class === "no_title_tag";

/** Summary chips: only counts that mean something is wrong. */
const issueCells = computed(() => {
  const value = summary.value;
  if (!value) {
    return [];
  }
  return (
    [
      ["Name wrong", value.nameWrong],
      ["Title wrong", value.titleWrong],
      ["Tag wrong", value.tagWrong],
      ["No title tag", value.noTitleTag],
      ["Disagree", value.disagree],
      ["Missing file", value.missingFile],
      ["Unreadable", value.unreadable],
    ] as const
  )
    .filter(([, count]) => count > 0)
    .map(([label, value]) => ({ label, value }));
});

const issueSections = computed(() => {
  const extra = view.value?.extraCopies.length ?? 0;
  const dupes = view.value?.duplicates.length ?? 0;
  const sections: { id: HealthSection; title: string; count: number; tone: PillTone }[] = [];
  const findings = rows.value.length;
  if (findings > 0) {
    sections.push({ id: "findings", title: "Name and tag fixes", count: findings, tone: "bad" });
  }
  const missing = missingOnDisk.value.length;
  if (missing > 0) {
    sections.push({ id: "missing", title: "Files for missing tracks", count: missing, tone: "bad" });
  }
  const loose = untracked.value.length;
  if (loose > 0) {
    sections.push({ id: "untracked", title: "Untracked files", count: loose, tone: "bad" });
  }
  if (extra > 0) {
    sections.push({ id: "extra", title: "Extra files in folder", count: extra, tone: "warn" });
  }
  if (dupes > 0) {
    sections.push({ id: "duplicates", title: "Duplicate copies", count: dupes, tone: "warn" });
  }
  return sections;
});

const issueCount = computed(() =>
  issueSections.value
    .filter((section) => section.tone === "bad")
    .reduce((sum, section) => sum + section.count, 0),
);

const classLabel = (cls: string): string =>
  cls.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());

const classTone = (cls: string): PillTone => {
  switch (cls) {
    case "name_wrong":
    case "tag_wrong":
    case "no_title_tag":
    case "title_wrong":
      return "bad";
    default:
      return "warn";
  }
};

watch(openSection, (section) => {
  if (section !== null) {
    actionLine.value = undefined;
  }
});

const confirmDelete = (path: string) => {
  if (window.confirm(`Delete this file from the library?\n\n${path}`)) {
    remove.mutate(path);
  }
};
</script>

<template>
  <section class="health" role="region" aria-labelledby="health-title">
    <UiPageHeader title="Library health" title-id="health-title">
      <template #status>
        <span class="note">The store, the tags and the file names, checked against each other.</span>
      </template>
      <template #actions>
        <UiButton :disabled="currentReport === undefined" :busy="save.isPending.value" @click="saveReport">
          Save report
        </UiButton>
        <UiButton :busy="health.isFetching.value" @click="scanAll">Scan the library</UiButton>
      </template>
    </UiPageHeader>

    <UiEmptyState
      v-if="health.isError.value"
      icon="alert"
      role="alert"
      title="The scan could not run"
      :body="errorMessage(health.error.value)"
    />
    <UiProgress
      v-else-if="health.isFetching.value && !view"
      label="Scanning the library"
      detail="Reading tags and checking file names"
    />
    <UiEmptyState
      v-else-if="!view"
      icon="search"
      title="Nothing scanned yet"
      body="Scan the filed library to compare each track's store title, title tag and file name."
    />
    <template v-else>
      <UiProgress
        v-if="health.isFetching.value"
        label="Scanning again"
        detail="Reading tags and checking file names"
      />
      <p v-if="scope !== null" class="note" role="status">
        Showing one release. Scan the library to check the rest.
      </p>

      <p v-if="summary" class="filed-line" role="status">
        <span class="filed-count">{{ summary.filed }}</span> filed
        <template v-if="issueCount === 0 && issueSections.length === 0">
          <UiPill tone="ok">All agree</UiPill>
        </template>
        <template v-else-if="issueCount === 0">
          <span class="note">· nothing to fix automatically</span>
        </template>
        <template v-else>
          <UiPill tone="bad">{{ issueCount }} to fix</UiPill>
        </template>
      </p>

      <ul v-if="issueCells.length > 0" class="issue-cells" aria-label="What disagrees">
        <li v-for="cell in issueCells" :key="cell.label">
          <strong>{{ cell.value }}</strong>
          <span>{{ cell.label }}</span>
        </li>
      </ul>

      <p v-if="fixedSinceScan > 0" class="note" role="status">
        {{ fixedSinceScan }} fixed since the scan; scan again to verify.
      </p>
      <p v-if="actionLine" class="status" role="status">{{ actionLine }}</p>

      <div v-if="progress" class="batch">
        <p class="note" role="status">{{ progress }}</p>
        <UiButton v-if="running" size="sm" @click="stop">Stop</UiButton>
      </div>
      <p v-if="logError" class="error" role="alert">
        The files moved, but the rename log could not be written: {{ logError }}
      </p>
      <p v-if="batchError" class="error" role="alert">{{ batchError }}</p>

      <p v-if="save.data.value" class="note" role="status">
        Saved {{ save.data.value.markdown }} and {{ save.data.value.json }}.
      </p>
      <p v-if="save.error.value" class="error" role="alert">{{ errorMessage(save.error.value) }}</p>

      <p v-if="failure" class="failure" role="alert">{{ errorMessage(failure) }}</p>

      <ul
        v-if="openSection === null && issueSections.length > 0"
        class="issue-cards"
        role="list"
        aria-label="What to inspect"
      >
        <li v-for="section in issueSections" :key="section.id">
          <button
            type="button"
            class="issue-card"
            :aria-label="section.title"
            @click="openSection = section.id"
          >
            <UiPill :tone="section.tone">{{ section.count }}</UiPill>
            <span class="issue-card-title">{{ section.title }}</span>
          </button>
        </li>
      </ul>

      <template v-else-if="openSection !== null">
        <UiButton variant="plain" size="sm" @click="openSection = null">All issues</UiButton>
      </template>

      <div v-if="openSection === 'findings'" class="list-head">
        <h2 id="findings-title">Name and tag fixes</h2>
        <UiButton v-if="nameCount > 0" size="sm" :disabled="running" @click="startRename">
          Rename all {{ files(nameCount) }}
        </UiButton>
      </div>
      <table
        v-if="openSection === 'findings' && rows.length > 0"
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
          <tr v-for="row in rows" :key="row.path">
            <td>{{ row.artist }} — {{ row.album }}</td>
            <td>{{ row.position }}</td>
            <td>{{ row.stored }}</td>
            <td>{{ row.tagTitle ?? "—" }}</td>
            <td class="file">{{ row.file }}</td>
            <td>
              <UiPill :tone="classTone(row.class)">{{ classLabel(row.class) }}</UiPill>
            </td>
            <td class="fix">
              <UiButton
                v-if="isName(row)"
                size="sm"
                :busy="rename.isPending.value && rename.variables.value?.path === row.path"
                @click="rename.mutate(row)"
                >Rename</UiButton
              >
              <UiButton
                v-else-if="isTag(row)"
                size="sm"
                :busy="tag.isPending.value && tag.variables.value?.path === row.path"
                @click="tag.mutate(row)"
                >Write tag</UiButton
              >
              <span v-else class="note">manual</span>
            </td>
          </tr>
        </tbody>
      </table>

      <h2 v-if="openSection === 'missing'" id="missing-title">Files the folder holds for missing tracks</h2>
      <div v-if="openSection === 'missing'" class="list-head">
        <p class="note">A file is on disk for a track the store still marks missing.</p>
        <UiButton v-if="rescuedCount > 1" size="sm" :disabled="running" @click="startFileAll">
          File all {{ files(rescuedCount) }}
        </UiButton>
      </div>
      <ul v-if="openSection === 'missing'" class="rows" aria-labelledby="missing-title">
        <li v-for="row in missingOnDisk" :key="row.path">
          <span>{{ row.title }}</span>
          <span class="note">{{ row.position }} · {{ row.path }}</span>
          <UiButton size="sm" :busy="filingPath === row.path" @click="fileIt.mutate(row)">File it</UiButton>
        </li>
      </ul>

      <template v-if="openSection === 'untracked'">
        <h2 id="untracked-title">Files no track points at</h2>
        <p class="note">
          Deletions are logged to {{ view.deleteLogPath }} so another app can drop the same paths.
        </p>
        <ul class="rows" aria-labelledby="untracked-title">
          <li v-for="row in untracked" :key="row.path">
            <span class="file">{{ row.path }}</span>
            <UiButton size="sm" :busy="remove.isPending.value" @click="confirmDelete(row.path)"
              >Delete</UiButton
            >
          </li>
        </ul>
      </template>

      <h2 v-if="openSection === 'extra'" id="extra-title">Folders holding more than the index knows</h2>
      <ul v-if="openSection === 'extra'" class="rows" aria-labelledby="extra-title">
        <li v-for="row in view.extraCopies" :key="row.folder">
          <span class="file">{{ row.folder }}</span>
          <span class="note"
            >{{ row.onDisk }} on disk · {{ row.indexed }} tracked · {{ row.untracked }} untracked</span
          >
          <UiButton size="sm" :busy="check.isPending.value" @click="check.mutate(row.release)"
            >Check tracklist</UiButton
          >
          <template v-if="check.data.value && check.variables.value === row.release">
            <span class="note">
              Store {{ check.data.value.stored }} · Discogs {{ check.data.value.discogs }}
              <template v-if="!check.data.value.positionsMatch"> · positions differ</template>
              <template v-if="!check.data.value.titlesMatch"> · titles differ</template>
            </span>
            <UiButton
              v-if="!check.data.value.positionsMatch || !check.data.value.titlesMatch"
              size="sm"
              :busy="refreshTracklist.isPending.value"
              @click="refreshTracklist.mutate(row.release)"
              >Refresh tracklist</UiButton
            >
          </template>
        </li>
      </ul>
      <p v-if="refreshTracklist.isSuccess.value" role="status">
        Tracklist refreshed: files followed their titles to the new positions.
      </p>

      <template v-if="openSection === 'duplicates'">
        <h2 id="duplicates-title">Duplicate copies</h2>
        <p class="note">
          One track, more than one filed file. Read-only: which copy to keep is your call, not the app's.
        </p>
        <ul class="rows" aria-labelledby="duplicates-title">
          <li v-for="group in view.duplicates" :key="`${group.release}-${group.title}`">
            <span>{{ group.title }}</span>
            <span class="note">
              {{ group.copies }} copies
              <template v-if="group.creditedVariant"> · paired by name and length</template>
            </span>
          </li>
        </ul>
      </template>
    </template>
  </section>
</template>

<style scoped>
.health {
  display: grid;
  gap: var(--space-lg);
}

.note {
  margin: 0;
  color: var(--color-fg-3);
  font-size: var(--font-size-callout);
}

.filed-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-sm);
  margin: 0;
  font-size: var(--font-size-callout);
}

.filed-count {
  font-size: var(--font-size-title-2);
  font-variant-numeric: tabular-nums;
}

.issue-cells {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-lg);
  margin: 0;
  padding: 0;
  list-style: none;
}

.issue-cells li {
  display: grid;
  gap: var(--space-2xs);
  min-width: 88px;
}

.issue-cells strong {
  color: var(--color-bad);
  font-size: var(--font-size-title-2);
  font-variant-numeric: tabular-nums;
}

.issue-cells span {
  color: var(--color-fg-3);
  font-size: var(--font-size-callout);
}

.issue-cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(12rem, 1fr));
  gap: var(--space-sm);
  margin: 0;
  padding: 0;
  list-style: none;
}

.issue-card {
  display: flex;
  align-items: center;
  gap: var(--space-md);
  width: 100%;
  padding: var(--space-md) var(--space-lg);
  border: var(--border-hairline) solid var(--color-hairline);
  border-radius: var(--radius-md);
  background: var(--color-panel);
  color: var(--color-fg);
  font: inherit;
  text-align: start;
  cursor: pointer;
}

.issue-card:hover {
  border-color: var(--color-accent-line);
  background: var(--color-panel-2);
}

.issue-card-title {
  font-size: var(--font-size-callout);
  font-weight: var(--font-weight-medium);
}

.status {
  margin: 0;
  color: var(--color-ok);
  font-size: var(--font-size-callout);
  font-weight: var(--font-weight-medium);
}

.list-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-sm);
}

.batch {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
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

.failure {
  margin: 0;
  color: var(--color-bad);
}

.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}
</style>
