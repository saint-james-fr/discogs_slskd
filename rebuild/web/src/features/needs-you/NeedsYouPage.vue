<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed, watch } from "vue";
import { RouterLink, useRouter } from "vue-router";

import { needsYouQuery } from "@/app/queries";
import UiButton from "@/shared/ui/UiButton.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiSkeleton from "@/shared/ui/UiSkeleton.vue";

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
 * a URL the palette, Help and a bookmark can all point at. An address naming no lane (`/needs-you`, or a lane that
 * does not exist) is replaced by the first lane that has anything in it.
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
    if (lane === null) {
      return;
    }
    if (lane !== props.lane) {
      void router.replace({ name: "needs-you", params: { lane } });
    }
  },
  { immediate: true },
);

/** The lanes offered as links: every lane that has something, plus the one being read so its own empty state shows. */
const tabs = computed((): LaneName[] => {
  const present = view.value ? presentLanes(view.value) : [];
  const lane = current.value;
  return lane !== null && !present.includes(lane) ? [...present, lane] : present;
});

const rows = computed(() => (view.value && current.value ? rowsForLane(view.value, current.value) : []));

const info = computed(() => (current.value ? lanes[current.value] : null));

/** Only a library with nothing in it at all is "nothing needs you"; an empty lane says what empty means here. */
const libraryIsEmpty = computed(() => view.value !== undefined && view.value.rows.length === 0);

/** What this page lists, which is the only number the header should say. */
const laneCount = computed(() => (view.value && current.value ? countForLane(view.value, current.value) : 0));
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
      <nav class="lane-tabs" aria-label="Lanes">
        <RouterLink
          v-for="tab in tabs"
          :key="tab"
          class="lane-tab"
          :to="{ name: 'needs-you', params: { lane: tab } }"
          :aria-current="current === tab ? 'page' : undefined"
        >
          <span class="lane-label">{{ lanes[tab].label }}</span>
          <span class="lane-count">{{ countForLane(view, tab) }}</span>
        </RouterLink>
      </nav>
      <p class="lane-why">
        {{ info.why }}
        <span v-if="!info.badge" class="lane-quiet">Not counted in the badge.</span>
      </p>
      <UiEmptyState v-if="rows.length === 0" icon="check" :title="info.emptyTitle" :body="info.empty" />
      <ul v-else class="lane-rows" :aria-label="info.label">
        <li v-for="row in rows" :key="`${String(row.release)}-${row.tracks.join('-')}`">
          <RouterLink class="row" :to="{ name: 'release', params: { id: row.release } }">
            <span class="rec">
              <span class="rec-title"
                ><strong>{{ row.artist }}</strong> — {{ row.title }}</span
              >
              <span v-if="trackLine(row)" class="rec-meta">{{ trackLine(row) }}</span>
            </span>
            <span class="act">
              <UiButton size="sm" variant="plain">Open</UiButton>
            </span>
          </RouterLink>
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

.lane-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-xs);
}

.lane-tab {
  display: inline-flex;
  align-items: center;
  gap: var(--space-xs);
  padding: var(--space-2xs) var(--space-sm);
  border-radius: var(--radius-sm);
  color: var(--color-fg-2);
  text-decoration: none;
}

.lane-tab:hover {
  background: var(--color-hover);
}

.lane-tab[aria-current="page"] {
  background: var(--color-selected);
  color: var(--color-fg);
  font-weight: var(--font-weight-medium);
}

.lane-count {
  font-size: var(--font-size-callout);
  color: var(--color-fg-3);
  font-variant-numeric: tabular-nums;
}

.lane-why {
  margin: 0;
  font-size: var(--font-size-callout);
  color: var(--color-fg-2);
}

.lane-quiet {
  color: var(--color-fg-3);
}

.lane-rows {
  margin: 0;
  padding: 0;
  list-style: none;
}

.lane-rows li + li {
  border-block-start: 1px solid var(--color-line);
}

.row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 6rem;
  align-items: center;
  gap: var(--space-md);
  min-height: var(--size-row);
  padding-block: var(--space-xs);
  color: inherit;
  text-decoration: none;
}

.row:hover {
  background: var(--color-hover);
}

.rec {
  display: grid;
  gap: var(--space-2xs);
  min-width: 0;
}

.rec-title,
.rec-meta {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.rec-meta {
  font-size: var(--font-size-callout);
  color: var(--color-fg-3);
}

.act {
  display: flex;
  justify-content: flex-end;
}
</style>
