<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";

import type { CandidateDto, PickDto, ReleaseView, TrackPickDto, TrackRow } from "@/shared/ipc";
import { tierLabel } from "@/shared/quality-tier";
import UiButton from "@/shared/ui/UiButton.vue";
import UiCheckbox from "@/shared/ui/UiCheckbox.vue";
import UiPill from "@/shared/ui/UiPill.vue";

import { availability, sizeCheck } from "./candidate-text";
import { fileQuality } from "./file-quality";
import type { SourceScope } from "./source-scope";

const { open, view, scope, busy } = defineProps<{
  open: boolean;
  view: ReleaseView;
  scope: SourceScope;
  busy: boolean;
}>();

const emit = defineEmits<{
  close: [];
  download: [picks: PickDto[], wholeRelease: boolean];
}>();

/** A track's chosen file, by remote path. Only tracks the user re-pointed live here. */
type Override = { peer: string; directory: string; remotePath: string };
const overrides = ref(new Map<string, Override>());
const expanded = ref<{ peer: string; directory: string } | null>(null);
const selectedFiles = ref(new Set<string>());
const showAll = ref(false);

const aside = ref<HTMLElement | null>(null);
let opener: HTMLElement | null = null;

watch(
  () => open,
  async (isOpen) => {
    if (isOpen) {
      opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      overrides.value = new Map();
      expanded.value = null;
      showAll.value = false;
      await nextTick();
      aside.value?.focus();
      aside.value?.querySelector('[data-focused="true"]')?.scrollIntoView({ block: "center" });
    } else if (opener) {
      opener.focus();
      opener = null;
    }
  },
);

watch(
  () => scope,
  async () => {
    if (open) {
      await nextTick();
      aside.value?.querySelector('[data-focused="true"]')?.scrollIntoView({ block: "center" });
    }
  },
);

watch(
  () => view,
  () => {
    // A notice replaced the sources: keep only overrides whose file still exists.
    const kept = new Map<string, Override>();
    for (const [position, override] of overrides.value) {
      const index = view.tracks.findIndex((track) => track.position === position);
      const candidate = view.candidates.find(
        (each) => each.peer === override.peer && each.directory === override.directory,
      );
      if (candidate && (candidate.tracks[index] ?? null) !== null) {
        kept.set(position, override);
      }
    }
    overrides.value = kept;
  },
);

const transfers = computed(
  () => new Map(view.activeTransfers.map((transfer) => [transfer.position, transfer])),
);

const missing = computed(() => view.tracks.filter((track) => track.wanted && !track.filed));

const summaryLine = computed(
  () =>
    `${String(view.candidates.length)} ${view.candidates.length === 1 ? "source" : "sources"} · ` +
    `${String(composedPicks.value.length)} of ${String(missing.value.length)} missing ` +
    (missing.value.length === 1 ? "track" : "tracks"),
);

const columns = computed(() => (showAll.value ? view.candidates : view.candidates.slice(0, 4)));

const gridStyle = computed(() => ({
  gridTemplateColumns: `minmax(10rem, 18rem) repeat(${String(Math.max(columns.value.length, 1))}, 7rem)`,
}));

const indexOf = (position: string) => view.tracks.findIndex((track) => track.position === position);

const rowEnabled = (track: TrackRow) => track.wanted && !track.filed && !transfers.value.has(track.position);

const cellFile = (candidate: CandidateDto, index: number) => candidate.tracks[index] ?? null;

const overridden = (track: TrackRow, candidate: CandidateDto, index: number) => {
  const override = overrides.value.get(track.position);
  const file = cellFile(candidate, index);
  return override !== undefined && file !== null && override.remotePath === file.path;
};

const choose = (track: TrackRow, candidate: CandidateDto, index: number) => {
  if (!rowEnabled(track)) {
    return;
  }
  const file = cellFile(candidate, index);
  if (!file) {
    return;
  }
  const next = new Map(overrides.value);
  const existing = next.get(track.position);
  if (existing?.remotePath === file.path) {
    next.delete(track.position);
  } else {
    next.set(track.position, {
      peer: candidate.peer,
      directory: candidate.directory,
      remotePath: file.path,
    });
  }
  overrides.value = next;
};

/** The plan, with the user's re-points applied. Tracks with no eligible source stay out. */
const composedPicks = computed<TrackPickDto[]>(() => {
  const picks: TrackPickDto[] = [];
  for (const track of view.tracks) {
    if (!rowEnabled(track)) {
      continue;
    }
    const index = indexOf(track.position);
    const override = overrides.value.get(track.position);
    if (override) {
      const candidate = view.candidates.find(
        (each) => each.peer === override.peer && each.directory === override.directory,
      );
      const file = candidate ? cellFile(candidate, index) : null;
      if (candidate && file) {
        picks.push({
          position: track.position,
          peer: candidate.peer,
          directory: candidate.directory,
          remotePath: file.path,
          file,
          verified: candidate.verified[index] ?? false,
        });
        continue;
      }
    }
    const pick = view.plan.picks.find((each) => each.position === track.position);
    if (pick) {
      picks.push(pick);
    }
  }
  return picks;
});

const chosen = (candidate: CandidateDto, index: number) => {
  const track = view.tracks[index];
  if (!track) {
    return false;
  }
  const pick = composedPicks.value.find((each) => each.position === track.position);
  const file = cellFile(candidate, index);
  return pick !== undefined && file !== null && pick.remotePath === file.path;
};

const wholeRelease = computed(
  () => missing.value.length > 0 && composedPicks.value.length === missing.value.length,
);

const chosenCount = computed(
  () => composedPicks.value.filter((pick) => overrides.value.has(pick.position)).length,
);

const totalBytes = computed(() =>
  composedPicks.value.reduce((total, pick) => total + (pick.file.size ?? 0), 0),
);

const sizeLine = (bytes: number) => {
  const megabytes = bytes / 1_000_000;
  return megabytes >= 1_000 ? `${(megabytes / 1_000).toFixed(1)} GB` : `${String(Math.round(megabytes))} MB`;
};

const footerLine = computed(() => {
  const parts = [`Download ${String(composedPicks.value.length)}`];
  const best = composedPicks.value.length - chosenCount.value;
  if (best > 0) {
    parts.push(`${String(best)} best`);
  }
  if (chosenCount.value > 0) {
    parts.push(`${String(chosenCount.value)} chosen`);
  }
  parts.push(sizeLine(totalBytes.value));
  return parts.join(" · ");
});

const download = () => {
  if (composedPicks.value.length > 0) {
    emit("download", composedPicks.value.map(toPick), wholeRelease.value);
  }
};

const toPick = (pick: TrackPickDto): PickDto => ({
  position: pick.position,
  peer: pick.peer,
  remotePath: pick.remotePath,
});

const reset = () => {
  overrides.value = new Map();
};

/** A column is too narrow for the full sentence; the title keeps it. */
const checkLabel = (candidate: CandidateDto) => {
  switch (candidate.check) {
    case "clean":
      return "Sizes fit";
    case "unverified":
      return "Unchecked";
    case "suspect":
      return "Suspect";
    default: {
      const unhandled: never = candidate.check;
      return unhandled;
    }
  }
};

const coverage = (candidate: CandidateDto) =>
  view.tracks.filter((track, index) => track.wanted && cellFile(candidate, index) !== null).length;

const coverageTotal = computed(() => view.tracks.filter((track) => track.wanted).length);

const openFolder = (candidate: CandidateDto) => {
  expanded.value = { peer: candidate.peer, directory: candidate.directory };
  const selected = new Set<string>();
  view.tracks.forEach((track, trackIndex) => {
    const file = candidate.tracks[trackIndex] ?? null;
    if (file && track.wanted && !track.filed && !transfers.value.has(track.position)) {
      selected.add(file.path);
    }
  });
  selectedFiles.value = selected;
};

const expandedCandidate = computed(() => {
  const target = expanded.value;
  if (!target) {
    return null;
  }
  return (
    view.candidates.find((each) => each.peer === target.peer && each.directory === target.directory) ?? null
  );
});

const folderRows = computed(() => {
  const candidate = expandedCandidate.value;
  if (!candidate) {
    return [];
  }
  return view.tracks.flatMap((track, index) => {
    const file = candidate.tracks[index] ?? null;
    return file ? [{ track, index, file }] : [];
  });
});

const extras = computed(() => expandedCandidate.value?.extras ?? 0);

const toggleFile = (path: string) => {
  const next = new Set(selectedFiles.value);
  if (!next.delete(path)) {
    next.add(path);
  }
  selectedFiles.value = next;
};

const allSelected = computed(
  () =>
    folderRows.value.length > 0 &&
    folderRows.value.every(
      (row) => row.track.filed || !row.track.wanted || selectedFiles.value.has(row.file.path),
    ),
);

const toggleAllFiles = () => {
  selectedFiles.value = allSelected.value
    ? new Set()
    : new Set(
        folderRows.value.filter((row) => row.track.wanted && !row.track.filed).map((row) => row.file.path),
      );
};

const folderPicks = computed<PickDto[]>(() => {
  const candidate = expandedCandidate.value;
  if (!candidate) {
    return [];
  }
  return folderRows.value
    .filter(
      (row) =>
        selectedFiles.value.has(row.file.path) &&
        row.track.wanted &&
        !row.track.filed &&
        !transfers.value.has(row.track.position),
    )
    .map((row) => ({
      position: row.track.position,
      peer: candidate.peer,
      remotePath: row.file.path,
    }));
});

const downloadFolderSelection = () => {
  if (folderPicks.value.length > 0) {
    emit("download", folderPicks.value, folderPicks.value.length === missing.value.length);
  }
};

const downloadWholeSource = () => {
  const candidate = expandedCandidate.value;
  if (!candidate) {
    return;
  }
  const picks = view.tracks.flatMap((track, index) => {
    const file = candidate.tracks[index] ?? null;
    return file && track.wanted && !track.filed
      ? [{ position: track.position, peer: candidate.peer, remotePath: file.path }]
      : [];
  });
  if (picks.length > 0) {
    emit("download", picks, picks.length === missing.value.length);
  }
};

const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path;
</script>

<template>
  <Teleport to="body">
    <aside
      v-if="open"
      ref="aside"
      class="pane"
      role="complementary"
      aria-label="Sources"
      tabindex="-1"
      @keydown.esc.stop="emit('close')"
    >
      <header class="pane-head">
        <div>
          <h2>Sources</h2>
          <p class="summary">{{ summaryLine }}</p>
        </div>
        <UiButton variant="plain" size="sm" icon="x" @click="emit('close')"> Close sources </UiButton>
      </header>

      <p class="plan-line">
        Best file per track, above your floor. A cell chooses that track's source; the ring marks the pick.
      </p>

      <div class="matrix" role="group" aria-label="Tracks and sources">
        <div class="matrix-head" :style="gridStyle">
          <span class="track-head">Track</span>
          <div
            v-for="candidate in columns"
            :key="`${candidate.peer}-${candidate.directory}`"
            class="source-head"
          >
            <button class="peer" :title="candidate.directory" @click="openFolder(candidate)">
              <span :class="{ 'burned-peer': candidate.queueBurns > 0 }">{{ candidate.peer }}</span>
              <span class="tier">{{ tierLabel[candidate.tier] }}</span>
            </button>
            <span class="coverage">{{ coverage(candidate) }}/{{ coverageTotal }}</span>
            <span class="check" :data-tone="sizeCheck(candidate).tone" :title="sizeCheck(candidate).label">
              {{ checkLabel(candidate) }}
            </span>
          </div>
        </div>

        <div
          v-for="(track, index) in view.tracks"
          :key="track.position"
          class="matrix-row"
          :style="gridStyle"
          :data-focused="scope.kind === 'track' && scope.position === track.position"
          :data-dim="!track.wanted || track.filed"
        >
          <span class="track-cell">
            <span class="position muted">{{ track.position }}</span>
            <span class="track-title" :title="track.title">{{ track.title }}</span>
            <span v-if="track.filed" class="muted small">In library</span>
            <span v-else-if="!track.wanted" class="muted small">Not wanted</span>
            <span v-else-if="transfers.has(track.position)" class="muted small">Moving</span>
          </span>
          <button
            v-for="candidate in columns"
            :key="`${track.position}-${candidate.peer}-${candidate.directory}`"
            class="cell"
            :class="{
              'has-file': cellFile(candidate, index) !== null,
              chosen: chosen(candidate, index),
              overridden: overridden(track, candidate, index),
              'below-floor': candidate.belowFloor,
            }"
            :disabled="!rowEnabled(track) || cellFile(candidate, index) === null"
            :aria-label="`${track.position} ${track.title}, from ${candidate.peer}${
              cellFile(candidate, index) === null
                ? ': no file'
                : `: ${fileQuality(cellFile(candidate, index))}, ${
                    candidate.verified[index] ? 'verified' : 'fuzzy match'
                  }`
            }`"
            @click="choose(track, candidate, index)"
          >
            <span class="dot" aria-hidden="true" />
          </button>
        </div>

        <div v-if="view.candidates.length > 4 && !showAll" class="more-sources" role="row" :style="gridStyle">
          <span class="track-cell">
            <button class="link" @click="showAll = true">
              Show all {{ view.candidates.length }} sources
            </button>
          </span>
        </div>
      </div>

      <section v-if="expandedCandidate" class="folder" aria-labelledby="folder-title">
        <header class="folder-head">
          <div>
            <h3 id="folder-title">{{ expandedCandidate.peer }}</h3>
            <p class="muted small">
              {{ tierLabel[expandedCandidate.tier] }} · {{ availability(expandedCandidate) }} ·
              {{ expandedCandidate.directory }}
            </p>
          </div>
          <div class="folder-actions">
            <UiButton size="sm" variant="plain" :disabled="folderRows.length === 0" @click="toggleAllFiles">
              {{ allSelected ? "Clear selection" : "Select missing" }}
            </UiButton>
            <UiButton
              size="sm"
              variant="primary"
              icon="download"
              :disabled="folderPicks.length === 0"
              @click="downloadFolderSelection"
            >
              Queue {{ folderPicks.length }} selected
            </UiButton>
            <UiButton size="sm" @click="downloadWholeSource">Download this source</UiButton>
            <UiButton size="sm" variant="plain" @click="expanded = null">Hide folder</UiButton>
          </div>
        </header>
        <ul class="files">
          <li v-for="row in folderRows" :key="row.file.path">
            <UiCheckbox
              :model-value="selectedFiles.has(row.file.path)"
              :label="`Queue ${row.track.position} from this source`"
              hide-label
              :disabled="row.track.filed || !row.track.wanted || transfers.has(row.track.position)"
              @update:model-value="toggleFile(row.file.path)"
            />
            <span class="position muted">{{ row.track.position }}</span>
            <span class="file-name" :title="row.file.path">{{ fileName(row.file.path) }}</span>
            <span class="muted small">{{ fileQuality(row.file) }}</span>
            <span class="muted small">{{ sizeLine(row.file.size ?? 0) }}</span>
            <UiPill v-if="row.track.filed" tone="ok">In library</UiPill>
            <UiPill v-else-if="!expandedCandidate.verified[row.index]" tone="warn">Fuzzy match</UiPill>
            <UiPill v-else tone="ok">Verified</UiPill>
          </li>
        </ul>
        <p v-if="extras > 0" class="muted small">
          {{ extras }} {{ extras === 1 ? "other file is" : "other files are" }} not in this tracklist.
        </p>
      </section>

      <footer class="pane-foot">
        <p class="footer-line">{{ footerLine }}</p>
        <div class="foot-actions">
          <UiButton variant="plain" size="sm" :disabled="chosenCount === 0" @click="reset">
            Reset to best
          </UiButton>
          <UiButton
            variant="primary"
            icon="download"
            :busy="busy"
            :disabled="composedPicks.length === 0"
            @click="download"
          >
            Download
          </UiButton>
        </div>
      </footer>
    </aside>
  </Teleport>
</template>

<style scoped>
/* A drawer, not a dialog: the page behind stays alive and no scrim steals its clicks. */
.pane {
  position: fixed;
  inset-block: 0;
  inset-inline-end: 0;
  z-index: var(--z-overlay);
  display: flex;
  flex-direction: column;
  width: min(44rem, 100vw);
  overflow: auto;
  padding: var(--space-xl);
  gap: var(--space-md);
  border-inline-start: var(--border-hairline) solid var(--color-hairline);
  background-color: var(--color-panel);
  box-shadow: var(--shadow-overlay);
}

.pane-head {
  display: flex;
  align-items: start;
  justify-content: space-between;
  gap: var(--space-md);
}

.pane-head h2 {
  margin: 0;
  font-size: var(--font-size-title-2);
  line-height: var(--line-height-title-2);
}

.summary,
.plan-line,
.footer-line {
  margin: 0;
  color: var(--color-fg-3);
  font-size: var(--font-size-callout);
}

.matrix {
  display: grid;
  gap: var(--space-2xs);
  overflow-x: auto;
}

.matrix-head,
.matrix-row,
.more-sources {
  display: grid;
  grid-template-columns: minmax(9rem, 1fr) repeat(4, 3.5rem);
  align-items: center;
  gap: var(--space-xs);
}

.source-head {
  display: grid;
  gap: var(--space-2xs);
  justify-items: center;
  width: 100%;
  min-width: 0;
  overflow: hidden;
  text-align: center;
}

.peer {
  display: grid;
  gap: var(--space-2xs);
  min-width: 0;
  max-width: 100%;
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  cursor: pointer;
}

.peer span:first-child {
  overflow: hidden;
  font-size: var(--font-size-caption);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tier,
.coverage,
.check {
  width: 100%;
  max-width: 100%;
  overflow: hidden;
  color: var(--color-fg-3);
  font-size: var(--font-size-caption);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.check[data-tone="ok"] {
  color: var(--color-ok);
}

.check[data-tone="bad"] {
  color: var(--color-bad);
}

.burned-peer {
  color: var(--color-warn);
}

.matrix-row {
  min-height: var(--size-row);
  border-block-start: var(--border-hairline) solid var(--color-hairline);
}

.matrix-row[data-dim="true"] {
  opacity: var(--opacity-dimmed);
}

.matrix-row[data-focused="true"] {
  background-color: var(--color-panel-2);
}

.track-cell {
  display: flex;
  align-items: baseline;
  gap: var(--space-sm);
  min-width: 0;
}

.track-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cell {
  display: grid;
  justify-self: center;
  place-items: center;
  gap: 0;
  width: var(--size-control-md);
  height: var(--size-control-md);
  padding: 0;
  border: var(--border-hairline) solid transparent;
  border-radius: var(--radius-sm);
  background: none;
  cursor: pointer;
}

.cell:disabled {
  cursor: default;
  opacity: var(--opacity-dimmed);
}

.dot {
  width: 0.6rem;
  height: 0.6rem;
  border-radius: var(--radius-pill);
  border: var(--border-hairline) solid var(--color-hairline-strong);
}

.has-file .dot {
  border-color: var(--color-accent);
  background-color: var(--color-accent);
}

.below-floor .dot {
  border-color: var(--color-warn);
  background-color: transparent;
}

.chosen {
  border-color: var(--color-accent);
}

.overridden {
  background-color: var(--color-accent-soft);
}

.more-sources {
  padding-block: var(--space-xs);
}

.link {
  padding: 0;
  border: 0;
  background: none;
  color: var(--color-link);
  font: inherit;
  cursor: pointer;
}

.folder {
  display: grid;
  gap: var(--space-sm);
  padding: var(--space-md);
  border: var(--border-hairline) solid var(--color-hairline);
  border-radius: var(--radius-md);
  background-color: var(--color-panel-2);
}

.folder-head {
  display: flex;
  align-items: start;
  justify-content: space-between;
  gap: var(--space-md);
}

.folder-head h3 {
  margin: 0;
  font-size: var(--font-size-title-3);
  line-height: var(--line-height-title-3);
}

.folder-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-xs);
}

.files {
  display: grid;
  gap: var(--space-2xs);
  margin: 0;
  padding: 0;
  list-style: none;
}

.files li {
  display: grid;
  grid-template-columns: var(--size-icon-md) 3rem minmax(0, 1fr) 6rem 4rem auto;
  align-items: center;
  gap: var(--space-sm);
  padding-block: var(--space-2xs);
  border-block-start: var(--border-hairline) solid var(--color-hairline);
}

.file-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pane-foot {
  position: sticky;
  inset-block-end: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-md);
  margin-block-start: auto;
  padding-block-start: var(--space-md);
  border-block-start: var(--border-hairline) solid var(--color-hairline);
  background-color: var(--color-panel);
}

.foot-actions {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
}
</style>
