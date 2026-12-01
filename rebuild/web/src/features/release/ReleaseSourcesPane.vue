<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";

import { useQualityBands } from "@/app/queries";
import QualityBadge from "@/shared/QualityBadge.vue";
import type { CandidateDto, PickDto, ReleaseView, TrackPickDto } from "@/shared/ipc";
import { tierLabel, tierOfFile, tierRank } from "@/shared/quality-tier";
import UiButton from "@/shared/ui/UiButton.vue";
import UiCheckbox from "@/shared/ui/UiCheckbox.vue";
import UiIcon from "@/shared/ui/UiIcon.vue";
import UiIconButton from "@/shared/ui/UiIconButton.vue";

import { availability } from "./candidate-text";
import { CHECK_ORDER, fileCheck, sizeMark } from "./source-marks";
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

type Override = { peer: string; directory: string; remotePath: string };

const overrides = ref(new Map<string, Override>());
/** Tracks the user took out of the download: the plan would pick one, they do not want it. */
const unpicked = ref(new Set<string>());
const expandedKey = ref<string | null>(null);
const selectedFiles = ref(new Set<string>());
const aside = ref<HTMLElement | null>(null);
const scroller = ref<HTMLElement | null>(null);
let opener: HTMLElement | null = null;
let drag: { pointerId: number; startX: number; startLeft: number } | null = null;

/** A wide track strip is panned by dragging its empty space or its labels; dots and toggles keep their clicks. */
const startDrag = (event: PointerEvent) => {
  if (event.pointerType !== "mouse" || event.button !== 0) {
    return;
  }
  if (event.target instanceof Element && event.target.closest("button, input, label, a")) {
    return;
  }
  const element = scroller.value;
  if (!element || element.scrollWidth <= element.clientWidth) {
    return;
  }
  drag = { pointerId: event.pointerId, startX: event.clientX, startLeft: element.scrollLeft };
  element.setPointerCapture(event.pointerId);
  element.dataset.dragging = "true";
};

const moveDrag = (event: PointerEvent) => {
  const element = scroller.value;
  if (!drag || !element || event.pointerId !== drag.pointerId) {
    return;
  }
  element.scrollLeft = drag.startLeft - (event.clientX - drag.startX);
};

const endDrag = () => {
  const element = scroller.value;
  if (!drag || !element) {
    return;
  }
  element.releasePointerCapture(drag.pointerId);
  delete element.dataset.dragging;
  drag = null;
};

const keyOf = (candidate: CandidateDto) => `${candidate.peer}\u0000${candidate.directory}`;

watch(
  () => open,
  async (isOpen) => {
    if (isOpen) {
      opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      overrides.value = new Map();
      expandedKey.value = null;
      await nextTick();
      aside.value?.focus();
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
      aside.value?.querySelector('[data-focused="true"]')?.scrollIntoView({ block: "nearest" });
    }
  },
);

watch(
  () => view,
  () => {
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

const { bandFor, tierOrder } = useQualityBands();

const missing = computed(() => view.tracks.filter((track) => track.wanted && !track.filed));
const wantedTotal = computed(() => view.tracks.filter((track) => track.wanted).length);

const rowEnabled = (track: { position: string; wanted: boolean; filed: boolean }) =>
  track.wanted && !track.filed && !transfers.value.has(track.position);

const cellFile = (candidate: CandidateDto, index: number) => candidate.tracks[index] ?? null;

const indexOf = (position: string) => view.tracks.findIndex((track) => track.position === position);

/** A column per track, a row per source: many sources scroll, many tracks stay one strip wide. */
const gridStyle = computed(() => ({
  gridTemplateColumns: `minmax(14rem, 15rem) repeat(${String(view.tracks.length)}, 1.75rem)`,
}));

const overridden = (track: { position: string }, candidate: CandidateDto, index: number) => {
  const override = overrides.value.get(track.position);
  const file = cellFile(candidate, index);
  return override !== undefined && file !== null && override.remotePath === file.path;
};

const choose = (
  track: { position: string; wanted: boolean; filed: boolean },
  candidate: CandidateDto,
  index: number,
) => {
  if (!rowEnabled(track)) {
    return;
  }
  const file = cellFile(candidate, index);
  if (!file) {
    return;
  }
  const current = composedPicks.value.find((pick) => pick.position === track.position);
  if (current?.remotePath === file.path) {
    // Unpick it: remember the exclusion, and forget any override that pointed here.
    const withoutOverride = new Map(overrides.value);
    withoutOverride.delete(track.position);
    overrides.value = withoutOverride;
    unpicked.value = new Set([...unpicked.value, track.position]);
    return;
  }
  const stillUnpicked = new Set(unpicked.value);
  stillUnpicked.delete(track.position);
  unpicked.value = stillUnpicked;
  const next = new Map(overrides.value);
  const plan = view.plan.picks.find((pick) => pick.position === track.position);
  if (plan?.remotePath === file.path) {
    // Clicking the plan's own file again is not an override: it is the default.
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
    if (unpicked.value.has(track.position)) {
      continue;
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

/** Anything the user changed: a different file, or a track taken out. */
const customised = computed(() => overrides.value.size + unpicked.value.size > 0);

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

const summaryLine = computed(
  () =>
    `${String(view.candidates.length)} ${view.candidates.length === 1 ? "source" : "sources"} · ` +
    `${String(composedPicks.value.length)} of ${String(missing.value.length)} missing ` +
    (missing.value.length === 1 ? "track" : "tracks"),
);

const toPick = (pick: TrackPickDto): PickDto => ({
  position: pick.position,
  peer: pick.peer,
  remotePath: pick.remotePath,
});

const download = () => {
  if (composedPicks.value.length > 0) {
    emit("download", composedPicks.value.map(toPick), wholeRelease.value);
  }
};

const reset = () => {
  overrides.value = new Map();
  unpicked.value = new Set();
};

const coverage = (candidate: CandidateDto) =>
  view.tracks.filter((track, index) => track.wanted && cellFile(candidate, index) !== null).length;

/**
 * The list is for browsing, and the floor is a gate: every above-floor source comes first, then the complete
 * tracklist, the user's format order, and the size check. Below-floor sources are always at the bottom, however
 * complete. The server's acquisition rank still decides what "best" means; the chosen rings show that plan.
 */
const orderedCandidates = computed(() => {
  const order = tierOrder.value;
  return [...view.candidates].sort((a, b) => {
    const byFloor = Number(a.belowFloor) - Number(b.belowFloor);
    if (byFloor !== 0) {
      return byFloor;
    }
    const byCoverage = coverage(b) - coverage(a);
    if (byCoverage !== 0) {
      return byCoverage;
    }
    const byTier = tierRank(order, a.tier) - tierRank(order, b.tier);
    if (byTier !== 0) {
      return byTier;
    }
    return CHECK_ORDER[a.check] - CHECK_ORDER[b.check];
  });
});

/** One line for the toggle's name: the visual row says the same things, but its pieces are separate elements. */
const sourceLabel = (candidate: CandidateDto) =>
  `${candidate.peer}, ${tierLabel[candidate.tier]}, ${String(coverage(candidate))} of ${String(
    wantedTotal.value,
  )} tracks, ${sizeMark(candidate).label}, ${
    expandedKey.value === keyOf(candidate) ? "hide" : "show"
  } its files`;

const expandedCandidate = computed(
  () => view.candidates.find((candidate) => keyOf(candidate) === expandedKey.value) ?? null,
);

const available = (candidate: CandidateDto) =>
  view.tracks.flatMap((track, index) => {
    const file = candidate.tracks[index] ?? null;
    return file && rowEnabled(track)
      ? [
          {
            track,
            index,
            file,
            pick: { position: track.position, peer: candidate.peer, remotePath: file.path },
          },
        ]
      : [];
  });

/** Every file the source holds, so its folder reads as a tracklist; the actions only ever use the missing ones. */
const folderRows = computed(() => {
  const candidate = expandedCandidate.value;
  return candidate
    ? view.tracks.flatMap((track, index) => {
        const file = candidate.tracks[index] ?? null;
        return file ? [{ track, index, file }] : [];
      })
    : [];
});

const selectedPicks = (candidate: CandidateDto) =>
  available(candidate)
    .filter((row) => selectedFiles.value.has(row.file.path))
    .map((row) => row.pick);

const downloadSelection = (candidate: CandidateDto) => {
  const picks = selectedPicks(candidate);
  if (picks.length > 0) {
    emit("download", picks, picks.length === missing.value.length);
  }
};

const toggleSource = (candidate: CandidateDto) => {
  if (expandedKey.value === keyOf(candidate)) {
    expandedKey.value = null;
    return;
  }
  expandedKey.value = keyOf(candidate);
  const next = new Set<string>();
  for (const row of available(candidate)) {
    next.add(row.file.path);
  }
  selectedFiles.value = next;
};

const toggleFile = (path: string) => {
  const next = new Set(selectedFiles.value);
  if (!next.delete(path)) {
    next.add(path);
  }
  selectedFiles.value = next;
};

const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path;

const folderBytes = (candidate: CandidateDto) =>
  available(candidate).reduce((total, row) => total + (row.file.size ?? 0), 0);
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
        <h2 class="summary">{{ summaryLine }}</h2>
        <UiIconButton icon="x" label="Close sources" @click="emit('close')" />
      </header>

      <p class="legend">
        <span class="legend-item"><span class="legend-dot pick" aria-hidden="true" />Pick</span>
        <span class="legend-item"><span class="legend-dot has" aria-hidden="true" />Has</span>
        <span class="legend-item"><span class="legend-dot missing" aria-hidden="true" />Missing</span>
        <span class="legend-item"><span class="legend-dot floor" aria-hidden="true" />Below floor</span>
        <span v-if="view.tracks.length > 12" class="pan-grip" title="Drag or scroll the track list sideways">
          <UiIcon name="move-horizontal" size="sm" />
        </span>
      </p>
      <div
        ref="scroller"
        class="sources-scroll"
        @pointerdown="startDrag"
        @pointermove="moveDrag"
        @pointerup="endDrag"
        @pointercancel="endDrag"
      >
        <div class="track-strip" :style="gridStyle" aria-hidden="true">
          <span class="track-meta">Track</span>
          <span
            v-for="track in view.tracks"
            :key="track.position"
            class="track-mark"
            :data-dim="!track.wanted || track.filed"
            :data-focused="scope.kind === 'track' && scope.position === track.position"
            :title="`${track.position} ${track.title}`"
          >
            {{ track.position }}
          </span>
        </div>

        <template v-for="candidate in orderedCandidates" :key="keyOf(candidate)">
          <div class="source-row" :style="gridStyle">
            <button
              class="source-toggle"
              :aria-expanded="expandedKey === keyOf(candidate)"
              :title="`${candidate.directory} · ${availability(candidate)}`"
              :aria-label="sourceLabel(candidate)"
              @click="toggleSource(candidate)"
            >
              <span class="chevron">
                <UiIcon name="chevron-right" />
              </span>
              <span class="identity">
                <span class="name-line">
                  <span
                    class="peer"
                    :class="{ 'burned-peer': candidate.queueBurns > 0 }"
                    :title="candidate.peer"
                  >
                    {{ candidate.peer }}
                  </span>
                  <QualityBadge :tier="candidate.tier" :band="bandFor(candidate.tier)" />
                </span>
                <span class="meta">
                  <span class="coverage">{{ coverage(candidate) }}/{{ wantedTotal }}</span>
                  <span
                    class="mark size-mark"
                    :data-tone="sizeMark(candidate).tone"
                    :title="sizeMark(candidate).label"
                  >
                    <UiIcon :name="sizeMark(candidate).icon" size="sm" :label="sizeMark(candidate).label" />
                  </span>
                </span>
              </span>
            </button>
            <button
              v-for="(track, index) in view.tracks"
              :key="`${track.position}-${keyOf(candidate)}`"
              class="cell"
              :class="{
                'has-file': cellFile(candidate, index) !== null,
                chosen: chosen(candidate, index),
                overridden: overridden(track, candidate, index),
                'below-floor': candidate.belowFloor && cellFile(candidate, index) !== null,
                focused: scope.kind === 'track' && scope.position === track.position,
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

          <section
            v-if="expandedCandidate === candidate"
            class="folder"
            :aria-label="`${candidate.peer} files`"
          >
            <header class="folder-head">
              <p class="folder-meta">
                <span
                  class="mark size-mark"
                  :data-tone="sizeMark(candidate).tone"
                  :title="sizeMark(candidate).label"
                >
                  <UiIcon :name="sizeMark(candidate).icon" size="sm" :label="sizeMark(candidate).label" />
                </span>
                <span>{{ available(candidate).length }} missing</span>
                <span>{{ sizeLine(folderBytes(candidate)) }}</span>
              </p>
              <UiButton
                variant="primary"
                size="sm"
                icon="download"
                :disabled="selectedPicks(candidate).length === 0"
                @click="downloadSelection(candidate)"
              >
                Download {{ selectedPicks(candidate).length }}
              </UiButton>
            </header>
            <ul class="files">
              <li v-for="row in folderRows" :key="row.file.path" :data-dim="!rowEnabled(row.track)">
                <UiCheckbox
                  :model-value="selectedFiles.has(row.file.path)"
                  :label="`Include ${row.track.position} from this source`"
                  hide-label
                  :disabled="!rowEnabled(row.track)"
                  @update:model-value="toggleFile(row.file.path)"
                />
                <span class="position muted">{{ row.track.position }}</span>
                <span class="file-name" :title="row.file.path">{{ fileName(row.file.path) }}</span>
                <QualityBadge
                  :tier="tierOfFile(row.file)"
                  :label="fileQuality(row.file)"
                  :band="bandFor(tierOfFile(row.file))"
                />
                <span class="muted small">{{ sizeLine(row.file.size ?? 0) }}</span>
                <span
                  class="mark file-check"
                  :data-tone="fileCheck(candidate, row).tone"
                  :title="fileCheck(candidate, row).label"
                >
                  <UiIcon
                    :name="fileCheck(candidate, row).icon"
                    size="sm"
                    :label="fileCheck(candidate, row).label"
                  />
                </span>
              </li>
            </ul>
            <p v-if="candidate.extras > 0" class="muted small">
              {{ candidate.extras }}
              {{ candidate.extras === 1 ? "file" : "files" }} not in the tracklist.
            </p>
          </section>
        </template>
      </div>

      <footer class="pane-foot">
        <p class="footer-line">{{ footerLine }}</p>
        <div class="foot-actions">
          <UiButton variant="plain" size="sm" :disabled="!customised" @click="reset">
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
  padding: var(--space-xl);
  gap: var(--space-md);
  border-inline-start: var(--border-hairline) solid var(--color-hairline);
  background-color: var(--color-panel);
  box-shadow: var(--shadow-overlay);
}

.pane-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-md);
}

.summary {
  margin: 0;
  color: var(--color-fg);
  font-size: var(--font-size-body);
  font-weight: var(--font-weight-semibold);
  line-height: var(--line-height-body);
}

.footer-line {
  margin: 0;
  color: var(--color-fg-3);
  font-size: var(--font-size-callout);
}

/* A legend is the affordance now: the symbols, four short words, no tutorial paragraph. */
.legend {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-md);
  margin: 0;
  color: var(--color-fg-3);
  font-size: var(--font-size-caption);
}

.legend-item {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2xs);
}

.pan-grip {
  display: inline-flex;
  margin-inline-start: auto;
  color: var(--color-fg-3);
}

.legend-dot {
  width: 0.45rem;
  height: 0.45rem;
  border: var(--border-hairline) solid var(--color-hairline-strong);
  border-radius: var(--radius-pill);
}

.legend-dot.has {
  border-color: var(--color-accent);
  background-color: var(--color-accent);
}

.legend-dot.pick {
  outline: var(--focus-ring-width) solid var(--color-accent);
  outline-offset: var(--focus-ring-offset);
  border-color: var(--color-accent);
  background-color: var(--color-accent);

  /* The ring sits outside the dot's box and would touch the word: keep the gap after it, not through it. */
  margin-inline-end: calc(var(--focus-ring-width) + var(--focus-ring-offset));
}

.legend-dot.floor {
  border-color: var(--color-quality-below);
}

.sources-scroll {
  --sticky-layer: 1;

  flex: 1;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-color: var(--color-hairline-strong) transparent;
  scrollbar-width: thin;
  cursor: grab;
}

/* Keep the pan affordance visible instead of explaining the gesture: theme the scrollbar, no hint sentence. */
.sources-scroll::-webkit-scrollbar {
  width: 10px;
  height: 10px;
}

.sources-scroll::-webkit-scrollbar-track {
  background: transparent;
}

.sources-scroll::-webkit-scrollbar-thumb {
  border-radius: var(--radius-pill);
  background: var(--color-hairline-strong);
}

.sources-scroll::-webkit-scrollbar-thumb:hover {
  background: var(--color-fg-3);
}

.sources-scroll[data-dragging="true"] {
  cursor: grabbing;
  user-select: none;
}

/* The track strip stays at the top while the source rows scroll under it. */
.track-strip {
  position: sticky;
  z-index: 1;
  inset-block-start: 0;
  display: grid;
  align-items: center;
  column-gap: var(--space-xs);
  padding-block: var(--space-2xs);
  background-color: var(--color-panel);
}

/* The source column stays while the tracks pan: the dots would otherwise scroll out from under their names. */
.track-meta {
  position: sticky;
  z-index: calc(var(--sticky-layer) + 1);
  inset-inline-start: 0;
  background-color: var(--color-panel);
  color: var(--color-fg-3);
  font-size: var(--font-size-caption);
}

.track-mark {
  width: 100%;
  overflow: hidden;
  color: var(--color-fg-3);
  font-size: var(--font-size-caption);
  font-variant-numeric: tabular-nums;
  text-align: center;
  text-overflow: clip;
  white-space: nowrap;
}

.track-mark[data-dim="true"] {
  opacity: var(--opacity-dimmed);
}

.track-mark[data-focused="true"] {
  color: var(--color-accent);
  font-weight: var(--font-weight-semibold);
}

/* One source per row: many sources are a list, not more columns. */
.source-row {
  display: grid;
  align-items: center;
  column-gap: var(--space-xs);
  min-height: var(--size-row);
  border-block-start: var(--border-hairline) solid var(--color-hairline);
}

.source-toggle {
  position: sticky;
  z-index: var(--sticky-layer);
  inset-inline-start: 0;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: center;
  gap: var(--space-xs);
  min-width: 0;
  padding: var(--space-2xs) 0;
  border: 0;
  background-color: var(--color-panel);
  color: inherit;
  font: inherit;
  text-align: start;
  cursor: pointer;
}

/* The chevron turns rather than swapping glyphs: one state, one continuous motion. */
.chevron {
  display: inline-flex;
  transition: transform var(--duration-fast) var(--ease-out);
}

.source-toggle[aria-expanded="true"] .chevron {
  transform: rotate(90deg);
}

.identity {
  display: grid;
  gap: var(--space-2xs);
  min-width: 0;
}

.name-line {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
  min-width: 0;
}

.peer {
  min-width: 0;
  overflow: hidden;
  font-size: var(--font-size-callout);
  font-weight: var(--font-weight-medium);
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* The open source is the bold name and the turned chevron; the folder below is the body. No row tint, so panning
   the matrix cannot leave a half-drawn highlight behind. */
.source-toggle[aria-expanded="true"] .peer {
  font-weight: var(--font-weight-semibold);
}

.burned-peer {
  color: var(--color-warn);
}

.meta {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
  color: var(--color-fg-3);
  font-size: var(--font-size-caption);
  white-space: nowrap;
}

.coverage {
  font-variant-numeric: tabular-nums;
}

.mark {
  display: inline-flex;
  align-items: center;
}

.mark[data-tone="ok"] {
  color: var(--color-ok);
}

.mark[data-tone="muted"] {
  color: var(--color-fg-3);
}

.mark[data-tone="below"] {
  color: var(--color-quality-below);
}

.cell {
  display: grid;
  justify-self: center;
  place-items: center;
  width: 1.25rem;
  height: 1.25rem;
  padding: 0;
  border: var(--border-hairline) solid transparent;
  border-radius: var(--radius-pill);
  background: none;
  cursor: pointer;
}

.cell:disabled {
  cursor: default;
  opacity: var(--opacity-dimmed);
}

.cell.focused {
  background-color: var(--color-panel-3);
}

.chosen {
  border-color: var(--color-accent);
}

.overridden {
  background-color: var(--color-accent-soft);
}

.dot {
  width: 0.55rem;
  height: 0.55rem;
  border-radius: var(--radius-pill);
  border: var(--border-hairline) solid var(--color-hairline-strong);
  transition:
    transform var(--duration-fast) var(--ease-out),
    background-color var(--duration-fast) var(--ease-out),
    border-color var(--duration-fast) var(--ease-out);
}

.has-file .dot {
  border-color: var(--color-accent);
  background-color: var(--color-accent);
}

.below-floor .dot {
  border-color: var(--color-quality-below);
  background-color: transparent;
}

/* The chosen dot sits a touch larger; the override a touch larger again, so a click answers visibly. */
.cell.chosen .dot {
  transform: scale(1.08);
}

.cell.overridden .dot {
  transform: scale(1.15);
}

/* Hover motion is pointer-gated so a tap does not leave a dot stuck large. */
@media (hover: hover) and (pointer: fine) {
  .cell:hover .dot {
    transform: scale(1.22);
  }
}

.cell:active .dot {
  transform: scale(0.9);
}

/* A source's folder: the same files, ticked, under the row that owns them. */
.folder {
  position: sticky;
  inset-inline-start: 0;
  width: 100%;
  display: grid;
  gap: var(--space-xs);
  margin-block: var(--space-xs) var(--space-md);
  padding: var(--space-sm);
  border: var(--border-hairline) solid var(--color-hairline);
  border-radius: var(--radius-md);
  background-color: var(--color-panel-2);
}

.folder-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-md);
}

.folder-meta {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
  margin: 0;
  color: var(--color-fg-3);
  font-size: var(--font-size-caption);
}

.files {
  display: grid;
  gap: 0;
  margin: 0;
  padding: 0;
  list-style: none;
  font-size: var(--font-size-callout);
}

.files li[data-dim="true"] {
  opacity: var(--opacity-dimmed);
}

.files li {
  display: grid;
  grid-template-columns: var(--size-icon-md) 2.5rem minmax(0, 1fr) 6rem 4rem auto;
  align-items: center;
  gap: var(--space-sm);
  min-height: var(--size-row-compact);
  border-block-start: var(--border-hairline) solid var(--color-hairline);
}

.file-name {
  overflow: hidden;
  font-size: var(--font-size-callout);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pane-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-md);
  padding-block-start: var(--space-md);
  border-block-start: var(--border-hairline) solid var(--color-hairline);
}

.foot-actions {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
}
</style>
