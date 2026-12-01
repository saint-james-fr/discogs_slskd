<script setup lang="ts">
/**
 * The live half of Diagnostics (draft 09, M6-U5): what the app is doing right now, and what it has been doing.
 *
 * Two things this deliberately does not show, because the app has no such thing: **batches** (a filter hunt enqueues one
 * job per release and the queue's slot limits do the wave-shaping) and a **cancel per batch**. The counters report the
 * queue as it is instead of drawing a structure that is not there.
 *
 * The feed reads `release_history`, which already records every change to every release. It is not a second log: it is
 * the record the app already keeps, filtered by area and level.
 */
import { useQuery } from "@tanstack/vue-query";
import { computed, ref } from "vue";

import { commands, errorMessage, type EntryDto } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiPill, { type PillTone } from "@/shared/ui/UiPill.vue";
import UiSegmentedControl, { type Segment } from "@/shared/ui/UiSegmentedControl.vue";

type Area = "search" | "download" | "library" | "collection";

/** Which areas the feed shows. All on by default: the point of the page is that nothing is hidden. */
const areas = ref<Area[]>(["search", "download", "library", "collection"]);

const areaOptions: { value: Area; label: string }[] = [
  { value: "search", label: "Searching" },
  { value: "download", label: "Downloads" },
  { value: "library", label: "Library files" },
  { value: "collection", label: "Collection" },
];

const toggle = (area: Area) => {
  areas.value = areas.value.includes(area)
    ? areas.value.filter((each) => each !== area)
    : [...areas.value, area];
};

/** Warnings and errors only, or everything. */
const level = ref<"all" | "warn" | "error">("all");
const levelOptions: Segment<"all" | "warn" | "error">[] = [
  { value: "all", label: "Everything" },
  { value: "warn", label: "Warnings" },
  { value: "error", label: "Errors" },
];

const live = useQuery({
  queryKey: computed(() => ["diagnostics-live", { areas: areas.value, level: level.value }] as const),
  queryFn: ({ queryKey }) =>
    commands.getLive([...queryKey[1].areas], queryKey[1].level === "all" ? null : queryKey[1].level, 100),
});

const view = computed(() => live.data.value);

const count = (value: number | undefined) => value ?? 0;

/** The counter line, in the draft's own order, with zeroes left out so the line stays readable. */
const summary = computed(() => {
  const a = view.value?.activity;
  if (!a) {
    return [];
  }
  return [
    { label: "searching", value: count(a.searching) },
    { label: "waiting for a slot", value: count(a.waiting) },
    { label: "downloading", value: count(a.downloading) },
    { label: "queued at a peer", value: count(a.queuedAtPeer) },
    { label: "stopped in the last hour", value: count(a.stoppedLastHour) },
    { label: "peers being skipped", value: count(a.peersSkipped) },
  ].filter((part) => part.value > 0);
});

const tone = (entry: EntryDto): PillTone => {
  switch (entry.level) {
    case "error":
      return "bad";
    case "warn":
      return "warn";
    default:
      return "neutral";
  }
};

/** "14:22:31" from the millisecond string, in the machine's own locale. */
const clock = (at: string) => {
  const millis = Number(at);
  if (!Number.isFinite(millis)) {
    return "";
  }
  return new Date(millis).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
};
</script>

<template>
  <section class="live" aria-labelledby="live-title">
    <h3 id="live-title">Right now</h3>
    <p v-if="live.isError.value" role="alert">{{ errorMessage(live.error.value) }}</p>
    <p v-else-if="summary.length === 0" class="note">Nothing is running.</p>
    <p v-else class="summary">
      <span v-for="part in summary" :key="part.label">
        <strong>{{ part.value }}</strong>
        {{ part.label }}
      </span>
    </p>

    <template v-if="(view?.slots.length ?? 0) > 0">
      <h4 id="slots-title">Searching now</h4>
      <ul class="slots" aria-labelledby="slots-title">
        <li v-for="slot in view?.slots" :key="`${String(slot.release)}-${slot.track ?? 'release'}`">
          <span class="slot-number">Slot</span>
          <span class="slot-name">{{ slot.artist }} — {{ slot.title }}</span>
          <span v-if="slot.track" class="muted">track {{ slot.track }}</span>
        </li>
      </ul>
    </template>

    <h4 id="happened-title">What happened</h4>
    <div class="filters">
      <UiButton
        v-for="option in areaOptions"
        :key="option.value"
        size="sm"
        :variant="areas.includes(option.value) ? 'primary' : 'default'"
        :aria-pressed="areas.includes(option.value)"
        @click="toggle(option.value)"
        >{{ option.label }}</UiButton
      >
      <UiSegmentedControl v-model="level" label="Level" :options="levelOptions" />
    </div>

    <UiEmptyState
      v-if="(view?.entries.length ?? 0) === 0 && !live.isPending.value"
      icon="list"
      title="Nothing to show"
      body="No entry matches these filters. Widen them, or wait for the app to do something."
    />
    <ul v-else class="entries" aria-labelledby="happened-title">
      <li v-for="(entry, index) in view?.entries" :key="`${entry.at}-${String(index)}`">
        <span class="at">{{ clock(entry.at) }}</span>
        <UiPill :tone="tone(entry)">{{ entry.level }}</UiPill>
        <span class="area">{{ entry.area }}</span>
        <span class="text">{{ entry.text }}</span>
        <span class="muted">{{ entry.artist }} — {{ entry.title }}</span>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.live {
  display: grid;
  gap: var(--space-md);
}

.summary {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-lg);
  margin: 0;
  font-size: var(--font-size-callout);
  color: var(--color-fg-2);
}

.note {
  margin: 0;
  font-size: var(--font-size-callout);
  color: var(--color-fg-3);
}

.slots,
.entries {
  display: grid;
  gap: var(--space-2xs);
  margin: 0;
  padding: 0;
  list-style: none;
  font-size: var(--font-size-callout);
}

/* The feed is unbounded; scroll it rather than pushing the page's own sections off screen. */
.entries {
  max-height: 24rem;
  overflow-y: auto;
}

.slots li {
  display: grid;
  grid-template-columns: 3rem minmax(0, 1fr) 6rem;
  align-items: baseline;
  gap: var(--space-md);
  padding-block: var(--space-2xs);
}

.slot-number {
  color: var(--color-fg-3);
}

.slot-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-sm);
}

/* One line per event: time, level, area, the words, then the release. Fixed columns so the eye can skip the first four. */
.entries li {
  display: grid;
  grid-template-columns: 5rem 4rem 6rem minmax(0, 1fr) minmax(0, 14rem);
  align-items: baseline;
  gap: var(--space-md);
  padding-block: var(--space-2xs);
}

.entries li + li {
  border-block-start: var(--border-hairline) solid var(--color-hairline);
}

.at {
  color: var(--color-fg-3);
  font-variant-numeric: tabular-nums;
}

.area {
  color: var(--color-fg-2);
}

.text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.muted {
  overflow: hidden;
  color: var(--color-fg-3);
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
