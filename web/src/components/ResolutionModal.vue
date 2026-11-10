<script setup lang="ts">
import { computed, inject, ref, watch } from "vue";
import { onClickOutside, useEventListener } from "@vueuse/core";

import type { MixPick, PlanFile } from "../../../src/search/mix-plan.ts";
import type { Resolution, ResolutionCandidate, ResolutionFile } from "../../../src/search/resolution.ts";
import { fetchResolution, fetchTracklist, queueMix, queueDownload } from "../api.ts";
import { FILE_CHECK_LABELS, errorMessageFor, formatBytes, tierLabelOf } from "../format.ts";
import AppIcon from "./AppIcon.vue";
import TierPill from "./TierPill.vue";
import { actionEligibilityKey } from "../composables/action-eligibility-context.ts";
import { releaseActionEligibility } from "../../../src/releases/action-eligibility.ts";
import { RELEASE_STATUS } from "../../../src/db/schema.ts";

// The resolution modal: when two sources disagree on quality and completeness, this shows what each one
// actually holds against the release tracklist, and lets the user pick. It never decides for them.
const props = defineProps<{
  releaseId: number;
  // True when Discogs is configured: a tracklist can be fetched. Without it the modal still shows file counts.
  canFetchTracklist: boolean;
}>();

const emit = defineEmits<{
  close: [];
  // A choice was queued and the release left the waiting list.
  queued: [];
  // The user wants every source the search turned up, not just the columns shown here.
  all: [];
}>();

const modalRef = ref<HTMLElement | null>(null);
onClickOutside(modalRef, () => emit("close"));
useEventListener(window, "keydown", (event: KeyboardEvent) => {
  if (event.key === "Escape") emit("close");
});

const resolution = ref<Resolution | null>(null);
const loadError = ref<string | null>(null);
const actionError = ref<string | null>(null);
const isFetchingTracklist = ref(false);
const isQueueing = ref(false);
const isBusy = computed(() => isFetchingTracklist.value || isQueueing.value);
const eligibilitySurface = inject(actionEligibilityKey, null);

const queueEligibility = computed(() => {
  if (eligibilitySurface === null) return { allowed: true, reason: null as string | null };
  return releaseActionEligibility(
    {
      releaseId: props.releaseId,
      status: RELEASE_STATUS.candidates_found,
      hasCandidates: (resolution.value?.candidates.length ?? 0) > 0,
      inCollection: true,
    },
    "download_best",
    { pendingByKind: eligibilitySurface.value.pendingByKind },
    { onHandlingView: eligibilitySurface.value.onHandlingView },
  );
});

const queueBlocked = computed(() => isBusy.value || !queueEligibility.value.allowed);
const queueBlockReason = computed(() => queueEligibility.value.reason);

// One Discogs request, then the same shape comes back with the tracks filled in.
const loadTracklist = async (): Promise<void> => {
  if (isFetchingTracklist.value) return;
  isFetchingTracklist.value = true;
  actionError.value = null;
  try {
    resolution.value = await fetchTracklist(props.releaseId);
  } catch (error) {
    // The columns still show the file counts; only the per-track breakdown is missing.
    actionError.value = errorMessageFor(error);
  } finally {
    isFetchingTracklist.value = false;
  }
};

const load = async (): Promise<void> => {
  try {
    resolution.value = await fetchResolution(props.releaseId);
    loadError.value = null;
  } catch (error) {
    loadError.value = errorMessageFor(error);
    return;
  }
  // Nothing to compare per track without it, so a release that has no stored tracklist fetches one on open.
  if (resolution.value?.tracklist === null && props.canFetchTracklist) await loadTracklist();
};

watch(() => props.releaseId, load, { immediate: true });

const finish = (result: { failed: number }): void => {
  if (result.failed > 0) {
    actionError.value =
      result.failed === 1 ? "One track was turned down." : `${result.failed} tracks were turned down.`;
    return;
  }
  emit("queued");
  emit("close");
};

const choose = async (candidate: ResolutionCandidate): Promise<void> => {
  if (queueBlocked.value) return;
  isQueueing.value = true;
  actionError.value = null;
  try {
    // The whole folder, as the rank-1 button would send it: the modal picks the source, not the tracks.
    finish(await queueDownload(props.releaseId, { candidateId: candidate.id }));
  } catch (error) {
    actionError.value = errorMessageFor(error);
  } finally {
    isQueueing.value = false;
  }
};

const picks = computed<MixPick[]>(() => resolution.value?.mix?.picks ?? []);

// Only offered when every track has a copy somewhere: a mix that silently drops one is worse than picking a folder.
const canQueueMix = computed(() => picks.value.length > 0 && (resolution.value?.mix?.missing.length ?? 0) === 0);
const mixCandidates = computed(() => resolution.value?.mix?.candidateIds.length ?? 0);
// Every track comes from one folder, so a mix would just be that column's own Download button: hide the section.
const mixFromOneFolder = computed(() => mixCandidates.value <= 1);

const mix = async (): Promise<void> => {
  if (queueBlocked.value || !canQueueMix.value) return;
  isQueueing.value = true;
  actionError.value = null;
  try {
    finish(await queueMix(props.releaseId, picks.value.map((pick) => ({ candidateId: pick.candidateId, fileId: pick.file.id }))));
  } catch (error) {
    actionError.value = errorMessageFor(error);
  } finally {
    isQueueing.value = false;
  }
};

const heading = computed(() => {
  const release = resolution.value;
  return release === null ? "Resolving…" : `${release.artist} — ${release.title}`;
});

const trackCount = (count: number): string => `${count} ${count === 1 ? "track" : "tracks"}`;

// What the folder holds, then how much of the album that covers. The two are not the same number — a folder can
// hold five files and still match none of the tracklist — and the button below says "this folder" for that reason.
const coverageText = (candidate: ResolutionCandidate): string => {
  const total = resolution.value?.tracklist?.length ?? 0;
  const held = trackCount(candidate.fileCount);
  if (candidate.coveredCount === null || total === 0) return held;
  return `${held} · ${candidate.coveredCount} of ${total} matched`;
};

// Two different shortfalls, and the sharper one wins. Coverage counts how much of the album a folder actually
// holds; isIncomplete only weighs its file count, which a big folder passes while holding none of the right
// tracks. Warning on the file count alone left the worst source on the row as the only one with no warning.
const matchedFilenames = (candidate: ResolutionCandidate): Set<string> => {
  const names = candidate.tracks
    .map((track) => track.file?.remoteFilename)
    .filter((name): name is string => name !== undefined && name !== "");
  return new Set(names);
};

const unmatchedFiles = (candidate: ResolutionCandidate): ResolutionFile[] => {
  const used = matchedFilenames(candidate);
  return candidate.files.filter((file) => !used.has(file.remoteFilename));
};

const isHighlightedColumn = (candidate: ResolutionCandidate): boolean => {
  if (candidate.rank !== 1) return false;
  const total = resolution.value?.tracklist?.length ?? 0;
  if (total === 0 || candidate.coveredCount === null) return true;
  const bestCovered = Math.max(
    ...(resolution.value?.candidates.map((row) => row.coveredCount ?? 0) ?? [candidate.coveredCount]),
  );
  return candidate.coveredCount >= bestCovered;
};

const shortfall = (candidate: ResolutionCandidate): string | null => {
  const total = resolution.value?.tracklist?.length ?? 0;
  if (candidate.coveredCount !== null && total > 0) {
    const missing = total - candidate.coveredCount;
    if (missing <= 0) return null;
    const extras = unmatchedFiles(candidate).length;
    if (missing < total && extras > 0) {
      return `Only ${candidate.coveredCount} of ${total} tracks matched by name; ${extras} other ${extras === 1 ? "file" : "files"} in the folder.`;
    }
    return missing === total
      ? "None of the album's tracks are in this folder."
      : `Missing ${missing} of the ${total} tracks.`;
  }
  if (!candidate.isIncomplete) return null;
  const expected = resolution.value?.expectedFiles ?? null;
  return expected === null
    ? "Missing some of the album."
    : `Missing some of the album, which runs to about ${trackCount(expected)}.`;
};

const tierLabel = tierLabelOf;

// "320 kbps", "1411 kbps", "16-bit / 44.1 kHz". What tells two folders of the same tier apart.
const qualityText = (file: ResolutionFile | PlanFile): string => {
  if ("bitDepth" in file && file.bitDepth !== null && file.sampleRate !== null) {
    return `${file.bitDepth}-bit / ${(file.sampleRate / 1000).toFixed(1)} kHz`;
  }
  if (file.bitRate !== null) return `${file.bitRate} kbps`;
  return "";
};

const fileMeta = (file: ResolutionFile): string =>
  [qualityText(file), formatBytes(file.size), FILE_CHECK_LABELS[file.check]].filter((part) => part !== "").join(" · ");
</script>

<template>
  <Teleport to="body">
    <div class="backdrop" role="presentation">
      <section ref="modalRef" class="modal" role="dialog" aria-modal="true" aria-labelledby="resolution-title">
      <header class="modal-header">
        <div>
          <h2 id="resolution-title">{{ heading }}</h2>
          <p class="muted small">
            These sources disagree. One has the better quality, another has more of the album.
          </p>
        </div>
        <div class="header-actions">
          <button type="button" class="link" @click="emit('all')">See every source</button>
          <button type="button" class="close" aria-label="Close" @click="emit('close')">
            <AppIcon name="x" />
          </button>
        </div>
      </header>

      <p v-if="loadError" class="error" role="alert">{{ loadError }}</p>
      <p v-if="actionError" class="error" role="alert">{{ actionError }}</p>

      <p v-if="resolution && resolution.tracklist === null" class="note">
        <template v-if="isFetchingTracklist">Loading the Discogs tracklist…</template>
        <template v-else-if="canFetchTracklist">
          The Discogs tracklist did not load for this release.
          <button type="button" class="link" @click="loadTracklist">Try again</button>
        </template>
        <template v-else>Set DISCOGS_USERNAME and DISCOGS_TOKEN to see it.</template>
      </p>

      <p v-if="resolution && resolution.tracklist !== null && resolution.tracklist.length === 0" class="note">
        Discogs has no tracklist for this release. File counts are the only evidence here.
      </p>

      <section v-if="resolution?.mix && !mixFromOneFolder" class="mix">
        <div class="mix-head">
          <h3>Best of each</h3>
          <span class="muted small">
            Taking tracks from {{ mixCandidates }} sources, {{ picks.length }} in total.
          </span>
        </div>
        <ul class="mix-tracks">
          <li v-for="pick in picks" :key="pick.position">
            <span class="position">{{ pick.position }}</span>
            <span class="title" :title="pick.title">{{ pick.title }}</span>
            <TierPill
              :tier="pick.tier"
              :tier-order="resolution?.tierOrder"
              :floor-tier="resolution?.floorTier"
            />
            <span class="muted small nowrap">{{ qualityText(pick.file) }}</span>
            <span class="muted small by" :title="pick.username">{{ pick.username }}</span>
          </li>
        </ul>
        <p v-if="resolution.mix.missing.length > 0" class="warning small">
          No source has {{ resolution.mix.missing.length }}
          {{ resolution.mix.missing.length === 1 ? "track" : "tracks" }}, so a mix would be incomplete.
        </p>
        <button
          type="button"
          class="choose primary"
          :disabled="queueBlocked || !canQueueMix"
          :title="queueBlockReason ?? undefined"
          @click="mix"
        >
          <AppIcon name="download" />
          Download this mix ({{ picks.length }} {{ picks.length === 1 ? "track" : "tracks" }})
        </button>
      </section>

      <div v-if="resolution && resolution.candidates.length > 0" class="columns">
        <article
          v-for="candidate in resolution.candidates"
          :key="candidate.id"
          class="column"
          :class="{ top: isHighlightedColumn(candidate), incomplete: candidate.isIncomplete }"
        >
          <header class="column-head">
            <span class="rank" :title="`Rank ${candidate.rank}`">#{{ candidate.rank }}</span>
            <TierPill :tier="candidate.tier" :below-floor="candidate.isBelowFloor" />
          </header>
          <strong class="folder" :title="candidate.folderName">{{ candidate.folderName }}</strong>
          <p class="muted small">
            {{ coverageText(candidate) }} · {{ formatBytes(candidate.totalBytes) }}
          </p>
          <p class="muted small by">{{ candidate.username }}</p>
          <p v-if="shortfall(candidate) !== null" class="warning small">{{ shortfall(candidate) }}</p>

          <template v-if="candidate.tracks.length > 0">
            <ul class="tracks">
              <li
                v-for="track in candidate.tracks"
                :key="track.position || track.title"
                :class="{ missing: !track.covered }"
              >
                <span class="mark" :aria-label="track.covered ? 'Present' : 'Missing'">{{ track.covered ? "✓" : "✗" }}</span>
                <span class="position">{{ track.position }}</span>
                <span class="title" :title="track.title">{{ track.title }}</span>
                <span class="file-meta small" :title="track.file?.name ?? ''">
                  <template v-if="track.file">{{ track.file.bitRate !== null ? `${track.file.bitRate} kbps` : tierLabel(track.file.tier) }}</template>
                </span>
                <span class="file-meta small" :title="track.file?.name ?? ''">
                  <template v-if="track.file">{{ formatBytes(track.file.size) }}</template>
                </span>
              </li>
            </ul>
            <ul v-if="unmatchedFiles(candidate).length > 0" class="tracks extras">
              <li v-for="file in unmatchedFiles(candidate)" :key="file.id" class="file extra">
                <span class="mark" aria-label="Extra">+</span>
                <span class="title" :title="file.name">{{ file.name }}</span>
                <span class="file-meta small">{{ fileMeta(file) }}</span>
              </li>
            </ul>
          </template>
          <ul v-else class="tracks">
            <li v-for="file in candidate.files" :key="file.id" class="file">
              <span class="mark">·</span>
              <span class="title" :title="file.name">{{ file.name }}</span>
              <span class="file-meta small">{{ fileMeta(file) }}</span>
            </li>
          </ul>

          <button
            type="button"
            class="choose primary"
            :disabled="queueBlocked"
            :title="queueBlockReason ?? undefined"
            @click="choose(candidate)"
          >
            <AppIcon name="download" />
            Download this folder
          </button>
        </article>
      </div>

      <p v-else-if="resolution" class="muted">The last hunt turned up nothing.</p>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.backdrop {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px 16px;
  z-index: 55;
  background: color-mix(in srgb, var(--bg) 52%, transparent);
  backdrop-filter: saturate(150%) blur(20px);
  -webkit-backdrop-filter: saturate(150%) blur(20px);
}
.modal {
  width: min(1440px, 100%);
  max-height: 100%;
  overflow-y: auto;
  background: var(--vibrancy-bar);
  backdrop-filter: saturate(180%) blur(24px);
  -webkit-backdrop-filter: saturate(180%) blur(24px);
  border-radius: var(--r-lg);
  border: 0.5px solid var(--hairline-strong);
  box-shadow: var(--shadow-lg);
  padding: 16px 20px;
}
.modal-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
h2 {
  margin: 0;
  font-size: 17px;
  font-weight: 600;
}
h3 {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}
.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.close {
  width: 28px;
  height: 28px;
  padding: 0;
}
.note {
  margin: 10px 0 0;
  padding: 8px 12px;
  border-radius: var(--r-sm);
  background: var(--info-soft);
  border: 0.5px solid var(--info-line);
  font-size: 13px;
}
.mix {
  display: grid;
  gap: 6px;
  margin-top: 14px;
  padding: 12px;
  border: 0.5px solid var(--hairline-strong);
  background: color-mix(in srgb, var(--panel-2) 88%, var(--bg));
  border-radius: var(--r-md);
  box-shadow: var(--shadow-sm);
}
.mix-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}
.mix-tracks {
  list-style: none;
  margin: 0;
  padding: 0;
  font-size: 12px;
  max-height: 220px;
  overflow-y: auto;
}
.mix-tracks li {
  display: grid;
  grid-template-columns: 34px minmax(0, 1fr) auto auto auto;
  gap: 6px;
  align-items: baseline;
  padding: 1px 0;
}
.columns {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
  margin-top: 14px;
}
.column {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 12px;
  border: 0.5px solid var(--hairline-strong);
  border-radius: var(--r-md);
  background: color-mix(in srgb, var(--panel) 92%, var(--bg));
  box-shadow: var(--shadow-sm);
}
.column.top {
  border-color: color-mix(in srgb, var(--fg) 22%, transparent);
  background: color-mix(in srgb, var(--panel-2) 90%, var(--bg));
}
.column.incomplete {
  border-color: var(--warning-border);
}
.column-head {
  display: flex;
  align-items: center;
  gap: 6px;
}
.rank {
  font-weight: 600;
  color: var(--muted);
}
.badge {
  padding: 1px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  border: 0.5px solid var(--hairline-strong);
  background: var(--panel-3);
  color: var(--fg-on-raised);
  white-space: nowrap;
}
.folder {
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.by {
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.nowrap {
  white-space: nowrap;
}
.tracks {
  list-style: none;
  margin: 8px 0 10px;
  padding: 0;
  font-size: 12px;
  max-height: min(45vh, 480px);
  overflow-y: auto;
}
.tracks li {
  display: grid;
  grid-template-columns: 14px 34px minmax(0, 1fr) auto auto;
  gap: 6px;
  padding: 1px 0;
}
.tracks li.file {
  grid-template-columns: 14px minmax(0, 1fr) auto;
}
.tracks.extras {
  margin-top: 0;
  padding-top: 6px;
  border-top: 0.5px dashed var(--hairline);
}
.tracks li.extra {
  color: var(--muted);
}
.tracks li.missing {
  color: var(--danger);
}
.mark {
  text-align: center;
}
.position {
  color: var(--muted);
  font-family: ui-monospace, monospace;
}
.title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.file-meta {
  color: var(--muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.choose {
  margin-top: auto;
  width: 100%;
  font-weight: 600;
}
.small {
  font-size: 12px;
}
.warning {
  margin: 2px 0 0;
  padding: 4px 6px;
  border-radius: 4px;
  background: var(--warning-bg);
  color: var(--warning);
}
.error {
  margin: 10px 0 0;
  padding: 6px 8px;
  border-radius: 6px;
  background: var(--danger-bg);
  color: var(--danger);
  font-size: 13px;
}
@media (max-width: 760px) {
  .columns {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 520px) {
  /* "See every source" cannot share the title's row here: squeezed beside the close button it wraps to three
     lines. Close stays in the corner where a dialog's close belongs; the link drops below the blurb. */
  .modal-header {
    display: grid;
    grid-template-columns: 1fr auto;
    align-items: start;
  }
  .header-actions {
    display: contents;
  }
  .header-actions > .link {
    grid-column: 1;
    grid-row: 2;
    justify-self: start;
    padding-left: 0;
  }
  .header-actions > .close {
    grid-column: 2;
    grid-row: 1;
  }

  /* The heading and the summary stack rather than each wrapping inside half a row. */
  .mix-head {
    display: block;
  }

  .backdrop {
    align-items: flex-end;
    padding: 12px 8px calc(12px + env(safe-area-inset-bottom, 0px));
  }
  .modal {
    width: 100%;
    max-height: calc(100% - 8px);
    border-bottom-left-radius: 0;
    border-bottom-right-radius: 0;
  }
  .mix-tracks li {
    grid-template-columns: 28px minmax(0, 1fr);
    gap: 2px 8px;
    padding: 6px 0;
    border-bottom: 0.5px solid var(--hairline);
  }
  .mix-tracks li > .position {
    grid-row: 1 / -1;
    align-self: start;
  }
  .mix-tracks li > :not(.position) {
    grid-column: 2;
  }
  .mix-tracks li .nowrap {
    white-space: normal;
  }
}
</style>
