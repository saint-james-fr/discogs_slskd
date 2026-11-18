<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed, ref } from "vue";
import { RouterLink } from "vue-router";

import { needsYouQuery } from "@/app/queries";
import UiButton from "@/shared/ui/UiButton.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiPill from "@/shared/ui/UiPill.vue";
import UiSkeleton from "@/shared/ui/UiSkeleton.vue";

import { lanes, type LaneName, presentLanes, rowsForLane, trackLine } from "./lane-text";

const needsYou = useQuery(needsYouQuery);
const view = computed(() => needsYou.data.value);

/** The open tab. Kept out of the address: this is a page you clear, not one you link to a lane of. */
const chosen = ref<LaneName | null>(null);

const tabs = computed(() => (view.value ? presentLanes(view.value) : []));

/** The open lane, or the first one that has anything in it. */
const current = computed((): LaneName | null => {
  const available = tabs.value;
  if (available.length === 0) {
    return null;
  }
  const first = available[0];
  if (chosen.value !== null && available.includes(chosen.value)) {
    return chosen.value;
  }
  return first ?? null;
});

const countFor = (lane: LaneName) => {
  const current = view.value;
  if (!current) {
    return 0;
  }
  switch (lane) {
    case "cant_file":
      return current.cantFile;
    case "under_your_floor":
      return current.underYourFloor;
    case "not_found_yet":
      return current.notFoundYet;
  }
};

const rows = computed(() => (view.value && current.value ? rowsForLane(view.value, current.value) : []));

const empty = computed(() => view.value !== undefined && view.value.rows.length === 0);
</script>

<template>
  <section class="needs-you" aria-labelledby="needs-you-title" :aria-busy="needsYou.isPending.value">
    <UiPageHeader title="Needs you" title-id="needs-you-title">
      <template v-if="view && view.badge > 0" #status>
        {{ view.badge }} {{ view.badge === 1 ? "decision" : "decisions" }}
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
      v-else-if="empty"
      icon="check"
      title="Nothing needs you"
      body="Failures the app can retry stay in the library; only decisions land here."
    />
    <template v-else-if="view">
      <!-- One tab per lane that has something, each saying what it means before listing rows. -->
      <div class="lane-tabs" role="tablist" aria-label="Lanes">
        <button
          v-for="lane in tabs"
          :key="lane"
          type="button"
          role="tab"
          class="lane-tab"
          :aria-selected="current === lane"
          :data-selected="current === lane ? 'true' : undefined"
          @click="chosen = lane"
        >
          <UiPill :tone="lanes[lane].tone">{{ lanes[lane].label }}</UiPill>
          <span class="lane-count">{{ countFor(lane) }}</span>
        </button>
      </div>
      <template v-if="current">
        <p class="lane-why">
          {{ lanes[current].why }}
          <span v-if="!lanes[current].badge" class="lane-quiet">Not counted in the badge.</span>
        </p>
        <ul class="lane-rows" :aria-label="lanes[current].label">
          <li v-for="row in rows" :key="`${row.release}-${row.tracks.join('-')}`">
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
  gap: var(--space-sm);
}

.lane-tab {
  display: inline-flex;
  align-items: center;
  gap: var(--space-xs);
  padding: var(--space-2xs) var(--space-sm);
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: inherit;
  cursor: pointer;
}

.lane-tab[data-selected] {
  background: var(--color-hover);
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
