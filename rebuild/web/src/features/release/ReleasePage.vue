<script setup lang="ts">
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed, ref, watch } from "vue";
import { useRouter } from "vue-router";

import { lastListLink } from "@/app/list-memory";
import { engineStatusQuery, releaseKeys } from "@/app/queries";
import {
  commands,
  errorMessage,
  openInBrowser,
  type MatchDto,
  type PickDto,
  type TrackPickDto,
} from "@/shared/ipc";
import { releaseState } from "@/shared/release-status";
import UiButton from "@/shared/ui/UiButton.vue";
import UiCover from "@/shared/ui/UiCover.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import type { IconName } from "@/shared/ui/icons";
import UiPill from "@/shared/ui/UiPill.vue";
import UiSkeleton from "@/shared/ui/UiSkeleton.vue";
import UiTextField from "@/shared/ui/UiTextField.vue";

import HistorySection from "./HistorySection.vue";
import ReleaseCoverage from "./ReleaseCoverage.vue";
import ReleaseSourcesPane from "./ReleaseSourcesPane.vue";
import ReleaseTracklist from "./ReleaseTracklist.vue";
import type { SourceScope } from "./source-scope";
import { primaryAction } from "./release-action";
import { belowFloorPicks } from "./take-anyway";

const { releaseId } = defineProps<{ releaseId: number }>();

const router = useRouter();
const client = useQueryClient();

const release = useQuery({
  queryKey: computed(() => releaseKeys.detail(releaseId)),
  queryFn: ({ queryKey }) => commands.getRelease(queryKey[2]),
});

const view = computed(() => release.data.value ?? undefined);
const engine = useQuery(engineStatusQuery);

const hunt = useMutation({ mutationFn: () => commands.huntRelease(releaseId) });
const stopHunt = useMutation({ mutationFn: () => commands.stopHunt(releaseId) });
const skip = useMutation({ mutationFn: () => commands.skipRelease(releaseId) });
const unskip = useMutation({ mutationFn: () => commands.unskipRelease(releaseId) });
const cancel = useMutation({ mutationFn: () => commands.cancelTransfers(releaseId) });

/** Every download on this page is the picks it showed; the engine validates them, never re-plans around them. */
const queue = useMutation({
  mutationFn: (input: { picks: PickDto[]; wholeRelease: boolean }) =>
    commands.downloadPicks(releaseId, input.picks, input.wholeRelease),
});

/** Stays busy until the notice refetch shows the transfer, so the button cannot be clicked twice. */
const downloadAwaitingNotice = ref(false);
const downloadingTrack = ref<string | null>(null);

watch(
  () => view.value?.activeTransfers ?? [],
  (transfers) => {
    if (downloadAwaitingNotice.value && transfers.length > 0) {
      downloadAwaitingNotice.value = false;
    }
    if (downloadingTrack.value !== null && transfers.some((t) => t.position === downloadingTrack.value)) {
      downloadingTrack.value = null;
    }
  },
);

const toPick = (pick: TrackPickDto): PickDto => ({
  position: pick.position,
  peer: pick.peer,
  remotePath: pick.remotePath,
});

const queuePicks = (picks: PickDto[], wholeRelease: boolean, one?: string) => {
  if (picks.length === 0) {
    return;
  }
  if (one) {
    downloadingTrack.value = one;
  } else {
    downloadAwaitingNotice.value = true;
  }
  queue.mutate(
    { picks, wholeRelease },
    {
      onError: () => {
        downloadingTrack.value = null;
        downloadAwaitingNotice.value = false;
      },
    },
  );
};

const downloadAll = () => {
  const picks = view.value?.plan.picks ?? [];
  queuePicks(picks.map(toPick), true);
};

const downloadPick = (pick: TrackPickDto) => {
  queuePicks([toPick(pick)], false, pick.position);
};

const takeAnyway = (picks: PickDto[]) => {
  queuePicks(picks, false, picks[0]?.position);
};

const takeAllAnyway = () => {
  if (view.value) {
    queuePicks(belowFloorPicks(view.value), true);
  }
};

/** Force the next search for every missing track, without waiting for its ladder. */
const huntMissing = useMutation({
  mutationFn: async () => {
    const missing = view.value?.tracks.filter((track) => track.wanted && !track.filed) ?? [];
    for (const track of missing) {
      await commands.searchTrackNow(releaseId, track.position);
    }
  },
});

const skipped = computed(() => view.value?.release.status === "nothing_wanted");
const hunting = computed(() => view.value?.release.hunting ?? false);

/** The pill says what the release is doing now: a hunt outranks "sources found". */
const pageState = computed(() => {
  const current = view.value;
  if (!current) {
    return { label: "", tone: "neutral" as const };
  }
  if (
    current.release.hunting &&
    (current.release.status === "candidates_found" || current.release.status === "not_hunted")
  ) {
    return { label: "Hunting", tone: "info" as const };
  }
  return releaseState(current.release);
});
const belowFloorCount = computed(
  () => view.value?.plan.leftOut.filter((left) => left.why === "below_floor").length ?? 0,
);

const primary = computed(() =>
  view.value
    ? primaryAction({
        release: view.value.release,
        tracks: view.value.tracks,
        plan: view.value.plan,
        activeTransfers: view.value.activeTransfers,
      })
    : { kind: "none" as const, label: "" },
);

const primaryIcon = computed<IconName>(() => {
  switch (primary.value.kind) {
    case "hunt":
    case "hunt-missing":
    case "unskip":
      return "crosshair";
    case "download":
    case "take-anyway":
      return "download";
    case "cancel":
      return "x-circle";
    case "none":
      return "download";
    default: {
      const unhandled: never = primary.value.kind;
      return unhandled;
    }
  }
});

const primaryBusy = computed(() => {
  switch (primary.value.kind) {
    case "hunt":
      return hunt.isPending.value;
    case "hunt-missing":
      return huntMissing.isPending.value;
    case "download":
      return queue.isPending.value || downloadAwaitingNotice.value;
    case "take-anyway":
      return queue.isPending.value;
    case "cancel":
      return cancel.isPending.value;
    case "unskip":
      return unskip.isPending.value;
    case "none":
      return false;
    default: {
      const unhandled: never = primary.value.kind;
      return unhandled;
    }
  }
});

const runPrimary = () => {
  switch (primary.value.kind) {
    case "hunt":
      hunt.mutate();
      break;
    case "hunt-missing":
      huntMissing.mutate();
      break;
    case "download":
      downloadAll();
      break;
    case "take-anyway":
      takeAllAnyway();
      break;
    case "cancel":
      cancel.mutate();
      break;
    case "unskip":
      unskip.mutate();
      break;
    case "none":
      break;
    default: {
      const unhandled: never = primary.value.kind;
      return unhandled;
    }
  }
};

const menuOpen = ref(false);

/** A running or waiting search is the page's current work: it sits beside the action it will feed. */
const activityLine = computed(() => {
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
      return undefined;
    default: {
      const unhandled: never = current.release.search;
      return unhandled;
    }
  }
});

/** The last search, anchored in the sources card: when it ran and what it asked for. History has the counts. */
const lastSearchMeta = computed(() => {
  const search = view.value?.lastSearch;
  if (!search) {
    return undefined;
  }
  const when = new Date(search.at ?? Date.now()).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
  return `Last search ${when} · “${search.query}”`;
});

/** What the actions panel says when one action would not fit: a sentence, not an empty card. */
const noPrimaryLine = computed(() =>
  view.value?.release.status === "no_tracks" ? "No tracklist to hunt yet." : "Nothing left to download.",
);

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

const checkFiles = () => {
  void router.push({ name: "library-health", query: { release: String(releaseId) } });
};

const remove = useMutation({ mutationFn: () => commands.removeRelease(releaseId) });

const confirmRemove = () => {
  const current = view.value;
  if (!current) {
    return;
  }
  const line = `${current.release.artist} — ${current.release.title}`;
  const confirmed = window.confirm(
    `Remove “${line}” from the app?\n\n` +
      "Its tracklist, sources and timeline are deleted. Files already filed stay on disk.",
  );
  if (confirmed) {
    remove.mutate(undefined, {
      onSuccess: () => {
        backToLibrary();
      },
    });
  }
};

const details = computed(() => {
  const current = view.value;
  if (!current) {
    return [];
  }
  return [
    { term: "Year", value: current.release.year?.toString() },
    { term: "Label", value: current.label },
    { term: "Catalog number", value: current.catalogNumber },
    { term: "Format", value: current.format },
    { term: "Genres", value: current.genres.join(", ") },
    { term: "Styles", value: current.styles.join(", ") },
  ].filter((detail): detail is { term: string; value: string } => Boolean(detail.value));
});

/** One sheet for both questions: a track's sources, or the whole release's coverage. */
const sourcesOpen = ref(false);
const sourcesScope = ref<SourceScope>({ kind: "release" });

const openReleaseSources = () => {
  sourcesScope.value = { kind: "release" };
  sourcesOpen.value = true;
};
const openTrackSources = (index: number, position: string) => {
  sourcesScope.value = { kind: "track", index, position };
  sourcesOpen.value = true;
};

/** The pane composes the picks (plan + overrides) and sends them whole; the page only queues them. */
const downloadFromPane = (picks: PickDto[], wholeRelease: boolean) => {
  queuePicks(picks, wholeRelease);
};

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
  const current = view.value;
  if (!current) {
    return;
  }
  picking.value = true;
  alternativesFor.value = `${current.release.artist} ${current.release.title}`.trim();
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
    if (opened !== releaseId) {
      await router.push({ name: "release", params: { id: opened } });
      return;
    }
    await release.refetch();
  },
});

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

const repickError = computed(() => {
  const failure = applyMetadata.error.value ?? repick.error.value ?? searchAlternatives.error.value;
  return failure ? errorMessage(failure) : undefined;
});

const errors = computed(() =>
  [
    openError.value,
    hunt.error.value ? errorMessage(hunt.error.value) : undefined,
    stopHunt.error.value ? errorMessage(stopHunt.error.value) : undefined,
    skip.error.value ? errorMessage(skip.error.value) : undefined,
    unskip.error.value ? errorMessage(unskip.error.value) : undefined,
    cancel.error.value ? errorMessage(cancel.error.value) : undefined,
    queue.error.value ? errorMessage(queue.error.value) : undefined,
    huntMissing.error.value ? errorMessage(huntMissing.error.value) : undefined,
    remove.error.value ? errorMessage(remove.error.value) : undefined,
  ].filter((message): message is string => message !== undefined),
);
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
    <div v-if="release.isPending.value" class="sheet">
      <div class="card"><UiSkeleton shape="row" :lines="3" /></div>
      <div class="card"><UiSkeleton shape="row" :lines="1" /></div>
    </div>
    <UiEmptyState
      v-else-if="release.isError.value && !view"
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
      <div class="sheet">
        <article class="card identity" aria-labelledby="release-title">
          <div class="identity-head">
            <UiCover
              :url="view.coverUrl ?? view.release.thumbUrl"
              size="lg"
              :alt="`Cover of ${view.release.title}`"
            />
            <div class="identity-text">
              <h1 id="release-title" class="title">{{ view.release.title }}</h1>
              <UiPill :tone="pageState.tone">{{ pageState.label }}</UiPill>
            </div>
          </div>
          <div class="facts-col">
            <p class="artist">{{ view.release.artist }}</p>
            <dl v-if="details.length > 0" class="facts">
              <template v-for="detail in details" :key="detail.term">
                <dt>{{ detail.term }}</dt>
                <dd>{{ detail.value }}</dd>
              </template>
            </dl>
          </div>
        </article>

        <aside class="card actions" aria-label="Actions">
          <UiButton
            v-if="primary.kind !== 'none'"
            class="primary"
            variant="primary"
            :icon="primaryIcon"
            :busy="primaryBusy"
            @click="runPrimary"
          >
            {{ primary.label }}
          </UiButton>
          <p v-else class="quiet">{{ noPrimaryLine }}</p>
          <div class="more" @keydown.esc="menuOpen = false">
            <UiButton
              variant="plain"
              icon="chevron-down"
              :aria-expanded="menuOpen"
              @click="menuOpen = !menuOpen"
            >
              More
            </UiButton>
            <div v-if="menuOpen" class="menu-scrim" @click="menuOpen = false" />
            <div v-if="menuOpen" class="menu">
              <UiButton
                v-if="!hunting && !skipped"
                variant="plain"
                size="sm"
                icon="crosshair"
                @click="
                  hunt.mutate();
                  menuOpen = false;
                "
              >
                Hunt
              </UiButton>
              <UiButton
                v-if="hunting"
                variant="plain"
                size="sm"
                icon="crosshair"
                @click="
                  huntMissing.mutate();
                  menuOpen = false;
                "
              >
                Hunt missing now
              </UiButton>
              <UiButton
                v-if="hunting"
                variant="plain"
                size="sm"
                @click="
                  stopHunt.mutate();
                  menuOpen = false;
                "
              >
                Stop hunting
              </UiButton>
              <UiButton
                v-if="!skipped"
                variant="plain"
                size="sm"
                @click="
                  skip.mutate();
                  menuOpen = false;
                "
              >
                Skip
              </UiButton>
              <UiButton
                v-if="view.activeTransfers.length > 0"
                variant="plain"
                size="sm"
                icon="x-circle"
                @click="
                  cancel.mutate();
                  menuOpen = false;
                "
              >
                Cancel downloads
              </UiButton>
              <UiButton
                v-if="belowFloorCount > 0"
                variant="plain"
                size="sm"
                @click="
                  takeAllAnyway();
                  menuOpen = false;
                "
              >
                Take anyway
              </UiButton>
              <UiButton
                v-if="view.tracks.some((track) => track.filed)"
                variant="plain"
                size="sm"
                @click="
                  checkFiles();
                  menuOpen = false;
                "
              >
                Check files
              </UiButton>
              <UiButton
                v-if="view.release.scope === 'other'"
                variant="plain"
                size="sm"
                icon="search"
                @click="
                  openPicker();
                  menuOpen = false;
                "
              >
                {{ view.discogsUrl ? "Not the release you meant?" : "Enrich with Discogs" }}
              </UiButton>
              <UiButton
                v-if="view.discogsUrl"
                variant="plain"
                size="sm"
                icon="link"
                @click="
                  openOnDiscogs(view.discogsUrl);
                  menuOpen = false;
                "
              >
                Open on Discogs
              </UiButton>
              <UiButton
                variant="danger"
                size="sm"
                icon="x-circle"
                @click="
                  confirmRemove();
                  menuOpen = false;
                "
              >
                Remove from the app
              </UiButton>
            </div>
          </div>
          <p v-if="activityLine" class="activity">
            <span class="activity-dot" aria-hidden="true" />
            {{ activityLine }}
          </p>
          <p v-for="message in errors" :key="message" class="error" role="alert">{{ message }}</p>
        </aside>
      </div>

      <ReleaseCoverage
        v-if="
          view.tracks.length > 0 && (view.candidates.length > 0 || view.tracks.some((track) => track.wanted))
        "
        :release="view.release"
        :tracks="view.tracks"
        :candidates="view.candidates"
        :plan="view.plan"
        :meta="lastSearchMeta"
        @open="openReleaseSources"
      />

      <div v-if="picking" class="repick" aria-labelledby="repick-title">
        <h2 id="repick-title">
          {{ view.discogsUrl ? "Not the release you meant?" : "Enrich with Discogs" }}
        </h2>
        <p class="note">
          {{
            view.discogsUrl
              ? "Search Discogs again and pick another pressing. Tracks you already filed stay filed."
              : "Enrich uses a match's artist, album, cover, year and track names on your file; nothing else is downloaded or hunted."
          }}
        </p>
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
          >
            Search
          </UiButton>
          <UiButton size="sm" :disabled="searchAlternatives.isPending.value" @click="picking = false">
            Cancel
          </UiButton>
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
            >
              This one
            </UiButton>
            <UiButton
              v-else
              size="sm"
              :busy="applyMetadata.isPending.value"
              :disabled="applyMetadata.isPending.value"
              @click="applyMetadata.mutate(match.discogs)"
            >
              Use metadata
            </UiButton>
          </li>
        </ul>
        <p v-if="repickError" role="alert">{{ repickError }}</p>
        <p v-if="appliedNote" class="note" role="status">{{ appliedNote }}</p>
      </div>

      <ReleaseTracklist
        :view="view"
        :downloading-track="downloadingTrack"
        @download="downloadPick"
        @take-anyway="takeAnyway"
        @open-sources="openTrackSources"
      />

      <HistorySection
        v-if="view.timeline.length > 0 || view.failures.length > 0"
        :timeline="view.timeline"
        :failures="view.failures"
      />

      <!-- Keyed by release: the pane's exclusions and overrides are working state for one release, and a route
           change keeps this component alive, so unkeyed they would follow the user to the next release's A2. -->
      <ReleaseSourcesPane
        :key="view.release.id"
        :open="sourcesOpen"
        :view="view"
        :scope="sourcesScope"
        :busy="queue.isPending.value || downloadAwaitingNotice"
        @close="sourcesOpen = false"
        @download="downloadFromPane"
      />
    </template>
  </section>
</template>

<style scoped>
.release {
  display: grid;
  max-inline-size: 76rem;
  gap: var(--space-xl);
}

/* The identity card and the actions share the top row: half the page each, and the rest of the page below. */
.sheet {
  display: grid;
  grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr);
  align-items: start;
  gap: var(--space-lg);
}

.card {
  display: grid;
  gap: var(--space-md);
  min-width: 0;
  padding: var(--space-lg);
  border: var(--border-hairline) solid var(--color-hairline);
  border-radius: var(--radius-md);
  background-color: var(--color-panel);
}

/* Image and title on the left, artist through styles on the right. */
.identity {
  grid-template-columns: minmax(0, 1fr) minmax(19rem, 0.9fr);
  align-items: center;
  column-gap: var(--space-2xl);
}

.identity-head {
  display: flex;
  align-items: center;
  gap: var(--space-md);
  min-width: 0;
}

.identity-text {
  display: grid;
  gap: var(--space-xs);
  justify-items: start;
  min-width: 0;
}

.title {
  margin: 0;
  font-size: var(--font-size-title-1);
  line-height: var(--line-height-title-1);
  font-weight: var(--font-weight-semibold);
  overflow-wrap: anywhere;
}

.facts-col {
  display: grid;
  gap: var(--space-sm);
  min-width: 0;
}

.artist {
  margin: 0;
  font-size: var(--font-size-title-2);
  line-height: var(--line-height-title-2);
  font-weight: var(--font-weight-medium);
}

.facts {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  align-content: start;
  gap: var(--space-2xs) var(--space-xl);
  margin: 0;
  font-size: var(--font-size-body);
  line-height: var(--line-height-body);
}

.facts dt {
  color: var(--color-fg-2);
}

.facts dd {
  margin: 0;
  min-width: 0;
  overflow-wrap: anywhere;
}

.actions {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
}

.actions .primary {
  width: 100%;
}

.quiet {
  margin: 0;
  font-size: var(--font-size-body);
  color: var(--color-fg-2);
}

.activity {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  margin: 0;
  font-size: var(--font-size-callout);
  color: var(--color-fg-2);
}

.activity-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: var(--radius-pill);
  background-color: var(--color-accent);
}

.error {
  margin: 0;
  font-size: var(--font-size-callout);
  color: var(--color-bad);
}

/* One column when half a page each would be too narrow for the facts. */
@media (width <= 1100px) {
  .sheet,
  .identity {
    grid-template-columns: minmax(0, 1fr);
  }
}

.back {
  display: flex;
  padding-block-start: var(--space-md);
}

/* The secondary actions sit in a menu under one button: the header has one action, not nine. */
.more {
  position: relative;
}

/* The menu row is as wide as its button, not the card. */
.actions .more {
  align-self: start;
}

.menu-scrim {
  position: fixed;
  inset: 0;
  z-index: var(--z-overlay);
}

.menu {
  position: absolute;
  z-index: calc(var(--z-overlay) + 1);
  inset-block-start: calc(100% + var(--space-xs));
  inset-inline-end: 0;
  display: grid;
  min-width: 14rem;
  padding: var(--space-2xs);
  border: var(--border-hairline) solid var(--color-hairline);
  border-radius: var(--radius-md);
  background-color: var(--color-panel);
  box-shadow: var(--shadow-overlay);
}

.menu :deep(button) {
  justify-content: flex-start;
  width: 100%;
}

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
</style>
