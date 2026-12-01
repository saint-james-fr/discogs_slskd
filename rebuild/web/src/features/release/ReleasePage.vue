<script setup lang="ts">
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed, ref, watch } from "vue";
import { useRouter } from "vue-router";

import { lastListLink } from "@/app/list-memory";
import { engineStatusQuery, releaseKeys, useQualityBands } from "@/app/queries";
import { tierOfFile } from "@/shared/quality-tier";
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
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import type { IconName } from "@/shared/ui/icons";
import UiIcon from "@/shared/ui/UiIcon.vue";
import UiSkeleton from "@/shared/ui/UiSkeleton.vue";
import UiTextField from "@/shared/ui/UiTextField.vue";

import { fileQuality } from "./file-quality";
import HistorySection from "./HistorySection.vue";
import ReleaseHero from "./ReleaseHero.vue";
import ReleaseMetrics from "./ReleaseMetrics.vue";
import ReleaseSourcesPanel from "./ReleaseSourcesPanel.vue";
import ReleaseSourcesPane from "./ReleaseSourcesPane.vue";
import ReleaseTracklist from "./ReleaseTracklist.vue";
import type { SourceScope } from "./source-scope";
import { primaryAction } from "./release-action";
import { coverageSummary } from "./coverage-text";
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

/**
 * The card's rows: every action the release can take, in the order a person reaches for them. The primary verb is
 * beside the tracklist instead, because that is the work it acts on; this card is the rest of them, visible rather
 * than folded into a menu.
 */
type ReleaseAction = {
  key: string;
  label: string;
  icon: IconName;
  danger?: boolean;
  run: () => void;
};

const actions = computed((): ReleaseAction[] => {
  const current = view.value;
  if (!current) {
    return [];
  }
  const list: ReleaseAction[] = [];
  const missing = current.tracks.filter((track) => track.wanted && !track.filed).length;
  if (!hunting.value && !skipped.value && missing > 0) {
    list.push({
      key: "hunt",
      label: "Hunt",
      icon: "crosshair",
      run: () => {
        hunt.mutate();
      },
    });
  }
  if (hunting.value && missing > 0) {
    list.push({
      key: "hunt-missing",
      label: "Hunt missing now",
      icon: "crosshair",
      run: () => {
        huntMissing.mutate();
      },
    });
    list.push({
      key: "stop",
      label: "Stop hunting",
      icon: "minus-circle",
      run: () => {
        stopHunt.mutate();
      },
    });
  }
  if (!skipped.value) {
    list.push({
      key: "skip",
      label: "Skip",
      icon: "x",
      run: () => {
        skip.mutate();
      },
    });
  }
  if (current.activeTransfers.length > 0) {
    list.push({
      key: "cancel",
      label: "Cancel downloads",
      icon: "x-circle",
      run: () => {
        cancel.mutate();
      },
    });
  }
  if (belowFloorCount.value > 0) {
    list.push({ key: "anyway", label: "Take anyway", icon: "download", run: takeAllAnyway });
  }
  if (current.tracks.some((track) => track.filed)) {
    list.push({ key: "check", label: "Check files", icon: "check", run: checkFiles });
  }
  if (current.release.scope === "other") {
    list.push({
      key: "repick",
      label: current.discogsUrl ? "Not the release you meant?" : "Enrich with Discogs",
      icon: "search",
      run: openPicker,
    });
  }
  const url = current.discogsUrl;
  if (url) {
    list.push({
      key: "discogs",
      label: "Open on Discogs",
      icon: "link",
      run: () => {
        void openOnDiscogs(url);
      },
    });
  }
  list.push({
    key: "remove",
    label: "Remove from the app",
    icon: "x-circle",
    danger: true,
    run: confirmRemove,
  });
  // The verb beside the tracklist is not repeated in the card: one action, one place.
  const onPrimary: Record<string, string> = {
    hunt: "hunt",
    "hunt-missing": "hunt-missing",
    "take-anyway": "anyway",
    cancel: "cancel",
  };
  const taken = onPrimary[primary.value.kind];
  return list.filter((action) => action.key !== taken);
});

const quick = computed(() => actions.value.find((action) => action.key === "hunt-missing"));
const menuActions = computed(() => actions.value.filter((action) => action.key !== quick.value?.key));

/** Hunt one track now, from the no-source warning. */
const huntPosition = useMutation({
  mutationFn: (position: string) => commands.searchTrackNow(releaseId, position),
});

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

/** The release as the record describes it: year, label · catalog, format, genres · styles. */
const heroMeta = computed(() => {
  const field = (term: string) => details.value.find((detail) => detail.term === term)?.value;
  const catalogue = [field("Label"), field("Catalog number")].filter(Boolean).join(" · ");
  const mood = [field("Genres"), field("Styles")].filter(Boolean).join(" · ");
  return [field("Year"), catalogue, field("Format"), mood].filter((line): line is string => Boolean(line));
});

const { tierOrder } = useQualityBands();

/** The best file the plan can take: the first pick in the user's own tier order. */
const bestQuality = computed(() => {
  const picks = view.value?.plan.picks ?? [];
  const best = [...picks]
    .map((pick) => ({ file: pick.file, tier: tierOfFile(pick.file) }))
    .sort((left, right) => tierOrder.value.indexOf(left.tier) - tierOrder.value.indexOf(right.tier))[0];
  return best ? fileQuality(best.file) : "—";
});

const summary = computed(() => {
  const current = view.value;
  return current
    ? coverageSummary({
        release: current.release,
        tracks: current.tracks,
        candidates: current.candidates,
        plan: current.plan,
      })
    : undefined;
});

/** The wanted tracks no source holds: the page's one warning, and the row it names. */
const noSource = computed(() => summary.value?.missing ?? []);
const noSourceTitle = computed(() => {
  const position = noSource.value[0];
  return view.value?.tracks.find((track) => track.position === position)?.title;
});

const lastWhen = computed(() => {
  const at = view.value?.lastSearch?.at;
  return at === null || at === undefined
    ? undefined
    : new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short" });
});

const lastWhat = computed(() => {
  const search = view.value?.lastSearch;
  if (!search) {
    return undefined;
  }
  const time = new Date(search.at ?? Date.now()).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
  return `${time} · “${search.query}”`;
});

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
    <div v-if="release.isPending.value" class="pending">
      <UiSkeleton shape="row" :lines="3" />
      <UiSkeleton shape="row" :lines="2" />
      <UiSkeleton shape="row" :lines="4" />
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
      <ReleaseHero
        :view="view"
        :state="pageState"
        :meta="heroMeta"
        :primary="primary"
        :primary-icon="primaryIcon"
        :primary-busy="primaryBusy"
        :quick="quick"
        :menu="menuActions"
        @primary="runPrimary"
      />
      <p v-if="activityLine" class="status-line">
        <span class="status-dot" aria-hidden="true" />
        {{ activityLine }}
      </p>
      <p v-for="message in errors" :key="message" class="error" role="alert">{{ message }}</p>

      <ReleaseMetrics
        :covered="summary?.covered ?? 0"
        :total="summary?.total ?? 0"
        :sources="view.candidates.length"
        :best-quality="bestQuality"
        :last-when="lastWhen"
        :last-what="lastWhat"
      />

      <div v-if="noSource.length > 0" class="alert" role="status">
        <UiIcon class="alert-icon" name="alert" size="sm" aria-hidden="true" />
        <div class="alert-text">
          <p class="alert-title">
            {{
              noSource.length === 1
                ? "One track has no source"
                : `${String(noSource.length)} tracks have no source`
            }}
          </p>
          <p class="alert-body">“{{ noSourceTitle }}” wasn't found on any source yet.</p>
        </div>
        <div class="alert-actions">
          <UiButton
            size="sm"
            icon="search"
            :busy="huntPosition.isPending.value"
            @click="huntPosition.mutate(noSource[0] ?? '')"
          >
            Hunt {{ noSource[0] }}
          </UiButton>
          <UiButton v-if="!skipped" variant="plain" size="sm" @click="skip.mutate()"> Skip release </UiButton>
        </div>
      </div>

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

      <div class="panels">
        <ReleaseSourcesPanel
          :candidates="view.candidates"
          :tracks="view.tracks"
          :missing="noSource"
          @open="openReleaseSources"
        />
        <HistorySection
          v-if="view.timeline.length > 0 || view.failures.length > 0"
          :timeline="view.timeline"
          :failures="view.failures"
        />
      </div>

      <footer class="page-foot">
        <UiButton
          v-if="view.discogsUrl"
          variant="plain"
          size="sm"
          icon="link"
          @click="openOnDiscogs(view.discogsUrl)"
        >
          Open on Discogs
        </UiButton>
        <UiButton variant="danger" size="sm" icon="x-circle" @click="confirmRemove">
          Remove from the library
        </UiButton>
      </footer>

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
  gap: var(--space-xl);
}

/* The page's status lines sit under the hero, inside its rhythm rather than floating over the page. */
.status-line {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  margin: 0;
  font-size: var(--font-size-callout);
  color: var(--color-fg-2);
}

.status-dot {
  flex: none;
  inline-size: 6px;
  block-size: 6px;
  border-radius: var(--radius-pill);
  background-color: var(--color-accent);
}

.error {
  margin: 0;
  font-size: var(--font-size-callout);
  color: var(--color-bad);
}

/* The one warning the page raises: a track no source holds, and the two things to do about it. */
.alert {
  display: flex;
  align-items: center;
  gap: var(--space-md);
  padding: var(--space-md) var(--space-lg);
  border: var(--border-hairline) solid var(--color-warn-line);
  border-radius: var(--radius-md);
  background-color: var(--color-warn-soft);
  color: var(--color-warn);
}

.alert-icon {
  flex: none;
}

.alert-text {
  display: grid;
  gap: var(--space-2xs);
  flex: 1;
  min-width: 0;
}

.alert-title {
  margin: 0;
  font-size: var(--font-size-body);
  font-weight: var(--font-weight-medium);
}

.alert-body {
  margin: 0;
  font-size: var(--font-size-callout);
}

.alert-actions {
  display: flex;
  flex: none;
  gap: var(--space-sm);
}

/* Sources and activity answer the same question side by side. */
.panels {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  align-items: start;
  gap: var(--space-lg);
}

@media (width <= 900px) {
  .panels {
    grid-template-columns: minmax(0, 1fr);
  }
}

/* The one destructive action, kept away from the ones a person reaches for. */
.page-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-md);
  padding-block: var(--space-sm);
  border-block-start: var(--border-hairline) solid var(--color-hairline);
}

.back {
  display: flex;
  padding-block-start: var(--space-md);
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
