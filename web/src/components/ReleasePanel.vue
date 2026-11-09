<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { onClickOutside, useDebounceFn } from "@vueuse/core";

import type {
  ReleaseDetail,
  CandidateView,
  CandidateFileView,
  DownloadView,
} from "../../../src/releases/release-detail.ts";
import { fetchReleaseDetail, queueDownload, retryDownloads } from "../api.ts";
import {
  CHECK_LABELS,
  TIER_LABELS,
  candidateFileCount,
  candidateLabel,
  formatBytes,
  formatDuration,
  formatSpeed,
} from "../format.ts";
import { useLiveSubscription } from "../live/use-live.ts";
import type { MovesOn } from "../../../src/downloads/moves-on.ts";
import AppIcon from "./AppIcon.vue";
import TierPill from "./TierPill.vue";
import DownloadStatePill from "./DownloadStatePill.vue";
import MovesOnCountdown from "./MovesOnCountdown.vue";
import StatusPill from "./StatusPill.vue";

const props = defineProps<{
  releaseId: number;
  /** Full-page review route instead of a slide-over drawer. */
  fullPage?: boolean;
}>();

const emit = defineEmits<{
  close: [];
  changed: [];
}>();

const panelRef = ref<HTMLElement | null>(null);
// Clicks on a review trigger are left to the trigger, which opens or closes the panel itself.
onClickOutside(
  panelRef,
  () => {
    if (!props.fullPage) emit("close");
  },
  { ignore: ["[data-review-trigger]"] },
);

const detail = ref<ReleaseDetail | null>(null);
const loadError = ref<string | null>(null);
const actionError = ref<string | null>(null);
const isBusy = ref(false);
// The candidate whose track list is open, and the tracks ticked in it.
const openCandidateId = ref<number | null>(null);
const chosenFileIds = ref<Set<number>>(new Set());

const status = computed(() => detail.value?.release.status ?? "not_searched");
// A finished release can take another source. Its files are added next to the ones already in the library.
const QUEUEABLE_STATUSES: readonly string[] = ["candidates_found", "downloaded"];
const canQueue = computed(() => QUEUEABLE_STATUSES.includes(status.value) && !isBusy.value);
const libraryFileCount = computed(() => detail.value?.libraryFileCount ?? 0);
const hasFailedDownloads = computed(() => detail.value?.downloads.some((row) => row.state === "failed") ?? false);

type DownloadEntry = { row: DownloadView; nested: boolean; movesOn: MovesOn | null };

// A superseded file is listed under the file that replaced it. Every other file keeps its order.
const downloadEntries = computed<DownloadEntry[]>(() => {
  const downloads = detail.value?.downloads ?? [];
  const byId = new Map(downloads.map((row) => [row.id, row]));
  const isNested = (row: DownloadView): boolean => {
    if (row.state !== "superseded" || row.replacementId === null) return false;
    const replacement = byId.get(row.replacementId);
    return replacement !== undefined && replacement.state !== "superseded";
  };
  const entryOf = (row: DownloadView, nested: boolean): DownloadEntry => ({
    row,
    nested,
    movesOn: row.movesOnKind === null ? null : { at: row.movesOnAt, kind: row.movesOnKind },
  });
  return downloads.flatMap((row): DownloadEntry[] => {
    if (isNested(row)) return [];
    const children = downloads.filter((child) => isNested(child) && child.replacementId === row.id);
    return [entryOf(row, false), ...children.map((child) => entryOf(child, true))];
  });
});
const candidates = computed<CandidateView[]>(() => detail.value?.candidates ?? []);

const releaseHeading = computed(() => {
  const release = detail.value?.release;
  return release ? `${release.artist} — ${release.title}` : "Loading…";
});

const releaseMeta = computed(() => {
  const release = detail.value?.release;
  if (!release) return "";
  // Country is only present when a release was fetched per-release; the collection endpoint does not return it.
  return [release.catalogNumber, release.label, release.format, release.releasedYear, release.country]
    .filter((part) => part !== null && part !== "" && part !== undefined)
    .join(" · ");
});

// From the CSV: the two grades and any note. Shown only when set, which is most of the collection.
const conditionLine = computed(() => {
  const release = detail.value?.release;
  if (!release) return "";
  const grades = [
    release.mediaCondition === null ? null : `Media: ${release.mediaCondition}`,
    release.sleeveCondition === null ? null : `Sleeve: ${release.sleeveCondition}`,
  ].filter((part): part is string => part !== null);
  return grades.join(" · ");
});

const searchSummary = computed(() => {
  const search = detail.value?.latestSearch;
  if (!search) return "Not searched yet.";
  const when = new Date(search.startedAt).toLocaleString();
  return `Last search ${search.state} at ${when}, ${search.responseCount} peer responses.`;
});

const loadDetail = async (): Promise<void> => {
  try {
    const next = await fetchReleaseDetail(props.releaseId);
    const previous = detail.value?.release.status;
    detail.value = next;
    loadError.value = null;
    if (previous !== undefined && previous !== next.release.status) {
      emit("changed");
    }
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : "Unknown error";
  }
};

// The panel re-reads its release when the server reports a change to it. Other releases are ignored.
const reloadSoon = useDebounceFn(loadDetail, 150, { maxWait: 500 });
useLiveSubscription(
  ["release"],
  (change) => {
    if (change.kind === "release" && change.releaseId === props.releaseId) void reloadSoon();
  },
  () => void reloadSoon(),
);

watch(
  () => props.releaseId,
  () => {
    detail.value = null;
    openCandidateId.value = null;
    chosenFileIds.value = new Set();
    void loadDetail();
  },
  { immediate: true },
);

const runAction = async (action: () => Promise<unknown>): Promise<void> => {
  isBusy.value = true;
  actionError.value = null;
  try {
    await action();
    await loadDetail();
    emit("changed");
  } catch (error) {
    actionError.value = error instanceof Error ? error.message : "Unknown error";
    await loadDetail();
  } finally {
    isBusy.value = false;
  }
};

const queueFolder = (candidate: CandidateView): Promise<void> =>
  runAction(() => queueDownload(props.releaseId, { candidateId: candidate.id }));

const queueTracks = (candidate: CandidateView): Promise<void> =>
  runAction(async () => {
    await queueDownload(props.releaseId, {
      candidateId: candidate.id,
      fileIds: [...chosenFileIds.value],
    });
    openCandidateId.value = null;
    chosenFileIds.value = new Set();
  });

const retry = (): Promise<void> => runAction(() => retryDownloads(props.releaseId));

const toggleTracks = (candidate: CandidateView): void => {
  if (openCandidateId.value === candidate.id) {
    openCandidateId.value = null;
    return;
  }
  openCandidateId.value = candidate.id;
  chosenFileIds.value = new Set();
};

const toggleFile = (fileId: number): void => {
  const next = new Set(chosenFileIds.value);
  if (next.has(fileId)) {
    next.delete(fileId);
  } else {
    next.add(fileId);
  }
  chosenFileIds.value = next;
};

const selectAllTracks = (candidate: CandidateView): void => {
  chosenFileIds.value = new Set(candidate.files.map((file) => file.id));
};

// "3.2 MB / 8.0 MB · 40%". Empty until slskd has reported bytes for the file.
const progressText = (row: DownloadView): string => {
  if (row.bytesTransferred === null || row.percentComplete === null) return "";
  return `${formatBytes(row.bytesTransferred)} / ${formatBytes(row.size)} · ${Math.floor(row.percentComplete)}%`;
};

// "1.2 MB/s · about 2 min left". The speed is measured between polls, so the first poll shows only "Starting…".
const speedText = (row: DownloadView): string => {
  if (row.speedBps === null) return "Starting…";
  const speed = formatSpeed(row.speedBps);
  return row.etaSeconds === null ? speed : `${speed} · about ${formatDuration(row.etaSeconds)} left`;
};

// Same order as the search: possible transcodes last, then the quality preference from Settings, size check, a partial
// copy below the fuller folder in the same tier, match score, speed, free slot, and shorter queue. #1 is the best.
const RANKING_NOTE =
  "Possible transcodes go last. Otherwise ranked by your quality preference (Settings), then size check, then completeness within a tier, match score, upload speed, free slot, and shorter queue. #1 is the best.";

// The real bitrate, because a tier label alone hides a VBR V0 rip (220-280 kbps average, a legitimately good MP3)
// behind the same "Low MP3" badge as a 128 kbps folder. A range means the tracks disagree, which is what VBR looks like.
const bitrateText = (candidate: CandidateView): string => {
  const rates = candidate.files.map((file) => file.bitRate).filter((rate): rate is number => rate !== null);
  if (rates.length === 0) return "";
  const low = Math.min(...rates);
  const high = Math.max(...rates);
  return low === high ? `${low} kbps` : `${low}-${high} kbps`;
};

// Says what the size check found, and how much of the folder it could check. Lossless files that look small are not suspect; they only add a note.
const checkNote = (candidate: CandidateView): string => {
  const { verdict, checkedFiles, suspectFiles } = candidate.check;
  if (verdict === "suspect") {
    return `${suspectFiles} of ${checkedFiles} checked files are too small for their claimed quality. Size is evidence, not proof.`;
  }
  if (verdict === "clean") {
    return `Size fits the claimed quality in ${checkedFiles} of ${candidate.fileCount} files.`;
  }
  if (suspectFiles > 0) {
    return `${suspectFiles} of ${checkedFiles} checked lossless files are small for their format. Quiet music compresses well too, so this is not conclusive.`;
  }
  return "Not enough data to check the size: a file has no duration, or no bitrate.";
};

// Only a lossy file whose size contradicts its bitrate is called out as a mismatch. A small lossless file is a softer note.
const fileCheckNote = (file: CandidateFileView): string | null => {
  if (file.check === "contradicted") return "size too small for its bitrate";
  if (file.check === "inferred") return "small for lossless";
  return null;
};
</script>

<template>
  <aside
    ref="panelRef"
    class="panel"
    :class="{ 'panel-page': fullPage }"
    :role="fullPage ? 'main' : 'dialog'"
    aria-label="Release review"
  >
    <div v-if="fullPage" class="page-bar">
      <button type="button" class="link back" @click="emit('close')">
        <AppIcon name="chevron-left" />
        Back
      </button>
    </div>
    <header class="panel-header">
      <div class="heading">
        <img
          v-if="detail?.release.coverUrl"
          class="cover"
          :src="detail.release.coverUrl"
          :alt="`Cover of ${detail.release.title}`"
          loading="lazy"
          @error="($event.target as HTMLImageElement).style.display = 'none'"
        />
        <div>
          <h2>{{ releaseHeading }}</h2>
          <p class="muted">{{ releaseMeta }}</p>
          <p v-if="conditionLine" class="muted small">{{ conditionLine }}</p>
          <p v-if="detail?.release.collectionNotes" class="notes">{{ detail.release.collectionNotes }}</p>
          <p v-if="(detail?.release.genres.length ?? 0) + (detail?.release.styles.length ?? 0) > 0" class="tags">
            <span v-for="genre in detail?.release.genres" :key="`g-${genre}`" class="tag genre">{{ genre }}</span>
            <span v-for="style in detail?.release.styles" :key="`s-${style}`" class="tag">{{ style }}</span>
          </p>
        </div>
      </div>
      <button v-if="!fullPage" type="button" class="close" @click="emit('close')">
        <AppIcon name="x" />
        Close
      </button>
    </header>

    <p class="state">
      <StatusPill :status="status" />
      <span v-if="detail?.release.statusMessage" class="message"> {{ detail.release.statusMessage }}</span>
    </p>
    <p v-if="detail?.release.libraryPath" class="muted path">In library: {{ detail.release.libraryPath }}</p>
    <p v-if="libraryFileCount > 0" class="warning" role="note">
      {{ libraryFileCount }} file(s) from an earlier download are in the library. New downloads are added next to
      them.
    </p>
    <p v-if="loadError" class="error" role="alert">{{ loadError }}</p>
    <p v-if="actionError" class="error" role="alert">{{ actionError }}</p>

    <div v-if="status === 'failed' && hasFailedDownloads" class="actions">
      <button type="button" :disabled="isBusy" @click="retry">
        <AppIcon name="refresh" />
        Retry failed files
      </button>
    </div>

    <section v-if="detail && detail.downloads.length > 0">
      <h3>Downloads</h3>
      <ul class="downloads">
        <li
          v-for="entry in downloadEntries"
          :key="entry.row.id"
          :data-state="entry.row.state"
          :class="{ nested: entry.nested }"
        >
          <span class="name">{{ entry.row.name }}</span>
          <DownloadStatePill :state="entry.row.state" />
          <span class="meta-line small muted">
            from {{ entry.row.peerUsername }}
            <template v-if="entry.row.replacedBy"> · replaced by {{ entry.row.replacedBy }}</template>
            <template v-if="entry.movesOn"> · <MovesOnCountdown :moves-on="entry.movesOn" /></template>
          </span>
          <div
            v-if="entry.row.state === 'downloading' && entry.row.percentComplete !== null"
            class="progress"
          >
            <progress class="bar" :value="entry.row.percentComplete" max="100" />
            <span class="small muted">{{ progressText(entry.row) }}</span>
            <span class="small muted">{{ speedText(entry.row) }}</span>
          </div>
          <span v-if="entry.row.stalled" class="warning small">Stalled: no new data for a while.</span>
          <span v-if="entry.row.errorMessage" class="error small">{{ entry.row.errorMessage }}</span>
        </li>
      </ul>
    </section>

    <section>
      <h3>Candidates</h3>
      <p class="muted small">{{ searchSummary }}</p>
      <p v-if="candidates.length > 0" class="muted small">{{ RANKING_NOTE }}</p>
      <p v-if="detail && candidates.length === 0" class="muted">
        No candidates from the latest search. Search this release again from the list.
      </p>

      <ol v-if="candidates.length > 0" class="candidates">
        <li
          v-for="candidate in candidates"
          :key="candidate.id"
          class="candidate"
          :class="{ chosen: candidate.isChosen, 'below-floor': candidate.isBelowFloor, best: candidate.rank === 1 }"
        >
          <div class="candidate-main" @click="toggleTracks(candidate)">
            <span class="rank" :title="`Rank ${candidate.rank} of ${candidates.length}`">
              <template v-if="candidate.rank === 1">Best</template>
              <template v-else>#{{ candidate.rank }}</template>
            </span>
            <div class="candidate-body">
              <div class="candidate-head">
                <button
                  type="button"
                  class="candidate-toggle"
                  :aria-expanded="openCandidateId === candidate.id"
                  :aria-controls="`tracks-${candidate.id}`"
                  :title="openCandidateId === candidate.id ? 'Hide tracks' : 'Show tracks'"
                >
                  <strong class="folder" :title="candidate.files.length === 1 ? candidate.folder : candidate.folderName">
                    {{ candidateLabel(candidate) }}
                  </strong>
                </button>
                <div class="head-actions" @click.stop>
                  <button
                    type="button"
                    class="icon-button"
                    aria-label="Queue whole folder"
                    title="Queue whole folder"
                    :disabled="!canQueue"
                    @click="queueFolder(candidate)"
                  >
                    <AppIcon name="download" />
                  </button>
                </div>
              </div>
              <p class="meta">
                {{ candidate.username }} · {{ candidateFileCount(candidate.fileCount) }} ·
                {{ formatBytes(candidate.totalBytes) }} · {{ formatSpeed(candidate.uploadSpeed) }} ·
                {{ candidate.hasFreeUploadSlot ? "free slot" : "no free slot" }} · queue {{ candidate.queueLength }}
              </p>
              <div class="tags">
                <TierPill :tier="candidate.tier" :below-floor="candidate.isBelowFloor" />
                <span v-if="bitrateText(candidate)" class="badge" :title="`Bitrates reported by slskd: ${bitrateText(candidate)}`">
                  {{ bitrateText(candidate) }}
                </span>
                <span class="badge" :class="`check-${candidate.check.verdict}`" :title="checkNote(candidate)">
                  {{ CHECK_LABELS[candidate.check.verdict] }}
                </span>
                <span v-if="candidate.isBelowFloor" class="badge below-floor-badge">
                  Below quality floor
                </span>
              </div>
            </div>
          </div>

          <div v-if="openCandidateId === candidate.id" :id="`tracks-${candidate.id}`" class="tracks" @click.stop>
            <div class="actions">
              <button type="button" class="link" :disabled="!canQueue" @click="selectAllTracks(candidate)">
                Select all
              </button>
            </div>
            <label v-for="file in candidate.files" :key="file.id" class="track">
              <input
                type="checkbox"
                :checked="chosenFileIds.has(file.id)"
                :disabled="!canQueue"
                @change="toggleFile(file.id)"
              />
              <span class="name">{{ file.name }}</span>
              <span class="meta">
                {{ formatBytes(file.size) }}
                <span v-if="file.bitRate !== null">· {{ file.bitRate }} kbps</span>
                <span v-if="fileCheckNote(file)" :class="file.check === 'contradicted' ? 'suspect-text' : 'warning-text'">
                  · {{ fileCheckNote(file) }}
                </span>
              </span>
            </label>
            <button
              type="button"
              class="primary"
              :disabled="!canQueue || chosenFileIds.size === 0"
              @click="queueTracks(candidate)"
            >
              <AppIcon name="download" />
              Queue {{ chosenFileIds.size }} selected {{ chosenFileIds.size === 1 ? "track" : "tracks" }}
            </button>
          </div>
        </li>
      </ol>
    </section>
  </aside>
</template>

<style scoped>
.panel {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  width: min(560px, 100%);
  overflow-y: auto;
  background: var(--surface);
  border-left: 0.5px solid var(--hairline-strong);
  box-shadow: var(--shadow-lg);
  padding: 20px 20px 96px;
  box-sizing: border-box;
  font-size: 14px;
  color: var(--text);
  z-index: 10;
}
.panel.panel-page {
  position: static;
  width: 100%;
  max-width: 100%;
  margin: 0;
  border: 0;
  box-shadow: none;
  background: transparent;
  padding: 0 4px 56px;
  z-index: 0;
}
.page-bar {
  display: flex;
  align-items: center;
  margin: 0 0 16px;
}
.page-bar .back {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 13px;
  font-weight: 500;
  color: var(--fg-2);
}
@media (hover: hover) and (pointer: fine) {
  .page-bar .back:hover {
    color: var(--fg);
  }
}
.panel-header {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  align-items: flex-start;
  margin-bottom: 4px;
}
.panel-page .state {
  margin-top: 16px;
}
.panel-page section {
  margin-top: 4px;
}
.heading {
  display: flex;
  gap: 12px;
  align-items: flex-start;
  min-width: 0;
}
/* Fixed box: a broken image is hidden without shifting the header. */
.cover {
  flex: 0 0 72px;
  width: 72px;
  height: 72px;
  object-fit: cover;
  border-radius: 4px;
  border: 0.5px solid var(--hairline);
  background: var(--hover);
}
.tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin: 6px 0 0;
}
.tag {
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--panel-3);
  color: var(--fg-2);
  font-size: 11px;
  font-weight: 500;
}
.tag.genre {
  background: var(--panel-3);
  color: var(--fg-2);
}
.notes {
  margin: 6px 0 0;
  font-size: 12px;
  color: var(--muted);
  font-style: italic;
}
h2 {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
}
h3 {
  margin: 18px 0 6px;
  font-size: 14px;
  font-weight: 600;
}
.small {
  font-size: 12px;
}
.state {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  margin: 12px 0 2px;
}
.message {
  line-height: 1.45;
  word-break: break-word;
  color: var(--fg-2);
  font-size: 13px;
}
.path {
  word-break: break-all;
}
.warning {
  color: var(--warning);
  background: var(--warning-bg);
  border-radius: 6px;
  padding: 6px 8px;
  font-size: 13px;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 6px 0;
}
/* One list, one card per source. No inner card: the rank lives in its own gutter on the card's left edge,
   so #1 can be loud without a second border wrapped around it. */
.candidates {
  list-style: none;
  margin: 8px 0 0;
  padding: 0;
  display: grid;
  gap: 6px;
}
.candidate {
  display: grid;
  grid-template-columns: 60px minmax(0, 1fr);
  align-items: start;
  border: 0.5px solid var(--hairline);
  border-radius: var(--r-md);
  background: var(--panel-2);
  overflow: hidden;
}
.candidate-main {
  grid-column: 1 / -1;
  display: grid;
  grid-template-columns: subgrid;
  gap: 0 10px;
  padding: 10px 12px 10px 0;
  cursor: pointer;
}
.candidate.chosen {
  border-color: var(--success-border);
  background: var(--success-bg);
}
.candidate.best {
  border-color: var(--accent-border);
  background: color-mix(in srgb, var(--accent-soft) 60%, var(--panel));
}
.candidate.below-floor {
  border-color: var(--danger-border);
}
.candidate-head {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  align-items: center;
}
.folder {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
}
.rank {
  grid-column: 1;
  justify-self: center;
  align-self: start;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 36px;
  height: 20px;
  margin-top: 1px;
  border-radius: 999px;
  background: var(--panel-3);
  color: var(--fg-2);
  font-size: 11px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
}
.candidate.best .rank {
  background: var(--accent-button);
  color: var(--on-accent);
}
.candidate-body {
  grid-column: 2;
  display: grid;
  gap: 3px;
  min-width: 0;
}
.tags {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}
.head-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.icon-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  font-size: 16px;
}
/* The whole rank row toggles the track list. Reset the button look so it reads as a row. */
.candidate-toggle {
  flex: 1;
  min-width: 0;
  gap: 8px;
  padding: 0;
  border: none;
  background: none;
  color: inherit;
  text-align: left;
}
@media (hover: hover) and (pointer: fine) {
  .candidate-toggle:hover {
    background: none;
  }
  .candidate-toggle:hover .folder {
    text-decoration: underline;
  }
}
.meta {
  color: var(--muted);
  font-size: 12px;
  margin: 0;
}
.badge {
  font-size: 12px;
  border: 0.5px solid var(--hairline-strong);
  border-radius: 999px;
  padding: 1px 8px;
  white-space: nowrap;
}
.badge.below-floor-badge {
  color: var(--danger);
  border-color: var(--danger-border);
  background: var(--danger-bg);
}
.badge.check-clean {
  background: var(--success-bg);
  border-color: var(--success-border);
  color: var(--success);
}
.badge.check-unverified {
  color: var(--muted);
}
.badge.check-suspect {
  background: var(--danger-bg);
  border-color: var(--danger-border);
  color: var(--danger);
}
.suspect-text {
  color: var(--danger);
}
.warning-text {
  color: var(--warning);
}
.tracks {
  grid-column: 1 / -1;
  margin: 0;
  padding: 8px 12px 10px;
  border-top: 0.5px solid var(--hairline);
  background: var(--panel);
}
.track {
  display: grid;
  grid-template-columns: 20px 1fr auto;
  gap: 8px;
  align-items: center;
  padding: 8px 0;
  cursor: pointer;
}
.name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.downloads {
  list-style: none;
  padding: 0;
  margin: 0;
}
.downloads li {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 2px 8px;
  padding: 8px 0;
  border-bottom: 0.5px solid var(--hairline);
}
.downloads li.nested {
  padding-left: 16px;
}
.meta-line {
  grid-column: 1 / -1;
}
.progress {
  grid-column: 1 / -1;
  display: grid;
  gap: 2px;
}
</style>
