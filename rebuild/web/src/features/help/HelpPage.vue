<script setup lang="ts">
/**
 * Help (story 15.3): what the app does and where each thing lives, written for this app rather than for the old one.
 *
 * Layout matches the Electron help page: an article of sections on the left, and an aside on the right with the
 * build and the diagnostics button, because that is where someone looking for support goes first. Every section
 * links into the page it describes, so Help is a route map as much as a manual.
 */
import { useQuery } from "@tanstack/vue-query";
import { computed } from "vue";
import { RouterLink, type RouteLocationRaw } from "vue-router";

import { listLink } from "@/app/list-memory";
import { engineStatusQuery, needsYouQuery } from "@/app/queries";
import { commands } from "@/shared/ipc";
import type { IconName } from "@/shared/ui/icons";
import UiButton from "@/shared/ui/UiButton.vue";
import UiIcon from "@/shared/ui/UiIcon.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
/** One section: a title, an icon, and paragraphs that may contain links. */
type Section = {
  title: string;
  icon: IconName;
  body: readonly string[];
  /** Where the section's own page is, when it has one. */
  to?: RouteLocationRaw;
  link?: string;
};

const sections: readonly Section[] = [
  {
    title: "Hunting from your collection",
    icon: "search",
    to: listLink("library"),
    link: "Your Discogs collection",
    body: [
      "is the starting point. Pick one release, or everything that matches a filter, then start a hunt. The app searches Soulseek for that music and works through the queue in the background, so you can keep browsing.",
      "When a source is found, the release offers Download. That queues the tracks it holds, and the Transfers page shows them arriving. A finished album is filed into your library folder as Artist - Album.",
    ],
  },
  {
    title: "Best candidates and quality",
    icon: "music",
    to: { name: "settings" },
    link: "Settings",
    body: [
      "A search usually turns up more than one upload. The app ranks them by how many of the Discogs tracks each folder actually holds, then by the quality order you set. A folder that matches one track is worth less than one that matches eight, whatever its format.",
      "The quality floor holds back anything below the bar you set. When the only copies are below it, the release moves to Needs you and says so; the hunt keeps going, and Take anyway on the release page is yours to click.",
    ],
  },
  {
    title: "When sources disagree",
    icon: "list",
    to: { name: "needs-you" },
    link: "Needs you",
    body: [
      "The best-quality folder and the most complete one are sometimes not the same release. Compare lines the sources up against the Discogs tracklist: which tracks each folder holds, its format, and what it has that the listing does not.",
      "Download takes the whole folder; Cherry-pick lets you choose songs instead. Neither is pre-selected, so a click always means you picked something.",
    ],
  },
  {
    title: "Missing tracks",
    icon: "cherry-pick",
    body: [
      "A release page shows one row per Discogs position, what is on disk, and what a peer could still supply. A missing track is searched again on its own, waiting longer each time, and the row says which try is coming and when.",
      "Search now skips that wait. Once the retries run out the app searches the release once more, and then the track moves to Not found yet in Needs you.",
    ],
  },
  {
    title: "Automatic stages",
    icon: "clock",
    to: { name: "auto" },
    link: "Auto",
    body: [
      "runs the same hunt and download steps without a click. There are two stages and each is off until you turn it on: search finds sources, download takes the best one. Set the scope with the same filter vocabulary the library uses, so unattended work stays inside the slice you chose.",
      "Automation holds back rather than guesses: a full disk, an unreadable folder, or releases that need a decision pause it, and the page says which. Your own clicks ignore the pause.",
    ],
  },
  {
    title: "Auto-retrying",
    icon: "refresh",
    to: { name: "handling" },
    link: "Handling",
    body: [
      "Downloads do not always finish on the first try. A failed track waits 30 minutes, then twice that, up to a day and five tries, all counted from the moment it failed, so quitting the app does not reset them.",
      "The Handling section lists each waiting track with its attempt and its next try, and offers Try now. When every try is spent the release is searched again, above your floor, before the app asks for help.",
    ],
  },
  {
    title: "Moving your library",
    icon: "folder",
    to: { name: "settings" },
    link: "Settings",
    body: [
      "The music lives in three folders you choose: where finished downloads land, where partial ones are kept, and the library itself, one folder per album.",
      "If you move the library folder yourself, tell the app with Repoint the library root: the files are where you put them, and this makes the store agree. Changing the folder path instead tells the engine where to write, which is a different thing.",
    ],
  },
  {
    title: "When something is stuck",
    icon: "alert",
    to: { name: "settings" },
    link: "Settings",
    body: [
      "The danger zone stops everything the app is doing: clear the search queue, cancel the downloads, or turn both automatic stages off in one step. Nothing already in your library is deleted, and a hunt you clear keeps the sources it found, so hunting again costs no new search.",
      "Connections, a little above it, says whether the engine, the inbound port and the three folders are all right, which is the first thing to read before anything else looks broken.",
    ],
  },
];

const engine = useQuery(engineStatusQuery);
const needsYou = useQuery(needsYouQuery);

const badge = computed(() => needsYou.data.value?.badge ?? 0);

/** The build, for a bug report. Read from the shell rather than the bundle, so the number is the app's own. */
const info = useQuery({
  queryKey: ["app-info"] as const,
  queryFn: () => commands.getAppInfo(),
});

const build = computed(() => info.data.value?.version);

const diagnostics = useQuery({
  queryKey: ["diagnostics"] as const,
  queryFn: () => commands.getDiagnostics(),
});
</script>

<template>
  <section class="help" aria-labelledby="help-title">
    <UiPageHeader title="Help" title-id="help-title">
      <template v-if="engine.data.value" #status>
        {{ engine.data.value.detail }}
      </template>
    </UiPageHeader>

    <div class="layout">
      <article class="main">
        <section v-for="section in sections" :key="section.title" class="block">
          <h2>
            <span class="glyph"><UiIcon :name="section.icon" size="sm" /></span>
            <span>{{ section.title }}</span>
          </h2>
          <p>
            <template v-if="section.to && section.link">
              <RouterLink class="link" :to="section.to">{{ section.link }}</RouterLink>
              {{ section.body[0] }}
            </template>
            <template v-else>{{ section.body[0] }}</template>
          </p>
          <p v-for="paragraph in section.body.slice(1)" :key="paragraph">{{ paragraph }}</p>
        </section>
      </article>

      <aside class="aside" aria-label="About this app">
        <p class="name">darksoulseek</p>
        <p v-if="build" class="build">Version {{ build }}</p>
        <p v-if="badge > 0" class="waiting">
          {{ badge }} {{ badge === 1 ? "release needs" : "releases need" }} a decision.
          <RouterLink class="link" :to="{ name: 'needs-you' }">Open Needs you</RouterLink>
        </p>
        <div class="actions">
          <UiButton
            icon="activity"
            @click="$router.push({ name: 'settings', query: { section: 'diagnostics' } })"
          >
            Run diagnostics
          </UiButton>
        </div>
        <p class="footnote">
          Diagnostics checks every layer and saves a bundle you can attach to a report. It says
          {{ diagnostics.data.value?.ok === false ? "something needs a look" : "how the store is doing" }}.
        </p>
      </aside>
    </div>
  </section>
</template>

<style scoped>
.help {
  display: grid;
  gap: var(--space-lg);
  align-content: start;
}

.layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: var(--space-2xl);
  align-items: start;
}

.main {
  display: flex;
  flex-direction: column;
  gap: var(--space-2xl);
  min-width: 0;
}

.block {
  display: grid;
  gap: var(--space-sm);
}

.block h2 {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  margin: 0;
  font-size: var(--font-size-title-2);
  line-height: var(--line-height-title-2);
  font-weight: var(--font-weight-semibold);
}

/* The icon strokes with `currentcolor`, so the wrapper is what carries the accent. */
.glyph {
  display: inline-flex;
  color: var(--color-accent);
}

.block p {
  max-width: 52ch;
  margin: 0;
  font-size: var(--font-size-body);
  line-height: var(--line-height-body);
  color: var(--color-fg-2);
}

.link {
  color: var(--color-fg);
  font-weight: var(--font-weight-medium);
  text-decoration: underline;
  text-decoration-color: var(--color-accent-line);
  text-underline-offset: 2px;
}

.link:hover {
  color: var(--color-link);
  text-decoration-color: currentcolor;
}

.aside {
  display: grid;
  justify-items: center;
  gap: var(--space-sm);
  min-width: 0;
  padding: var(--space-lg);
  border: var(--border-hairline) solid var(--color-hairline);
  border-radius: var(--radius-md);
  background-color: var(--color-panel);
  text-align: center;
}

.name {
  margin: 0;
  font-size: var(--font-size-title-2);
  line-height: var(--line-height-title-2);
  font-weight: var(--font-weight-semibold);
  color: var(--color-fg);
}

.build,
.waiting,
.footnote {
  margin: 0;
  font-size: var(--font-size-caption);
  line-height: var(--line-height-caption);
  color: var(--color-fg-3);
}

.waiting {
  font-size: var(--font-size-callout);
  color: var(--color-fg-2);
}

.actions {
  width: 100%;
}

.footnote {
  max-width: 30ch;
}

@media (width <= 720px) {
  .layout {
    grid-template-columns: minmax(0, 1fr);
  }

  .aside {
    order: -1;
  }
}
</style>
