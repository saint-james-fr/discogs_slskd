<script setup lang="ts">
import { computed, onMounted, ref } from "vue";

import type { SettingsResponse } from "../../../src/app.ts";
import type { MatchMode } from "../../../src/settings/match-settings.ts";
import {
  MAX_AUTO_RETRY_ATTEMPTS,
  MAX_AUTO_RETRY_MINUTES,
  MIN_AUTO_RETRY_MINUTES,
} from "../../../src/settings/auto-retry-settings.ts";
import { PAGE_SIZES, type PageSize } from "../../../src/settings/page-size.ts";
import type { QualityTier } from "../../../src/search/audio.ts";
import { fetchSettings, enrichFromDiscogs, saveSettings, syncFromDiscogs, uploadCollectionCsv, checkSetup, type SetupCheck } from "../api.ts";
import { TIER_LABELS } from "../format.ts";
import AppIcon from "./AppIcon.vue";

const emit = defineEmits<{ saved: [settings: SettingsResponse] }>();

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
      discogsNotice.value = `${summary.inserted} added, ${summary.updated} updated, over ${summary.requests} page(s).`;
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
// Runtime settings, kept in the database. They apply on the next restart.
const draftLibraryDir = ref("");
const draftBatchSize = ref(25);
const draftSearchConcurrency = ref(2);
const draftSearchTimeoutMs = ref(15_000);
const connectionCheck = ref<SetupCheck | null>(null);
const isChecking = ref(false);
const loadError = ref<string | null>(null);
const saveError = ref<string | null>(null);
const isSaving = ref(false);
const savedNotice = ref(false);

const sameOrder = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((tier, index) => tier === b[index]);

const isDirty = computed(
  () =>
    settings.value !== null &&
    (draftMode.value !== settings.value.mode ||
      draftCatalogSignal.value !== settings.value.catalogSignal ||
      draftPageSize.value !== settings.value.pageSize ||
      draftFloorTier.value !== settings.value.floorTier ||
      draftAutoRetry.value !== settings.value.autoRetry.enabled ||
      draftAutoRetryMinutes.value !== settings.value.autoRetry.minutes ||
      draftLibraryDir.value.trim() !== settings.value.libraryDir ||
      draftBatchSize.value !== settings.value.batchSize ||
      draftSearchConcurrency.value !== settings.value.searchConcurrency ||
      draftSearchTimeoutMs.value !== settings.value.searchTimeoutMs ||
      !sameOrder(draftTierOrder.value, settings.value.tierOrder)),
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
  draftBatchSize.value = next.batchSize;
  draftSearchConcurrency.value = next.searchConcurrency;
  draftSearchTimeoutMs.value = next.searchTimeoutMs;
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
      batchSize: draftBatchSize.value,
      searchConcurrency: draftSearchConcurrency.value,
      searchTimeoutMs: draftSearchTimeoutMs.value,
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
  try {
    connectionCheck.value = await checkSetup();
  } catch (error) {
    saveError.value = error instanceof Error ? error.message : "The check failed.";
  } finally {
    isChecking.value = false;
  }
};

onMounted(load);
</script>

<template>
  <section class="settings">
    <p v-if="loadError" class="error" role="alert">{{ loadError }}</p>

    <template v-if="settings">
      <h2><AppIcon name="library" /> Collection</h2>

      <!-- The CSV is how records get here in bulk. Everything Discogs adds is metadata on top of it. -->
      <div class="block">
        <p class="muted">
          Import a collection CSV exported from Discogs. Re-importing is safe: known releases are updated, not duplicated.
        </p>
        <div class="actions">
          <input
            type="file"
            accept=".csv,text/csv"
            aria-label="Collection CSV file"
            :disabled="isImporting"
            @change="pickFile"
          />
          <button type="button" class="primary" :disabled="importFile === null || isImporting" @click="runImport">
            <AppIcon name="save" />
            {{ isImporting ? "Importing…" : "Import" }}
          </button>
        </div>
        <p v-if="importNotice" class="notice success" role="status">{{ importNotice }}</p>
        <p v-if="importError" class="error" role="alert">{{ importError }}</p>
      </div>

      <label class="field">
        <span>Releases per page</span>
        <select v-model.number="draftPageSize">
          <option v-for="size in PAGE_SIZES" :key="size" :value="size">{{ size }}</option>
        </select>
      </label>

      <h2><AppIcon name="music" /> Discogs metadata</h2>
      <div class="block">
        <p class="muted">
          Fill genres, styles and cover art from Discogs. It only writes those fields, and never overrides anything
          the CSV provides.
        </p>
        <div class="actions">
          <button
            type="button"
            :disabled="!settings.discogsConfigured || discogsJob !== null"
            @click="runDiscogs('enrich')"
          >
            <AppIcon name="refresh" />
            {{ discogsJob === "enrich" ? "Reading Discogs…" : "Fill metadata" }}
          </button>
          <button
            type="button"
            :disabled="!settings.discogsConfigured || discogsJob !== null"
            @click="runDiscogs('sync')"
          >
            <AppIcon name="download" />
            {{ discogsJob === "sync" ? "Checking Discogs…" : "Check for new records" }}
          </button>
          <button
            type="button"
            :disabled="!settings.discogsConfigured || discogsJob !== null"
            @click="runDiscogs('sync-full')"
          >
            <AppIcon name="refresh" />
            {{ discogsJob === "sync-full" ? "Reading all pages…" : "Full rescan" }}
          </button>
        </div>
        <p v-if="!settings.discogsConfigured" class="muted">
          Discogs is not configured. Set DISCOGS_USERNAME and DISCOGS_TOKEN in .env.
        </p>
        <p v-else class="muted">
          Check reads only the newest pages and stops at the first one it already knows. Full rescan reads the whole
          collection, one request per 100 records, and finds records that were added to Discogs long ago.
        </p>
        <p v-if="discogsNotice" class="notice success" role="status">{{ discogsNotice }}</p>
        <p v-if="discogsError" class="error" role="alert">{{ discogsError }}</p>
      </div>

      <h2><AppIcon name="sliders" /> Matching</h2>
      <fieldset class="group">
        <legend>Match mode</legend>
        <label class="option">
          <input
            type="radio"
            name="match-mode"
            :checked="draftMode === 'strict'"
            @change="draftMode = 'strict'"
          />
          <span><strong>Strict</strong>: artist and title must appear as whole phrases in the folder name. Fewer, more reliable candidates.</span>
        </label>
        <label class="option">
          <input
            type="radio"
            name="match-mode"
            :checked="draftMode === 'loose'"
            @change="draftMode = 'loose'"
          />
          <span><strong>Loose</strong>: most words must match. More candidates, more false matches.</span>
        </label>
      </fieldset>

      <label class="option">
        <input v-model="draftCatalogSignal" type="checkbox" />
        <span>Catalog number bonus: a catalog number found in the folder name raises the score.</span>
      </label>

      <h2><AppIcon name="sliders" /> Quality</h2>
      <fieldset class="group">
        <legend>Preference, best first</legend>
        <ol class="tiers">
          <li v-for="(tier, index) in draftTierOrder" :key="tier">
            <span>{{ TIER_LABELS[tier] ?? tier }}</span>
            <button
              type="button"
              class="link"
              :disabled="index === 0"
              :aria-label="`Move ${TIER_LABELS[tier] ?? tier} up`"
              @click="moveTier(index, -1)"
            >
              ↑
            </button>
            <button
              type="button"
              class="link"
              :disabled="index === draftTierOrder.length - 1"
              :aria-label="`Move ${TIER_LABELS[tier] ?? tier} down`"
              @click="moveTier(index, 1)"
            >
              ↓
            </button>
          </li>
        </ol>
      </fieldset>

      <label class="field">
        <span>Flag candidates below</span>
        <select v-model="draftFloorTier">
          <option :value="null">Nothing (no flag)</option>
          <option v-for="tier in draftTierOrder" :key="tier" :value="tier">{{ TIER_LABELS[tier] ?? tier }}</option>
        </select>
      </label>
      <p class="muted">
        Below the floor, a candidate is still listed and marked red. Download best leaves a release whose best candidate
        is below the floor in the list, so only you can send it, by hand.
      </p>

      <h2><AppIcon name="refresh" /> Auto-retry</h2>
      <label class="option">
        <input v-model="draftAutoRetry" type="checkbox" />
        <span>Retry failed downloads on a timer, instead of only when you press Retry.</span>
      </label>
      <label class="field">
        <span>Wait</span>
        <input
          v-model.number="draftAutoRetryMinutes"
          type="number"
          :min="MIN_AUTO_RETRY_MINUTES"
          :max="MAX_AUTO_RETRY_MINUTES"
          :disabled="!draftAutoRetry"
          class="minutes"
        />
        <span>minutes, doubling each attempt</span>
      </label>
      <p class="muted">
        Each attempt tries other sources first, then the same peer again — so a peer whose queue was too long gets
        another chance. The wait doubles per attempt, up to a day, and stops after {{ MAX_AUTO_RETRY_ATTEMPTS }}
        attempts; Retry by hand then starts the count over. Only download errors are retried; a failed search still
        needs a new search.
      </p>

      <div class="actions">
        <button type="button" class="primary" :disabled="!isDirty || isSaving" @click="save">
          <AppIcon name="save" />
          {{ isSaving ? "Saving…" : "Save" }}
        </button>
        <span v-if="savedNotice" class="notice success" role="status">
          <AppIcon name="check" />
          Saved.
        </span>
      </div>
      <p v-if="saveError" class="error" role="alert">{{ saveError }}</p>
      <p class="muted">Changes apply to the next search wave. Searches already running keep their settings.</p>

      <h2><AppIcon name="folder" /> Folders and limits</h2>
      <p class="muted">
        Stored in the database, so they can be changed here without editing a file. They apply on the next restart:
        the services that use them are built once at boot.
      </p>
      <label class="field">
        <span>Library folder</span>
        <input v-model="draftLibraryDir" type="text" spellcheck="false" class="path-input" />
      </label>
      <label class="field">
        <span>Releases per search wave</span>
        <input v-model.number="draftBatchSize" type="number" min="1" max="200" class="minutes" />
      </label>
      <label class="field">
        <span>Searches at once</span>
        <input v-model.number="draftSearchConcurrency" type="number" min="1" max="8" class="minutes" />
      </label>
      <label class="field">
        <span>slskd idle window</span>
        <input v-model.number="draftSearchTimeoutMs" type="number" min="1000" max="300000" step="1000" class="minutes" />
        <span>ms</span>
      </label>

      <h2><AppIcon name="link" /> Connections</h2>
      <dl class="facts">
        <dt>slskd</dt>
        <dd>
          {{ settings.slskdConfigured ? `Configured (${settings.slskdUrl})` : "Not configured. Run the setup wizard." }}
        </dd>
        <dt>Discogs</dt>
        <dd>
          {{
            settings.discogsConfigured
              ? `Connected as ${settings.discogsUsername}`
              : "Not configured. Optional: it enables genres, styles and covers."
          }}
        </dd>
      </dl>
      <div class="actions">
        <button type="button" :disabled="isChecking" @click="runCheck">
          <AppIcon name="refresh" />
          {{ isChecking ? "Checking…" : "Check connections" }}
        </button>
      </div>
      <p v-if="connectionCheck" :class="connectionCheck.slskd ? 'notice success' : 'error'" role="status">
        slskd: {{ connectionCheck.slskd ? "reachable and logged in" : "not answering" }}.
        {{ connectionCheck.port.detail }}
      </p>
      <p class="muted">
        The slskd API key and the Soulseek account live in <code>.env</code>, because Docker needs them before this app
        starts. They are set by the setup wizard.
      </p>
    </template>
  </section>
</template>

<style scoped>
.settings {
  margin-top: 12px;
}
h2 {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 20px 0 8px;
  font-size: 14px;
  font-weight: 600;
  color: var(--accent-text);
}
.group {
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface);
  padding: 8px 12px;
  margin: 0 0 8px;
}
legend {
  font-size: 13px;
  color: var(--muted);
  padding: 0 4px;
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
.field {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 14px;
}
.field select {
  padding: 4px 8px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  font-size: 13px;
  background: var(--surface);
  color: var(--text);
}
.minutes {
  width: 5.5em;
  padding: 4px 8px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  font-size: 13px;
  background: var(--surface);
  color: var(--text);
}
/* A filesystem path is long, so it gets the rest of the row rather than a fixed width. */
.path-input {
  flex: 1;
  padding: 4px 8px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  font-size: 13px;
  font-family: ui-monospace, monospace;
  background: var(--surface);
  color: var(--text);
}
.actions {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 12px 0 4px;
}
.muted {
  color: var(--muted);
  font-size: 13px;
  margin: 4px 0;
}
.notice.success {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 8px;
}
.tiers {
  list-style: none;
  margin: 0;
  padding: 0;
  font-size: 14px;
}
.tiers li {
  display: grid;
  grid-template-columns: 1fr auto auto;
  gap: 4px;
  align-items: center;
  padding: 2px 0;
}
.facts {
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: 6px 16px;
  font-size: 14px;
  margin: 0;
}
.facts dt {
  color: var(--muted);
}
.facts dd {
  margin: 0;
}
.path {
  word-break: break-all;
}
.block {
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface);
  padding: 10px 12px;
  margin: 0 0 10px;
}
.block .actions {
  margin: 6px 0 0;
}
.block input[type="file"] {
  font-size: 13px;
  max-width: 100%;
}
</style>
