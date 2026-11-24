<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed, ref, watch } from "vue";
import { useRouter } from "vue-router";

import { needsYouQuery } from "@/app/queries";
import { commands, errorMessage } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiFilterRow from "@/shared/ui/UiFilterRow.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiReleaseRow from "@/shared/ui/UiReleaseRow.vue";
import UiSkeleton from "@/shared/ui/UiSkeleton.vue";
import UiSortControl from "@/shared/ui/UiSortControl.vue";
import UiTabRow, { type TabItem } from "@/shared/ui/UiTabRow.vue";
import type { SelectOption } from "@/shared/ui/UiSelect.vue";
import UiTextField from "@/shared/ui/UiTextField.vue";

import type { LaneRow } from "./lane-text";
import {
  countForLane,
  defaultLane,
  isLaneName,
  lanes,
  type LaneName,
  presentLanes,
  rowsForLane,
  trackLine,
} from "./lane-text";

const props = defineProps<{
  /** The lane the address names; `undefined` for `/needs-you`, which lands on the first lane with work in it. */
  lane?: string;
}>();

const router = useRouter();
const needsYou = useQuery(needsYouQuery);
const view = computed(() => needsYou.data.value);

/**
 * One lane per address, as the reference app has it: a lane is a list you work through and come back to, so it needs
 * a URL the palette, Help and a bookmark can all point at. A named lane stays the page's lane even when it is empty —
 * its own empty state is what the address is for. An address naming no lane lands on the first lane with a row.
 */
const current = computed((): LaneName | null => {
  const named = props.lane;
  if (named !== undefined && isLaneName(named)) {
    return named;
  }
  return view.value ? defaultLane(view.value) : null;
});

watch(
  [current, () => props.lane],
  ([lane]) => {
    if (lane === null || lane === props.lane) {
      return;
    }
    void router.replace({ name: "needs-you", params: { lane } });
  },
  { immediate: true },
);

/** The lanes offered as links: every lane that has a row to show. A lane with a counter but no row is no tab. */
const tabItems = computed((): TabItem[] => {
  const data = view.value;
  if (!data) {
    return [];
  }
  return presentLanes(data).map((name) => ({
    key: name,
    label: lanes[name].label,
    to: { name: "needs-you", params: { lane: name } },
    count: countForLane(data, name),
  }));
});

const rows = computed(() => (view.value && current.value ? rowsForLane(view.value, current.value) : []));

const info = computed(() => (current.value ? lanes[current.value] : null));

/** Filtering and ordering are view state, not addresses: a lane already has its own, and these change per visit. */
type Order = "default" | "artist" | "title";

const filter = ref("");
const order = ref<Order>("default");

const ORDER_OPTIONS = [
  { value: "default", label: "Most urgent first" },
  { value: "artist", label: "Artist" },
  { value: "title", label: "Title" },
] as const satisfies readonly SelectOption<Order>[];

/** What the lane lists, narrowed by the filter and re-ordered without moving the lane's own urgency order. */
const shown = computed(() => {
  const needle = filter.value.trim().toLowerCase();
  const matches =
    needle === ""
      ? rows.value
      : rows.value.filter(
          (row) => row.artist.toLowerCase().includes(needle) || row.title.toLowerCase().includes(needle),
        );
  // "default" is the lane's order, which is its own priority: only the explicit sorts change it.
  if (order.value === "artist") {
    return [...matches].sort((a, b) => a.artist.localeCompare(b.artist));
  }
  if (order.value === "title") {
    return [...matches].sort((a, b) => a.title.localeCompare(b.title));
  }
  return matches;
});

/** Only a library with nothing in it at all is "nothing needs you"; an empty lane says what empty means here. */
const libraryIsEmpty = computed(() => view.value !== undefined && view.value.rows.length === 0);

/** What this page lists, which is the only number the header should say. */
const laneCount = computed(() => (view.value && current.value ? countForLane(view.value, current.value) : 0));

/** The "No source" lane's actions: retry the release, pause its hunt, or never hunt it. */
const acting = ref<number | null>(null);
const actError = ref<string | null>(null);
const act = async (row: LaneRow, command: "hunt" | "stop" | "skip") => {
  acting.value = row.release;
  actError.value = null;
  try {
    if (command === "hunt") {
      for (const position of row.tracks) {
        await commands.searchTrackNow(row.release, position);
      }
    } else if (command === "stop") {
      await commands.stopHunt(row.release);
    } else {
      await commands.skipRelease(row.release);
    }
  } catch (error) {
    actError.value = errorMessage(error);
  } finally {
    acting.value = null;
  }
};
</script>

<template>
  <section class="needs-you" aria-labelledby="needs-you-title" :aria-busy="needsYou.isPending.value">
    <UiPageHeader :title="info?.label ?? 'Needs you'" title-id="needs-you-title">
      <!-- The lane's own count, not the global badge: on "Under your floor 1" a header saying "2 decisions" would be
           counting a lane the reader is not looking at. The badge belongs to the rail. -->
      <template v-if="laneCount > 0" #status>
        {{ laneCount }} {{ laneCount === 1 ? "release" : "releases" }}
        <span v-if="info && !info.badge"> · not counted in the badge</span>
      </template>
    </UiPageHeader>
    <UiSkeleton v-if="needsYou.isPending.value" shape="row" :lines="3" />
    <UiEmptyState
      v-else-if="needsYou.isError.value"
      icon="alert"
      role="alert"
      title="Could not load Needs you"
      body="The app's store did not answer. Restart the app; if it happens again, the log says why."
    />
    <UiEmptyState
      v-else-if="libraryIsEmpty"
      icon="check"
      title="Nothing needs you"
      body="Failures the app can retry stay in the library; only decisions land here."
    />
    <template v-else-if="view && current && info">
      <!-- One link per lane that has something. Each is its own address, so Back, a bookmark and the palette all work. -->
      <UiTabRow :tabs="tabItems" :current="current" label="Lanes" />

      <!-- The same two lines as the collection, in the same order: what the list holds, then how it is ordered. -->
      <UiFilterRow label="Needs you filters">
        <UiTextField
          v-model="filter"
          class="search"
          label="Filter by artist or title"
          hide-label
          type="search"
          size="sm"
          placeholder="Filter"
          autocorrect="off"
          autocapitalize="off"
          spellcheck="false"
        />
      </UiFilterRow>

      <UiSortControl
        v-model="order"
        class="order"
        label="Sort by"
        :options="ORDER_OPTIONS"
        :count="shown.length"
        count-word="releases"
      />

      <p v-if="actError" role="alert">{{ actError }}</p>
      <p class="lane-why">
        {{ info.why }}
        <span v-if="!info.badge" class="lane-quiet">Not counted in the badge.</span>
      </p>
      <UiEmptyState v-if="rows.length === 0" icon="check" :title="info.emptyTitle" :body="info.empty" />
      <!-- A filter that matches nothing is not an empty lane: say which, and offer the way back. -->
      <UiEmptyState
        v-else-if="shown.length === 0"
        icon="search"
        title="Nothing matches"
        body="No release in this lane has that name."
      >
        <UiButton size="sm" @click="filter = ''">Clear filter</UiButton>
      </UiEmptyState>
      <ul v-else class="lane-rows" :aria-label="info.label">
        <li v-for="row in shown" :key="`${String(row.release)}-${row.tracks.join('-')}`">
          <UiReleaseRow
            :to="{ name: 'release', params: { id: row.release } }"
            :thumb-url="row.thumbUrl"
            :artist="row.artist"
            :title="row.title"
            :meta="trackLine(row, current)"
            action="Open"
            action-plain
          >
            <template v-if="current === 'not_found_yet'" #trailing>
              <span class="lane-actions">
                <UiButton size="sm" :busy="acting === row.release" @click.prevent.stop="act(row, 'hunt')"
                  >Hunt now</UiButton
                >
                <UiButton size="sm" @click.prevent.stop="act(row, 'stop')">Stop</UiButton>
                <UiButton variant="plain" size="sm" @click.prevent.stop="act(row, 'skip')">Skip</UiButton>
              </span>
            </template>
          </UiReleaseRow>
        </li>
      </ul>
    </template>
  </section>
</template>

<style scoped>
.needs-you {
  display: grid;
  gap: var(--space-lg);
}

.lane-why {
  margin: 0;
  font-size: var(--font-size-callout);
  color: var(--color-fg-2);
}

.lane-quiet {
  color: var(--color-fg-3);
}

/* The search takes the line's spare width, so the filter row is one row at every window size. Uncapped, or the
   chips stop short of the right edge while the order line below reaches it. */
.search {
  flex: 1 1 240px;
}

.lane-rows {
  margin: 0;
  padding: 0;
  list-style: none;
}

.lane-rows li + li {
  border-block-start: 1px solid var(--color-line);
}

.lane-actions {
  display: flex;
  gap: var(--space-xs);
}
</style>
