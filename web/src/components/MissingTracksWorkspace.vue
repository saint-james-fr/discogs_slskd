<script setup lang="ts">
import { computed, inject, ref, watch } from "vue";
import { useDebounceFn } from "@vueuse/core";

import type { ReleaseDetail } from "../../../src/releases/release-detail.ts";
import type { TrackAlignmentRow } from "../../../src/releases/track-alignment.ts";
import type { GapSourceOption } from "../../../src/releases/gap-queue.ts";
import {
  dismissIncompleteAlbum,
  fetchReleaseDetail,
  openReleaseFolder,
  queueGapTracks,
  startReleaseSearch,
} from "../api.ts";
import { useLiveSubscription } from "../live/use-live.ts";
import { errorMessageFor } from "../format.ts";
import { actionEligibilityKey } from "../composables/action-eligibility-context.ts";
import { BLOCK_REASON, blockReasonSentence } from "../../../src/releases/reason-labels.ts";
import AppIcon from "./AppIcon.vue";
import TierPill from "./TierPill.vue";
import MissingTrackSourcePicker from "./MissingTrackSourcePicker.vue";
import ReleaseDetailHero from "./ReleaseDetailHero.vue";
import { huntTracksSequential } from "../gap-hunt.ts";
import { SEARCH_MODE } from "../../../src/search/search-mode.ts";
import { useGapScoutStatus } from "../composables/gap-scout-status.ts";

const props = defineProps<{ releaseId: number }>();

const gapScoutStatus = useGapScoutStatus();
const gapScoutBadge = computed(() => gapScoutStatus?.releaseBadge(props.releaseId) ?? null);

const emit = defineEmits<{
  close: [];
  changed: [];
  titled: [label: string];
}>();

const detail = ref<ReleaseDetail | null>(null);
const loadError = ref<string | null>(null);
const actionError = ref<string | null>(null);
const isBusy = ref(false);
const spineGapSelected = ref<Set<string>>(new Set());
const gapFileByPosition = ref<Record<string, number>>({});
const activePosition = ref<string | null>(null);

const trackSpine = computed(() => detail.value?.trackSpine ?? null);
const gapRows = computed(() => (trackSpine.value?.rows ?? []).filter((row) => row.kind === "acquisition_gap"));

const gapQueueFileId = (row: TrackAlignmentRow): number | null => gapFileByPosition.value[row.position] ?? row.sourceFileId;

const isGapQueueable = (row: TrackAlignmentRow): boolean => {
  const fileId = gapQueueFileId(row);
  return fileId !== null && row.sourceOptions.some((option) => option.fileId === fileId);
};

const queueableGapPositions = computed(() => gapRows.value.filter(isGapQueueable).map((row) => row.position));

const spineQueueSelectedCount = computed(() =>
  queueableGapPositions.value.filter((position) => spineGapSelected.value.has(position)).length,
);

const activeRow = computed(
  (): TrackAlignmentRow | null =>
    activePosition.value === null ? null : (gapRows.value.find((row) => row.position === activePosition.value) ?? null),
);

const resolvedGapSource = (row: TrackAlignmentRow): GapSourceOption | null => {
  const fileId = gapQueueFileId(row);
  if (fileId === null) return null;
  return row.sourceOptions.find((option) => option.fileId === fileId) ?? null;
};

const QUEUEABLE_STATUSES: readonly string[] = ["candidates_found", "downloaded", "failed"];

const eligibilitySurface = inject(actionEligibilityKey, null);

const gapPositions = computed(() => gapRows.value.map((row) => row.position));

const syncSelection = (): void => {
  const allGaps = new Set(gapPositions.value);
  const queueable = new Set(queueableGapPositions.value);
  const prev = spineGapSelected.value;
  if (prev.size === 0) {
    spineGapSelected.value = queueable;
  } else {
    const kept = new Set([...prev].filter((p) => allGaps.has(p)));
    spineGapSelected.value = kept.size > 0 ? kept : queueable;
  }
  syncGapFiles();
};

const syncGapFiles = (): void => {
  const next: Record<string, number> = {};
  for (const row of gapRows.value) {
    if (row.sourceFileId === null) continue;
    const prior = gapFileByPosition.value[row.position];
    const known = row.sourceOptions.some((o) => o.fileId === prior);
    next[row.position] = known ? prior! : row.sourceFileId;
  }
  gapFileByPosition.value = next;
  if (activePosition.value !== null && !gapRows.value.some((r) => r.position === activePosition.value)) {
    activePosition.value = null;
  }
};

const loadDetail = async (): Promise<void> => {
  try {
    detail.value = await fetchReleaseDetail(props.releaseId);
    loadError.value = null;
    syncSelection();
    const release = detail.value.release;
    emit("titled", `${release.artist} — ${release.title}`);
    if (activePosition.value === null) {
      const first = gapRows.value.find((row) => row.sourceOptions.length > 0);
      if (first !== undefined) activePosition.value = first.position;
    }
  } catch (error) {
    loadError.value = errorMessageFor(error);
  }
};

const status = computed(() => detail.value?.release.status ?? "not_searched");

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
    spineGapSelected.value = new Set();
    gapFileByPosition.value = {};
    activePosition.value = null;
    void loadDetail();
  },
  { immediate: true },
);

// Gap queue uses per-track picks — queueMix partial is allowed while an album transfer runs.
const canPickTracks = computed(() => {
  if (isBusy.value) return false;
  if (QUEUEABLE_STATUSES.includes(status.value)) return true;
  return queueableGapPositions.value.length > 0;
});

const pickBlockReason = computed((): string | null => {
  if (isBusy.value || canPickTracks.value) return null;
  if (["search_queued", "searching"].includes(status.value)) return "Wait for the hunt to finish.";
  if (["queued", "downloading"].includes(status.value)) return "Wait for the current transfer.";
  if (eligibilitySurface !== null && eligibilitySurface.value.pendingByKind.download_best.includes(props.releaseId)) {
    return blockReasonSentence(BLOCK_REASON.in_bulk_download);
  }
  return "Nothing to queue right now.";
});

const allMissingSelected = computed(
  () => gapRows.value.length > 0 && gapRows.value.every((row) => spineGapSelected.value.has(row.position)),
);

const spineHuntSelectedCount = computed(() =>
  gapPositions.value.filter((position) => spineGapSelected.value.has(position)).length,
);

const canHuntMissing = computed(
  () => gapRows.value.length > 0 && !["search_queued", "searching", "queued", "downloading"].includes(status.value),
);

const huntBlockReason = computed((): string | null => {
  if (canHuntMissing.value || gapRows.value.length === 0) return null;
  if (["search_queued", "searching"].includes(status.value)) return "Wait for the hunt to finish.";
  if (["queued", "downloading"].includes(status.value)) return "Wait for the album transfer before hunting again.";
  return "Hunt is not available right now.";
});

const huntTrackRows = computed((): TrackAlignmentRow[] => {
  const byPos = new Map(gapRows.value.map((row) => [row.position, row]));
  if (spineGapSelected.value.size > 0) {
    return gapPositions.value.flatMap((position) => {
      if (!spineGapSelected.value.has(position)) return [];
      const row = byPos.get(position);
      return row !== undefined ? [row] : [];
    });
  }
  if (activePosition.value !== null) {
    const row = byPos.get(activePosition.value);
    return row !== undefined ? [row] : [];
  }
  return [];
});

const canHuntSelectedTracks = computed(
  () => canHuntMissing.value && spineHuntSelectedCount.value > 0,
);

const hadHunt = computed(() => detail.value?.latestSearch !== null && detail.value?.latestSearch !== undefined);

const huntAlbumButtonLabel = computed(() =>
  hadHunt.value ? "Hunt album again on Soulseek" : "Hunt album on Soulseek",
);

const huntTracksButtonLabel = computed(() => {
  const n = huntTrackRows.value.length;
  const tracks = n === 1 ? "track" : "tracks";
  return hadHunt.value ? `Hunt ${n} ${tracks} again` : `Hunt ${n} ${tracks}`;
});

const lastHuntWhen = computed(() => {
  const search = detail.value?.latestSearch;
  if (search === null || search === undefined) return null;
  return new Date(search.finishedAt ?? search.startedAt).toLocaleDateString(undefined, { dateStyle: "medium" });
});

const spineHuntNote = computed((): string | null => {
  const total = gapRows.value.length;
  if (total === 0) return null;
  const when = lastHuntWhen.value;
  const hadSearch = detail.value?.latestSearch !== null && detail.value?.latestSearch !== undefined;
  const queueable = queueableGapPositions.value.length;
  if (!hadSearch) return "Hunt on Soulseek to find sources for the gaps.";
  if (queueable === 0) {
    return when !== null ? `Last hunt (${when}) found no queueable sources.` : "Last hunt found no queueable sources.";
  }
  const rest = total - queueable;
  if (rest > 0) {
    const prefix = when !== null ? `Last hunt (${when})` : "Last hunt";
    return `${prefix} — ${rest} ${rest === 1 ? "gap still needs" : "gaps still need"} a track hunt.`;
  }
  return null;
});

const missingActionsNote = computed((): string | null => {
  if (pickBlockReason.value !== null) return pickBlockReason.value;
  if (huntBlockReason.value !== null && queueableGapPositions.value.length > 0) {
    return `${huntBlockReason.value} Queue ready gaps below.`;
  }
  return spineHuntNote.value ?? huntBlockReason.value;
});

const libraryFileCount = computed(() => detail.value?.libraryFileCount ?? 0);

const onOpenReleaseFolder = async (): Promise<void> => {
  actionError.value = null;
  try {
    await openReleaseFolder(props.releaseId);
  } catch (error) {
    actionError.value = errorMessageFor(error, "Could not open the folder.");
  }
};

const queueGapRow = (row: TrackAlignmentRow): Promise<void> =>
  run(async () => {
    if (!isGapQueueable(row)) return;
    const fileId = gapQueueFileId(row);
    if (fileId === null) return;
    await queueGapTracks(props.releaseId, {
      positions: [row.position],
      picks: [{ position: row.position, fileId }],
    });
  });

const huntGapRow = (row: TrackAlignmentRow): Promise<void> =>
  run(async () => {
    if (!canHuntMissing.value) return;
    const release = detail.value?.release;
    if (release === undefined) return;
    detail.value = await huntTracksSequential({
      releaseId: props.releaseId,
      artist: release.artist,
      rows: [row],
      startSearch: startReleaseSearch,
      fetchDetail: fetchReleaseDetail,
    });
    syncSelection();
  });

const showMissingActions = computed(() => gapRows.value.length > 0);

const showSpineQueueCol = computed(() => gapRows.value.length > 0);
const showSpineHuntCol = computed(() => gapRows.value.length > 0);

const run = async (action: () => Promise<void>): Promise<void> => {
  isBusy.value = true;
  actionError.value = null;
  try {
    await action();
    await loadDetail();
    emit("changed");
  } catch (error) {
    actionError.value = errorMessageFor(error);
  } finally {
    isBusy.value = false;
  }
};

const toggleGap = (position: string): void => {
  const next = new Set(spineGapSelected.value);
  if (next.has(position)) next.delete(position);
  else next.add(position);
  spineGapSelected.value = next;
};

const setAllGaps = (on: boolean): void => {
  spineGapSelected.value = on ? new Set(gapPositions.value) : new Set();
};

const chooseGapFile = (position: string, fileId: number): void => {
  gapFileByPosition.value = { ...gapFileByPosition.value, [position]: fileId };
};

const queueActiveTrack = (): Promise<void> =>
  run(async () => {
    const row = activeRow.value;
    if (row === null || !isGapQueueable(row)) return;
    const fileId = gapQueueFileId(row);
    if (fileId === null) return;
    await queueGapTracks(props.releaseId, { positions: [row.position], picks: [{ position: row.position, fileId }] });
  });

const queueSelected = (): Promise<void> =>
  run(async () => {
    const positions = [...spineGapSelected.value];
    const byPos = new Map(gapRows.value.map((row) => [row.position, row]));
    const picks = positions.flatMap((position) => {
      const row = byPos.get(position);
      if (row === undefined) return [];
      const fileId = gapQueueFileId(row);
      if (fileId === null) return [];
      return [{ position, fileId }];
    });
    if (picks.length === 0) return;
    await queueGapTracks(props.releaseId, { positions, picks });
  });

const huntMissing = (): Promise<void> =>
  run(async () => {
    const release = detail.value?.release;
    const query = release !== undefined ? `${release.artist} ${release.title}`.trim() : "";
    const started = await startReleaseSearch(props.releaseId, query, SEARCH_MODE.release);
    const skipped = started.skipped[0];
    if (skipped !== undefined) throw new Error(`Could not hunt just now: ${skipped.reason}.`);
  });

const huntSelectedTracks = (): Promise<void> =>
  run(async () => {
    const release = detail.value?.release;
    if (release === undefined || huntTrackRows.value.length === 0) return;
    detail.value = await huntTracksSequential({
      releaseId: props.releaseId,
      artist: release.artist,
      rows: huntTrackRows.value,
      startSearch: startReleaseSearch,
      fetchDetail: fetchReleaseDetail,
    });
    syncSelection();
  });

const dismiss = (): Promise<void> =>
  run(async () => {
    await dismissIncompleteAlbum(props.releaseId);
    emit("close");
  });
</script>

<template>
  <div class="missing-workspace page-surface" role="main">
    <div class="page-bar">
      <button type="button" class="link back" @click="emit('close')">
        <AppIcon name="chevron-left" />
        Back
      </button>
    </div>
    <ReleaseDetailHero
      :detail="detail"
      :status="status"
      :load-error="loadError"
      :library-file-count="libraryFileCount"
      title-tag="h1"
      show-status-message
      @open-folder="onOpenReleaseFolder"
    >
      <template #title-extra>
        <span v-if="gapScoutBadge" class="pill pill-compact tone-active gap-scout-pill" role="status">
          {{ gapScoutBadge }}
        </span>
      </template>
      <template #header-actions>
        <button
          v-if="trackSpine?.canDismiss"
          type="button"
          class="compact link"
          :disabled="isBusy"
          title="Stop tracking gaps in Needs you → Incomplete tracklist (does not delete files)."
          @click="dismiss"
        >
          Remove from incomplete
        </button>
      </template>
    </ReleaseDetailHero>

    <p v-if="loadError" class="error" role="alert">{{ loadError }}</p>
    <p v-if="actionError" class="error" role="alert">{{ actionError }}</p>

    <div v-if="detail && trackSpine" class="mw-body">
      <div class="mw-list">
        <header
          v-if="showMissingActions"
          class="spine-missing-actions list-head mw-missing-actions"
          aria-label="Queue missing tracks"
        >
          <p v-if="missingActionsNote" class="muted small spine-missing-actions-note">{{ missingActionsNote }}</p>
          <div
            class="spine-missing-actions-toolbar spine-actions-grid"
          >
            <section v-if="showSpineQueueCol" class="spine-actions-col" aria-label="Queue missing tracks">
              <h4 class="spine-actions-col-title">
                <AppIcon name="cherry-pick" />
                Queue
              </h4>
              <div class="spine-actions-col-body">
                <button
                  v-if="gapRows.length > 1"
                  type="button"
                  class="compact link"
                  @click="setAllGaps(!allMissingSelected)"
                >
                  {{ allMissingSelected ? "Clear selection" : "Select all missing" }}
                </button>
                <button
                  v-if="spineQueueSelectedCount > 0"
                  type="button"
                  class="primary compact"
                  :disabled="isBusy || !canPickTracks || pickBlockReason !== null"
                  :title="pickBlockReason ?? undefined"
                  @click="queueSelected"
                >
                  <AppIcon name="download" />
                  Queue selected
                </button>
              </div>
            </section>
            <section v-if="showSpineHuntCol" class="spine-actions-col" aria-label="Hunt on Soulseek">
              <h4 class="spine-actions-col-title">
                <AppIcon name="search" />
                Hunt
              </h4>
              <div class="spine-actions-col-body">
                <button
                  v-if="canHuntSelectedTracks"
                  type="button"
                  class="compact"
                  :disabled="isBusy || !canHuntSelectedTracks"
                  :title="huntBlockReason ?? 'Search Soulseek for each selected missing title (track mode).'"
                  @click="huntSelectedTracks"
                >
                  <AppIcon name="search" />
                  {{ huntTracksButtonLabel }}
                </button>
                <button
                  v-if="canHuntMissing"
                  type="button"
                  class="compact"
                  :disabled="isBusy || !canHuntMissing"
                  :title="huntBlockReason ?? 'Search Soulseek for the whole release (folder mode).'"
                  @click="huntMissing"
                >
                  <AppIcon name="search" />
                  {{ huntAlbumButtonLabel }}
                </button>
              </div>
            </section>
          </div>
        </header>
        <div class="mw-cols-head small muted" aria-hidden="true">
          <span class="mw-col-check" />
          <span>#</span>
          <span>Track</span>
          <span class="mw-col-peer">Source</span>
          <span class="mw-col-tier">Quality</span>
          <span class="mw-col-actions" aria-hidden="true" />
        </div>
        <ul class="mw-tracks">
          <li
            v-for="row in gapRows"
            :key="row.position"
            class="mw-track"
            :class="{ active: activePosition === row.position, queueable: isGapQueueable(row) }"
            @click="activePosition = row.position"
          >
            <label class="mw-check" @click.stop>
              <input
                type="checkbox"
                :checked="spineGapSelected.has(row.position)"
                @change="toggleGap(row.position)"
              />
            </label>
            <span class="mw-pos muted">{{ row.position }}</span>
            <span class="mw-name">{{ row.title }}</span>
            <span class="mw-peer muted small">
              <template v-if="resolvedGapSource(row)">{{ resolvedGapSource(row)!.username }}</template>
              <template v-else-if="row.sourceOptions.length > 0">{{ row.sourceOptionTotal }} on network</template>
              <template v-else>No source</template>
            </span>
            <TierPill
              v-if="resolvedGapSource(row)"
              :tier="resolvedGapSource(row)!.tier"
              :below-floor="resolvedGapSource(row)!.belowFloor"
            />
            <span v-else-if="!isGapQueueable(row)" class="mw-badge muted">Hunt</span>
            <div class="mw-row-actions" @click.stop>
              <button
                v-if="isGapQueueable(row)"
                type="button"
                class="icon-button"
                aria-label="Queue this track"
                :disabled="isBusy || !canPickTracks || pickBlockReason !== null"
                :title="pickBlockReason ?? 'Queue this track'"
                @click="queueGapRow(row)"
              >
                <AppIcon name="download" />
              </button>
              <button
                v-if="canHuntMissing"
                type="button"
                class="icon-button"
                aria-label="Hunt this track on Soulseek"
                :disabled="isBusy || !canHuntMissing"
                :title="huntBlockReason ?? 'Search Soulseek for this title'"
                @click="huntGapRow(row)"
              >
                <AppIcon name="search" />
              </button>
            </div>
          </li>
        </ul>
      </div>

      <aside class="mw-aside">
        <template v-if="activeRow !== null && activeRow.sourceOptions.length > 0">
          <MissingTrackSourcePicker
            :position="activeRow.position"
            :title="activeRow.title"
            :options="activeRow.sourceOptions"
            :option-total="activeRow.sourceOptionTotal"
            :selected-file-id="gapQueueFileId(activeRow)"
            :tier-order="trackSpine.tierOrder"
            :floor-tier="trackSpine.floorTier"
            @select="chooseGapFile(activeRow.position, $event)"
          />
          <button
            type="button"
            class="primary compact mw-queue-one"
            :disabled="isBusy || !isGapQueueable(activeRow) || !canPickTracks || pickBlockReason !== null"
            :title="pickBlockReason ?? undefined"
            @click="queueActiveTrack"
          >
            <AppIcon name="download" />
            Queue this track
          </button>
        </template>
        <p v-else-if="activeRow !== null" class="muted small mw-aside-empty">
          Nothing from the last hunt for <strong>{{ activeRow.position }}</strong>. Run
          <strong>{{ huntAlbumButtonLabel }}</strong> above.
        </p>
        <p v-else class="muted small mw-aside-empty">Select a missing track.</p>
      </aside>
    </div>
  </div>
</template>

<style scoped>
/* Same horizontal span and back bar as ReleasePanel full-page review. */
.missing-workspace {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  flex: 1;
  box-sizing: border-box;
  padding: 0 4px 16px;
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
.gap-scout-pill {
  font-size: 11px;
}
.mw-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(280px, 340px);
  gap: 16px;
  flex: 1;
  min-height: 0;
}
@media (max-width: 800px) {
  .mw-body {
    grid-template-columns: 1fr;
  }
}
.mw-list {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 200px;
  max-height: min(62vh, 560px);
}
.mw-missing-actions {
  margin: 0;
  padding: 10px 0 6px;
  border-top: 0.5px solid var(--hairline);
  border-bottom: none;
}
.spine-missing-actions-note {
  margin: 0;
}
.mw-cols-head {
  display: grid;
  grid-template-columns: 28px 36px minmax(0, 2fr) minmax(0, 88px) auto 56px;
  gap: 8px 12px;
  align-items: center;
  padding: 8px 6px 6px;
  border-top: 0.5px solid var(--hairline);
  border-bottom: 0.5px solid var(--hairline);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.02em;
  text-transform: uppercase;
}
.mw-col-check {
  width: 28px;
}
.mw-col-peer {
  text-align: right;
}
.mw-col-tier {
  min-width: 3.5rem;
  text-align: right;
}
.mw-tracks {
  list-style: none;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  flex: 1;
  border-top: 0.5px solid var(--hairline);
}
.mw-track {
  display: grid;
  grid-template-columns: 28px 36px minmax(0, 2fr) minmax(0, 88px) auto 56px;
  gap: 8px 12px;
  align-items: center;
  padding: 8px 6px;
  border-bottom: 0.5px solid var(--hairline);
  cursor: pointer;
  font-size: 12px;
}
.mw-row-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 2px;
}
.mw-row-actions .icon-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  font-size: 14px;
  color: var(--fg-2);
}
.mw-track:hover {
  background: var(--hover);
}
.mw-track.active {
  background: color-mix(in srgb, var(--accent, #3b82f6) 12%, transparent);
}
.mw-check {
  display: flex;
  align-items: center;
  justify-content: center;
}
.mw-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
}
.mw-peer {
  text-align: right;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mw-aside {
  min-height: 200px;
  max-height: min(62vh, 560px);
  overflow-y: auto;
}
.mw-aside-empty {
  margin: 12px 0;
  padding: 12px;
  border: 0.5px dashed var(--hairline-strong);
  border-radius: var(--r-md);
}
.mw-queue-one {
  margin-top: 10px;
  width: 100%;
  justify-content: center;
}
</style>