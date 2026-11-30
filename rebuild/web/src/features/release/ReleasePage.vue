<script setup lang="ts">
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed, ref, watch } from "vue";
import { useRouter } from "vue-router";

import { lastListLink } from "@/app/list-memory";
import { engineStatusQuery, releaseKeys } from "@/app/queries";
import { commands, errorMessage, openInBrowser, type MatchDto, type TrackRow } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiCover from "@/shared/ui/UiCover.vue";
import UiCheckbox from "@/shared/ui/UiCheckbox.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiPill from "@/shared/ui/UiPill.vue";
import UiSkeleton from "@/shared/ui/UiSkeleton.vue";
import UiTextField from "@/shared/ui/UiTextField.vue";
import { releaseState } from "@/shared/release-status";
import { transferLine } from "@/shared/transfer-text";

import { trackState } from "./candidate-text";
import ReleaseFailures from "./ReleaseFailures.vue";
import RemoveRelease from "./RemoveRelease.vue";
import SourcesPanel from "./SourcesPanel.vue";
import type { SourceScope } from "./source-scope";
import { useGapSelection } from "./use-gap-selection";

const { releaseId } = defineProps<{ releaseId: number }>();

const router = useRouter();

const release = useQuery({
  queryKey: computed(() => releaseKeys.detail(releaseId)),
  queryFn: ({ queryKey }) => commands.getRelease(queryKey[2]),
});

const view = computed(() => release.data.value ?? undefined);

const engine = useQuery(engineStatusQuery);

/** Hunting starts or stops here; the release's new state arrives as a notice. */
const hunt = useMutation({
  mutationFn: (start: boolean) => (start ? commands.huntRelease(releaseId) : commands.stopHunt(releaseId)),
});
const huntError = computed(() => (hunt.error.value ? errorMessage(hunt.error.value) : undefined));

/** Stays busy until the notice refetch shows the hunt actually started or stopped. */
const huntAwaitingNotice = ref<boolean | null>(null);
const huntBusy = computed(() => hunt.isPending.value || huntAwaitingNotice.value !== null);

watch(
  () => view.value?.release.hunting,
  (hunting) => {
    if (huntAwaitingNotice.value !== null && hunting === huntAwaitingNotice.value) {
      huntAwaitingNotice.value = null;
    }
  },
);

const toggleHunt = (start: boolean) => {
  huntAwaitingNotice.value = start;
  hunt.mutate(start, {
    onError: () => {
      huntAwaitingNotice.value = null;
    },
  });
};

/** A hunt has something to look for only while a wanted track is missing from the library. */
const huntable = computed(() => {
  const status = view.value?.release.status;
  return status === "not_hunted" || status === "hunting" || status === "candidates_found";
});

const skipped = computed(() => view.value?.release.status === "nothing_wanted");

/** Skip is permanent until Unskip; Auto ignores the release in between. */
const skip = useMutation({ mutationFn: () => commands.skipRelease(releaseId) });
const unskip = useMutation({ mutationFn: () => commands.unskipRelease(releaseId) });

const download = useMutation({
  mutationFn: () => commands.downloadBest(releaseId),
});
const downloadError = computed(() => (download.error.value ? errorMessage(download.error.value) : undefined));

const canDownload = computed(() => {
  const current = view.value;
  if (!current || current.candidates.length === 0) {
    return false;
  }
  return current.release.status === "candidates_found" || current.release.status === "transferring";
});

/** Stays busy until the notice refetch shows transfers starting. */
const downloadAwaitingNotice = ref(false);
const downloadBusy = computed(() => download.isPending.value || downloadAwaitingNotice.value);

watch(
  () => view.value?.activeTransfers.length,
  (count) => {
    if (downloadAwaitingNotice.value && count !== undefined && count > 0) {
      downloadAwaitingNotice.value = false;
    }
  },
);

const queueDownload = () => {
  downloadAwaitingNotice.value = true;
  download.mutate(undefined, {
    onError: () => {
      downloadAwaitingNotice.value = false;
    },
  });
};

/** Cancelling the running downloads (story 6.2): the tracks go back to missing. */
const cancelTransfers = useMutation({
  mutationFn: () => commands.cancelTransfers(releaseId),
});

/** Searches don't fail: a queued one waits for a slot or for Soulseek, and says which. */
const searchLine = computed(() => {
  const current = view.value;
  if (!current) {
    return undefined;
  }
  switch (current.release.search) {
    case "searching":
      return "Searching Soulseek…";
    case "queued":
      if (engine.isPending.value || engine.isError.value) {
        return "Search waiting for Soulseek.";
      }
      if (engine.data.value && !engine.data.value.ready) {
        return `Search waiting for Soulseek: ${engine.data.value.detail}`;
      }
      return "Search queued; it starts when a search slot is free.";
    case "idle":
      if (current.lastSearch) {
        const { query, found } = current.lastSearch;
        const held = current.candidates.length;
        if (found === 0 && held > 0) {
          return `Last hunt: “${query}” found no new sources; ${String(held)} from earlier hunts remain.`;
        }
        if (held === 0) {
          return `Last hunt: “${query}” found nothing.`;
        }
        return `Last hunt: “${query}” found ${String(found)} new ${found === 1 ? "source" : "sources"}; ${String(held)} stored in all.`;
      }
      return undefined;
    default: {
      const unhandled: never = current.release.search;
      return unhandled;
    }
  }
});

/** Back to the list as the user left it (filters, page) when they came from there. */
const backToLibrary = () => {
  if (typeof router.options.history.state.back === "string") {
    router.back();
  } else {
    void router.push(lastListLink());
  }
};

const openError = ref<string>();

const openOnDiscogs = async (url: string) => {
  openError.value = undefined;
  try {
    await openInBrowser(url);
  } catch (error) {
    openError.value = `The browser did not open: ${errorMessage(error)}`;
  }
};

const details = computed(() => {
  const current = view.value;
  if (!current) {
    return [];
  }
  return [
    { term: "Artist", value: current.release.artist },
    { term: "Year", value: current.release.year?.toString() },
    { term: "Label", value: current.label },
    { term: "Catalog number", value: current.catalogNumber },
    { term: "Format", value: current.format },
    { term: "Genres", value: current.genres.join(", ") },
    { term: "Styles", value: current.styles.join(", ") },
  ].filter((detail): detail is { term: string; value: string } => Boolean(detail.value));
});

/** A timeline instant as a short local date and time; the page never prints raw milliseconds. */
const when = (at: number | null) =>
  at === null
    ? "—"
    : new Date(at).toLocaleString(undefined, {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      });

const duration = (track: TrackRow) => {
  if (track.durationSeconds === null) {
    return "—";
  }
  const minutes = Math.floor(track.durationSeconds / 60);
  const seconds = String(track.durationSeconds % 60).padStart(2, "0");
  return `${String(minutes)}:${seconds}`;
};

/** What holds the track: its library file, or the candidate that would supply it (today's "File or source"). */
const trackSource = (track: TrackRow) => {
  if (track.filed) {
    return "In library";
  }
  const index = view.value?.tracks.findIndex((row) => row.position === track.position) ?? -1;
  const holder = view.value?.candidates.find((candidate) => candidate.covers[index]);
  if (holder) {
    return holder.peer;
  }
  return track.wanted ? "No source yet" : "—";
};

/** "Search now" is offered while the track is in its search loop and still missing (P8). */
const canSearchNow = (track: TrackRow) => track.huntMisses !== null && !track.filed && track.wanted;

/** One track's forced search; stays busy until the release view refreshes. */
const searchingNow = ref<string | null>(null);

const searchNow = (position: string) => {
  searchingNow.value = position;
  searchTrack.mutate(position, {
    onError: () => {
      searchingNow.value = null;
    },
    onSuccess: () => {
      searchingNow.value = null;
    },
  });
};

const searchTrack = useMutation({
  mutationFn: (position: string) => commands.searchTrackNow(releaseId, position),
});

/** Force the next search for every missing track, without waiting for its ladder. */
const huntMissing = useMutation({
  mutationFn: async () => {
    const missing = view.value?.tracks.filter((track) => track.wanted && !track.filed) ?? [];
    for (const track of missing) {
      await commands.searchTrackNow(releaseId, track.position);
    }
  },
});

/** One sheet for both questions: a track's sources, or the whole release's coverage. */
const sourcesOpen = ref(false);
const sourcesScope = ref<SourceScope>({ kind: "release" });
/** The health page scoped to this release: the same audit, one album folder, no full-library scan. */
const checkFiles = () => {
  void router.push({ name: "library-health", query: { release: String(releaseId) } });
};

const openReleaseSources = () => {
  sourcesScope.value = { kind: "release" };
  sourcesOpen.value = true;
};
const openTrackSources = (index: number, position: string) => {
  sourcesScope.value = { kind: "track", index, position };
  sourcesOpen.value = true;
};

const downloadingTrack = ref<string | null>(null);
const downloadOne = useMutation({
  mutationFn: (position: string) => commands.downloadTracks(releaseId, [position]),
  onMutate: (position) => {
    downloadingTrack.value = position;
  },
  onSettled: () => {
    downloadingTrack.value = null;
  },
});

/** Whether this track has any source at all, for the row action and the clickable source cell. */
const hasSource = (index: number) =>
  view.value?.candidates.some((candidate) => candidate.covers[index]) ?? false;

/**
 * The gaps: wanted tracks still missing. P8's single policy — the release keeps hunting them, and this page is
 * where you see that and steer it. Selection exists so "download these" works without hunting again.
 */
const selection = useGapSelection(() => view.value?.tracks ?? []);

// A notice replaces the view; a pick on a track that just filed must not survive it.
watch(() => view.value?.tracks, selection.reconcile);

/** Download the picked gaps from the best source that holds them (story 6.2, cherry-pick). */
const queuePicked = useMutation({
  mutationFn: () => commands.downloadTracks(releaseId, selection.pickedPositions.value),
  onSuccess: () => {
    selection.toggleAll();
    selection.toggleAll();
  },
});

const queuePickedBusy = computed(() => queuePicked.isPending.value);

/**
 * "Not the release you meant?" (story 13.3): only an "Other" release can be re-picked — a collection release is the
 * one Discogs says it is. The picker searches Discogs again, so the user is not stuck with the words that got it
 * wrong the first time.
 */
const picking = ref(false);
const alternativesFor = ref("");
const alternatives = ref<MatchDto[]>([]);
const searchedAlternatives = ref(false);

const openPicker = () => {
  picking.value = true;
  alternativesFor.value = `${view.value?.release.artist ?? ""} ${view.value?.release.title ?? ""}`.trim();
};

const searchAlternatives = useMutation({
  mutationFn: () => commands.searchDiscogs(alternativesFor.value, 10),
  onSuccess: (matches) => {
    alternatives.value = matches;
    searchedAlternatives.value = true;
  },
});

const repick = useMutation({
  mutationFn: (discogs: number) => commands.repickManualRelease(releaseId, discogs),
  onSuccess: async (opened) => {
    picking.value = false;
    alternatives.value = [];
    searchedAlternatives.value = false;
    // A pick the library already holds answers with that row: open it rather than pretending this page changed.
    if (opened !== releaseId) {
      await router.push({ name: "release", params: { id: opened } });
      return;
    }
    await release.refetch();
  },
});

const repickError = computed(() => {
  const failure = applyMetadata.error.value ?? repick.error.value ?? searchAlternatives.error.value;
  return failure ? errorMessage(failure) : undefined;
});

const client = useQueryClient();
/** Metadata-only: the matched catalog and track names are for the file, the release stays unlinked. */
const applyMetadata = useMutation({
  mutationFn: (discogs: number) => commands.applyDiscogsMetadata(releaseId, discogs),
  onSuccess: async (files) => {
    appliedNote.value =
      files > 0
        ? `Metadata applied · retagged ${String(files)} ${files === 1 ? "file" : "files"}.`
        : "Metadata applied. The file will be tagged when it is written to the library.";
    picking.value = false;
    alternatives.value = [];
    searchedAlternatives.value = false;
    await release.refetch();
    await client.invalidateQueries({ queryKey: releaseKeys.lists() });
  },
});
const appliedNote = ref<string | null>(null);

/**
 * An "Other" release that never got a Discogs link gets one attempt at finding it, without waiting to be asked.
 * The matches are shown, not applied: a single track is often enough to search by but not enough to be sure of the
 * pressing, and only the user can say "this one".
 */
const lookedForDiscogs = ref(false);
watch(
  view,
  (current) => {
    if (lookedForDiscogs.value || current === undefined) {
      return;
    }
    if (current.release.scope !== "other" || current.discogsUrl !== null) {
      return;
    }
    const words = `${current.release.artist} ${current.release.title}`.trim();
    if (words.length < 3) {
      return;
    }
    lookedForDiscogs.value = true;
    alternativesFor.value = words;
    // The search runs now so the button can say how many matches there are; the list opens only when asked.
    searchAlternatives.mutate();
  },
  { immediate: true },
);

/** "Hunt" is the release-level action: one release search, which then fills the gaps with track searches. */
const huntLine = computed(() => {
  const current = view.value;
  if (!current) {
    return undefined;
  }
  if (current.release.hunting) {
    return `Hunting ${String(selection.count.value)} missing ${selection.count.value === 1 ? "track" : "tracks"}.`;
  }
  return undefined;
});
</script>

<template>
  <section
    class="release"
    :aria-labelledby="view ? 'release-title' : undefined"
    :aria-label="view ? undefined : 'Release'"
    :aria-busy="release.isPending.value"
  >
    <div class="back">
      <UiButton variant="plain" size="sm" icon="chevron-left" @click="backToLibrary"
        >Back to Library</UiButton
      >
    </div>
    <UiSkeleton v-if="release.isPending.value" shape="text" :lines="6" />
    <UiEmptyState
      v-else-if="release.isError.value"
      icon="alert"
      role="alert"
      title="Could not load this release"
      body="The app's store did not answer. Restart the app; if it happens again, the log says why."
    />
    <UiEmptyState
      v-else-if="!view"
      icon="album"
      title="This release is not in the library"
      body="It may have been removed since this page was opened."
    />
    <template v-else>
      <UiPageHeader :title="view.release.title" title-id="release-title">
        <template #leading>
          <UiCover
            :url="view.coverUrl ?? view.release.thumbUrl"
            size="lg"
            :alt="`Cover of ${view.release.title}`"
          />
        </template>
        <template #status>
          <UiPill :tone="releaseState(view.release).tone">
            {{ releaseState(view.release).label }}
          </UiPill>
        </template>
        <template #actions>
          <UiButton
            v-if="skipped"
            variant="primary"
            icon="crosshair"
            :busy="unskip.isPending.value"
            @click="unskip.mutate()"
            >Unskip & hunt</UiButton
          >
          <UiButton
            v-else-if="huntable && !view.release.hunting"
            variant="primary"
            icon="crosshair"
            :busy="huntBusy"
            @click="toggleHunt(true)"
            >Hunt</UiButton
          >
          <UiButton
            v-if="view.release.hunting && view.tracks.some((track) => track.wanted && !track.filed)"
            :busy="huntMissing.isPending.value"
            icon="crosshair"
            @click="huntMissing.mutate()"
            >Hunt missing now</UiButton
          >
          <UiButton
            v-if="!skipped && huntable"
            variant="plain"
            :busy="skip.isPending.value"
            @click="skip.mutate()"
            >Skip</UiButton
          >
          <UiButton
            v-if="view.activeTransfers.length > 0"
            icon="x-circle"
            :busy="cancelTransfers.isPending.value"
            @click="cancelTransfers.mutate()"
            >Cancel downloads</UiButton
          >
          <UiButton v-if="view.candidates.length > 0" icon="list" @click="openReleaseSources"
            >Review sources</UiButton
          >
          <UiButton
            v-if="canDownload"
            variant="primary"
            icon="download"
            :busy="downloadBusy"
            @click="queueDownload"
            >Download found</UiButton
          >
          <UiButton v-if="view.tracks.some((track) => track.filed)" @click="checkFiles">Check files</UiButton>
          <UiButton v-if="view.discogsUrl" icon="link" @click="openOnDiscogs(view.discogsUrl)"
            >Open on Discogs</UiButton
          >
        </template>
      </UiPageHeader>
      <p v-if="openError" role="alert">{{ openError }}</p>
      <p v-if="huntError" role="alert">{{ huntError }}</p>
      <p v-if="huntMissing.error.value" role="alert">
        {{ errorMessage(huntMissing.error.value) }}
      </p>
      <p v-if="skip.error.value" role="alert">{{ errorMessage(skip.error.value) }}</p>
      <p v-if="unskip.error.value" role="alert">{{ errorMessage(unskip.error.value) }}</p>
      <p v-if="downloadError" role="alert">{{ downloadError }}</p>
      <p v-if="downloadOne.error.value" role="alert">
        {{ errorMessage(downloadOne.error.value) }}
      </p>
      <p v-if="cancelTransfers.error.value" role="alert">
        {{ errorMessage(cancelTransfers.error.value) }}
      </p>
      <p v-if="searchLine" role="status">{{ searchLine }}</p>

      <template v-if="view.release.scope === 'other'">
        <section class="repick" aria-labelledby="repick-title">
          <h2 id="repick-title">
            {{ view.discogsUrl ? "Not the release you meant?" : "Enrich with Discogs" }}
          </h2>
          <p v-if="view.discogsUrl" class="note">
            Search Discogs again and pick another pressing. Tracks you already filed stay filed.
          </p>
          <p v-else class="note">
            This release has no Discogs link yet. Enrich uses a match's artist, album, cover, year and track
            names on your file; nothing else is downloaded or hunted.
          </p>
          <template v-if="!picking">
            <div>
              <UiButton
                size="sm"
                icon="search"
                :disabled="searchAlternatives.isPending.value"
                @click="openPicker"
                >{{
                  searchAlternatives.isPending.value
                    ? "Finding on Discogs…"
                    : view.discogsUrl
                      ? "Pick another release"
                      : alternatives.length > 0
                        ? `Enrich (${String(alternatives.length)})`
                        : "Enrich"
                }}</UiButton
              >
            </div>
          </template>
          <template v-else>
            <form class="repick-form" @submit.prevent="searchAlternatives.mutate()">
              <UiTextField
                v-model="alternativesFor"
                class="words"
                label="Artist and title"
                size="sm"
                placeholder="Broadcast Work and Non Work"
              />
              <UiButton
                type="submit"
                size="sm"
                variant="primary"
                :busy="searchAlternatives.isPending.value"
                :disabled="alternativesFor.trim() === ''"
                >Search</UiButton
              >
              <UiButton size="sm" :disabled="searchAlternatives.isPending.value" @click="picking = false"
                >Cancel</UiButton
              >
            </form>
            <p v-if="alternatives.length === 0 && searchedAlternatives" class="note">
              Nothing found. Try fewer words, or the artist's name on its own.
            </p>
            <ul v-else-if="alternatives.length > 0" class="alternatives" aria-label="Other releases">
              <li v-for="match in alternatives" :key="match.discogs" class="alternative">
                <span class="rec">
                  <span class="rec-title"
                    ><strong>{{ match.artist }}</strong> — {{ match.title }}</span
                  >
                  <span class="rec-meta">{{
                    [match.year, match.label, match.format].filter(Boolean).join(" · ")
                  }}</span>
                </span>
                <UiButton
                  v-if="view.discogsUrl"
                  size="sm"
                  :busy="repick.isPending.value"
                  :disabled="repick.isPending.value"
                  @click="repick.mutate(match.discogs)"
                  >This one</UiButton
                >
                <UiButton
                  v-else
                  size="sm"
                  :busy="applyMetadata.isPending.value"
                  :disabled="applyMetadata.isPending.value"
                  @click="applyMetadata.mutate(match.discogs)"
                  >Use metadata</UiButton
                >
              </li>
            </ul>
          </template>
          <p v-if="repickError" role="alert">{{ repickError }}</p>
          <p v-if="appliedNote" class="note" role="status">{{ appliedNote }}</p>
        </section>
      </template>
      <template v-if="view.activeTransfers.length > 0">
        <h2 id="transfers-title">Active transfers</h2>
        <ul class="transfers" aria-labelledby="transfers-title">
          <li v-for="transfer in view.activeTransfers" :key="`${transfer.position}-${transfer.peer}`">
            {{ transferLine(transfer) }}
          </li>
        </ul>
      </template>
      <dl class="details">
        <template v-for="detail in details" :key="detail.term">
          <dt>{{ detail.term }}</dt>
          <dd>{{ detail.value }}</dd>
        </template>
      </dl>
      <h2 id="tracklist-title">Tracklist</h2>
      <p v-if="view.tracks.length === 0">
        {{
          view.release.status === "no_tracks"
            ? "Discogs lists no tracks for this release, or the tracklist hasn't been fetched yet."
            : "No tracks."
        }}
      </p>
      <template v-else>
        <!-- The gap band: one place for what the release is still after, in P8's terms. -->
        <div v-if="selection.count.value > 0" class="gap-band" role="group" aria-label="Missing tracks">
          <p class="gap-line">
            <strong>{{ String(selection.count.value) }}</strong>
            {{ selection.count.value === 1 ? "track is" : "tracks are" }} still missing.
            <span v-if="huntLine" class="muted">{{ huntLine }}</span>
          </p>
          <div class="gap-actions">
            <UiButton v-if="selection.count.value > 1" variant="plain" size="sm" @click="selection.toggleAll">
              {{ selection.allPicked.value ? "Clear selection" : "Select missing" }}
            </UiButton>
            <UiButton
              v-if="selection.pickedCount.value > 0"
              variant="primary"
              size="sm"
              icon="download"
              :busy="queuePickedBusy"
              @click="queuePicked.mutate()"
            >
              Download {{ String(selection.pickedCount.value) }} selected
            </UiButton>
          </div>
        </div>
        <p v-if="queuePicked.error.value" role="alert">
          {{ errorMessage(queuePicked.error.value) }}
        </p>
        <div class="tracklist-head small muted" aria-hidden="true">
          <span class="pick" />
          <span class="position">#</span>
          <span class="title">Track</span>
          <span class="state">State</span>
          <span class="source">File or source</span>
          <span class="length">Length</span>
          <span class="row-actions" />
        </div>
        <ul class="tracklist" aria-labelledby="tracklist-title">
          <li
            v-for="(track, index) in view.tracks"
            :key="track.position"
            :class="{ 'is-filed': track.filed, 'is-unwanted': !track.wanted }"
          >
            <span class="pick">
              <UiCheckbox
                v-if="track.wanted && !track.filed"
                :model-value="selection.isPicked(track.position)"
                :label="`Queue ${track.title}`"
                hide-label
                @update:model-value="selection.toggle(track.position)"
              />
            </span>
            <span class="position muted">{{ track.position }}</span>
            <span class="title" :title="track.title">{{ track.title }}</span>
            <span
              class="state"
              :title="trackState(track, index, view.candidates, view.activeTransfers).label"
            >
              <UiPill :tone="trackState(track, index, view.candidates, view.activeTransfers).tone">{{
                trackState(track, index, view.candidates, view.activeTransfers).label
              }}</UiPill>
            </span>
            <button
              v-if="hasSource(index) && track.wanted && !track.filed"
              class="source source-link muted small"
              :aria-label="`Sources for ${track.position}`"
              @click="openTrackSources(index, track.position)"
            >
              {{ trackSource(track) }}
            </button>
            <span v-else class="source muted small">{{ trackSource(track) }}</span>
            <span class="length muted small">{{ duration(track) }}</span>
            <span class="row-actions">
              <UiButton
                v-if="hasSource(index) && track.wanted && !track.filed"
                size="sm"
                icon="download"
                :busy="downloadingTrack === track.position"
                @click="downloadOne.mutate(track.position)"
                >Download</UiButton
              >
              <UiButton
                v-else-if="canSearchNow(track)"
                variant="plain"
                size="sm"
                icon="search"
                :busy="searchingNow === track.position"
                @click="searchNow(track.position)"
                >Search now</UiButton
              >
            </span>
          </li>
        </ul>
      </template>
      <template v-if="view.timeline.length > 0">
        <h2 id="timeline-title">Timeline</h2>
        <ol class="timeline" aria-labelledby="timeline-title">
          <li v-for="(row, index) in view.timeline" :key="`${String(row.at)}-${String(index)}`">
            <time class="at">{{ when(row.at) }}</time>
            <span class="what">
              <template v-if="row.kind === 'compacted'">
                {{ row.attempts }} attempts · {{ row.line }}
              </template>
              <template v-else>{{ row.line }}</template>
            </span>
          </li>
        </ol>
      </template>
      <ReleaseFailures v-if="view.failures.length > 0" :failures="view.failures" />
      <SourcesPanel
        :open="sourcesOpen"
        :scope="sourcesScope"
        :tracks="view.tracks"
        :candidates="view.candidates"
        :contested="view.contested"
        :comparison="view.comparison"
        :busy-track="downloadingTrack"
        @close="sourcesOpen = false"
        @download-track="(position) => downloadOne.mutate(position)"
        @download-all="queueDownload"
      />
      <!-- Where the button lives is a later rework; the action belongs here for now, below everything it forgets. -->
      <RemoveRelease
        :release-id="releaseId"
        :line="`${view.release.artist} — ${view.release.title}`"
        @removed="backToLibrary"
      />
    </template>
  </section>
</template>

<style scoped>
.release {
  display: grid;
  gap: var(--space-lg);
}

.back {
  display: flex;
  padding-block-start: var(--space-md);
}

/* The re-pick block: a small panel, since it is an aside to the release rather than part of it. */
.repick {
  display: grid;
  gap: var(--space-sm);
  padding: var(--space-md);
  border: var(--border-hairline) solid var(--color-hairline);
  border-radius: var(--radius-md);
  background-color: var(--color-panel);
}

.repick h2 {
  margin: 0;
  font-size: var(--font-size-title-3);
  line-height: var(--line-height-title-3);
  font-weight: var(--font-weight-medium);
}

.repick .note {
  margin: 0;
  font-size: var(--font-size-callout);
  color: var(--color-fg-3);
}

.repick-form {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: var(--space-sm);
}

/* The words fill the panel's width, so Search and Cancel sit at its right edge rather than under the search box. */
.words {
  flex: 1 1 240px;
}

.alternatives {
  display: grid;
  gap: var(--space-2xs);
  margin: 0;
  padding: 0;
  list-style: none;
  font-size: var(--font-size-callout);
}

/* A class rather than `.alternatives li`: the tracklist and timeline also style `li` in this file, and an element
   selector here would out-rank them by source order alone. */
.alternative {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-md);
  padding-block: var(--space-2xs);
}

.alternative + .alternative {
  border-block-start: var(--border-hairline) solid var(--color-hairline);
}

.rec {
  display: grid;
  gap: var(--space-2xs);
  min-width: 0;
}

.rec-title,
.rec-meta {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rec-meta {
  color: var(--color-fg-3);
}

.details {
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: var(--space-xs) var(--space-xl);
}

/* The tracklist keeps today's row grammar: a fixed column grid, one line per track, actions at the end. */
.tracklist-head,
.tracklist li {
  display: grid;
  grid-template-columns: var(--size-icon-md) 3.5rem minmax(0, 1fr) 12rem minmax(9rem, 12rem) 3.5rem 7rem;
  align-items: center;
  gap: var(--space-md);
}

/* The timeline: one line per entry, oldest runs already compacted by the store, in a fixed-height box so a release
   with hundreds of attempts doesn't push the rest of the page away. It scrolls on its own. */
.timeline {
  max-height: 16rem;
  margin: 0;
  padding: 0;
  padding-inline-end: var(--space-sm);
  overflow-y: auto;
  overscroll-behavior: contain;
  list-style: none;
}

.timeline li {
  display: grid;
  grid-template-columns: 9rem minmax(0, 1fr);
  gap: var(--space-md);
  padding-block: var(--space-2xs);
  font-size: var(--font-size-callout);
}

.timeline .at {
  color: var(--color-fg-3);
  font-variant-numeric: tabular-nums;
}

.timeline .what {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* The gap band sits where the old action bands did: above the rows, quiet until something is picked. */
.gap-band {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-md);
  padding-block: var(--space-sm);
}

.gap-line {
  margin: 0;
  font-size: var(--font-size-callout);
}

.gap-actions {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
}

.tracklist .pick {
  display: flex;
  align-items: center;
  justify-content: center;
}

/* A long retry sentence must not paint over the source column. The cell clips, and the full sentence is its title. */
.tracklist .state {
  min-width: 0;
  overflow: hidden;
}

.tracklist .state :deep(.pill) {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tracklist {
  margin: 0;
  padding: 0;
  list-style: none;
}

.tracklist li {
  min-height: var(--size-row);
  border-block-end: 1px solid var(--color-line);
}

.tracklist li.is-unwanted {
  opacity: var(--opacity-dimmed);
}

.tracklist .title,
.tracklist .source {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.tracklist .source-link {
  padding: 0;
  border: 0;
  background: none;
  text-align: start;
  text-decoration: underline;
  text-decoration-color: var(--color-hairline);
  text-underline-offset: 0.2em;
  cursor: pointer;
}

.tracklist .source-link:hover {
  color: var(--color-fg);
  text-decoration-color: var(--color-fg);
}

.tracklist .position,
.tracklist .length {
  font-variant-numeric: tabular-nums;
}

.tracklist .row-actions {
  display: flex;
  justify-content: flex-end;
  padding-inline-end: var(--space-xs);
}

.transfers {
  margin: 0;
  padding-inline-start: var(--space-xl);
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
}
</style>
