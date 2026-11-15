<script setup lang="ts">
import { onMounted, ref } from "vue";

import { helpNavHref, type HelpNavTarget } from "../help-nav.ts";
import { fetchSettings } from "../api.ts";
import AppIcon from "./AppIcon.vue";

const emit = defineEmits<{ navigate: [target: HelpNavTarget]; diagnostics: [] }>();

// Shown in the aside so the address is visible before anyone clicks anything.
const diagnosticsEmail = "contact@maxencerobinet.fr";

const openDiagnostics = (): void => emit("diagnostics");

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
      <h2><AppIcon name="bookmark" /> Your Discogs wantlist</h2>
      <p>
        <a class="help-link" :href="helpNavHref({ kind: 'wantlist' })" @click="follow({ kind: 'wantlist' })">
          Wantlist
        </a>
        is a second list, beside your collection: the records you saved on Discogs but do not own yet. It comes down
        with the same Discogs sync as your collection, so there is no separate button to press.
      </p>
      <p>
        A want is never counted as a record you own. The record total, the status tabs and every filter keep describing
        your collection only; the summary line reports wants beside it instead of adding them in
        (<em>1,204 of 2,029 records · 37 wanted</em>). A record that is on both lists stays one row, marked
        <strong>Wanted</strong> with the date Discogs recorded, and it appears in both places.
      </p>
      <p>
        The Wantlist page uses the same tabs and filters as your collection, but the wording says what a want is: what
        still needs a search, and what is already <strong>On disk</strong>. You can search and download from there
        exactly as you would from the collection. A want that lands on disk stays on the list marked
        <em>On disk</em> — the app will not take it off for you, because only you decide when you are done with it.
        Clear it on Discogs and the next sync mirrors that here.
      </p>
      <p>
        Opening a wanted record shows “On your Discogs wantlist since …” with a
        <strong>Remove from wantlist</strong> button. That removal is local: darksoulseek has never written to your
        Discogs account, so the next sync puts the want back until you remove it on Discogs itself.
      </p>
    </section>

    <section class="help-section">
      <h2><AppIcon name="music" /> Best candidates and quality</h2>
      <p>
        A search usually turns up more than one upload. The app ranks them by how many Discogs tracks each folder actually
        matches, then by the quality order you set in Settings. When the tracklist is not loaded yet, it falls back to file
        count and quality alone. You can open any release to see the ranked list and pick a different source.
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
      <h2><AppIcon name="sliders" /> Compare and choose a source</h2>
      <p>
        When the best-quality folder and the most complete one are not the same release, the row moves to
        <a
          class="help-link"
          :href="helpNavHref({ kind: 'needs-you', lane: 'contested' })"
          @click="follow({ kind: 'needs-you', lane: 'contested' })"
        >Needs you → Sources disagree</a>
        and the <strong>Compare</strong> button opens a full-page compare view for that album (linkable at
        <code>/release/…/compare</code>).
      </p>
      <p>
        The dialog lines up a few sources side by side against the Discogs tracklist: which tracks each folder actually
        holds, file quality, and extras that do not match the listing. Ranking for download uses
        <strong>track coverage first, then quality</strong>, so a short high-quality rip is not treated as the automatic
        winner over a complete copy in another format.
      </p>
      <p>
        Use <strong>Complete album</strong> when you want the whole tracklist, or <strong>Cherry-pick</strong> to
        choose specific songs (nothing is pre-selected — check the tracks you want, then download). The headline
        button follows that choice: one complete folder when every track is covered, otherwise the
        <strong>best copy of each track</strong> from the peers you’re aiming at, or a <strong>partial mix</strong>
        when some of those tracks are missing on the network.
      </p>
      <p>
        The track list on the left shows which peer would supply each title. <strong>Sources</strong> on the right
        stay visible so opening folders does not jump the layout. Bulk <em>Download best</em> still skips these releases
        until you choose or the hunt clearly has one full folder at the top.
      </p>
      <p>
        Short albums in your collection open with a <strong>Tracklist</strong> panel on the release page: one row per
        Discogs position, what is on disc, and what a peer could still supply. On the collection list the row stays
        <strong>Open folder</strong> and only shows the count (<em>3 of 11 tracks</em>) — there is no Download missing
        button there.
      </p>
      <p>
        <a
          class="help-link"
          :href="helpNavHref({ kind: 'needs-you', lane: 'incomplete_album' })"
          @click="follow({ kind: 'needs-you', lane: 'incomplete_album' })"
        >Incomplete tracklist</a>
        is one list of every album in your library that is short of its Discogs tracklist. Albums you already committed
        to (a partial mix or a cherry-pick) come first; albums you accepted as a shorter folder are listed below them
        with the same <strong>View missing</strong> action as committed albums. Open any row to reach the Tracklist panel and queue
        or hunt only the missing positions. An album with no files on disk at all is a download problem, not an
        incomplete tracklist, so it appears under Needs you → Out of retries instead.
      </p>
      <p>
        A release leaves the list once every wanted track is in your library, or when you dismiss it. A cherry-pick
        partial only counts the <strong>tracks you selected</strong>, not the whole Discogs listing.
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
        Moving slskd’s download folders works the same way: set the new paths in Settings, then restart so the engine picks up the
        bind mounts, then move any files from the old locations if you still need them.
      </p>
      <p>
        If a banner says a library or download folder could not be read, macOS cannot see that path (unmounted NAS, asleep
        volume, wrong path). Remount the disk or fix the path under Settings → Library files; downloads resume on their own
        when the folder is readable again.
      </p>
    </section>

    <section class="help-section">
      <h2><AppIcon name="list" /> Still missing, gap scout, and auto-queue</h2>
      <p>
        <a
          class="help-link"
          :href="helpNavHref({ kind: 'needs-you', lane: 'incomplete_album' })"
          @click="follow({ kind: 'needs-you', lane: 'incomplete_album' })"
        >Needs you → Still missing</a>
        lists albums you downloaded as a partial mix. When every missing track has a source above your quality floor,
        the row shows a green <strong>Ready to queue</strong> status. You can still open the release and pick files
        yourself.
      </p>
      <p>
        Under
        <a class="help-link" :href="helpNavHref({ kind: 'settings' })" @click="follow({ kind: 'settings' })">
          Settings → Still missing
        </a>,
        <strong>Gap scout</strong> prefetches hunts for that backlog only when your search queue is not busy — unlike
        <a
          class="help-link"
          :href="helpNavHref({ kind: 'hunt', stage: 'auto' })"
          @click="follow({ kind: 'hunt', stage: 'auto' })"
        >Hunt → Auto</a>, which runs on a filtered slice of the collection.
        <strong>Auto-queue when ready</strong> is separate: after any hunt settles (yours or the scout’s), the app can
        queue every missing pick above your floor.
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
      <p>
        Auto only touches your collection by default. The <strong>Include wantlist</strong> switch on that page widens
        it to your
        <a class="help-link" :href="helpNavHref({ kind: 'wantlist' })" @click="follow({ kind: 'wantlist' })">
          Discogs wantlist
        </a>
        as well, so unattended runs can go after records you saved but never bought. It stays off until you turn it on,
        and it composes with the scope you already set rather than replacing it. You can flip it while auto is running;
        it applies on the next pass.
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
      <!-- Sits under the logo, where someone looking for support goes first. It opens the page that both checks the
           app and builds the zip to send. -->
      <button type="button" class="help-diagnostics" @click="openDiagnostics">
        <AppIcon name="activity" />
        Run diagnostics
      </button>
      <p class="help-aside-note">
        Checks every layer, then builds a zip you can email to
        <a class="help-link" :href="`mailto:${diagnosticsEmail}`">{{ diagnosticsEmail }}</a>.
      </p>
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

.help-diagnostics {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-top: 10px;
  width: 100%;
  justify-content: center;
}

.help-aside-note {
  margin: 6px 0 0;
  font-size: var(--type-caption);
  color: var(--muted);
  line-height: 1.4;
}
</style>
