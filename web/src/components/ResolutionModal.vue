<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { onClickOutside, useEventListener } from "@vueuse/core";

import type { Resolution, ResolutionCandidate } from "../../../src/search/resolution.ts";
import { fetchResolution, fetchTracklist, queueDownload } from "../api.ts";
import { TIER_LABELS, formatBytes } from "../format.ts";
import AppIcon from "./AppIcon.vue";

// The resolution modal: when two candidates disagree on quality and completeness, this shows what each one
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

const load = async (): Promise<void> => {
  try {
    resolution.value = await fetchResolution(props.releaseId);
    loadError.value = null;
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : "Unknown error";
  }
};

watch(() => props.releaseId, load, { immediate: true });

// One Discogs request, then the same shape comes back with the tracks filled in.
const loadTracklist = async (): Promise<void> => {
  if (isFetchingTracklist.value) return;
  isFetchingTracklist.value = true;
  actionError.value = null;
  try {
    resolution.value = await fetchTracklist(props.releaseId);
  } catch (error) {
    actionError.value = error instanceof Error ? error.message : "Unknown error";
  } finally {
    isFetchingTracklist.value = false;
  }
};

const choose = async (candidate: ResolutionCandidate): Promise<void> => {
  if (isBusy.value) return;
  isQueueing.value = true;
  actionError.value = null;
  try {
    // The whole folder, as the rank-1 button would send it: the modal picks the source, not the tracks.
    const result = await queueDownload(props.releaseId, { candidateId: candidate.id });
    if (result.failed > 0) {
      actionError.value = `${result.failed} files were not accepted by slskd.`;
      return;
    }
    emit("queued");
    emit("close");
  } catch (error) {
    actionError.value = error instanceof Error ? error.message : "Unknown error";
  } finally {
    isQueueing.value = false;
  }
};

const heading = computed(() => {
  const release = resolution.value;
  return release === null ? "Resolving…" : `${release.artist} — ${release.title}`;
});

// "4 of 11 tracks", or the file count alone when the tracklist has not been fetched.
const coverageText = (candidate: ResolutionCandidate): string => {
  const total = resolution.value?.tracklist?.length ?? 0;
  if (candidate.coveredCount === null || total === 0) {
    return `${candidate.fileCount} files`;
  }
  return `${candidate.coveredCount} of ${total} tracks`;
};

const tierLabel = (tier: string): string => TIER_LABELS[tier] ?? tier;
</script>

<template>
  <div class="backdrop" role="presentation">
    <section ref="modalRef" class="modal" role="dialog" aria-modal="true" aria-labelledby="resolution-title">
      <header class="modal-header">
        <div>
          <h2 id="resolution-title">{{ heading }}</h2>
          <p class="muted small">
            These candidates disagree. One has the better quality, another has more of the album.
          </p>
        </div>
        <button type="button" class="close" aria-label="Close" @click="emit('close')">
          <AppIcon name="x" />
        </button>
      </header>

      <p v-if="loadError" class="error" role="alert">{{ loadError }}</p>
      <p v-if="actionError" class="error" role="alert">{{ actionError }}</p>

      <p v-if="resolution && resolution.tracklist === null" class="note">
        The Discogs tracklist is not loaded for this release.
        <template v-if="canFetchTracklist">
          Loading it shows exactly which tracks each folder is missing.
          <button type="button" class="link" :disabled="isFetchingTracklist" @click="loadTracklist">
            {{ isFetchingTracklist ? "Loading…" : "Load tracklist" }}
          </button>
        </template>
        <template v-else>Set DISCOGS_USERNAME and DISCOGS_TOKEN to see it.</template>
      </p>

      <p v-if="resolution && resolution.tracklist !== null && resolution.tracklist.length === 0" class="note">
        Discogs has no tracklist for this release. File counts are the only evidence here.
      </p>

      <div v-if="resolution && resolution.candidates.length > 0" class="columns">
        <article
          v-for="candidate in resolution.candidates"
          :key="candidate.id"
          class="column"
          :class="{ top: candidate.rank === 1, incomplete: candidate.isIncomplete }"
        >
          <header class="column-head">
            <span class="rank" :title="`Rank ${candidate.rank}`">#{{ candidate.rank }}</span>
            <span class="badge tier">{{ tierLabel(candidate.tier) }}</span>
          </header>
          <strong class="folder" :title="candidate.folderName">{{ candidate.folderName }}</strong>
          <p class="muted small">
            {{ coverageText(candidate) }} · {{ formatBytes(candidate.totalBytes) }}
          </p>
          <p class="muted small by">{{ candidate.username }}</p>
          <p v-if="candidate.isIncomplete" class="warning small">
            Fewer files than a complete copy
            <template v-if="resolution.expectedFiles !== null"> (~{{ resolution.expectedFiles }})</template>.
          </p>

          <ul v-if="candidate.tracks.length > 0" class="tracks">
            <li v-for="track in candidate.tracks" :key="track.position || track.title" :class="{ missing: !track.covered }">
              <span class="mark" :aria-label="track.covered ? 'Present' : 'Missing'">{{ track.covered ? "✓" : "✗" }}</span>
              <span class="position">{{ track.position }}</span>
              <span class="title" :title="track.title">{{ track.title }}</span>
            </li>
          </ul>
          <ul v-else class="tracks">
            <li v-for="(name, index) in candidate.fileNames" :key="`${index}-${name}`" class="file">
              <span class="mark">·</span>
              <span class="title" :title="name">{{ name }}</span>
            </li>
          </ul>

          <button type="button" class="primary choose" :disabled="isBusy" @click="choose(candidate)">
            <AppIcon name="download" />
            Download {{ candidate.fileCount }} {{ candidate.fileCount === 1 ? "file" : "files" }}
          </button>
        </article>
      </div>

      <p v-else-if="resolution" class="muted">No candidates in the latest search.</p>
    </section>
  </div>
</template>

<style scoped>
.backdrop {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px 16px;
  background: rgba(31, 35, 40, 0.32);
  z-index: 20;
}
.modal {
  width: min(920px, 100%);
  max-height: 100%;
  overflow-y: auto;
  background: var(--surface);
  border-radius: 10px;
  border: 1px solid var(--border-strong);
  box-shadow: 0 18px 48px rgba(31, 35, 40, 0.28);
  padding: 16px 18px 18px;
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
.close {
  padding: 2px 6px;
}
.note {
  margin: 10px 0 0;
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--accent-bg);
  border: 1px solid var(--accent-border);
  font-size: 13px;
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
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
}
.column.top {
  border-color: var(--accent-border);
  background: #fbfdff;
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
  background: var(--accent-bg);
  color: var(--accent-text);
}
.folder {
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.by {
  margin: 0;
}
.tracks {
  list-style: none;
  margin: 8px 0 10px;
  padding: 0;
  font-size: 12px;
  max-height: 260px;
  overflow-y: auto;
}
.tracks li {
  display: grid;
  grid-template-columns: 14px 34px minmax(0, 1fr);
  gap: 4px;
  padding: 1px 0;
}
.tracks li.file {
  grid-template-columns: 14px minmax(0, 1fr);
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
.choose {
  margin-top: auto;
}
.muted {
  color: var(--muted);
  font-size: 13px;
  margin: 4px 0;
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
</style>
