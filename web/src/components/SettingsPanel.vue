<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { useIntervalFn, watchDebounced } from "@vueuse/core";

import type { SettingsResponse } from "../../../src/app.ts";
import type { MatchMode } from "../../../src/settings/match-settings.ts";
import {
  MAX_AUTO_RETRY_MINUTES,
  MAX_MAX_AUTO_RETRY_ATTEMPTS,
  MIN_AUTO_RETRY_MINUTES,
  MIN_MAX_AUTO_RETRY_ATTEMPTS,
} from "../../../src/settings/auto-retry-settings.ts";
import {
  MAX_QUEUE_WAIT_MINUTES,
  MAX_STALL_MINUTES,
  MIN_QUEUE_WAIT_MINUTES,
  MIN_STALL_MINUTES,
} from "../../../src/settings/transfer-settings.ts";
import {
  MAX_OFFLINE_SKIP_MINUTES,
  MIN_OFFLINE_SKIP_MINUTES,
} from "../../../src/settings/offline-skip-settings.ts";
import {
  MAX_SEARCH_FILE_LIMIT,
  MAX_SEARCH_RESPONSE_LIMIT,
  MIN_SEARCH_FILE_LIMIT,
  MIN_SEARCH_RESPONSE_LIMIT,
} from "../../../src/settings/search-tuning-settings.ts";
import { PAGE_SIZES, type PageSize } from "../../../src/settings/page-size.ts";
import { MAX_FREE_DISK_GB, MIN_FREE_DISK_GB } from "../../../src/settings/disk-space-settings.ts";
import type { DiskSpaceReport } from "../../../src/downloads/disk-guard.ts";
import type { QualityTier } from "../../../src/search/audio.ts";
import {
  fetchGapScout,
  fetchSettings,
  fetchDiskSpace,
  enrichFromDiscogs,
  fetchMissingTracklists,
  patchGapScout,
  saveSettings,
  syncFromDiscogs,
  uploadCollectionCsv,
  pickFolder,
  cleanupLibrary,
  fillMissingCovers,
  fetchCoverProgress,
  fillMissingTags,
  fetchTagProgress,
  type CoverProgress,
  type CoverSummary,
  type GapScoutSnapshot,
  type TagProgress,
  type TagSummary,
  type LibraryCleanupReport,
} from "../api.ts";
import ConnectionsSetupSection from "./ConnectionsSetupSection.vue";
import SoulseekEngineSection from "./SoulseekEngineSection.vue";
import { errorMessageFor, formatBytes, tierLabelOf } from "../format.ts";
import AppIcon from "./AppIcon.vue";
import { pathOf, pathOfHuntStage } from "../route.ts";
import DangerZoneView from "./DangerZoneView.vue";
import DiagnosticsView from "./DiagnosticsView.vue";
import { useServerRestart } from "../composables/use-server-restart.ts";
import { useToast } from "../composables/use-toast.ts";
import type { IconName } from "../icons.ts";
import { applyTheme, readThemeChoice, type ThemeChoice } from "../theme.ts";

const toast = useToast();
const { canRestart, canRelaunchApp, isRestarting, restartFailed, restartNow, relaunchAppNow } =
  useServerRestart();

const relaunchSidebarFailed = ref(false);

const runRelaunchApp = (): void => {
  relaunchSidebarFailed.value = false;
  void relaunchAppNow().then((ok) => {
    if (!ok) relaunchSidebarFailed.value = true;
  });
};

const props = defineProps<{
  openDiagnostics?: boolean;
  diagnosticsEmail: string;
}>();

const emit = defineEmits<{ saved: [settings: SettingsResponse]; openDiagnostics: []; closeDiagnostics: [] }>();

// Diagnostics is its own page now, so the entry is a real link: middle-click and back both behave.
const diagnosticsHref = pathOf("diagnostics");

const settingsSections = [
  { id: "connections", label: "Connections" },
  { id: "collection", label: "Discogs" },
  { id: "hunting", label: "Hunting rules" },
  { id: "still-missing", label: "Still missing" },
  { id: "quality", label: "Quality" },
  { id: "transfers", label: "Transfers" },
  { id: "performance", label: "Performance" },
  { id: "library", label: "Library files" },
  { id: "lists", label: "Lists & appearance" },
] as const;

type SettingsSectionId = (typeof settingsSections)[number]["id"];

const activeSection = ref<SettingsSectionId>("connections");
const showDangerZone = ref(false);
const showSoulseekEngine = ref(false);

const THEME_OPTIONS: readonly { id: ThemeChoice; label: string; icon: IconName }[] = [
  { id: "system", label: "Auto", icon: "monitor" },
  { id: "light", label: "Light", icon: "sun" },
  { id: "dark", label: "Dark", icon: "moon" },
];
const theme = ref<ThemeChoice>(readThemeChoice());
const setTheme = (choice: ThemeChoice): void => {
  theme.value = choice;
  applyTheme(choice);
};

const jumpSection = (id: SettingsSectionId): void => {
  showDangerZone.value = false;
  showSoulseekEngine.value = false;
  activeSection.value = id;
  if (props.openDiagnostics) emit("closeDiagnostics");
};

const openDangerZone = (): void => {
  showDangerZone.value = true;
  showSoulseekEngine.value = false;
  emit("closeDiagnostics");
};

const openSoulseekEngine = (): void => {
  showDangerZone.value = false;
  showSoulseekEngine.value = true;
  emit("closeDiagnostics");
};

const openDiagnosticsPanel = (): void => {
  showDangerZone.value = false;
  showSoulseekEngine.value = false;
  emit("openDiagnostics");
};

// The CSV import. One job at a time, so the button cannot be double-fired.
const importFile = ref<File | null>(null);
const importNotice = ref<string | null>(null);
const importError = ref<string | null>(null);
const isImporting = ref(false);

const csvInput = ref<HTMLInputElement | null>(null);

const openCsvPicker = (): void => {
  const input = csvInput.value;
  if (input === null) return;
  // Clearing lets the same file be chosen again; change does not fire otherwise.
  input.value = "";
  input.click();
};

const pickFile = (event: Event): void => {
  const input = event.target as HTMLInputElement;
  importFile.value = input.files?.[0] ?? null;
  importNotice.value = null;
  importError.value = null;
};

const csvDragDepth = ref(0);
const isCsvDrag = computed(() => csvDragDepth.value > 0);

const acceptCsvFile = (file: File | undefined): void => {
  if (file === undefined || !file.name.toLowerCase().endsWith(".csv")) {
    toast.push("Choose or drop a .csv file", "error");
    return;
  }
  importFile.value = file;
  void runImport();
};

const onCsvDragEnter = (event: DragEvent): void => {
  if ([...(event.dataTransfer?.types ?? [])].includes("Files")) csvDragDepth.value += 1;
};

const onCsvDragLeave = (): void => {
  csvDragDepth.value = Math.max(0, csvDragDepth.value - 1);
};

const onCsvDrop = (event: DragEvent): void => {
  csvDragDepth.value = 0;
  const file = event.dataTransfer?.files.item(0) ?? undefined;
  acceptCsvFile(file);
};

const runImport = async (): Promise<void> => {
  const file = importFile.value;
  if (file === null || isImporting.value) return;
  isImporting.value = true;
  importError.value = null;
  importNotice.value = null;
  try {
    const summary = await uploadCollectionCsv(file);
    const line =
      `${summary.recordsNew} new, ${summary.recordsUpdated} updated` +
      (summary.duplicateRows > 0 ? `, ${summary.duplicateRows} duplicate rows` : "") +
      ".";
    importNotice.value = line;
    toast.push(`Collection imported. ${line}`, "success", 4000);
    importFile.value = null;
  } catch (error) {
    const message = errorMessageFor(error, "Import failed.");
    importError.value = message;
    toast.push(message, "error", 4500);
  } finally {
    isImporting.value = false;
  }
};

// Discogs: enrichment fills metadata on rows that exist, sync adds rows that do not.
const discogsNotice = ref<string | null>(null);
const discogsError = ref<string | null>(null);
const discogsJob = ref<"enrich" | "sync" | "sync-full" | "tracklists" | null>(null);

const runDiscogs = async (job: "enrich" | "sync" | "sync-full" | "tracklists"): Promise<void> => {
  if (discogsJob.value !== null) return;
  discogsJob.value = job;
  discogsError.value = null;
  discogsNotice.value = null;
  try {
    if (job === "enrich") {
      const summary = await enrichFromDiscogs();
      discogsNotice.value = `${summary.updated} updated, ${summary.unchanged} already current, over ${summary.pages} page(s).`;
    } else if (job === "tracklists") {
      const summary = await fetchMissingTracklists();
      discogsNotice.value = summary.alreadyRunning
        ? `Still fetching — ${summary.remaining} left to ask for.`
        : summary.started === 0
          ? "Every release already has a tracklist."
          : `Fetching ${summary.started} in the background, ${summary.remaining} left. Click again when this batch ends.`;
    } else {
      const summary = await syncFromDiscogs(job === "sync-full");
      // The wantlist is part of the same sync, so it is reported in the same line rather than as a second run the
      // user would have to remember to start.
      const wanted =
        summary.wantlist === undefined
          ? ""
          : ` · wantlist: ${summary.wantlist.added} added, ${summary.wantlist.removed} removed, ` +
            `${summary.wantlist.unchanged} unchanged`;
      discogsNotice.value =
        `${summary.inserted} added, ${summary.refreshed} refreshed, ` +
        `${summary.updated} with new metadata, over ${summary.requests + (summary.wantlist?.requests ?? 0)} request(s)` +
        `${wanted}.`;
    }
  } catch (error) {
    discogsError.value = errorMessageFor(error, "Discogs request failed.");
  } finally {
    discogsJob.value = null;
  }
};

const settings = ref<SettingsResponse | null>(null);
const draftMode = ref<MatchMode>("strict");
const draftCatalogSignal = ref(true);
const draftPageSize = ref<PageSize>(100);
// Best first. Drag or the arrow keys reorder. The cutoff is one tier in that order, or none.
const draftTierOrder = ref<QualityTier[]>([]);
const draftFloorTier = ref<QualityTier | null>(null);
const dragFrom = ref<number | null>(null);
const dragOver = ref<number | null>(null);
// Failed downloads retried on a timer.
const draftAutoRetry = ref(false);
const draftAutoRetryMinutes = ref(30);
const draftEscalateOnExhaust = ref(true);
const draftAutoRetryMaxAttempts = ref(5);
const draftStallMinutes = ref(2);
const draftQueueWaitMinutes = ref(5);
const draftOfflineSkipMinutes = ref(60);
const draftBatchSize = ref(25);
const draftSearchTimeoutSec = ref(60);
const draftResponseLimit = ref(100);
const draftFileLimit = ref(10_000);
const draftDiskGuard = ref(true);
const draftMinFreeGb = ref(50);
// Read live from /api/disk-space, so the bar follows the disk instead of a number frozen at page load.
const diskReport = ref<DiskSpaceReport | null>(null);
const isCheckingDisk = ref(false);
const diskCheckError = ref<string | null>(null);
// Read at startup by the mover. A save here does nothing until the next boot.
const draftLibraryDir = ref("");
const draftDownloadsDir = ref("");
const draftIncompleteDir = ref("");
const pickingField = ref<"downloads" | "incomplete" | "library" | null>(null);
const isPicking = computed(() => pickingField.value !== null);
const loadError = ref<string | null>(null);
const saveError = ref<string | null>(null);
const pickError = ref<string | null>(null);
const isSaving = ref(false);
const settingsHydrated = ref(false);

const tierLabel = tierLabelOf;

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
      draftAutoRetryMinutes.value !== settings.value.autoRetry.minutes ||
      draftEscalateOnExhaust.value !== settings.value.autoRetry.escalateOnExhaust ||
      draftAutoRetryMaxAttempts.value !== settings.value.autoRetry.maxAttempts),
);
const transfersDirty = computed(
  () =>
    settings.value !== null &&
    (draftStallMinutes.value !== settings.value.transfers.stallMinutes ||
      draftQueueWaitMinutes.value !== settings.value.transfers.queueWaitMinutes ||
      draftOfflineSkipMinutes.value !== settings.value.transfers.offlineSkipMinutes),
);
const batchSizeDirty = computed(
  () => settings.value !== null && draftBatchSize.value !== settings.value.batchSize,
);
const searchLimitsDirty = computed(
  () =>
    settings.value !== null &&
    (draftSearchTimeoutSec.value !== Math.round(settings.value.searchTimeoutMs / 1000) ||
      draftResponseLimit.value !== settings.value.searchTuning.responseLimit ||
      draftFileLimit.value !== settings.value.searchTuning.fileLimit),
);
const performanceDirty = computed(() => batchSizeDirty.value || searchLimitsDirty.value);
const pageDirty = computed(
  () => settings.value !== null && draftPageSize.value !== settings.value.pageSize,
);
const libraryDirty = computed(
  () => settings.value !== null && draftLibraryDir.value.trim() !== settings.value.libraryDir,
);
const slskdFoldersDirty = computed(
  () =>
    settings.value !== null &&
    (draftDownloadsDir.value.trim() !== settings.value.downloadsDir ||
      draftIncompleteDir.value.trim() !== settings.value.incompleteDir),
);
const diskDirty = computed(
  () =>
    settings.value !== null &&
    (draftDiskGuard.value !== settings.value.diskSpace.enabled ||
      draftMinFreeGb.value !== settings.value.diskSpace.minFreeGb),
);

const isDirty = computed(
  () =>
    matchDirty.value ||
    qualityDirty.value ||
    retryDirty.value ||
    transfersDirty.value ||
    performanceDirty.value ||
    pageDirty.value ||
    libraryDirty.value ||
    slskdFoldersDirty.value ||
    diskDirty.value,
);

// Nothing here has a Save button: a change is written on its own after a pause. The footer says when each one
// starts to count, and only for what actually changed.
const pendingNotes = computed(() => {
  const notes: string[] = [];
  if (matchDirty.value) notes.push("Match rules will apply to your next hunt.");
  if (qualityDirty.value) notes.push("Quality applies straight away, including to sources already found.");
  if (retryDirty.value) notes.push("Retries will apply to the next attempt.");
  if (transfersDirty.value) notes.push("Transfer timeouts apply on the next download poll.");
  if (batchSizeDirty.value) notes.push("Batch size is saved after the pause — restart the app for it to take effect.");
  if (searchLimitsDirty.value) notes.push("Search timeout and limits apply on the next search after they are saved.");
  if (pageDirty.value) notes.push("Page size applies straight away.");
  if (libraryDirty.value) {
    notes.push(
      "Library folder is saved after the pause — restart the app. Stored paths under the old root are rewritten to match.",
    );
  }
  if (slskdFoldersDirty.value) {
    notes.push(
      "Download folders are saved to your environment file after the pause — restart the app so slskd picks up the new bind mounts.",
    );
  }
  if (diskDirty.value) notes.push("The space limit applies to your next download.");
  return notes;
});

const restartPending = computed(() => {
  const saved = settings.value;
  if (saved === null) return [] as string[];
  const items: string[] = [];
  if (saved.batchSize !== saved.liveRuntime.batchSize) items.push("batch size");
  if (saved.libraryDir !== saved.liveRuntime.libraryDir) items.push("library folder");
  if (saved.downloadsDir !== saved.liveRuntime.downloadsDir) items.push("downloads folder");
  if (saved.incompleteDir !== saved.liveRuntime.incompleteDir) items.push("incomplete folder");
  return items;
});

const restartPendingLabel = computed(() => {
  const items = restartPending.value;
  if (items.length === 0) return "";
  if (items.length === 1) return `Restart the app to apply the new ${items[0]}.`;
  return `Restart the app to apply the new ${items.slice(0, -1).join(", ")} and ${items.at(-1)}.`;
});

const GB = 1024 ** 3;

// How far each volume is from the limit, as a percentage of what the bar shows (0 = full, 100 = empty).
// The bar's scale is the volume's own size, with the limit drawn as a line on it, so a 50 GB reserve on a 1 TB
// disk sits near the left and a nearly empty disk reads as nearly full width.
const diskVolumes = computed(() => {
  const report = diskReport.value;
  if (report === null) return [];
  return report.volumes.map((volume) => {
    const total = volume.totalBytes ?? 0;
    const free = volume.freeBytes;
    const usedPct = total > 0 && free !== null ? Math.min(100, Math.max(0, ((total - free) / total) * 100)) : 0;
    const limitPct = total > 0 ? Math.min(100, (report.minFreeGb * GB) / total * 100) : 0;
    return {
      ...volume,
      usedPct,
      // The limit line, measured from the left edge like usedPct, so both share one axis.
      limitPct,
      isShort: free !== null && free < report.minFreeGb * GB,
      freeLabel: free === null ? "unknown" : formatBytes(free),
      totalLabel: total === 0 ? "unknown" : formatBytes(total),
    };
  });
});

const diskHeadroom = computed(() => {
  const report = diskReport.value;
  if (report === null || report.tightest === null || report.tightest.freeBytes === null) return null;
  const spare = report.tightest.freeBytes - draftMinFreeGb.value * GB;
  return { spareBytes: spare, label: report.tightest.label.toLowerCase(), short: spare < 0 };
});

const diskHint = computed(() => {
  const headroom = diskHeadroom.value;
  if (headroom === null) return "This folder could not be read, so nothing is being held back.";
  if (headroom.short) {
    return `${formatBytes(Math.abs(headroom.spareBytes))} short; downloads wait until ${headroom.label} frees up.`;
  }
  return `${formatBytes(headroom.spareBytes)} to spare. Downloads start normally.`;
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
  draftEscalateOnExhaust.value = next.autoRetry.escalateOnExhaust;
  draftAutoRetryMaxAttempts.value = next.autoRetry.maxAttempts;
  draftStallMinutes.value = next.transfers.stallMinutes;
  draftQueueWaitMinutes.value = next.transfers.queueWaitMinutes;
  draftOfflineSkipMinutes.value = next.transfers.offlineSkipMinutes;
  draftBatchSize.value = next.batchSize;
  draftSearchTimeoutSec.value = Math.round(next.searchTimeoutMs / 1000);
  draftResponseLimit.value = next.searchTuning.responseLimit;
  draftFileLimit.value = next.searchTuning.fileLimit;
  draftLibraryDir.value = next.libraryDir;
  draftDownloadsDir.value = next.downloadsDir;
  draftIncompleteDir.value = next.incompleteDir;
  draftDiskGuard.value = next.diskSpace.enabled;
  draftMinFreeGb.value = next.diskSpace.minFreeGb;
  // The settings read carries a fresh report, so the bar is correct the moment the screen opens.
  diskReport.value = next.diskSpace.report;
};

const reorderTier = (from: number, to: number): void => {
  if (from === to || to < 0 || to >= draftTierOrder.value.length) return;
  const next = [...draftTierOrder.value];
  const [moved] = next.splice(from, 1);
  if (moved === undefined) return;
  next.splice(to, 0, moved);
  draftTierOrder.value = next;
};

const setFloorTier = (value: string): void => {
  draftFloorTier.value = draftTierOrder.value.find((tier) => tier === value) ?? null;
};

const onTierDragStart = (index: number, event: DragEvent): void => {
  dragFrom.value = index;
  event.dataTransfer?.setData("text/plain", String(index));
  if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
};

const onTierDrop = (index: number): void => {
  const from = dragFrom.value;
  dragFrom.value = null;
  dragOver.value = null;
  if (from === null) return;
  reorderTier(from, index);
};

const onTierDragEnd = (): void => {
  dragFrom.value = null;
  dragOver.value = null;
};

const onTierKey = (event: KeyboardEvent, index: number): void => {
  if (event.key === "ArrowUp") {
    event.preventDefault();
    reorderTier(index, index - 1);
  } else if (event.key === "ArrowDown") {
    event.preventDefault();
    reorderTier(index, index + 1);
  }
};

const gapScout = ref<GapScoutSnapshot | null>(null);
const gapScoutError = ref<string | null>(null);
const gapScoutSaving = ref(false);

const loadGapScoutSettings = async (): Promise<void> => {
  try {
    gapScout.value = await fetchGapScout();
    gapScoutError.value = null;
  } catch (error) {
    gapScoutError.value = errorMessageFor(error);
  }
};

const saveGapScoutField = async (patch: {
  scoutEnabled?: boolean;
  autoQueueWhenReady?: boolean;
  albumPass?: boolean;
  trackPass?: boolean;
}): Promise<void> => {
  if (gapScoutSaving.value) return;
  gapScoutSaving.value = true;
  gapScoutError.value = null;
  try {
    gapScout.value = await patchGapScout(patch);
  } catch (error) {
    gapScoutError.value = errorMessageFor(error);
    await loadGapScoutSettings();
  } finally {
    gapScoutSaving.value = false;
  }
};

const load = async (): Promise<void> => {
  settingsHydrated.value = false;
  try {
  await Promise.all([fetchSettings().then(applySettings), loadGapScoutSettings()]);
    loadError.value = null;
  } catch (error) {
    loadError.value = errorMessageFor(error);
  } finally {
    settingsHydrated.value = true;
  }
};

watchDebounced(
  isDirty,
  (dirty) => {
    if (!settingsHydrated.value || !dirty || isSaving.value) return;
    void save();
  },
  { debounce: 2000 },
);

const save = async (): Promise<void> => {
  isSaving.value = true;
  saveError.value = null;
  const savedRestartField = batchSizeDirty.value || libraryDirty.value || slskdFoldersDirty.value;
  try {
    const next = await saveSettings({
      mode: draftMode.value,
      catalogSignal: draftCatalogSignal.value,
      pageSize: draftPageSize.value,
      tierOrder: draftTierOrder.value,
      floorTier: draftFloorTier.value,
      autoRetry: {
        enabled: draftAutoRetry.value,
        minutes: draftAutoRetryMinutes.value,
        escalateOnExhaust: draftEscalateOnExhaust.value,
        maxAttempts: draftAutoRetryMaxAttempts.value,
      },
      transfers: {
        stallMinutes: draftStallMinutes.value,
        queueWaitMinutes: draftQueueWaitMinutes.value,
        offlineSkipMinutes: draftOfflineSkipMinutes.value,
      },
      searchTuning: {
        responseLimit: draftResponseLimit.value,
        fileLimit: draftFileLimit.value,
      },
      batchSize: draftBatchSize.value,
      searchTimeoutMs: draftSearchTimeoutSec.value * 1000,
      diskSpace: { enabled: draftDiskGuard.value, minFreeGb: draftMinFreeGb.value },
      libraryDir: draftLibraryDir.value.trim(),
      downloadsDir: draftDownloadsDir.value.trim(),
      incompleteDir: draftIncompleteDir.value.trim(),
    });
    applySettings(next);
    emit("saved", next);
    if (savedRestartField && restartPending.value.length > 0) {
      toast.push(`Saved. ${restartPendingLabel.value}`, "success", 6500);
    } else if (!savedRestartField) {
      toast.push("Settings saved.", "success", 2500);
    }
  } catch (error) {
    const message = errorMessageFor(error);
    saveError.value = message;
    toast.push(message, "error", 4500);
  } finally {
    isSaving.value = false;
  }
};

// The disk fills while the app runs, so this is asked again on demand rather than polled. Settings is where a user
// looks when a folder misbehaves, so this is the deep read: it probes each volume instead of trusting the cache.
const refreshDisk = async (): Promise<void> => {
  if (isCheckingDisk.value) return;
  isCheckingDisk.value = true;
  diskCheckError.value = null;
  try {
    diskReport.value = await fetchDiskSpace(true);
  } catch (error) {
    diskCheckError.value = errorMessageFor(error, "The disk could not be read.");
  } finally {
    isCheckingDisk.value = false;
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
    cleanupError.value = errorMessageFor(error, "Cleanup failed.");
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
    coversError.value = errorMessageFor(error, "Cover pass failed.");
  } finally {
    stopCoversPoll();
    isFillingCovers.value = false;
  }
};

const isWritingTags = ref(false);
const tagsSummary = ref<TagSummary | null>(null);
const tagsProgress = ref<TagProgress | null>(null);
const tagsError = ref<string | null>(null);

const { pause: stopTagsPoll, resume: startTagsPoll } = useIntervalFn(
  async () => {
    try {
      const next = await fetchTagProgress();
      tagsProgress.value = next;
      if (!next.running) stopTagsPoll();
    } catch {
      // A missed poll is not worth a message; the POST below still reports the totals.
    }
  },
  1_000,
  { immediate: false },
);

const runTags = async (): Promise<void> => {
  if (isWritingTags.value) return;
  isWritingTags.value = true;
  tagsError.value = null;
  tagsProgress.value = null;
  try {
    const running = fillMissingTags();
    startTagsPoll();
    tagsSummary.value = await running;
  } catch (error) {
    tagsError.value = errorMessageFor(error, "Tag pass failed.");
  } finally {
    stopTagsPoll();
    isWritingTags.value = false;
  }
};

const browseFolder = async (field: "downloads" | "incomplete" | "library"): Promise<void> => {
  if (isPicking.value) return;
  pickingField.value = field;
  pickError.value = null;
  const start =
    field === "downloads"
      ? draftDownloadsDir.value
      : field === "incomplete"
        ? draftIncompleteDir.value
        : draftLibraryDir.value;
  try {
    const result = await pickFolder(start);
    if (result.kind === "picked") {
      if (field === "downloads") draftDownloadsDir.value = result.path;
      else if (field === "incomplete") draftIncompleteDir.value = result.path;
      else draftLibraryDir.value = result.path;
    } else if (result.kind === "unavailable") pickError.value = result.reason;
  } catch (error) {
    pickError.value = errorMessageFor(error, "Could not open the folder dialog.");
  } finally {
    pickingField.value = null;
  }
};

onMounted(load);
onUnmounted(stopCoversPoll);
</script>

<template>
  <section class="settings">
    <p v-if="loadError" class="error" role="alert">{{ loadError }}</p>

    <div class="settings-layout">
      <nav class="settings-subnav" aria-label="Settings sections">
        <div class="menu-subnav">
          <button
            v-for="entry in settingsSections"
            :key="entry.id"
            type="button"
            :aria-current="activeSection === entry.id && !props.openDiagnostics && !showDangerZone && !showSoulseekEngine ? 'page' : undefined"
            @click="jumpSection(entry.id)"
          >
            {{ entry.label }}
          </button>
          <span class="menu-subheading">Advanced</span>
          <button
            type="button"
            :aria-current="showSoulseekEngine ? 'page' : undefined"
            @click="openSoulseekEngine"
          >
            Soulseek engine
          </button>
          <a
            class="menu-link"
            :href="diagnosticsHref"
            :aria-current="props.openDiagnostics ? 'page' : undefined"
            @click.prevent="openDiagnosticsPanel"
          >
            Diagnostics
          </a>
          <button
            type="button"
            :aria-current="showDangerZone ? 'page' : undefined"
            @click="openDangerZone"
          >
            Danger zone
          </button>
          <button
            type="button"
            class="menu-relaunch"
            :disabled="!canRelaunchApp || isRestarting"
            :title="canRelaunchApp ? 'Quit and open darksoulseek again' : 'Quit darksoulseek from the menu bar and open it again'"
            @click="runRelaunchApp"
          >
            {{ isRestarting ? "Relaunching…" : "Relaunch app" }}
          </button>
        </div>
        <p v-if="relaunchSidebarFailed" class="relaunch-failed error" role="alert">Relaunch failed. Quit and reopen.</p>
      </nav>

      <div v-if="showDangerZone" class="settings-main">
        <DangerZoneView />
      </div>
      <div v-else-if="showSoulseekEngine" class="settings-main">
        <SoulseekEngineSection />
      </div>
      <DiagnosticsView v-else-if="props.openDiagnostics" :email-to="props.diagnosticsEmail" class="settings-main" />
      <div v-else-if="settings" class="settings-main">
      <section v-show="activeSection === 'connections'" class="settings-page">
      <h2 id="settings-connections"><AppIcon name="link" /> Connections</h2>
      <ConnectionsSetupSection />
      </section>

      <section v-show="activeSection === 'collection'" class="settings-page">
      <h2 id="settings-collection"><AppIcon name="library" /> Discogs</h2>
      <p class="when">These run straight away. Nothing here needs saving.</p>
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
              {{ discogsJob === "sync-full" ? "Syncing…" : "Sync collection" }}
            </button>
            <p>Brings in everything from Discogs and updates what has changed. Takes about 20 seconds for 2,000 records.</p>
          </div>
          <div class="action-row">
            <button type="button" :disabled="discogsJob !== null" @click="runDiscogs('sync')">
              <AppIcon name="refresh" />
              {{ discogsJob === "sync" ? "Checking…" : "Check for new records" }}
            </button>
            <p>Just the records you have added since the last sync. Quick.</p>
          </div>
          <div class="action-row">
            <button type="button" :disabled="discogsJob !== null" @click="runDiscogs('enrich')">
              <AppIcon name="music" />
              {{ discogsJob === "enrich" ? "Filling in…" : "Fill in missing details" }}
            </button>
            <p>Fills in genres, styles and cover art. Adds and removes nothing.</p>
          </div>
          <div class="action-row">
            <button type="button" :disabled="discogsJob !== null" @click="runDiscogs('tracklists')">
              <AppIcon name="music" />
              {{ discogsJob === "tracklists" ? "Fetching…" : "Fetch missing tracklists" }}
            </button>
            <p>Gets the tracklist of releases that never had one. Runs in the background; click again for the next batch.</p>
          </div>
          <p class="muted">Your downloads and hunting progress are never touched.</p>
        </template>
        <p v-else class="muted">
          Discogs is not connected. Run setup to connect it, or import your collection from a CSV below.
        </p>

        <div
          class="csv"
          :class="{ 'drop-zone-active': isCsvDrag }"
          @dragenter.prevent="onCsvDragEnter"
          @dragleave="onCsvDragLeave"
          @dragover.prevent
          @drop.prevent="onCsvDrop"
        >
          <p class="drop-hint">Drop to import</p>
          <p>Export your collection from Discogs as a CSV and drop it here. Records you already have are updated, not duplicated.</p>
          <div class="actions">
            <button
              type="button"
              class="choose"
              :disabled="isImporting"
              :title="importFile?.name"
              @click="openCsvPicker"
            >
              <AppIcon name="folder" />
              <span>{{ importFile?.name ?? "Choose CSV…" }}</span>
            </button>
            <input
              ref="csvInput"
              type="file"
              accept=".csv,text/csv"
              hidden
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
      </section>

      <section v-show="activeSection === 'hunting'" class="settings-page">
      <h2 id="settings-hunting"><AppIcon name="sliders" /> Hunting rules</h2>
      <p class="when">Applies to your next hunt. Anything already running finishes under the old rules.</p>
      <div class="block">
        <fieldset class="choices">
          <legend>How closely a folder must match</legend>          <label class="choice">
            <input
              type="radio"
              name="match-mode"
              :checked="draftMode === 'strict'"
              @change="draftMode = 'strict'"
            />
            <span>
              <strong>Strict</strong>
              The artist and the title must both appear in full. Fewer results, but fewer wrong albums.
            </span>
          </label>
          <label class="choice">
            <input
              type="radio"
              name="match-mode"
              :checked="draftMode === 'loose'"
              @change="draftMode = 'loose'"
            />
            <span>
              <strong>Loose</strong>
              Most of the words are enough. More results, but more wrong albums.
            </span>
          </label>
        </fieldset>
        <label class="option">
          <input id="setting-catalog-signal" v-model="draftCatalogSignal" type="checkbox" name="catalogSignal" />
          <span>Prefer folders that mention the catalog number.</span>
        </label>
      </div>
      <p class="when">{{ catalogHint }}</p>
      </section>

      <section v-show="activeSection === 'still-missing'" class="settings-page still-missing-settings">
        <h2 id="settings-still-missing"><AppIcon name="list" /> Still missing</h2>
        <p class="when still-missing-lead">
          Background hunts and downloads for albums you track in the <strong>Still missing</strong> lane.
        </p>
        <p v-if="gapScout?.pausedReason" class="notice" role="status">{{ gapScout.pausedReason }}</p>
        <p v-else-if="gapScout !== null" class="gap-scout-status" role="status">
          <template v-if="gapScout.backlog === 0">No albums in the backlog right now.</template>
          <template v-else>
            <span class="gap-scout-stat"
              ><strong>{{ gapScout.backlog }}</strong> in backlog</span
            >
            <span v-if="gapScout.fullyReadyCount > 0" class="gap-scout-stat"
              ><strong>{{ gapScout.fullyReadyCount }}</strong> ready to download</span
            >
          </template>
        </p>
        <div v-if="gapScout !== null" class="block still-missing-block">
          <label class="option still-missing-option">
            <input
              type="checkbox"
              :checked="gapScout.scoutEnabled"
              :disabled="gapScoutSaving"
              @change="saveGapScoutField({ scoutEnabled: ($event.target as HTMLInputElement).checked })"
            />
            <span class="option-copy">
              <span class="option-label">Gap scout</span>
              <span class="option-detail">Hunts missing tracks when the search queue has spare capacity.</span>
            </span>
          </label>
          <label class="option still-missing-option">
            <input
              type="checkbox"
              :checked="gapScout.autoQueueWhenReady"
              :disabled="gapScoutSaving"
              @change="saveGapScoutField({ autoQueueWhenReady: ($event.target as HTMLInputElement).checked })"
            />
            <span class="option-copy">
              <span class="option-label">Auto-queue when ready</span>
              <span class="option-detail"
                >When every wanted track has a source at or above your floor, queue those downloads without opening the
                release.</span
              >
            </span>
          </label>
          <p class="block-title scout-passes-title">Scout passes</p>
          <label class="option still-missing-option">
            <input
              type="checkbox"
              :checked="gapScout.albumPass"
              :disabled="gapScoutSaving"
              @change="saveGapScoutField({ albumPass: ($event.target as HTMLInputElement).checked })"
            />
            <span class="option-copy">
              <span class="option-label">Album search</span>
              <span class="option-detail">Run once when this release has no completed hunt yet.</span>
            </span>
          </label>
          <label class="option still-missing-option">
            <input
              type="checkbox"
              :checked="gapScout.trackPass"
              :disabled="gapScoutSaving"
              @change="saveGapScoutField({ trackPass: ($event.target as HTMLInputElement).checked })"
            />
            <span class="option-copy">
              <span class="option-label">Per-track search</span>
              <span class="option-detail">Hunt individual positions that still have no peer match.</span>
            </span>
          </label>
        </div>
        <p v-else-if="gapScoutError === null" class="when">Loading gap scout settings…</p>
        <p v-if="gapScoutError" class="error" role="alert">{{ gapScoutError }}</p>
      </section>

      <section v-show="activeSection === 'quality'" class="settings-page">
      <h2 id="settings-quality"><AppIcon name="music" /> Quality</h2>
      <p class="when">
        Applies straight away, including to sources already found.
      </p>
      <h3 class="block-title">Best to worst</h3>
      <div class="block">
        <label class="field">
          <span>Cutoff</span>
          <select
            :value="draftFloorTier ?? ''"
            @change="setFloorTier(($event.target as HTMLSelectElement).value)"
          >
            <option value="">No cutoff</option>
            <option v-for="tier in draftTierOrder" :key="tier" :value="tier">{{ tierLabel(tier) }}</option>
          </select>
        </label>
        <ol class="tiers" aria-label="Quality order, best first">
          <li
            v-for="(tier, index) in draftTierOrder"
            :key="tier"
            draggable="true"
            tabindex="0"
            :class="{
              floor: draftFloorTier === tier,
              below: isDraftBelow(tier),
              dragging: dragFrom === index,
              over: dragOver === index && dragFrom !== index,
            }"
            :aria-label="`${tierLabel(tier)}, rank ${index + 1}. Drag to reorder, or use the arrow keys.`"
            @dragstart="onTierDragStart(index, $event)"
            @dragover.prevent="dragOver = index"
            @drop.prevent="onTierDrop(index)"
            @dragend="onTierDragEnd"
            @keydown="onTierKey($event, index)"
          >
            <span class="grip" aria-hidden="true"></span>
            <span class="rank">{{ index + 1 }}</span>
            <span class="name">
              {{ tierLabel(tier) }}
              <span v-if="draftFloorTier === tier" class="tag">lowest accepted</span>
              <span v-else-if="isDraftBelow(tier)" class="tag">ask me first</span>
            </span>
          </li>
        </ol>
      </div>
      <p class="when">
        Anything below the cutoff waits for you under Needs you instead of downloading on its own.
        Drag to reorder.
      </p>

      <h2><AppIcon name="refresh" /> Failed downloads</h2>
      <p class="when">Applies straight away.</p>
      <div class="block">
        <label class="option">
          <input id="setting-auto-retry" v-model="draftAutoRetry" type="checkbox" name="autoRetry" />
          <span>Try failed downloads again automatically.</span>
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
        <label class="option">
          <input v-model="draftEscalateOnExhaust" type="checkbox" name="escalateOnExhaust" />
          <span>After those attempts, hunt once more and send only still-missing tracks at or above your floor.</span>
        </label>
        <label class="field" :class="{ dim: !draftAutoRetry }">
          <span>Attempt limit</span>
          <input
            v-model.number="draftAutoRetryMaxAttempts"
            type="number"
            :min="MIN_MAX_AUTO_RETRY_ATTEMPTS"
            :max="MAX_MAX_AUTO_RETRY_ATTEMPTS"
            :disabled="!draftAutoRetry"
            class="minutes"
          />
          <span>tries per failure</span>
        </label>
      </div>
      <p class="when">
        Each try waits twice as long as the last, up to a day. Alternate sources during retries respect your floor too.
        Ordinary searches are never retried automatically.
      </p>
      </section>

      <section v-show="activeSection === 'transfers'" class="settings-page">
      <h2 id="settings-transfers"><AppIcon name="download" /> Transfers</h2>
      <p class="when">Applies on the next transfer check. Gives up or switches sources when a download stalls or waits too long.</p>
      <div class="block">
        <label class="field">
          <span>Stall timeout</span>
          <input
            v-model.number="draftStallMinutes"
            type="number"
            :min="MIN_STALL_MINUTES"
            :max="MAX_STALL_MINUTES"
            class="minutes"
          />
          <span>minutes without progress while downloading</span>
        </label>
        <label class="field">
          <span>Queue timeout</span>
          <input
            v-model.number="draftQueueWaitMinutes"
            type="number"
            :min="MIN_QUEUE_WAIT_MINUTES"
            :max="MAX_QUEUE_WAIT_MINUTES"
            class="minutes"
          />
          <span>minutes waiting in a peer's upload queue</span>
        </label>
        <label class="field">
          <span>Offline skip</span>
          <input
            v-model.number="draftOfflineSkipMinutes"
            type="number"
            :min="MIN_OFFLINE_SKIP_MINUTES"
            :max="MAX_OFFLINE_SKIP_MINUTES"
            class="minutes"
          />
          <span>minutes to skip a peer that answered offline</span>
        </label>
      </div>
      <p class="when">Raise these if your peers are slow but reliable. Lower them if transfers hang for too long.</p>
      </section>

      <section v-show="activeSection === 'performance'" class="settings-page">
      <h2 id="settings-performance"><AppIcon name="activity" /> Performance</h2>
      <p class="when">
        How hard each hunt works. Search limits apply on the next search; batch size needs a restart. The app always runs two
        parallel Soulseek searches so hunts stay reliable.
      </p>
      <div class="block">
        <label class="field">
          <span>Releases per hunt batch</span>
          <input v-model.number="draftBatchSize" type="number" min="1" max="200" class="minutes" />
        </label>
        <label class="field">
          <span>Search timeout</span>
          <input v-model.number="draftSearchTimeoutSec" type="number" min="5" max="300" class="minutes" />
          <span>seconds on Soulseek</span>
        </label>
        <label class="field">
          <span>Responses per search</span>
          <input
            v-model.number="draftResponseLimit"
            type="number"
            :min="MIN_SEARCH_RESPONSE_LIMIT"
            :max="MAX_SEARCH_RESPONSE_LIMIT"
            class="minutes"
          />
        </label>
        <label class="field">
          <span>Files per search</span>
          <input
            v-model.number="draftFileLimit"
            type="number"
            :min="MIN_SEARCH_FILE_LIMIT"
            :max="MAX_SEARCH_FILE_LIMIT"
            class="minutes"
          />
        </label>
      </div>
      <p class="when">
        Larger limits bring in more Soulseek answers per release. If searches time out or feel slow, try lowering them.
      </p>
      </section>

      <section v-show="activeSection === 'lists'" class="settings-page">
      <h2 id="settings-lists"><AppIcon name="list" /> Lists &amp; appearance</h2>
      <p class="when">Both apply straight away.</p>
      <div class="block">
        <div class="field">
          <span>Appearance</span>
          <div class="appearance" role="radiogroup" aria-label="Appearance">
            <button
              v-for="option in THEME_OPTIONS"
              :key="option.id"
              type="button"
              :class="{ active: theme === option.id }"
              :aria-pressed="theme === option.id"
              @click="setTheme(option.id)"
            >
              <AppIcon :name="option.icon" />
              {{ option.label }}
            </button>
          </div>
        </div>
        <label class="field">
          <span>Releases per page</span>
          <select v-model.number="draftPageSize">
            <option v-for="size in PAGE_SIZES" :key="size" :value="size">{{ size }}</option>
          </select>
        </label>
      </div>
      </section>

      <section v-show="activeSection === 'library'" class="settings-page">
      <h2 id="settings-library"><AppIcon name="folder" /> Folders</h2>
      <p class="when">
        All three folders live in Settings. slskd reads the download paths at container start; your library path is saved
        here and applied on the next app restart. After you move files on disk, point library at the new root (or move
        first, then change the path) — saved album paths are rewritten to stay under the new root.
      </p>
      <div class="block">
        <label class="field">
          <span>Finished downloads (slskd)</span>
          <input v-model="draftDownloadsDir" type="text" spellcheck="false" class="path-input" />
          <button type="button" :disabled="isPicking" @click="browseFolder('downloads')">
            <AppIcon name="folder" />
            {{ pickingField === "downloads" ? "Choosing…" : "Browse" }}
          </button>
        </label>
        <label class="field">
          <span>Incomplete downloads (slskd)</span>
          <input v-model="draftIncompleteDir" type="text" spellcheck="false" class="path-input" />
          <button type="button" :disabled="isPicking" @click="browseFolder('incomplete')">
            <AppIcon name="folder" />
            {{ pickingField === "incomplete" ? "Choosing…" : "Browse" }}
          </button>
        </label>
        <label class="field">
          <span>Library (your collection on disk)</span>
          <input v-model="draftLibraryDir" type="text" spellcheck="false" class="path-input" />
          <button type="button" :disabled="isPicking" @click="browseFolder('library')">
            <AppIcon name="folder" />
            {{ pickingField === "library" ? "Choosing…" : "Browse" }}
          </button>
        </label>
      </div>
      <p v-if="pickError" class="error" role="alert">{{ pickError }}</p>

      <h2><AppIcon name="save" /> Disk space</h2>
      <p class="when">
        Downloads wait rather than start when a disk is nearly full. Both the download folder and your library are
        watched, in case they sit on different drives.
      </p>
      <div class="block">
        <label class="field check-row">
          <input id="setting-disk-guard" v-model="draftDiskGuard" type="checkbox" name="diskGuard" />
          <span>
            Keep some space free
            <span class="muted">Turn this off to let downloads start however full the disk is.</span>
          </span>
        </label>
        <label class="field">
          <span>Keep free</span>
          <input
            v-model.number="draftMinFreeGb"
            type="number"
            :min="MIN_FREE_DISK_GB"
            :max="MAX_FREE_DISK_GB"
            step="1"
            :disabled="!draftDiskGuard"
            class="gb-input"
          />
          <span class="muted">GB</span>
        </label>
        <p v-if="draftDiskGuard" :class="diskHeadroom?.short ? 'error' : 'notice success'" role="status">{{ diskHint }}</p>

        <div v-if="diskVolumes.length > 0" class="disk-volumes">
          <div v-for="volume in diskVolumes" :key="volume.id" class="disk-volume">
            <div class="disk-head">
              <strong>{{ volume.label }}</strong>
              <span :class="volume.isShort && draftDiskGuard ? 'disk-short' : 'muted'">
                {{ volume.freeLabel }} free of {{ volume.totalLabel }}
              </span>
            </div>
            <!-- Two layers on one axis: used space as the filled part, the reserve as the line it must not cross. -->
            <div
              class="disk-bar"
              role="img"
              :aria-label="`${volume.label}: ${volume.freeLabel} free of ${volume.totalLabel}, keeping ${draftMinFreeGb} GB free`"
            >
              <span
                class="disk-used"
                :class="{ short: volume.isShort && draftDiskGuard }"
                :style="{ transform: `scaleX(${volume.usedPct / 100})` }"
              ></span>
              <span class="disk-limit" :style="{ left: `${100 - volume.limitPct}%` }"></span>
            </div>
            <p class="disk-path">{{ volume.path }}</p>
          </div>
        </div>
        <div class="cleanup-actions">
          <button type="button" :disabled="isCheckingDisk" @click="refreshDisk">
            <AppIcon name="refresh" />
            {{ isCheckingDisk ? "Reading…" : "Check disk now" }}
          </button>
        </div>
      </div>
      <p v-if="diskCheckError" class="error" role="alert">{{ diskCheckError }}</p>

      <h2><AppIcon name="music" /> Cover art</h2>
      <p class="when">
        Cover art from Discogs is written into the audio files, so a track still shows its album wherever it goes.
        Formats that cannot hold a picture get a cover image saved next to the music instead.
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
          :style="{
            transform: `scaleX(${(coversProgress === null || coversProgress.total === 0 ? 5 : Math.round((coversProgress.done / coversProgress.total) * 100)) / 100})`,
          }"
        ></span>
      </div>
      <p v-if="isFillingCovers" class="muted">
        <template v-if="(coversProgress?.total ?? 0) === 0">Looking through your library…</template>
        <template v-else>
          {{ coversProgress?.done ?? 0 }} of {{ coversProgress?.total }} albums. Large albums take a moment.
        </template>
      </p>
      <p v-if="coversError" class="error" role="alert">{{ coversError }}</p>
      <p v-if="coversSummary" class="notice success" role="status">
        Added art to {{ coversSummary.embedded }} {{ coversSummary.embedded === 1 ? "album" : "albums" }}, saved a
        cover image for {{ coversSummary.written }}, skipped {{ coversSummary.skipped }} that already had one{{
          coversSummary.failed > 0 ? `, and could not do ${coversSummary.failed}` : ""
        }}.
      </p>

      <h2><AppIcon name="sliders" /> Metadata tags</h2>
      <p class="when">
        Fills in empty tags only — artist, album, genre, year, label and track titles from your collection and
        Discogs tracklists. Tuned for Rekordbox (MP3/FLAC/AIFF ID3 or Vorbis; WAV uses RIFF INFO only). Existing
        tags are left alone. WAV files cannot carry label, album artist or track numbers in tags rekordbox reads.
      </p>
      <div class="cleanup-actions">
        <button type="button" :disabled="isWritingTags" @click="runTags">
          <AppIcon name="sliders" />
          {{ isWritingTags ? "Writing tags…" : "Write metadata tags" }}
        </button>
      </div>
      <div
        v-if="isWritingTags"
        class="bar"
        role="progressbar"
        :aria-valuenow="tagsProgress?.done ?? 0"
        aria-valuemin="0"
        :aria-valuemax="tagsProgress?.total ?? 0"
      >
        <span
          :style="{
            transform: `scaleX(${(tagsProgress === null || tagsProgress.total === 0 ? 5 : Math.round((tagsProgress.done / tagsProgress.total) * 100)) / 100})`,
          }"
        ></span>
      </div>
      <p v-if="isWritingTags" class="muted">
        <template v-if="(tagsProgress?.total ?? 0) === 0">Looking through your library…</template>
        <template v-else>
          {{ tagsProgress?.done ?? 0 }} of {{ tagsProgress?.total }} albums. Large albums take a moment.
        </template>
      </p>
      <p v-if="tagsError" class="error" role="alert">{{ tagsError }}</p>
      <p v-if="tagsSummary" class="notice success" role="status">
        Tagged {{ tagsSummary.tagged }} {{ tagsSummary.tagged === 1 ? "album" : "albums" }}, skipped
        {{ tagsSummary.skipped }} that needed nothing{{
          tagsSummary.failed > 0 ? `, and could not tag ${tagsSummary.failed}` : ""
        }}.
      </p>

      <h2><AppIcon name="refresh" /> Tidy the library</h2>
      <p class="when">
        Cleans up folder and file names in your library: merges duplicate folders for the same release and strips
        website tags, underscores and stray spaces from track names. Preview it first. Nothing is deleted.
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
        <p v-if="cleanupReport.dryRun" class="notice">This is a preview. Nothing has changed yet.</p>
        <p v-else class="notice success"><AppIcon name="check" /> Library tidied.</p>
        <ul>
          <li>
            {{ cleanupReport.merged.length }} {{ cleanupReport.merged.length === 1 ? "folder" : "folders" }} merged
            <template v-if="!cleanupReport.dryRun">
              ({{ mergedMoved }} tracks moved, {{ mergedRemoved }} duplicates removed)
            </template>
          </li>
          <li>{{ cleanupReport.renamed.length }} {{ cleanupReport.renamed.length === 1 ? "track name" : "track names" }} tidied</li>
          <li v-if="cleanupReport.tracklists.placeholders > 0">
            {{ cleanupReport.tracklists.placeholders }}
            {{ cleanupReport.tracklists.placeholders === 1 ? "tracklist is" : "tracklists are" }} only track numbers{{
              cleanupReport.tracklists.repair === null
                ? "" : cleanupReport.tracklists.repair.repaired.length > 0
                  ? `, ${cleanupReport.dryRun ? "recoverable" : "recovered"} from another pressing: ${cleanupReport.tracklists.repair.repaired.length}`
                  : `, none recoverable`
            }}
          </li>
          <li v-if="cleanupReport.untracked.length > 0">
            {{ cleanupReport.untracked.length }} unrecognised
            {{ cleanupReport.untracked.length === 1 ? "folder" : "folders" }} left untouched
          </li>
          <li v-if="cleanupReport.dangling.length > 0">
            {{ cleanupReport.dangling.length }}
            {{ cleanupReport.dangling.length === 1 ? "release whose folder is" : "releases whose folders are" }}
            missing
          </li>
        </ul>
      </div>
      </section>

      <div
        v-if="isSaving || pendingNotes.length > 0 || restartPending.length > 0"
        class="save-footer"
        role="status"
      >
        <p v-if="isSaving" class="notice">Saving…</p>
        <template v-else>
          <ul v-if="pendingNotes.length > 0" class="pending">
            <li v-for="note in pendingNotes" :key="note">{{ note }}</li>
          </ul>
          <div v-if="restartPending.length > 0" class="restart-callout">
            <p class="notice tone-attention">{{ restartPendingLabel }}</p>
            <div class="restart-actions">
              <button v-if="canRestart" type="button" class="primary" :disabled="isRestarting" @click="restartNow">
                <AppIcon name="refresh" />
                {{ isRestarting ? "Restarting…" : "Restart now" }}
              </button>
              <p v-else class="muted restart-hint">
                Quit darksoulseek from the menu bar and open it again. Closing the window is not enough.
              </p>
            </div>
            <p v-if="restartFailed" class="error" role="alert">
              Restart did not finish. Quit the app from the menu bar and open it again — your settings are saved.
            </p>
          </div>
        </template>
      </div>
      <p v-if="saveError" class="error" role="alert">{{ saveError }}</p>
      </div>
    </div>
  </section>
</template>

<style scoped>
.settings {
  width: 100%;
  margin-top: 0;
}
.block {
  border: 0.5px solid var(--hairline);
  border-radius: 8px;
  background: var(--surface);
  box-shadow: var(--shadow-sm);
  padding: 12px;
  margin: 0 0 8px;
}
/* A heading that names the card below it, instead of a legend that rides the card's own top border. */
.block-title {
  margin: 0 0 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--muted);
}
/* Radio rows, not cards: the card already frames the group, so a second border inside it is the
   "cards in cards" look. Same row rhythm as .field and .option below it. */
.choices {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0 16px;
  border: none;
  margin: 0 0 4px;
  padding: 0;
}
.choices legend {
  grid-column: 1 / -1;
  margin: 0 0 4px;
  padding: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--muted);
}
.choice {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  box-sizing: border-box;
  padding: 6px 0;
  font-size: 13px;
  line-height: 1.45;
  cursor: pointer;
}
.choice strong {
  display: block;
  margin-bottom: 2px;
}
.choice:has(input:checked) strong {
  color: var(--accent-on-soft);
}
.choice input {
  margin: 2px 0 0;
  flex-shrink: 0;
}
.option {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  box-sizing: border-box;
  min-height: 32px;
  padding: 6px 0;
  font-size: 13px;
  cursor: pointer;
}
.option input {
  margin: 2px 0 0;
  flex-shrink: 0;
}
.field + .tiers {
  margin-top: 8px;
}
.field {
  display: flex;
  align-items: center;
  gap: 16px;
  box-sizing: border-box;
  min-height: 40px;
  padding: 6px 0;
  border-bottom: 0.5px solid var(--hairline);
  font-size: 13px;
}
.field:last-child {
  border-bottom: 0;
}
.field > :first-child {
  flex: 0 0 11rem;
}
/* A checkbox row is not a label/control row: the box is the control, so it must not take the label column. */
.field.check-row {
  align-items: flex-start;
  gap: 8px;
}
.field.check-row > :first-child {
  flex: 0 0 auto;
  margin-top: 2px;
}
/* The helper belongs under its label, not trailing off the end of it. */
.field.check-row > span .muted {
  display: block;
  margin-top: 2px;
}
/* .appearance is a global segmented control (macos-native.css); only the icon size is local. */
.appearance button svg {
  width: 16px;
  height: 16px;
}
.field.dim {
  opacity: 0.55;
}
.field select,
.minutes,
.path-input {
  min-height: 28px;
  padding: 0 12px;
  border: 0.5px solid var(--hairline-strong);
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
  gap: 8px;
  margin: 8px 0;
}
.choose {
  max-width: 16rem;
  overflow: hidden;
}
.choose span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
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
  font-size: 12px;
  line-height: 1.45;
  max-width: 36rem;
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
  width: 100%;
  height: 100%;
  background: var(--accent-text);
  transform-origin: left center;
  transition: transform 220ms linear;
}
.cleanup-report ul {
  margin: 4px 0;
  padding-left: 18px;
}
/* Two layers on one axis: the used part grows from the left, the reserve line sits where free space runs out. */
.disk-volumes {
  display: grid;
  gap: 10px;
  margin: 8px 0;
}
.disk-volume {
  display: grid;
  gap: 4px;
}
.disk-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  font-size: 13px;
}
.disk-short {
  color: var(--danger);
  font-weight: 500;
}
.disk-bar {
  position: relative;
  height: 8px;
  border-radius: 4px;
  background: var(--hover);
  overflow: hidden;
}
.disk-used {
  display: block;
  width: 100%;
  height: 100%;
  background: var(--accent-text);
  transform-origin: left center;
  transition: transform 220ms linear;
}
.disk-used.short {
  background: var(--danger);
}
.disk-limit {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 2px;
  background: var(--fg);
  opacity: 0.55;
}
.disk-path {
  margin: 0;
  font-size: 11px;
  color: var(--muted);
  overflow-wrap: anywhere;
}
.gb-input {
  width: 6.5rem;
}
.notice.success {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
}
.tiers {
  list-style: none;
  margin: 0;
  padding: 0;
  font-size: 14px;
}
.tiers li {
  display: grid;
  grid-template-columns: 10px 1.4rem 1fr;
  gap: 8px;
  align-items: center;
  padding: 8px;
  margin: 0;
  border-radius: 6px;
  cursor: grab;
  user-select: none;
}
.tiers li:focus-visible {
  outline: 2px solid var(--accent-text);
  outline-offset: 1px;
}
.tiers li.dragging {
  opacity: 0.4;
}
.tiers li.over {
  background: var(--hover);
}
.tiers li.floor {
  box-shadow: inset 0 -1px 0 var(--warning-border);
}
.tiers li.below {
  color: var(--danger);
}
.grip {
  width: 8px;
  height: 12px;
  color: var(--muted);
  background: radial-gradient(circle, currentColor 1px, transparent 1.3px);
  background-size: 4px 4px;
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
.facts {
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: 8px 16px;
  /* Not centred: on a narrow screen the value wraps to two lines and a centred label floats beside the wrong one. */
  align-items: baseline;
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
/* System Settings pattern: control column, footnote column — only inside settings blocks. */
.action-row {
  display: grid;
  grid-template-columns: minmax(11rem, 13rem) 1fr;
  gap: 8px 16px;
  align-items: start;
  padding: 12px 0;
}
.action-row + .action-row {
  border-top: 0.5px solid var(--hairline);
}
.action-row button {
  justify-content: flex-start;
}
.csv {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 0.5px solid var(--hairline);
}
.save-footer {
  margin-top: 16px;
}
.restart-callout {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 0.5px solid var(--hairline);
}
.restart-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 12px;
  align-items: center;
  margin-top: 8px;
}
.restart-hint {
  margin: 0;
  font-size: 13px;
}
.pending {
  margin: 0;
  padding: 0;
  list-style: none;
  color: var(--muted);
  font-size: 13px;
}
.still-missing-lead {
  max-width: 42rem;
  line-height: 1.5;
}
.gap-scout-status {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 16px;
  margin: 0 0 12px;
  padding: 10px 12px;
  border: 0.5px solid var(--hairline);
  border-radius: 8px;
  background: color-mix(in srgb, var(--surface) 92%, var(--accent) 8%);
  font-size: 13px;
  color: var(--fg);
}
.gap-scout-stat strong {
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.still-missing-block {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.still-missing-option {
  align-items: flex-start;
  padding: 8px 0;
}
.still-missing-option + .still-missing-option {
  border-top: 0.5px solid var(--hairline);
}
.still-missing-block .option-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  line-height: 1.45;
}
.still-missing-block .option-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--fg);
}
.still-missing-block .option-detail {
  font-size: 12px;
  color: var(--muted);
}
.still-missing-block .scout-passes-title {
  margin: 6px 0 2px;
  padding-top: 10px;
  border-top: 0.5px solid var(--hairline);
}
.still-missing-block .scout-passes-title + .still-missing-option {
  border-top: none;
  padding-top: 4px;
}
@media (max-width: 640px) {
  .choices,
  .action-row {
    grid-template-columns: 1fr;
  }

  .field {
    flex-wrap: wrap;
    gap: 8px;
  }

  .field > :first-child {
    flex-basis: 100%;
  }
}
</style>
