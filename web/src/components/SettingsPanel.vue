<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { useIntervalFn } from "@vueuse/core";

import type { SettingsResponse } from "../../../src/app.ts";
import type { MatchMode } from "../../../src/settings/match-settings.ts";
import {
  MAX_AUTO_RETRY_ATTEMPTS,
  MAX_AUTO_RETRY_MINUTES,
  MIN_AUTO_RETRY_MINUTES,
} from "../../../src/settings/auto-retry-settings.ts";
import { PAGE_SIZES, type PageSize } from "../../../src/settings/page-size.ts";
import type { QualityTier } from "../../../src/search/audio.ts";
import { fetchSettings, enrichFromDiscogs, saveSettings, syncFromDiscogs, uploadCollectionCsv, checkSetup, pickFolder, cleanupLibrary, fillMissingCovers, fetchCoverProgress, type CoverProgress, type CoverSummary, type LibraryCleanupReport, type SetupCheck } from "../api.ts";
import { TIER_LABELS } from "../format.ts";
import AppIcon from "./AppIcon.vue";

const props = defineProps<{
  openDiagnostics?: boolean;
}>();

const emit = defineEmits<{ saved: [settings: SettingsResponse] }>();

const settingsSections = [
  { id: "connections", label: "Connections" },
  { id: "collection", label: "Your collection" },
  { id: "hunting", label: "Hunting rules" },
  { id: "quality", label: "Quality" },
  { id: "library", label: "Library files" },
  { id: "lists", label: "Lists & appearance" },
] as const;

type SettingsSectionId = (typeof settingsSections)[number]["id"];

const activeSection = ref<SettingsSectionId>("connections");

const jumpSection = (id: SettingsSectionId): void => {
  activeSection.value = id;
  document.getElementById(`settings-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
};

// The CSV import. One job at a time, so the button cannot be double-fired.
const importFile = ref<File | null>(null);
const importNotice = ref<string | null>(null);
const importError = ref<string | null>(null);
const isImporting = ref(false);

const pickFile = (event: Event): void => {
  const input = event.target as HTMLInputElement;
  importFile.value = input.files?.[0] ?? null;
  importNotice.value = null;
  importError.value = null;
};

const runImport = async (): Promise<void> => {
  const file = importFile.value;
  if (file === null || isImporting.value) return;
  isImporting.value = true;
  importError.value = null;
  importNotice.value = null;
  try {
    const summary = await uploadCollectionCsv(file);
    importNotice.value =
      `${summary.recordsNew} new, ${summary.recordsUpdated} updated` +
      (summary.duplicateRows > 0 ? `, ${summary.duplicateRows} duplicate rows` : "") +
      ".";
    importFile.value = null;
  } catch (error) {
    importError.value = error instanceof Error ? error.message : "Import failed.";
  } finally {
    isImporting.value = false;
  }
};

// Discogs: enrichment fills metadata on rows that exist, sync adds rows that do not.
const discogsNotice = ref<string | null>(null);
const discogsError = ref<string | null>(null);
const discogsJob = ref<"enrich" | "sync" | "sync-full" | null>(null);

const runDiscogs = async (job: "enrich" | "sync" | "sync-full"): Promise<void> => {
  if (discogsJob.value !== null) return;
  discogsJob.value = job;
  discogsError.value = null;
  discogsNotice.value = null;
  try {
    if (job === "enrich") {
      const summary = await enrichFromDiscogs();
      discogsNotice.value = `${summary.updated} updated, ${summary.unchanged} already current, over ${summary.pages} page(s).`;
    } else {
      const summary = await syncFromDiscogs(job === "sync-full");
      discogsNotice.value =
        `${summary.inserted} added, ${summary.refreshed} refreshed, ` +
        `${summary.updated} with new metadata, over ${summary.requests} request(s).`;
    }
  } catch (error) {
    discogsError.value = error instanceof Error ? error.message : "Discogs request failed.";
  } finally {
    discogsJob.value = null;
  }
};

const settings = ref<SettingsResponse | null>(null);
const draftMode = ref<MatchMode>("strict");
const draftCatalogSignal = ref(true);
const draftPageSize = ref<PageSize>(100);
// Best first. The arrows move a tier one place, which is all the control this needs.
const draftTierOrder = ref<QualityTier[]>([]);
const draftFloorTier = ref<QualityTier | null>(null);
// Failed downloads retried on a timer.
const draftAutoRetry = ref(false);
const draftAutoRetryMinutes = ref(30);
// Read at startup by the mover. A save here does nothing until the next boot.
const draftLibraryDir = ref("");
const connectionCheck = ref<SetupCheck | null>(null);
const isChecking = ref(false);
const isPicking = ref(false);
const loadError = ref<string | null>(null);
const saveError = ref<string | null>(null);
const checkError = ref<string | null>(null);
const pickError = ref<string | null>(null);
const isSaving = ref(false);
const savedNotice = ref(false);

const tierLabel = (tier: QualityTier): string => TIER_LABELS[tier] ?? tier;

const sameOrder = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((tier, index) => tier === b[index]);

// Same rule as isBelowFloor: the cutoff itself is kept, everything after it in this order is not.
const isDraftBelow = (tier: QualityTier): boolean => {
  const floor = draftFloorTier.value;
  if (floor === null) return false;
  return draftTierOrder.value.indexOf(tier) > draftTierOrder.value.indexOf(floor);
};

const matchDirty = computed(
  () =>
    settings.value !== null &&
    (draftMode.value !== settings.value.mode || draftCatalogSignal.value !== settings.value.catalogSignal),
);
const qualityDirty = computed(
  () =>
    settings.value !== null &&
    (draftFloorTier.value !== settings.value.floorTier ||
      !sameOrder(draftTierOrder.value, settings.value.tierOrder)),
);
const retryDirty = computed(
  () =>
    settings.value !== null &&
    (draftAutoRetry.value !== settings.value.autoRetry.enabled ||
      draftAutoRetryMinutes.value !== settings.value.autoRetry.minutes),
);
const pageDirty = computed(
  () => settings.value !== null && draftPageSize.value !== settings.value.pageSize,
);
const libraryDirty = computed(
  () => settings.value !== null && draftLibraryDir.value.trim() !== settings.value.libraryDir,
);

const isDirty = computed(
  () => matchDirty.value || qualityDirty.value || retryDirty.value || pageDirty.value || libraryDirty.value,
);

// Said at save time, and only for what actually changed. Each setting takes effect on a different clock.
const pendingNotes = computed(() => {
  const notes: string[] = [];
  if (matchDirty.value) notes.push("Match rules apply to the next search.");
  if (qualityDirty.value) notes.push("Quality applies as soon as this saves, including candidates you already have.");
  if (retryDirty.value) notes.push("Auto-retry applies on the next check.");
  if (pageDirty.value) notes.push("Page size applies to Collection and Downloads now.");
  if (libraryDirty.value) notes.push("The library folder applies after a restart.");
  return notes;
});

const catalogHint = computed(() =>
  draftMode.value === "strict"
    ? "In Strict, a catalog number only ranks a folder that already has the artist and the title. It never lets a miss through."
    : "In Loose, a catalog number can also pull a near-miss over the line when most of the words already match.",
);

const applySettings = (next: SettingsResponse): void => {
  settings.value = next;
  draftMode.value = next.mode;
  draftCatalogSignal.value = next.catalogSignal;
  draftPageSize.value = next.pageSize;
  draftTierOrder.value = [...next.tierOrder];
  draftFloorTier.value = next.floorTier;
  draftAutoRetry.value = next.autoRetry.enabled;
  draftAutoRetryMinutes.value = next.autoRetry.minutes;
  draftLibraryDir.value = next.libraryDir;
};

// Swaps the tier with its neighbour, or leaves the order alone at either end.
const moveTier = (index: number, delta: -1 | 1): void => {
  const target = index + delta;
  if (target < 0 || target >= draftTierOrder.value.length) return;
  const next = [...draftTierOrder.value];
  const [moved] = next.splice(index, 1);
  if (moved === undefined) return;
  next.splice(target, 0, moved);
  draftTierOrder.value = next;
};

const load = async (): Promise<void> => {
  try {
    applySettings(await fetchSettings());
    loadError.value = null;
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : "Unknown error";
  }
};

const save = async (): Promise<void> => {
  isSaving.value = true;
  saveError.value = null;
  savedNotice.value = false;
  try {
    const next = await saveSettings({
      mode: draftMode.value,
      catalogSignal: draftCatalogSignal.value,
      pageSize: draftPageSize.value,
      tierOrder: draftTierOrder.value,
      floorTier: draftFloorTier.value,
      autoRetry: { enabled: draftAutoRetry.value, minutes: draftAutoRetryMinutes.value },
      libraryDir: draftLibraryDir.value.trim(),
    });
    applySettings(next);
    emit("saved", next);
    savedNotice.value = true;
  } catch (error) {
    saveError.value = error instanceof Error ? error.message : "Unknown error";
  } finally {
    isSaving.value = false;
  }
};

// Re-checks slskd and the forwarded port. The port check answers for the public internet, so it is
// the only honest way to know whether searches will return anything.
const runCheck = async (): Promise<void> => {
  if (isChecking.value) return;
  isChecking.value = true;
  checkError.value = null;
  try {
    connectionCheck.value = await checkSetup();
  } catch (error) {
    checkError.value = error instanceof Error ? error.message : "The check failed.";
  } finally {
    isChecking.value = false;
  }
};

// Tidies folders and file names this app already wrote. Preview first, because it moves real files.
const cleanupReport = ref<LibraryCleanupReport | null>(null);
const cleanupJob = ref<"preview" | "apply" | null>(null);
const cleanupError = ref<string | null>(null);
const mergedMoved = computed(() => (cleanupReport.value?.merged ?? []).reduce((sum, entry) => sum + entry.moved, 0));
const mergedRemoved = computed(() => (cleanupReport.value?.merged ?? []).reduce((sum, entry) => sum + entry.removed, 0));

const runCleanup = async (apply: boolean): Promise<void> => {
  if (cleanupJob.value !== null) return;
  cleanupJob.value = apply ? "apply" : "preview";
  cleanupError.value = null;
  try {
    cleanupReport.value = await cleanupLibrary(apply);
  } catch (error) {
    cleanupError.value = error instanceof Error ? error.message : "Cleanup failed.";
  } finally {
    cleanupJob.value = null;
  }
};

const coversSummary = ref<CoverSummary | null>(null);
const coversProgress = ref<CoverProgress | null>(null);
const coversError = ref<string | null>(null);
const isFillingCovers = ref(false);

// The pass runs on the server, so its progress is read back until it stops. Same shape as the wizard's image
// pull: a button that sits silent for a whole library is indistinguishable from one that did nothing.
const { pause: stopCoversPoll, resume: startCoversPoll } = useIntervalFn(
  async () => {
    try {
      const next = await fetchCoverProgress();
      coversProgress.value = next;
      if (!next.running) stopCoversPoll();
    } catch {
      // A missed poll is not worth a message; the POST below still reports the totals.
    }
  },
  1_000,
  { immediate: false },
);

const runCovers = async (): Promise<void> => {
  if (isFillingCovers.value) return;
  isFillingCovers.value = true;
  coversError.value = null;
  coversProgress.value = null;
  try {
    const running = fillMissingCovers();
    startCoversPoll();
    coversSummary.value = await running;
  } catch (error) {
    coversError.value = error instanceof Error ? error.message : "Cover pass failed.";
  } finally {
    stopCoversPoll();
    isFillingCovers.value = false;
  }
};

const browseLibrary = async (): Promise<void> => {
  if (isPicking.value) return;
  isPicking.value = true;
  pickError.value = null;
  try {
    const result = await pickFolder(draftLibraryDir.value);
    if (result.kind === "picked") draftLibraryDir.value = result.path;
    else if (result.kind === "unavailable") pickError.value = result.reason;
  } catch (error) {
    pickError.value = error instanceof Error ? error.message : "Could not open the folder dialog.";
  } finally {
    isPicking.value = false;
  }
};

onMounted(load);
onUnmounted(stopCoversPoll);
</script>

<template>
  <section class="settings">
    <p v-if="loadError" class="error" role="alert">{{ loadError }}</p>

    <nav class="settings-subnav" aria-label="Settings sections">
      <button
        v-for="entry in settingsSections"
        :key="entry.id"
        type="button"
        :class="{ active: activeSection === entry.id }"
        :aria-current="activeSection === entry.id ? 'true' : undefined"
        @click="jumpSection(entry.id)"
      >
        {{ entry.label }}
      </button>
    </nav>
    <p v-if="props.openDiagnostics" class="muted">
      Diagnostics are open below. Batches, slots and the activity log live there now.
    </p>

    <template v-if="settings">
      <h2 id="settings-connections"><AppIcon name="link" /> Connections</h2>
      <div class="block">
        <dl class="facts">
          <dt>slskd</dt>
          <dd>
            <span class="pill" :class="settings.slskdConfigured ? 'tone-done' : 'tone-failed'">
              {{ settings.slskdConfigured ? "Connected" : "Not set up" }}
            </span>
            <span>{{ settings.slskdConfigured ? settings.slskdUrl : "Run the setup wizard." }}</span>
          </dd>
          <dt>Discogs</dt>
          <dd>
            <span class="pill" :class="settings.discogsConfigured ? 'tone-done' : 'tone-attention'">
              {{ settings.discogsConfigured ? "Connected" : "Optional" }}
            </span>
            <span>
              {{
                settings.discogsConfigured
                  ? `Signed in as ${settings.discogsUsername}`
                  : "Without it, the collection comes from a CSV."
              }}
            </span>
          </dd>
        </dl>
        <div class="actions">
          <button type="button" :disabled="isChecking" @click="runCheck">
            <AppIcon name="refresh" />
            {{ isChecking ? "Checking…" : "Check connections" }}
          </button>
        </div>
        <p v-if="connectionCheck" :class="connectionCheck.slskd ? 'notice success' : 'error'" role="status">
          slskd {{ connectionCheck.slskd ? "is reachable and logged in" : "is not answering" }}.
          {{ connectionCheck.port.detail }}
        </p>
        <p v-if="checkError" class="error" role="alert">{{ checkError }}</p>
        <p class="muted">
          The Soulseek account and the slskd API key stay in <code>.env</code>. Docker reads them before this app
          starts. The setup wizard writes them.
        </p>
      </div>

      <h2 id="settings-collection"><AppIcon name="library" /> Your collection</h2>
      <p class="when">Runs now. Nothing in this section is part of Save.</p>
      <div class="block">
        <template v-if="settings.discogsConfigured">
          <div class="action-row">
            <button
              type="button"
              class="primary"
              :disabled="discogsJob !== null"
              @click="runDiscogs('sync-full')"
            >
              <AppIcon name="download" />
              {{ discogsJob === "sync-full" ? "Reading all pages…" : "Sync collection" }}
            </button>
            <p>Every page. Adds what is missing and refreshes what changed. About 20 seconds for 2,000 records.</p>
          </div>
          <div class="action-row">
            <button type="button" :disabled="discogsJob !== null" @click="runDiscogs('sync')">
              <AppIcon name="refresh" />
              {{ discogsJob === "sync" ? "Checking Discogs…" : "Check for new records" }}
            </button>
            <p>Newest pages only. Stops at the first record already here, so it usually costs one request.</p>
          </div>
          <div class="action-row">
            <button type="button" :disabled="discogsJob !== null" @click="runDiscogs('enrich')">
              <AppIcon name="music" />
              {{ discogsJob === "enrich" ? "Reading Discogs…" : "Fill metadata only" }}
            </button>
            <p>Genres, styles and covers on records already in the list. Does not add or remove any.</p>
          </div>
          <p class="muted">Search progress and downloads are left alone.</p>
        </template>
        <p v-else class="muted">
          Discogs is not connected. The setup wizard stores the username and token. Until then, use a CSV.
        </p>

        <div class="csv">
          <p>A Discogs CSV writes the same fields. A release you already have is updated, not duplicated.</p>
          <div class="actions">
            <input
              type="file"
              accept=".csv,text/csv"
              aria-label="Collection CSV file"
              :disabled="isImporting"
              @change="pickFile"
            />
            <button type="button" :disabled="importFile === null || isImporting" @click="runImport">
              <AppIcon name="save" />
              {{ isImporting ? "Importing…" : "Import CSV" }}
            </button>
          </div>
          <p v-if="importNotice" class="notice success" role="status">{{ importNotice }}</p>
          <p v-if="importError" class="error" role="alert">{{ importError }}</p>
        </div>
        <p v-if="discogsNotice" class="notice success" role="status">{{ discogsNotice }}</p>
        <p v-if="discogsError" class="error" role="alert">{{ discogsError }}</p>
      </div>

      <h2 id="settings-hunting"><AppIcon name="sliders" /> Hunting rules</h2>
      <p class="when">The next search uses this. A search already running keeps the rules it started with.</p>
      <fieldset class="choices">
        <legend>How a folder matches</legend>
        <label class="choice" :class="{ active: draftMode === 'strict' }">
          <input
            type="radio"
            name="match-mode"
            :checked="draftMode === 'strict'"
            @change="draftMode = 'strict'"
          />
          <span>
            <strong>Strict</strong>
            Artist and title must both appear, as whole phrases, in the folder name. Fewer results, fewer wrong albums.
          </span>
        </label>
        <label class="choice" :class="{ active: draftMode === 'loose' }">
          <input
            type="radio"
            name="match-mode"
            :checked="draftMode === 'loose'"
            @change="draftMode = 'loose'"
          />
          <span>
            <strong>Loose</strong>
            Most of the artist and title words are enough. More results, more wrong albums.
          </span>
        </label>
      </fieldset>
      <label class="option">
        <input v-model="draftCatalogSignal" type="checkbox" />
        <span>Count a catalog number found in the folder name.</span>
      </label>
      <p class="when">{{ catalogHint }}</p>

      <h2 id="settings-quality"><AppIcon name="music" /> Quality</h2>
      <p class="when">
        Applies as soon as you save, including candidates already found. Download best takes the top row whose source
        is available, and skips a release whose best match is under the cutoff.
      </p>
      <fieldset class="group">
        <legend>Preference</legend>
        <div class="tier-head" aria-hidden="true">
          <span></span>
          <span>Best first</span>
          <span></span>
          <span></span>
          <span>Cutoff</span>
        </div>
        <ol class="tiers">
          <li
            v-for="(tier, index) in draftTierOrder"
            :key="tier"
            :class="{ floor: draftFloorTier === tier, below: isDraftBelow(tier) }"
          >
            <span class="rank">{{ index + 1 }}</span>
            <span class="name">
              {{ tierLabel(tier) }}
              <span v-if="draftFloorTier === tier" class="tag">worst auto-download</span>
              <span v-else-if="isDraftBelow(tier)" class="tag">left for you</span>
            </span>
            <button
              type="button"
              class="link"
              :disabled="index === 0"
              :aria-label="`Move ${tierLabel(tier)} up`"
              @click="moveTier(index, -1)"
            >
              ↑
            </button>
            <button
              type="button"
              class="link"
              :disabled="index === draftTierOrder.length - 1"
              :aria-label="`Move ${tierLabel(tier)} down`"
              @click="moveTier(index, 1)"
            >
              ↓
            </button>
            <label class="cutoff">
              <input
                v-model="draftFloorTier"
                type="radio"
                name="quality-floor"
                :value="tier"
                :aria-label="`Cutoff at ${tierLabel(tier)}`"
              />
            </label>
          </li>
        </ol>
        <label class="option none">
          <input v-model="draftFloorTier" type="radio" name="quality-floor" :value="null" />
          <span>No cutoff. Download best may take whatever ranks first.</span>
        </label>
      </fieldset>
      <p class="when">
        The cutoff is the worst quality Download best will send on its own. Lower rows stay in the list, marked, and
        you send them yourself. Moving a row changes what "under the cutoff" means.
      </p>

      <h2><AppIcon name="refresh" /> Failed downloads</h2>
      <p class="when">Applies on the next check. No restart.</p>
      <label class="option">
        <input v-model="draftAutoRetry" type="checkbox" />
        <span>Retry failed downloads on a timer.</span>
      </label>
      <label class="field" :class="{ dim: !draftAutoRetry }">
        <span>First wait</span>
        <input
          v-model.number="draftAutoRetryMinutes"
          type="number"
          :min="MIN_AUTO_RETRY_MINUTES"
          :max="MAX_AUTO_RETRY_MINUTES"
          :disabled="!draftAutoRetry"
          class="minutes"
        />
        <span>minutes</span>
      </label>
      <p class="when">
        Then twice as long each try, up to a day, and stop after {{ MAX_AUTO_RETRY_ATTEMPTS }}. Each try asks other
        sources first, then the same peer again. Retry by hand starts the count over. A failed search is not retried.
      </p>

      <h2 id="settings-lists"><AppIcon name="list" /> Lists &amp; appearance</h2>
      <p class="when">Collection and Downloads use this as soon as you save.</p>
      <label class="field">
        <span>Releases per page</span>
        <select v-model.number="draftPageSize">
          <option v-for="size in PAGE_SIZES" :key="size" :value="size">{{ size }}</option>
        </select>
      </label>

      <h2 id="settings-library"><AppIcon name="folder" /> Library files</h2>
      <p class="when">Finished albums are filed here as Artist - Title. Restart after saving. The mover reads this path at startup.</p>
      <label class="field">
        <span>Folder</span>
        <input v-model="draftLibraryDir" type="text" spellcheck="false" class="path-input" />
        <button type="button" :disabled="isPicking" @click="browseLibrary">
          <AppIcon name="folder" />
          {{ isPicking ? "Choosing…" : "Browse" }}
        </button>
      </label>
      <p v-if="pickError" class="error" role="alert">{{ pickError }}</p>

      <h2><AppIcon name="music" /> Cover art</h2>
      <p class="when">
        The cover from Discogs is written inside the audio files, so a track copied on its own still shows its
        album. A folder whose format cannot hold a picture (WAV, AIFF, AAC, Ogg) gets a <code>cover.jpg</code>
        beside the music instead.
      </p>
      <div class="cleanup-actions">
        <button type="button" :disabled="isFillingCovers" @click="runCovers">
          <AppIcon name="download" />
          {{ isFillingCovers ? "Fetching covers…" : "Fill missing covers" }}
        </button>
      </div>
      <div
        v-if="isFillingCovers"
        class="bar"
        role="progressbar"
        :aria-valuenow="coversProgress?.done ?? 0"
        aria-valuemin="0"
        :aria-valuemax="coversProgress?.total ?? 0"
      >
        <span
          :style="{ width: `${coversProgress === null || coversProgress.total === 0 ? 5 : Math.round((coversProgress.done / coversProgress.total) * 100)}%` }"
        ></span>
      </div>
      <p v-if="isFillingCovers" class="muted">
        <template v-if="(coversProgress?.total ?? 0) === 0">Checking the library…</template>
        <template v-else>
          {{ coversProgress?.done ?? 0 }} of {{ coversProgress?.total }} folders. Each track is copied with the art
          added, so a big one takes a moment.
        </template>
      </p>
      <p v-if="coversError" class="error" role="alert">{{ coversError }}</p>
      <p v-if="coversSummary" class="notice success" role="status">
        {{ coversSummary.embedded }} embedded, {{ coversSummary.written }} written beside,
        {{ coversSummary.skipped }} already there, {{ coversSummary.failed }} failed.
      </p>

      <h2><AppIcon name="refresh" /> Tidy the library</h2>
      <p class="when">
        Merges the "Artist - Title [id]" folders this app used to create into their plain "Artist - Title" folder,
        and strips website tags, underscores and stray spaces from file names. Files are moved, not copied. Nothing is
        deleted except a file the target folder already has under the same name and size.
      </p>
      <div class="cleanup-actions">
        <button type="button" :disabled="cleanupJob !== null" @click="runCleanup(false)">
          {{ cleanupJob === "preview" ? "Checking…" : "Preview" }}
        </button>
        <button
          type="button"
          :disabled="cleanupJob !== null || cleanupReport === null || cleanupReport.dryRun === false"
          @click="runCleanup(true)"
        >
          {{ cleanupJob === "apply" ? "Tidying…" : "Tidy now" }}
        </button>
      </div>
      <p v-if="cleanupError" class="error" role="alert">{{ cleanupError }}</p>
      <div v-if="cleanupReport !== null" class="cleanup-report">
        <p v-if="cleanupReport.dryRun" class="notice">Preview only. Nothing has changed yet.</p>
        <p v-else class="notice success"><AppIcon name="check" /> Library tidied.</p>
        <ul>
          <li>
            {{ cleanupReport.merged.length }} folder(s) merged
            <template v-if="!cleanupReport.dryRun">
              ({{ mergedMoved }} files moved, {{ mergedRemoved }} duplicates dropped)
            </template>
          </li>
          <li>{{ cleanupReport.renamed.length }} file name(s) cleaned</li>
          <li v-if="cleanupReport.untracked.length > 0">
            {{ cleanupReport.untracked.length }} folder(s) no release points at, left alone
          </li>
          <li v-if="cleanupReport.dangling.length > 0">
            {{ cleanupReport.dangling.length }} release(s) whose folder is gone, left alone
          </li>
        </ul>
      </div>

      <div class="savebar">
        <button type="button" class="primary" :disabled="!isDirty || isSaving" @click="save">
          <AppIcon name="save" />
          {{ isSaving ? "Saving…" : "Save" }}
        </button>
        <ul v-if="pendingNotes.length > 0" class="pending">
          <li v-for="note in pendingNotes" :key="note">{{ note }}</li>
        </ul>
        <span v-else-if="savedNotice" class="notice success" role="status">
          <AppIcon name="check" />
          Saved.
        </span>
      </div>
      <p v-if="saveError" class="error" role="alert">{{ saveError }}</p>
    </template>
  </section>
</template>

<style scoped>
.settings {
  max-width: 42rem;
  margin-top: 4px;
}
h2 {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 22px 0 4px;
  font-size: 14px;
  font-weight: 600;
  color: var(--accent-text);
}
.when {
  margin: 0 0 8px;
  color: var(--muted);
  font-size: 13px;
}
.group,
.block {
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface);
  padding: 10px 12px;
  margin: 0 0 8px;
}
legend {
  font-size: 13px;
  color: var(--muted);
  padding: 0 4px;
}
.choices {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  border: none;
  margin: 0 0 8px;
  padding: 0;
}
.choice {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface);
  font-size: 13px;
  line-height: 1.4;
  cursor: pointer;
}
.choice.active {
  border-color: var(--accent-border);
  background: var(--accent-bg);
}
.choice strong {
  display: block;
  font-size: 14px;
  margin-bottom: 2px;
}
.choice input {
  margin-top: 3px;
}
.option {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  font-size: 14px;
  padding: 4px 0;
  cursor: pointer;
}
.option input {
  margin-top: 3px;
}
.option.none {
  margin-top: 6px;
  padding-top: 8px;
  border-top: 1px solid var(--border);
}
.field {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 14px;
}
.field.dim {
  opacity: 0.55;
}
.field select,
.minutes,
.path-input {
  padding: 4px 8px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  font-size: 13px;
  background: var(--surface);
  color: var(--text);
}
.minutes {
  width: 5.5em;
}
.path-input {
  flex: 1;
  min-width: 0;
  font-family: ui-monospace, monospace;
}
.actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  margin: 10px 0 4px;
}
.muted,
.action-row p,
.csv > p {
  color: var(--muted);
  font-size: 13px;
  margin: 4px 0;
}
.action-row p,
.csv > p {
  margin: 0;
}
.cleanup-actions {
  display: flex;
  gap: 8px;
  margin: 4px 0;
}
/* Same bar as the setup wizard's image pull, kept local because that one is scoped. */
.bar {
  height: 4px;
  margin: 6px 0 2px;
  border-radius: 2px;
  background: var(--hover);
  overflow: hidden;
}
.bar span {
  display: block;
  height: 100%;
  background: var(--accent-text);
  transition: width 0.4s ease;
}
.cleanup-report ul {
  margin: 4px 0;
  padding-left: 18px;
}
.notice.success {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 8px;
}
.tier-head,
.tiers li {
  display: grid;
  grid-template-columns: 1.4rem 1fr auto auto auto;
  gap: 6px;
  align-items: center;
}
.tier-head {
  padding: 0 0 4px;
  color: var(--muted);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.tier-head span:last-child {
  text-align: center;
}
.tiers {
  list-style: none;
  margin: 0;
  padding: 0;
  font-size: 14px;
}
.tiers li {
  padding: 3px 0;
}
.tiers li.floor {
  box-shadow: inset 0 -1px 0 var(--warning-border);
}
.tiers li.below {
  color: var(--danger);
}
.rank {
  color: var(--muted);
  font-variant-numeric: tabular-nums;
  font-size: 12px;
}
.name {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.tag {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.02em;
  text-transform: uppercase;
  color: var(--warning);
}
.below .tag {
  color: var(--danger);
}
.cutoff {
  display: flex;
  justify-content: center;
}
.facts {
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: 8px 16px;
  align-items: center;
  font-size: 14px;
  margin: 0;
}
.facts dt {
  color: var(--muted);
}
.facts dd {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin: 0;
}
.action-row {
  display: grid;
  grid-template-columns: 13rem 1fr;
  gap: 8px 14px;
  align-items: center;
  padding: 8px 0;
}
.action-row + .action-row {
  border-top: 1px solid var(--border);
}
.action-row button {
  justify-content: flex-start;
}
.csv {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--border);
}
.savebar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 16px;
  margin-top: 18px;
  padding: 10px 12px;
  background: var(--surface);
  border: 1px solid var(--border-strong);
  border-radius: 8px;
}
.pending {
  flex: 1;
  margin: 0;
  padding: 0;
  list-style: none;
  color: var(--muted);
  font-size: 13px;
}
.settings-subnav {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 16px;
}
.settings-subnav button {
  border-radius: var(--r-sm, 5px);
}
.settings-subnav button.active {
  background: var(--accent-soft);
  border-color: var(--accent-line);
  color: var(--accent);
  font-weight: 600;
}
@media (max-width: 640px) {
  .choices,
  .action-row {
    grid-template-columns: 1fr;
  }
}
</style>
