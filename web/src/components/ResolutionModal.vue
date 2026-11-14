<script setup lang="ts">
import { computed, inject, ref, watch } from "vue";

import { planMixForPositions, type MixPick, type PlanFile } from "../../../src/search/mix-plan.ts";
import {
  recommendationForPlan,
  type Resolution,
  type ResolutionCandidate,
  type ResolutionFile,
  type ResolutionRecommendation,
  type ResolutionRecommendationKind,
} from "../../../src/search/resolution.ts";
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

const resolution = ref<Resolution | null>(null);
const loadError = ref<string | null>(null);
const actionError = ref<string | null>(null);
const isFetchingTracklist = ref(false);
const isQueueing = ref(false);
const showPartialConfirm = ref(false);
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

type AcquisitionMode = "complete" | "cherry";

const mode = ref<AcquisitionMode>("complete");
const cherrySelected = ref<Set<string>>(new Set());
watch(
  () => props.releaseId,
  () => {
    mode.value = "complete";
    cherrySelected.value = new Set();
    void load();
  },
  { immediate: true },
);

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

const hasTracklist = computed(() => (resolution.value?.tracklist?.length ?? 0) > 0);

const scopedMix = computed(() => {
  const release = resolution.value;
  if (release?.trackPlans === null || release?.trackPlans === undefined) return null;
  if (mode.value === "complete") return release.mix;
  return planMixForPositions(release.trackPlans, release.tierOrder, cherrySelected.value);
});

const folderRefs = computed(() =>
  resolution.value?.candidates.map((candidate) => ({
    id: candidate.id,
    folderName: candidate.folderName,
    tier: candidate.tier,
  })) ?? [],
);

const activeRecommendation = computed((): ResolutionRecommendation | null => {
  const release = resolution.value;
  if (release === null) return null;
  if (mode.value === "complete") return release.recommendation;
  const mix = scopedMix.value;
  return recommendationForPlan(
    undefined,
    [],
    mix,
    release.tracklist,
    release.tierOrder,
    release.floorTier,
    release.isContested,
    "cherry",
    cherrySelected.value.size,
    folderRefs.value,
  );
});

const picks = computed<MixPick[]>(() => scopedMix.value?.picks ?? []);
const mixMissing = computed(() => scopedMix.value?.missing ?? []);
const recommendationKind = computed((): ResolutionRecommendationKind | null => activeRecommendation.value?.kind ?? null);

const subtitle = computed((): string => {
  const release = resolution.value;
  if (release === null) return "Compare what each source actually holds.";
  if (release.isContested) {
    return "These sources disagree. One sounds better; another is more complete.";
  }
  if (recommendationKind.value === "partial_mix") {
    return "You can take the tracks that exist on the network and fill the rest later.";
  }
  if (release.tracklist === null) {
    return "Compare folders before you download.";
  }
  return "Pick a folder or a mix of the best copies.";
});

const isRecommendedColumn = (candidate: ResolutionCandidate): boolean => {
  const rec = activeRecommendation.value;
  return rec?.kind === "folder" && rec.candidateId === candidate.id;
};

const toggleCherryTrack = (position: string): void => {
  const next = new Set(cherrySelected.value);
  if (next.has(position)) next.delete(position);
  else next.add(position);
  cherrySelected.value = next;
};

const pickForPosition = (position: string): MixPick | undefined => picks.value.find((pick) => pick.position === position);

const columnRankLabel = (candidate: ResolutionCandidate): string | null => {
  if (isRecommendedColumn(candidate)) return null;
  return `#${candidate.rank}`;
};

const mixPickPayload = (): { candidateId: number; fileId: number }[] =>
  picks.value.map((pick) => ({ candidateId: pick.candidateId, fileId: pick.file.id }));

const queuePartialFlag = (): boolean => {
  const release = resolution.value;
  if (release === null) return false;
  if (mixMissing.value.length > 0) return true;
  if (mode.value === "cherry" && release.tracklist !== null) {
    return cherrySelected.value.size < release.tracklist.length;
  }
  return false;
};

const queueMixPlan = async (partialFlag: boolean): Promise<void> => {
  if (queueBlocked.value) return;
  isQueueing.value = true;
  actionError.value = null;
  try {
    const wanted =
      mode.value === "cherry" && cherrySelected.value.size > 0 ? [...cherrySelected.value] : undefined;
    finish(await queueMix(props.releaseId, mixPickPayload(), { partial: partialFlag, wantedPositions: wanted }));
  } catch (error) {
    actionError.value = errorMessageFor(error);
  } finally {
    isQueueing.value = false;
    showPartialConfirm.value = false;
  }
};

const runHeroAction = async (): Promise<void> => {
  const rec = activeRecommendation.value;
  if (rec === null || queueBlocked.value) return;
  // Cherry-pick downloads exactly the checked tracks — never the whole folder they happen to live in.
  if (mode.value === "cherry") {
    if (rec.kind === "partial_mix") {
      showPartialConfirm.value = true;
      return;
    }
    await queueMixPlan(queuePartialFlag());
    return;
  }
  if (rec.kind === "folder" && rec.candidateId !== null) {
    const candidate = resolution.value?.candidates.find((row) => row.id === rec.candidateId);
    if (candidate !== undefined) {
      await choose(candidate);
      return;
    }
    isQueueing.value = true;
    actionError.value = null;
    try {
      finish(await queueDownload(props.releaseId, { candidateId: rec.candidateId }));
    } catch (error) {
      actionError.value = errorMessageFor(error);
    } finally {
      isQueueing.value = false;
    }
    return;
  }
  if (rec.kind === "partial_mix") {
    showPartialConfirm.value = true;
    return;
  }
  if (rec.kind === "full_mix") {
    await queueMixPlan(queuePartialFlag());
  }
};

const scopedTotal = computed((): number => {
  if (mode.value === "cherry") return cherrySelected.value.size;
  return resolution.value?.tracklist?.length ?? picks.value.length + mixMissing.value.length;
});

const heroSourceCount = computed((): number => scopedMix.value?.candidateIds.length ?? 0);

const heroKindLabel = computed((): string => {
  // Cherry-pick is always a selection, even when every pick happens to sit in one folder.
  if (mode.value === "cherry") return "Selection";
  const rec = activeRecommendation.value;
  if (rec === null) return "";
  switch (rec.kind) {
    case "folder":
      return "Folder";
    case "full_mix":
      return "Mix";
    case "partial_mix":
      return "Partial mix";
    default: {
      const _never: never = rec.kind;
      return _never;
    }
  }
});

const heroDisabled = computed(() => {
  if (queueBlocked.value) return true;
  if (mode.value === "cherry") return cherrySelected.value.size === 0 || activeRecommendation.value === null;
  return activeRecommendation.value === null;
});

const partialConfirmLead = computed((): string => {
  if (mode.value === "cherry") {
    return `Queue ${picks.value.length} of ${cherrySelected.value.size} selected tracks? The release stays in Incomplete tracklist until those picks are in your library.`;
  }
  return "Queue a partial mix? The release stays in Incomplete tracklist until you fill or dismiss.";
});

const heroButtonLabel = computed((): string => {
  const rec = activeRecommendation.value;
  if (rec === null) {
    if (mode.value !== "cherry") return "Download";
    return cherrySelected.value.size > 0 ? "Selected tracks are not on the network" : "Pick tracks to download";
  }
  switch (rec.kind) {
    case "folder":
      return mode.value === "cherry"
        ? `Download selection (${trackCount(picks.value.length)})`
        : "Download recommended folder";
    case "full_mix":
      return `Download mix (${picks.value.length} tracks)`;
    case "partial_mix":
      return `Download ${picks.value.length} tracks (partial)`;
    default: {
      const _never: never = rec.kind;
      return _never;
    }
  }
});

const heading = computed(() => {
  const release = resolution.value;
  return release === null ? "Resolving…" : `${release.artist} — ${release.title}`;
});

const trackCount = (count: number): string => `${count} ${count === 1 ? "track" : "tracks"}`;

// One fact per card: how much of the tracklist this folder covers. The gap itself is listed by position below
// the button, so no second sentence restates the same count.
const coverageText = (candidate: ResolutionCandidate): string => {
  const total = resolution.value?.tracklist?.length ?? 0;
  if (candidate.coveredCount === null || total === 0) return trackCount(candidate.fileCount);
  return `${candidate.coveredCount}/${total} tracks`;
};

const coveragePercent = (candidate: ResolutionCandidate): number | null => {
  const total = resolution.value?.tracklist?.length ?? 0;
  if (candidate.coveredCount === null || total === 0) return null;
  return Math.round((candidate.coveredCount / total) * 100);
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

const isHighlightedColumn = (candidate: ResolutionCandidate): boolean => isRecommendedColumn(candidate);

const columnWarning = (candidate: ResolutionCandidate): boolean => {
  const total = resolution.value?.tracklist?.length ?? 0;
  if (total > 0 && candidate.coveredCount !== null) {
    return candidate.coveredCount < total;
  }
  return candidate.isIncomplete;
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
  <div class="resolution-page" role="main" aria-labelledby="resolution-title">
    <div class="page-bar">
      <button type="button" class="link back" @click="emit('close')">
        <AppIcon name="chevron-left" />
        Back
      </button>
      <button type="button" class="link" @click="emit('all')">See every source</button>
    </div>

    <header class="page-header">
      <div>
        <h2 id="resolution-title">{{ heading }}</h2>
        <p class="muted small subtitle">{{ subtitle }}</p>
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

    <div class="resolution-layout">
      <div class="resolution-primary">
      <div v-if="hasTracklist" class="mode-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          :aria-selected="mode === 'complete'"
          :class="{ active: mode === 'complete' }"
          @click="mode = 'complete'"
        >
          <AppIcon name="album" />
          Complete album
        </button>
        <button
          type="button"
          role="tab"
          :aria-selected="mode === 'cherry'"
          :class="{ active: mode === 'cherry' }"
          @click="mode = 'cherry'"
        >
          <AppIcon name="cherry-pick" />
          Cherry-pick
        </button>
      </div>

      <section v-if="activeRecommendation !== null || mode === 'cherry'" class="hero">
        <div v-if="hasTracklist" class="hero-stats" aria-label="Plan summary">
          <div class="hero-stat">
            <span class="stat-value">{{ picks.length }}<span class="stat-total">/{{ scopedTotal }}</span></span>
            <span class="stat-label">{{ mode === "cherry" ? "Selected" : "Tracks" }}</span>
          </div>
          <div class="hero-stat">
            <span class="stat-value" :class="{ 'stat-danger': mixMissing.length > 0 }">{{ mixMissing.length }}</span>
            <span class="stat-label">Missing</span>
          </div>
          <div class="hero-stat">
            <span class="stat-value">{{ heroSourceCount }}</span>
            <span class="stat-label">{{ heroSourceCount === 1 ? "Source" : "Sources" }}</span>
          </div>
          <div class="hero-stat">
            <span class="stat-value stat-kind">{{ heroKindLabel || "—" }}</span>
            <span class="stat-label">Plan</span>
          </div>
        </div>
        <p v-else-if="activeRecommendation !== null" class="hero-summary">{{ activeRecommendation.summary }}</p>
        <p v-else class="hero-summary muted">Check the tracks you want, then download the best copy of each.</p>
        <button
          type="button"
          class="choose primary hero-cta"
          :disabled="heroDisabled"
          :title="queueBlockReason ?? undefined"
          @click="runHeroAction"
        >
          <AppIcon name="download" />
          {{ heroButtonLabel }}
        </button>
        <p v-if="activeRecommendation?.belowFloor" class="warning small">
          This source is below your quality floor.
        </p>
      </section>

      <section v-if="hasTracklist && resolution?.tracklist" class="track-spine">
        <h3 class="spine-title">{{ mode === "cherry" ? "Pick tracks" : "Proposed acquisition" }}</h3>
        <ul class="spine-tracks" :class="{ 'is-cherry': mode === 'cherry' }">
          <li v-for="entry in resolution.tracklist" :key="entry.position">
            <label v-if="mode === 'cherry'" class="cherry-row">
              <input
                type="checkbox"
                :checked="cherrySelected.has(entry.position)"
                @change="toggleCherryTrack(entry.position)"
              />
              <span class="position">{{ entry.position }}</span>
              <span class="title" :title="entry.title">{{ entry.title }}</span>
            </label>
            <template v-else>
              <span class="position">{{ entry.position }}</span>
              <span class="title" :title="entry.title">{{ entry.title }}</span>
            </template>
            <template v-if="mode === 'complete' || cherrySelected.has(entry.position)">
              <template v-if="pickForPosition(entry.position)">
                <span class="muted small by spine-source" :title="pickForPosition(entry.position)!.username">{{ pickForPosition(entry.position)!.username }}</span>
                <span class="spine-tier">
                  <TierPill
                    :tier="pickForPosition(entry.position)!.tier"
                    :tier-order="resolution.tierOrder"
                    :floor-tier="resolution.floorTier"
                  />
                </span>
              </template>
              <span v-else class="network-missing small" role="note">Not on the network</span>
            </template>
          </li>
        </ul>
      </section>
      </div>

      <aside v-if="resolution && resolution.candidates.length > 0" class="resolution-sources" aria-label="Sources">
        <h3 class="sources-title">Sources</h3>
      <div class="columns">
        <article
          v-for="candidate in resolution.candidates"
          :key="candidate.id"
          class="column"
          :class="{ top: isHighlightedColumn(candidate), incomplete: columnWarning(candidate) }"
        >
          <header class="column-head">
            <span v-if="isRecommendedColumn(candidate)" class="badge">Recommended folder</span>
            <span v-else-if="columnRankLabel(candidate) !== null" class="rank" :title="`Rank ${candidate.rank}`">
              {{ columnRankLabel(candidate) }}
            </span>
            <TierPill :tier="candidate.tier" :below-floor="candidate.isBelowFloor" />
          </header>
          <strong class="folder" :title="candidate.folderName">{{ candidate.folderName }}</strong>
          <div class="card-meta">
            <p class="muted small column-meta">
              {{ coverageText(candidate) }} · {{ formatBytes(candidate.totalBytes) }} · {{ candidate.username }}
            </p>
            <div
              v-if="coveragePercent(candidate) !== null"
              class="coverage-bar"
              role="progressbar"
              :aria-valuenow="coveragePercent(candidate) ?? 0"
              aria-valuemin="0"
              aria-valuemax="100"
              :aria-label="`${coverageText(candidate)} in this folder`"
            >
              <span :style="{ width: `${coveragePercent(candidate)}%` }" />
            </div>
          </div>

          <button
            type="button"
            class="choose quiet column-action"
            :disabled="queueBlocked"
            :title="queueBlockReason ?? undefined"
            @click="choose(candidate)"
          >
            <AppIcon name="download" />
            Download this folder
          </button>

          <div class="card-detail">
            <ul v-if="candidate.tracks.length > 0" class="tracks source-tracks">
              <li
                v-for="track in candidate.tracks"
                :key="track.position || track.title"
                :class="{ missing: !track.covered }"
              >
                <span class="mark" :aria-label="track.covered ? 'Present' : 'Missing'">{{ track.covered ? "✓" : "✗" }}</span>
                <span class="position">{{ track.position }}</span>
                <span class="title" :title="track.title">{{ track.title }}</span>
              </li>
            </ul>
            <ul v-else class="tracks source-tracks">
              <li v-for="file in candidate.files" :key="file.id" class="file">
                <span class="mark">·</span>
                <span class="position" aria-hidden="true"></span>
                <span class="title" :title="file.name">{{ file.name }}</span>
              </li>
            </ul>
          </div>
        </article>
      </div>
      </aside>

      <p v-else-if="resolution" class="muted empty-sources">The last hunt turned up nothing.</p>
    </div>

    <div v-if="showPartialConfirm" class="confirm-overlay" role="presentation" @click.self="showPartialConfirm = false">
      <dialog class="confirm-sheet" open @cancel.prevent="showPartialConfirm = false">
        <h3>Confirm partial download</h3>
        <p class="small">{{ partialConfirmLead }}</p>
        <ul class="missing-tracks">
          <li v-for="track in mixMissing" :key="track.position">
            <span class="mark">✗</span>
            <span class="position">{{ track.position }}</span>
            <span class="title">{{ track.title }}</span>
          </li>
        </ul>
        <div class="confirm-actions">
          <button type="button" class="quiet" @click="showPartialConfirm = false">Cancel</button>
          <button type="button" class="primary" :disabled="queueBlocked" @click="queueMixPlan(queuePartialFlag())">
            Confirm download
          </button>
        </div>
      </dialog>
    </div>
  </div>
</template>

<style scoped>
.resolution-page {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 0;
  padding: 0 4px;
  box-sizing: border-box;
  overflow: hidden;
}
.page-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-shrink: 0;
  margin: 0 0 4px;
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
.page-header {
  flex-shrink: 0;
}
.subtitle {
  min-height: 2.4em;
  margin: 4px 0 0;
}
.resolution-layout {
  flex: 1;
  display: grid;
  grid-template-columns: minmax(0, 420px) minmax(0, 1fr);
  gap: 16px;
  min-height: 0;
}
/* Below desktop width three 220px cards cannot fit beside the plan column: wrap them and scroll the
   sources pane vertically instead of clipping the last card. */
@media (max-width: 1240px) {
  .resolution-layout {
    grid-template-columns: minmax(0, 350px) minmax(0, 1fr);
  }
  .resolution-sources .columns {
    grid-template-columns: repeat(auto-fit, minmax(230px, 1fr));
    grid-template-rows: none;
    height: auto;
    max-height: 100%;
    overflow-y: auto;
    overflow-x: hidden;
    align-content: start;
  }
  .resolution-sources .column {
    height: auto;
  }
  .resolution-sources .source-tracks {
    flex: none;
    max-height: min(38vh, 340px);
  }
}
@media (max-width: 840px) {
  .resolution-page {
    flex: none;
    overflow: visible;
    min-height: auto;
  }
  .resolution-layout {
    display: flex;
    flex-direction: column;
    gap: 16px;
    overflow: visible;
    min-height: auto;
  }
  .resolution-primary,
  .resolution-sources {
    flex: none;
    min-height: auto;
    max-height: none;
    overflow: visible;
  }
  .resolution-sources .columns {
    grid-template-columns: 1fr;
    grid-template-rows: none;
    overflow: visible;
    height: auto;
  }
  .resolution-sources .column {
    height: auto;
  }
  .resolution-sources .source-tracks {
    flex: none;
    max-height: min(45vh, 360px);
  }
  .track-spine {
    flex: none;
    min-height: auto;
  }
  .spine-tracks {
    max-height: min(50vh, 420px);
  }
}
.resolution-primary {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
}
.resolution-sources {
  display: flex;
  flex-direction: column;
  min-height: 0;
  max-height: 100%;
  min-width: 0;
  overflow: hidden;
  border: 0.5px solid var(--hairline-strong);
  border-radius: var(--r-md);
  background: color-mix(in srgb, var(--panel) 96%, var(--bg));
  padding: 10px 12px 12px;
}
.sources-title {
  margin: 0 0 8px;
  flex-shrink: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--muted);
}
.empty-sources {
  grid-column: 1 / -1;
  margin: 0;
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
.mode-tabs {
  display: flex;
  gap: 6px;
  flex-shrink: 0;
}
.mode-tabs button {
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 8px 10px;
  border-radius: var(--r-sm);
  border: 0.5px solid var(--hairline-strong);
  background: var(--panel);
  font-size: 13px;
  font-weight: 600;
}
.mode-tabs button.active {
  background: color-mix(in srgb, var(--panel-2) 92%, var(--bg));
  border-color: color-mix(in srgb, var(--accent-text) 35%, var(--hairline-strong));
}
.track-spine {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding: 10px 12px;
  border: 0.5px solid var(--hairline-strong);
  border-radius: var(--r-md);
  background: color-mix(in srgb, var(--panel) 94%, var(--bg));
}
.spine-title {
  margin: 0 0 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--muted);
}
.spine-tracks {
  list-style: none;
  margin: 0;
  padding: 0;
  font-size: 12px;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}
.spine-tracks li {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto 92px;
  gap: 8px;
  align-items: center;
  padding: 4px 0;
  border-bottom: 0.5px solid var(--hairline);
}
/* Cherry rows carry a checkbox too: five items, so they get a five-column grid or the tier pill wraps. */
.spine-tracks.is-cherry li {
  grid-template-columns: auto auto minmax(0, 1fr) auto 92px;
}
/* Source name, then the quality tag last — same 92px tag column on every row so pills line up. */
.spine-source {
  max-width: 150px;
  text-align: right;
}
.spine-tier {
  display: flex;
  justify-content: center;
  min-width: 0;
}
.cherry-row {
  display: contents;
  cursor: pointer;
}
.hero {
  display: grid;
  gap: 10px;
  flex-shrink: 0;
  padding: 12px 14px;
  border: 0.5px solid var(--hairline-strong);
  border-radius: var(--r-md);
  background: color-mix(in srgb, var(--panel-2) 92%, var(--bg));
  box-shadow: var(--shadow-sm);
}
.hero-summary {
  margin: 0;
  min-height: 2.9em;
  font-size: 14px;
  line-height: 1.45;
}
/* Structured plan facts instead of a prose sentence: four aligned cells, value over label, hairline dividers. */
.hero-stats {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  align-items: stretch;
}
.hero-stat {
  position: relative;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 2px;
  min-width: 0;
  padding: 2px 12px;
}
.hero-stat:first-child {
  padding-left: 0;
}
.hero-stat:not(:last-child)::after {
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  right: 0;
  width: 0.5px;
  background: var(--hairline);
}
.hero-stat .stat-value {
  font-size: 18px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.02em;
  line-height: 1.15;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.hero-stat .stat-total {
  font-size: 13px;
  font-weight: 600;
  color: var(--muted);
}
.hero-stat .stat-value.stat-danger {
  color: var(--danger);
}
.hero-stat .stat-value.stat-kind {
  font-size: 14px;
}
.hero-stat .stat-label {
  font-size: 10px;
  font-weight: 600;
  color: var(--fg-2);
  text-transform: uppercase;
  letter-spacing: 0.05em;
  line-height: 1.15;
}
.hero-cta {
  justify-self: start;
}
.confirm-overlay {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: color-mix(in srgb, var(--bg) 45%, transparent);
}
.other-sources {
  margin: 16px 0 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--muted);
}
.confirm-sheet {
  margin: 12px 0 0;
  padding: 14px;
  border: 0.5px solid var(--hairline-strong);
  border-radius: var(--r-md);
  background: var(--panel);
  max-width: 420px;
}
.confirm-actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
  margin-top: 12px;
}
.missing-tracks {
  list-style: none;
  margin: 8px 0 0;
  padding: 0;
  font-size: 12px;
}
.missing-tracks li {
  display: grid;
  grid-template-columns: 14px 34px minmax(0, 1fr);
  gap: 6px;
  padding: 2px 0;
}
.extras-legend {
  margin: 6px 0 0;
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
  grid-template-columns: repeat(3, minmax(220px, 1fr));
  grid-template-rows: minmax(0, 1fr);
  gap: 12px;
  margin-top: 0;
  flex: 1;
  min-height: 0;
  height: 100%;
  overflow: hidden;
  align-content: stretch;
}
.column {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-height: 0;
  height: 100%;
  padding: 12px;
  border: 0.5px solid var(--hairline-strong);
  border-radius: var(--r-md);
  background: color-mix(in srgb, var(--panel) 92%, var(--bg));
  box-shadow: var(--shadow-sm);
}
.column-meta {
  margin: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.card-meta {
  flex-shrink: 0;
  display: grid;
  gap: 6px;
  min-width: 0;
}
.coverage-bar {
  height: 4px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--fg) 10%, transparent);
  overflow: hidden;
}
.coverage-bar span {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--success);
}
.column.incomplete .coverage-bar span {
  background: var(--warning);
}
.column-action {
  flex-shrink: 0;
  margin: 2px 0;
  align-self: stretch;
}
.card-detail {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}
.resolution-sources .source-tracks {
  flex: 1;
  min-height: 0;
  max-height: none;
  margin: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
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
  flex-shrink: 0;
  min-height: 24px;
}
.folder {
  flex-shrink: 0;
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
.resolution-sources .tracks {
  flex: 1;
  min-height: 0;
  max-height: none;
}
.tracks {
  list-style: none;
  margin: 8px 0 10px;
  padding: 0;
  font-size: 12px;
  max-height: min(45vh, 480px);
  overflow-y: auto;
}
.resolution-sources .tracks li {
  grid-template-columns: 14px 34px minmax(0, 1fr);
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
/* Absent from every peer: a hard gap in the plan, not a quality caution. */
.network-missing {
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--danger-bg);
  color: var(--danger);
  font-weight: 600;
  white-space: nowrap;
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
