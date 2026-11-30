<script setup lang="ts">
import { useMutation, useQuery } from "@tanstack/vue-query";
import { computed, onMounted, ref } from "vue";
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
import UiSkeleton from "@/shared/ui/UiSkeleton.vue";

import { reportMarkdown } from "./report";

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

const refresh = () => {
  void health.refetch();
};

/** The header action means the library, not the one release the route asked for. */
const scanAll = () => {
  scope.value = null;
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

const rename = useMutation({
  mutationFn: (row: HealthRowDto) => commands.renameTrack(row.release, row.position),
  onSuccess: (_path, row) => {
    markFixed(row);
  },
});
const tag = useMutation({
  mutationFn: (row: HealthRowDto) => commands.writeTrackTags(row.release, row.position),
  onSuccess: (_result, row) => {
    markFixed(row);
  },
});
const fileIt = useMutation({
  mutationFn: (row: { release: number; position: string; path: string }) =>
    commands.fileLocalFile(row.release, row.position, row.path),
  onSuccess: (_result, row) => {
    filed.value = [...filed.value, row.path];
  },
});
const remove = useMutation({
  mutationFn: (path: string) => commands.deleteUntracked(path),
  onSuccess: (_result, path) => {
    deleted.value = [...deleted.value, path];
  },
});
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

const cells = computed(() => {
  const value = summary.value;
  if (!value) {
    return [];
  }
  return [
    { label: "Filed", value: value.filed },
    { label: "Agree", value: value.agree },
    { label: "Name wrong", value: value.nameWrong },
    { label: "Title wrong", value: value.titleWrong },
    { label: "Tag wrong", value: value.tagWrong },
    { label: "No title tag", value: value.noTitleTag },
    { label: "Disagree", value: value.disagree },
    { label: "Missing file", value: value.missingFile },
    { label: "Unreadable", value: value.unreadable },
  ];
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
    <UiSkeleton v-else-if="health.isFetching.value" shape="row" :lines="5" />
    <UiEmptyState
      v-else-if="!view"
      icon="search"
      title="Nothing scanned yet"
      body="Scan the filed library to compare each track's store title, title tag and file name."
    />
    <template v-else>
      <ul class="cells" aria-label="Audit summary">
        <li v-for="cell in cells" :key="cell.label">
          <strong>{{ cell.value }}</strong>
          <span>{{ cell.label }}</span>
        </li>
      </ul>

      <!-- The numbers above are the scan's. Saying how much has changed since keeps them honest without a rescan. -->
      <p v-if="scope !== null" class="note" role="status">
        Showing one release. Scan the library to check the rest.
      </p>

      <p v-if="fixedSinceScan > 0" class="note" role="status">
        {{ fixedSinceScan }} fixed since the scan; scan again to verify.
      </p>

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

      <div class="list-head">
        <h2 id="findings-title">Findings</h2>
        <UiButton v-if="nameCount > 0" size="sm" :disabled="running" @click="startRename">
          Rename all {{ files(nameCount) }}
        </UiButton>
      </div>
      <p v-if="rows.length === 0" class="note">Every filed file agrees.</p>
      <table v-else class="findings" aria-labelledby="findings-title">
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
            <td>{{ row.class }}</td>
            <td class="fix">
              <UiButton
                v-if="isName(row)"
                size="sm"
                :busy="rename.isPending.value"
                @click="rename.mutate(row)"
                >Rename</UiButton
              >
              <UiButton v-else-if="isTag(row)" size="sm" :busy="tag.isPending.value" @click="tag.mutate(row)"
                >Write tag</UiButton
              >
              <span v-else class="note">manual</span>
            </td>
          </tr>
        </tbody>
      </table>

      <div class="list-head">
        <h2 id="missing-title">Files the folder holds for missing tracks</h2>
        <UiButton v-if="rescuedCount > 1" size="sm" :disabled="running" @click="startFileAll">
          File all {{ files(rescuedCount) }}
        </UiButton>
      </div>
      <p v-if="missingOnDisk.length === 0" class="note">None.</p>
      <ul v-else class="rows" aria-labelledby="missing-title">
        <li v-for="row in missingOnDisk" :key="row.path">
          <span>{{ row.title }}</span>
          <span class="note">{{ row.position }} · {{ row.path }}</span>
          <UiButton size="sm" :busy="fileIt.isPending.value" @click="fileIt.mutate(row)">File it</UiButton>
        </li>
      </ul>

      <h2 id="untracked-title">Files no track points at</h2>
      <p class="note">
        Deletions are logged to {{ view.deleteLogPath }} so another app can drop the same paths.
      </p>
      <p v-if="untracked.length === 0" class="note">None.</p>
      <ul v-else class="rows" aria-labelledby="untracked-title">
        <li v-for="row in untracked" :key="row.path">
          <span class="file">{{ row.path }}</span>
          <UiButton size="sm" :busy="remove.isPending.value" @click="confirmDelete(row.path)"
            >Delete</UiButton
          >
        </li>
      </ul>

      <h2 id="extra-title">Folders holding more than the index knows</h2>
      <p v-if="view.extraCopies.length === 0" class="note">None.</p>
      <ul v-else class="rows" aria-labelledby="extra-title">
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

      <h2 id="duplicates-title">Duplicate copies</h2>
      <p class="note">
        One track, more than one filed file. Read-only: which copy to keep is your call, not the app's.
      </p>
      <p v-if="view.duplicates.length === 0" class="note">No track is filed twice.</p>
      <ul v-else class="rows" aria-labelledby="duplicates-title">
        <li v-for="group in view.duplicates" :key="`${group.release}-${group.title}`">
          <span>{{ group.title }}</span>
          <span class="note">
            {{ group.copies }} copies
            <template v-if="group.creditedVariant"> · paired by name and length</template>
          </span>
        </li>
      </ul>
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

.cells {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-lg);
  margin: 0;
  padding: 0;
  list-style: none;
}

.cells li {
  display: grid;
  gap: var(--space-2xs);
  min-width: 88px;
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

.cells strong {
  font-size: var(--font-size-title-2);
  font-variant-numeric: tabular-nums;
}

.cells span {
  color: var(--color-fg-3);
  font-size: var(--font-size-callout);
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
