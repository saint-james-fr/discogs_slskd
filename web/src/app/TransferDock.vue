<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed } from "vue";
import { useRouter } from "vue-router";

import { commands, type ListRequest } from "@/shared/ipc";

import { releaseKeys } from "./queries";

/**
 * The foot of the window: what is moving right now, everywhere in the app.
 *
 * The reference app's `BottomDock` carries two things — a **transport** strip for active downloads, and a **bulk
 * activity** bar with the selection count and a batch's progress. Only the first carries over: the rebuild has no
 * long-running bulk batch (a filter hunt enqueues one job per release, so there is no "wave 3 of 6" to transport),
 * and selection lives in the list's own bulk bar, beside the rows it acts on, which is better than a strip at the
 * bottom of the window that acts on ids from another page.
 *
 * So: this is the transport half, and nothing else. It appears only when something is downloading, it names totals
 * rather than one release, and it takes you to Transfers.
 */
const router = useRouter();

const downloading: ListRequest = {
  scope: null,
  status: "transferring",
  incomplete: false,
  genre: null,
  style: null,
  decade: null,
  letter: null,
  text: null,
  sort: "artist",
  offset: 0,
  limit: 0,
};

const page = useQuery({
  queryKey: releaseKeys.list(downloading),
  queryFn: () => commands.listReleases(downloading),
});

/** Releases, not files: the exact per-file count is the Transfers page's job. A total is all a foot strip should say. */
const count = computed(() => page.data.value?.total ?? 0);

const open = () => {
  void router.push({ name: "transfers" });
};
</script>

<template>
  <button v-if="count > 0" type="button" class="dock" @click="open">
    <span class="dot" aria-hidden="true" />
    <span class="text"> {{ count }} {{ count === 1 ? "release is" : "releases are" }} downloading </span>
    <span class="go">Transfers</span>
  </button>
</template>

<style scoped>
/* Pinned to the window's foot, over the content rather than pushing it: the list's height must not jump every time a
   download starts or finishes. */
.dock {
  position: fixed;
  inset-inline: 0;

  /* The rail's track belongs to the page column; the strip starts after it at desktop and spans the window at narrow. */
  margin-inline-start: var(--size-rail);
  inset-block-end: 0;
  z-index: var(--z-dock);
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  padding: var(--space-sm) var(--space-2xl);
  border: 0;
  border-block-start: var(--border-hairline) solid var(--color-line);
  background-color: var(--color-chrome);
  color: var(--color-fg-2);
  font: inherit;
  font-size: var(--font-size-callout);
  text-align: start;
  cursor: pointer;
}

.dock:hover {
  background-color: var(--color-panel-2);
}

.dot {
  width: var(--size-icon-sm);
  height: var(--size-icon-sm);
  border-radius: var(--radius-pill);
  background-color: var(--color-accent);
}

.text {
  flex: 1;
}

.go {
  color: var(--color-accent);
}

/* Narrow: full width, a finger-sized row, and clear of the home indicator. The selection bar stacks above this. */
@media (width < 56.25rem) {
  .dock {
    margin-inline-start: 0;
    min-height: var(--size-tap);
    padding: var(--space-sm) var(--space-lg) calc(var(--space-sm) + env(safe-area-inset-bottom));
  }
}
</style>
