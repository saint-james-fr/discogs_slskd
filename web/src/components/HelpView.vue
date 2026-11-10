<script setup lang="ts">
import { onMounted, ref } from "vue";

import { helpNavHref, type HelpNavTarget } from "../help-nav.ts";
import { fetchSettings } from "../api.ts";
import AppIcon from "./AppIcon.vue";

const emit = defineEmits<{ navigate: [target: HelpNavTarget] }>();

const appVersion = ref<string | null>(null);
const commitSha = ref<string | null>(null);

onMounted(() => {
  void fetchSettings()
    .then((settings) => {
      appVersion.value = settings.appVersion;
      commitSha.value = settings.commitSha;
    })
    .catch(() => {
      appVersion.value = null;
      commitSha.value = null;
    });
});

const follow = (target: HelpNavTarget) => (event: Event) => {
  event.preventDefault();
  emit("navigate", target);
};
</script>

<template>
  <section class="help page-surface">
  <div class="help-layout">
  <article class="help-main">
    <section class="help-section">
      <h2><AppIcon name="search" /> Hunting from your collection</h2>
      <p>
        <a class="help-link" :href="helpNavHref({ kind: 'library' })" @click="follow({ kind: 'library' })">
          Your Discogs collection
        </a>
        is the starting point. Pick one release, a selection, or everything that matches a filter, then start a hunt.
        The app searches Soulseek for that music and works through the queue in the background, so you can keep
        browsing.
      </p>
      <p>
        While a hunt runs, open
        <a
          class="help-link"
          :href="helpNavHref({ kind: 'hunt', stage: 'queue' })"
          @click="follow({ kind: 'hunt', stage: 'queue' })"
        >Hunt → Search queue</a>
        to see what is being searched and what is waiting. When a good source is found and a download starts, follow
        it under
        <a
          class="help-link"
          :href="helpNavHref({ kind: 'hunt', stage: 'transfers' })"
          @click="follow({ kind: 'hunt', stage: 'transfers' })"
        >Hunt → Transfers</a>.
        Finished albums land in your library folder and show up in the collection as
        <a
          class="help-link"
          :href="helpNavHref({ kind: 'library', status: 'downloaded' })"
          @click="follow({ kind: 'library', status: 'downloaded' })"
        >In library</a>.
      </p>
    </section>

    <section class="help-section">
      <h2><AppIcon name="music" /> Best candidates and quality</h2>
      <p>
        A search usually turns up more than one upload. The app compares them for you: how complete the copy is (all
        tracks present), how well the files match the release, and the audio quality. The strongest option becomes the
        suggested pick; you can open any release to see the ranked list and choose differently if you prefer.
      </p>
      <p>
        In
        <a class="help-link" :href="helpNavHref({ kind: 'settings' })" @click="follow({ kind: 'settings' })">
          Settings
        </a>
        you set a quality floor. Uploads below that bar are held back instead of downloading automatically. When
        everything looks good, use
        <a
          class="help-link"
          :href="helpNavHref({ kind: 'hunt', stage: 'queue' })"
          @click="follow({ kind: 'hunt', stage: 'queue' })"
        >Download best</a>
        on the search queue to send the top source for each waiting release. If two strong sources disagree, or the
        best option sits under your floor, those releases move to
        <a class="help-link" :href="helpNavHref({ kind: 'needs-you' })" @click="follow({ kind: 'needs-you' })">
          Needs you
        </a>
        so you can decide without guessing.
      </p>
    </section>

    <section class="help-section">
      <h2><AppIcon name="folder" /> Moving your library or collection</h2>
      <p>
        Your Discogs collection stays in the app’s database. The music on disk lives in three folders you set under
        <a class="help-link" :href="helpNavHref({ kind: 'settings' })" @click="follow({ kind: 'settings' })">
          Settings → Library files
        </a>
        : where slskd drops finished downloads, where it keeps partial ones, and your library (one folder per album).
      </p>
      <p>
        To move an existing library, copy or move the whole tree so each album folder still has the same
        <em>Artist - Title</em> name, then change the library path in Settings and restart the app. Stored paths in the
        database are rewritten to sit under the new root. If something still shows “In library” but won’t open, run
        Tidy the library → Preview to see dangling paths.
      </p>
      <p>
        Moving slskd’s download folders works the same way: set the new paths in Settings, restart so Docker picks up the
        bind mounts, then move any files from the old locations if you still need them.
      </p>
      <p>
        If a banner says a library or download folder could not be read, macOS cannot see that path (unmounted NAS, asleep
        volume, wrong path). Remount the disk or fix the path under Settings → Library files; downloads resume on their own
        when the folder is readable again.
      </p>
    </section>

    <section class="help-section">
      <h2><AppIcon name="refresh" /> Auto hunt</h2>
      <p>
        <a
          class="help-link"
          :href="helpNavHref({ kind: 'hunt', stage: 'auto' })"
          @click="follow({ kind: 'hunt', stage: 'auto' })"
        >Hunt → Auto</a>
        runs the same hunt and download-best steps for a filtered slice of your collection without clicking each time.
        Set the scope with the same filters as the collection (search, decades, genres, styles, artist index), turn it
        on, and the server queues searches, then downloads the top source when a hunt succeeds.
      </p>
      <p>
        Releases that need a decision—below your quality floor, contested track lists, or similar—are skipped and stay in
        <a class="help-link" :href="helpNavHref({ kind: 'needs-you' })" @click="follow({ kind: 'needs-you' })">
          Needs you
        </a>.
        Turn auto off to change the filter. If the disk space guard trips, auto pauses until there is room again; you can
        still start hunts manually from the collection.
      </p>
    </section>

    <section class="help-section">
      <h2><AppIcon name="refresh" /> Auto-retry and when you step in</h2>
      <p>
        Downloads do not always finish on the first try: a peer goes offline, the queue stalls, or the network
        hiccups. Releases in
        <a class="help-link" :href="helpNavHref({ kind: 'handling' })" @click="follow({ kind: 'handling' })">
          Handling → Auto-retrying
        </a>
        are being tried again for you on a schedule you can adjust in
        <a class="help-link" :href="helpNavHref({ kind: 'settings' })" @click="follow({ kind: 'settings' })">
          Settings
        </a>, up to a limit. When that limit is reached, the app can hunt once more and try only the tracks still missing
        from sources at or above your quality floor, before it stops and asks for help.
      </p>
      <p>
        <a class="help-link" :href="helpNavHref({ kind: 'needs-you' })" @click="follow({ kind: 'needs-you' })">
          Needs you
        </a>
        is the inbox for the rest: a search that failed, a download that gave up, sources that do not agree, or
        nothing that meets your quality bar yet. Retry from there, hunt again, or use
        <a class="help-link" :href="helpNavHref({ kind: 'search' })" @click="follow({ kind: 'search' })">
          Manual search
        </a>
        when you want to type your own Soulseek query. You stay in control; the app handles the repetitive searching
        and ranking.
      </p>
    </section>
  </article>

  <aside class="help-aside" aria-label="About this app">
    <div class="help-brand">
      <p class="help-app-name">darksoulseek</p>
      <p v-if="appVersion" class="help-build">
        Version {{ appVersion }}<span class="mono"> · {{ commitSha }}</span>
      </p>
      <img class="help-logo" src="/logo.png" alt="" />
    </div>
  </aside>
  </div>
  </section>
</template>

<style scoped>
.help-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 28px;
  align-items: start;
  width: 100%;
}

.help-main {
  display: flex;
  flex-direction: column;
  gap: 28px;
  min-width: 0;
}

.help-aside {
  min-width: 0;
}

.help-brand {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-width: 0;
  text-align: center;
}

.help-logo {
  display: block;
  width: 100%;
  height: auto;
  object-fit: contain;
}

.help-app-name {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  letter-spacing: -0.02em;
  color: var(--fg);
}

.help-build {
  margin: 0;
  font-size: 13px;
  line-height: 1.4;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}

.help-build .mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}

@media (max-width: 720px) {
  .help-layout {
    grid-template-columns: minmax(0, 1fr);
  }

  .help-aside {
    order: -1;
  }
}

.help-section h2 {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 10px;
  font-size: 17px;
  font-weight: 600;
}

.help-section h2 :deep(svg) {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
  color: var(--accent-text);
}

.help-section p {
  margin: 0 0 10px;
  max-width: 52ch;
  font-size: 14px;
  line-height: 1.55;
  color: var(--fg-2);
}

.help-section p:last-child {
  margin-bottom: 0;
}

.help-link {
  color: var(--fg);
  font-weight: 600;
  text-decoration: underline;
  text-decoration-color: color-mix(in srgb, var(--accent-text) 50%, transparent);
  text-underline-offset: 2px;
  text-decoration-thickness: 1px;
}

@media (hover: hover) and (pointer: fine) {
  .help-link:hover {
    color: var(--accent-text);
    text-decoration-color: var(--accent-text);
  }
}

.help-link:focus-visible {
  outline: 2px solid var(--accent-text);
  outline-offset: 2px;
  border-radius: 2px;
}
</style>
