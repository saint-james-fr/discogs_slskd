<script setup lang="ts">
import { computed, inject, ref, watch } from "vue";
import { onClickOutside, useDebounceFn } from "@vueuse/core";

import type {
  ReleaseDetail,
  CandidateView,
  CandidateFileView,
  DownloadView,
} from "../../../src/releases/release-detail.ts";
import type { TrackAlignmentRow } from "../../../src/releases/track-alignment.ts";
import {
  dismissIncompleteAlbum,
  fetchReleaseDetail,
  fetchTracklist,
  openReleaseFolder,
  optInIncompleteAlbum,
  queueDownload,
  queueGapTracks,
  removeWantFromDiscogs,
  retryDownloads,
  startReleaseSearch,
} from "../api.ts";
import { huntTracksSequential } from "../gap-hunt.ts";
import { SEARCH_MODE } from "../../../src/search/search-mode.ts";
import { classifyAudio, isQualityTier, type QualityTier } from "../../../src/search/audio.ts";
import {
  CHECK_LABELS,
  TIER_LABELS,
  candidateFileCount,
  candidateLabel,
  formatBytes,
  formatDuration,
  formatSpeed,
  errorMessageFor,
} from "../format.ts";
import { useLiveSubscription } from "../live/use-live.ts";
import type { MovesOn } from "../../../src/downloads/moves-on.ts";
import AppIcon from "./AppIcon.vue";
import TierPill from "./TierPill.vue";
import DownloadStatePill from "./DownloadStatePill.vue";
import MovesOnCountdown from "./MovesOnCountdown.vue";
import StatusPill from "./StatusPill.vue";
import ReleaseDetailHero from "./ReleaseDetailHero.vue";
import {
  partialLibraryBannerVisible,
  releaseHasLibraryPath,
} from "../release-hero-copy.ts";
import {
  showReleaseInFileManagerLabel,
  showReleaseInFileManagerTitle,
} from "../file-manager-copy.ts";
import { actionEligibilityKey } from "../composables/action-eligibility-context.ts";
import { releaseActionEligibility } from "../../../src/releases/action-eligibility.ts";
import { BLOCK_REASON, blockReasonSentence } from "../../../src/releases/reason-labels.ts";

const props = defineProps<{
  releaseId: number;
  /** Full-page review route instead of a slide-over drawer. */
  fullPage?: boolean;
  /** Incomplete tracklist lane: land on the Missing track filter when gaps exist. */
  focusGaps?: boolean;
  /** A Discogs token is configured, so a release with no stored tracklist can ask for one on open. */
  canFetchTracklist?: boolean;
}>();

const emit = defineEmits<{
  close: [];
  changed: [];
  titled: [label: string];
  resolve: [];
}>();

const panelRef = ref<HTMLElement | null>(null);
// Clicks on a review trigger are left to the trigger, which opens or closes the panel itself.
onClickOutside(
  panelRef,
  () => {
    if (!props.fullPage) emit("close");
  },
  { ignore: ["[data-review-trigger]"] },
);

const detail = ref<ReleaseDetail | null>(null);
const loadError = ref<string | null>(null);
const actionError = ref<string | null>(null);
const isBusy = ref(false);
// The candidate whose track list is open, and the tracks ticked in it.
const openCandidateId = ref<number | null>(null);
const chosenFileIds = ref<Set<number>>(new Set());
const spineGapSelected = ref<Set<string>>(new Set());

const status = computed(() => detail.value?.release.status ?? "not_searched");
const eligibilitySurface = inject(actionEligibilityKey, null);
// A finished release can take another source, and failed downloads can be replaced. Both go through the
// per-track picker: the folder button would re-queue files already on disk (see queueFolder below).
const QUEUEABLE_STATUSES: readonly string[] = ["candidates_found", "downloaded", "failed"];

const panelEligibilityInput = computed(() => ({
  releaseId: props.releaseId,
  status: status.value,
  hasCandidates: candidates.value.length > 0,
  autoRetryCount: 0,
  inCollection: true,
}));

const queueEligibility = computed(() => {
  if (eligibilitySurface === null) {
    return { allowed: QUEUEABLE_STATUSES.includes(status.value), reason: null as string | null };
  }
  return releaseActionEligibility(
    panelEligibilityInput.value,
    "download_best",
    { pendingByKind: eligibilitySurface.value.pendingByKind },
    { onHandlingView: eligibilitySurface.value.onHandlingView },
  );
});

const retryEligibility = computed(() => {
  if (eligibilitySurface === null) return { allowed: true, reason: null as string | null };
  return releaseActionEligibility(
    panelEligibilityInput.value,
    "retry",
    { pendingByKind: eligibilitySurface.value.pendingByKind },
    { onHandlingView: eligibilitySurface.value.onHandlingView },
  );
});

const canQueue = computed(
  () => QUEUEABLE_STATUSES.includes(status.value) && !isBusy.value && queueEligibility.value.allowed,
);
const queueBlockReason = computed(() => queueEligibility.value.reason);
const retryBlockReason = computed(() => retryEligibility.value.reason);

// The folder button downloads every file in the folder, which on a release that already has tracks on disk means
// re-downloading them and filing duplicates beside them. So it is only offered where nothing is on disk yet; past
// that, the per-track picker is the control and it ticks exactly the files the library lacks.
const canQueueFolder = computed(() => canQueue.value && libraryFileCount.value === 0);
const folderBlockReason = computed(() => {
  if (libraryFileCount.value > 0) return blockReasonSentence(BLOCK_REASON.open_the_source);
  return queueBlockReason.value;
});

// A candidate is worth opening while it holds at least one file the library does not have.
const canPickTracks = computed(() => {
  if (isBusy.value) return false;
  if (QUEUEABLE_STATUSES.includes(status.value)) return true;
  const rows = detail.value?.trackSpine?.rows ?? [];
  return rows.some((row) => row.kind === "acquisition_gap" && row.sourceFileId !== null);
});
const libraryFileCount = computed(() => detail.value?.libraryFileCount ?? 0);
const showPartialLibraryBanner = computed(() =>
  partialLibraryBannerVisible(libraryFileCount.value, detail.value?.trackSpine ?? null),
);
const hasFailedDownloads = computed(() => detail.value?.downloads.some((row) => row.state === "failed") ?? false);

const hasLibraryPath = computed(() => releaseHasLibraryPath(detail.value));
const openReleaseFolderLabel = computed(() => showReleaseInFileManagerLabel());
const openReleaseFolderTitle = computed(() => showReleaseInFileManagerTitle());

const onOpenReleaseFolder = async (): Promise<void> => {
  const releaseId = detail.value?.release.releaseId;
  if (releaseId === undefined) return;
  actionError.value = null;
  try {
    await openReleaseFolder(releaseId);
  } catch (error) {
    actionError.value = errorMessageFor(error, "Could not open the folder.");
  }
};

type DownloadEntry = { row: DownloadView; nested: boolean; movesOn: MovesOn | null };

// A superseded file is listed under the file that replaced it. Every other file keeps its order.
const downloadEntries = computed<DownloadEntry[]>(() => {
  const downloads = detail.value?.downloads ?? [];
  const byId = new Map(downloads.map((row) => [row.id, row]));
  const isNested = (row: DownloadView): boolean => {
    if (row.state !== "superseded" || row.replacementId === null) return false;
    const replacement = byId.get(row.replacementId);
    return replacement !== undefined && replacement.state !== "superseded";
  };
  const entryOf = (row: DownloadView, nested: boolean): DownloadEntry => ({
    row,
    nested,
    movesOn: row.movesOnKind === null ? null : { at: row.movesOnAt, kind: row.movesOnKind },
  });
  return downloads.flatMap((row): DownloadEntry[] => {
    if (isNested(row)) return [];
    const children = downloads.filter((child) => isNested(child) && child.replacementId === row.id);
    return [entryOf(row, false), ...children.map((child) => entryOf(child, true))];
  });
});
const candidates = computed<CandidateView[]>(() => detail.value?.candidates ?? []);

const SOURCES_PREVIEW = 3;
const sourcesFolded = ref(true);
const sourcesListExpanded = ref(false);
const visibleCandidates = computed(() => {
  if (props.fullPage || sourcesListExpanded.value) return candidates.value;
  return candidates.value.slice(0, SOURCES_PREVIEW);
});
const hiddenSourceCount = computed(() => Math.max(0, candidates.value.length - SOURCES_PREVIEW));

const releaseHeading = computed(() => {
  const release = detail.value?.release;
  if (release !== undefined) return `${release.artist} — ${release.title}`;
  // A failed load is not a load in progress: "Loading…" under a red banner reads as a hung page.
  return loadError.value === null ? "Loading…" : "Release";
});

const releaseMeta = computed(() => {
  const release = detail.value?.release;
  if (!release) return "";
  // Country is only present when a release was fetched per-release; the collection endpoint does not return it.
  return [release.catalogNumber, release.label, release.format, release.releasedYear, release.country]
    .filter((part) => part !== null && part !== "" && part !== undefined)
    .join(" · ");
});

// From the CSV: the two grades and any note. Shown only when set, which is most of the collection.
const conditionLine = computed(() => {
  const release = detail.value?.release;
  if (!release) return "";
  const grades = [
    release.mediaCondition === null ? null : `Media: ${release.mediaCondition}`,
    release.sleeveCondition === null ? null : `Sleeve: ${release.sleeveCondition}`,
  ].filter((part): part is string => part !== null);
  return grades.join(" · ");
});

const searchSummary = computed(() => {
  const search = detail.value?.latestSearch;
  if (!search) return "Not searched yet.";
  const when = new Date(search.startedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  const answers = search.responseCount === 1 ? "1 answer" : `${search.responseCount} answers`;
  return `Last hunted ${when} · ${answers} from Soulseek`;
});

// Discogs stores the tracklist on the release row, so a release never opened stays NULL and the panel has no
// tracklist to show. Ask for it once on open, then re-read: the fetch emits a release change, but that arrives
// after the first paint, and this release is the one the reader is looking at.
let askedForTracklist = -1;
const askForTracklist = async (next: ReleaseDetail): Promise<void> => {
  if (props.canFetchTracklist !== true) return;
  if (askedForTracklist === props.releaseId) return;
  if ((next.trackSpine?.rows.length ?? 0) > 0) return;
  askedForTracklist = props.releaseId;
  try {
    await fetchTracklist(props.releaseId);
    await loadDetail();
  } catch {
    // The panel still works without a tracklist; the resolution dialog offers the retry.
  }
};

const loadDetail = async (): Promise<void> => {
  try {
    const next = await fetchReleaseDetail(props.releaseId);
    const previous = detail.value?.release.status;
    detail.value = next;
    syncSpineGapSelection();
    loadError.value = null;
    emit("titled", `${next.release.artist} — ${next.release.title}`);
    if (previous !== undefined && previous !== next.release.status) {
      emit("changed");
    }
    if (previous === undefined) await askForTracklist(next);
  } catch (error) {
    loadError.value = errorMessageFor(error);
  }
};

// The panel re-reads its release when the server reports a change to it. Other releases are ignored.
const reloadSoon = useDebounceFn(loadDetail, 150, { maxWait: 500 });
useLiveSubscription(
  ["release"],
  (change) => {
    if (change.kind === "release" && change.releaseId === props.releaseId) void reloadSoon();
  },
  () => void reloadSoon(),
);

watch(
  () => props.releaseId,
  () => {
    detail.value = null;
    sourcesListExpanded.value = false;
    spineGapSelected.value = new Set();
    openCandidateId.value = null;
    chosenFileIds.value = new Set();
    void loadDetail();
  },
  { immediate: true },
);

// Drops the record from the wantlist here. Discogs is not written to, so the hint in the markup says the next
// sync brings it back until it is removed there.
const removingWant = ref(false);
const removeFromWantlist = async (): Promise<void> => {
  removingWant.value = true;
  try {
    await runAction(() => removeWantFromDiscogs(props.releaseId));
  } finally {
    removingWant.value = false;
  }
};

const runAction = async (action: () => Promise<unknown>): Promise<void> => {
  isBusy.value = true;
  actionError.value = null;
  try {
    await action();
    await loadDetail();
    emit("changed");
  } catch (error) {
    actionError.value = errorMessageFor(error);
    await loadDetail();
  } finally {
    isBusy.value = false;
  }
};

const queueFolder = (candidate: CandidateView): Promise<void> =>
  runAction(() => queueDownload(props.releaseId, { candidateId: candidate.id }));

const queueTracks = (candidate: CandidateView): Promise<void> =>
  runAction(async () => {
    await queueDownload(props.releaseId, {
      candidateId: candidate.id,
      fileIds: [...chosenFileIds.value],
    });
    openCandidateId.value = null;
    chosenFileIds.value = new Set();
  });

const retry = (): Promise<void> => runAction(() => retryDownloads(props.releaseId));

// Which source to fetch a failed track from: the best candidate holding the same file name that is not the peer
// that just failed. Rank order is the search's own, so the first match is the one "Download best" would pick.
const sourceForFailed = (row: DownloadView): CandidateView | null => {
  const failedName = row.name;
  for (const candidate of candidates.value) {
    if (candidate.username === row.peerUsername) continue;
    const file = candidate.files.find((entry) => entry.name === failedName);
    if (file !== undefined) return candidate;
  }
  return null;
};

const redownloadTrack = async (row: DownloadView): Promise<void> => {
  const candidate = sourceForFailed(row);
  if (candidate === null) return;
  const file = candidate.files.find((entry) => entry.name === row.name);
  if (file === undefined) return;
  await runAction(() => queueDownload(props.releaseId, { candidateId: candidate.id, fileIds: [file.id] }));
};

const toggleTracks = (candidate: CandidateView): void => {
  if (openCandidateId.value === candidate.id) {
    openCandidateId.value = null;
    return;
  }
  openCandidateId.value = candidate.id;
  // Ticking the files the library lacks, so opening a source on a short album lands on the useful ones instead
  // of asking the user to work out which of nine filenames is missing.
  chosenFileIds.value = new Set(candidate.missingFileIds);
};

// The picker opens with the missing files already ticked, so "select all" and "select only the missing" are the
// same control in two states, not two buttons. Side by side they read as one run-on sentence ("Select all Select
// the 2 you are missing"), which is why this is a single toggle whose label says what it will do next.
const openCandidate = computed(() => candidates.value.find((candidate) => candidate.id === openCandidateId.value) ?? null);
const selectsEverything = computed(() => {
  const candidate = openCandidate.value;
  if (candidate === null) return false;
  return candidate.files.length > 0 && chosenFileIds.value.size >= candidate.files.length;
});

const selectToggleLabel = computed(() => {
  const candidate = openCandidate.value;
  if (candidate === null) return "";
  const missing = candidate.missingFileIds.length;
  if (missing === 0 || missing >= candidate.files.length) return "";
  return selectsEverything.value
    ? `Select only the ${missing} missing`
    : `Select all ${candidate.files.length}`;
});

const toggleSelection = (candidate: CandidateView): void => {
  chosenFileIds.value = selectsEverything.value
    ? new Set(candidate.missingFileIds)
    : new Set(candidate.files.map((file) => file.id));
};

const toggleFile = (fileId: number): void => {
  const next = new Set(chosenFileIds.value);
  if (next.has(fileId)) {
    next.delete(fileId);
  } else {
    next.add(fileId);
  }
  chosenFileIds.value = next;
};

// "3.2 MB / 8.0 MB · 40%". Empty until slskd has reported bytes for the file.
const progressText = (row: DownloadView): string => {
  if (row.bytesTransferred === null || row.percentComplete === null) return "";
  return `${formatBytes(row.bytesTransferred)} / ${formatBytes(row.size)} · ${Math.floor(row.percentComplete)}%`;
};

// "1.2 MB/s · about 2 min left". The speed is measured between polls, so the first poll shows only "Starting…".
const speedText = (row: DownloadView): string => {
  if (row.speedBps === null) return "Starting…";
  const speed = formatSpeed(row.speedBps);
  return row.etaSeconds === null ? speed : `${speed} · about ${formatDuration(row.etaSeconds)} left`;
};

// The ordering rules are long and only matter to someone who disagrees with the result, so the list says the
// outcome and leaves the reasoning to Settings, where the preference that drives it lives.
const RANKING_NOTE = "Best match first, using the quality order you set in Settings.";

// Per-track errors were written to stand alone and end in "Retry." Here the button above says that, so the
// instruction is dropped and only the fact is left.
const trackError = (message: string): string =>
  message.replace(/(?:\.\s*)?Retry\.?$/, "").replace(/^Downloaded file not found on disk$/, "This track is no longer on disk");

// The real bitrate, because a tier label alone hides a VBR V0 rip (220-280 kbps average, a legitimately good MP3)
// behind the same "Low MP3" badge as a 128 kbps folder. A range means the tracks disagree, which is what VBR looks like.
const bitrateText = (candidate: CandidateView): string => {
  const rates = candidate.files.map((file) => file.bitRate).filter((rate): rate is number => rate !== null);
  if (rates.length === 0) return "";
  const low = Math.min(...rates);
  const high = Math.max(...rates);
  return low === high ? `${low} kbps` : `${low}-${high} kbps`;
};

// Says what the size check found, and how much of the folder it could check. Lossless files that look small are not suspect; they only add a note.
const checkNote = (candidate: CandidateView): string => {
  const { verdict, checkedFiles, suspectFiles } = candidate.check;
  if (verdict === "suspect") {
    return `${suspectFiles} of ${checkedFiles} tracks are smaller than their quality claims. Often a sign of a re-encode.`;
  }
  if (verdict === "clean") {
    return `${checkedFiles} of ${candidate.fileCount} tracks are the size their quality suggests.`;
  }
  if (suspectFiles > 0) {
    return `${suspectFiles} of ${checkedFiles} tracks are small for lossless. Quiet music compresses well, so this may be fine.`;
  }
  return "These files do not say enough about themselves to check.";
};

// Only a lossy file whose size contradicts its bitrate is called out as a mismatch. A small lossless file is a softer note.
const fileCheckNote = (file: CandidateFileView): string | null => {
  if (file.check === "contradicted") return "size too small for its bitrate";
  if (file.check === "inferred") return "small for lossless";
  return null;
};

const trackSpine = computed(() => detail.value?.trackSpine ?? null);
const hasSpine = computed(() => (trackSpine.value?.rows.length ?? 0) > 0);

const visibleSpineRows = computed((): TrackAlignmentRow[] =>
  (trackSpine.value?.rows ?? []).filter((row) => row.kind !== "skipped"),
);

const showDownloadsSection = computed(() => {
  const downloads = detail.value?.downloads ?? [];
  if (downloads.length === 0) return false;
  // Full-page review with a tracklist: each row already shows transfer state and quality.
  if (props.fullPage && hasSpine.value) return false;
  if (props.fullPage) return true;
  if (!hasSpine.value) return true;
  return downloads.some(
    (row) => row.state === "queued" || row.state === "downloading" || row.state === "failed",
  );
});

const arrivedNotInLibraryCount = computed(
  () =>
    detail.value?.downloads.filter((row) => row.state === "completed" && row.localPath === null).length ?? 0,
);

const downloadActiveCount = computed(
  () =>
    detail.value?.downloads.filter(
      (row) => row.state === "queued" || row.state === "downloading" || row.state === "failed",
    ).length ?? 0,
);

const filingPendingOnDownloadsTab = computed(
  () =>
    arrivedNotInLibraryCount.value > 0 && (status.value === "downloading" || status.value === "queued"),
);

type ReleasePageTab = "tracklist" | "downloads" | "sources";

const releasePageTab = ref<ReleasePageTab>("tracklist");
const releasePageTabPicked = ref(false);

const showFailedDownloadRetry = computed(() => {
  if (!hasFailedDownloads.value) return false;
  if (!props.fullPage) return true;
  if (hasSpine.value) return releasePageTab.value === "tracklist";
  return releasePageTab.value === "downloads";
});

const defaultReleasePageTab = (): ReleasePageTab => {
  const downloads = detail.value?.downloads ?? [];
  const transfersActive = downloads.some(
    (row) => row.state === "queued" || row.state === "downloading" || row.state === "failed",
  );
  if (
    !hasSpine.value &&
    (status.value === "downloading" || status.value === "queued" || transfersActive)
  ) {
    return "downloads";
  }
  if (status.value === "candidates_found" && downloads.length === 0) return "sources";
  return "tracklist";
};

const pickReleasePageTab = (tab: ReleasePageTab): void => {
  releasePageTab.value = tab;
  releasePageTabPicked.value = true;
};

// Filter pills already carry counts; summary is only for exceptions (filing, index drift).
const spineSummaryExtra = computed((): string | null => {
  const rows = trackSpine.value?.rows ?? [];
  const stale = rows.filter((row) => row.kind === "stale_index").length;
  if (stale > 0) {
    return `${stale} indexed ${stale === 1 ? "file" : "files"} not on disk — run Tidy the library in Settings`;
  }
  const arrived = arrivedNotInLibraryCount.value;
  if (arrived > 0) {
    return `${arrived} ${arrived === 1 ? "file" : "files"} arrived; filing into your library folder…`;
  }
  const coverage = trackSpine.value?.coverage;
  if (coverage && coverage.covered < coverage.total) {
    return `${coverage.covered}/${coverage.total} in library`;
  }
  return null;
});
watch(
  () => detail.value?.release.status,
  (next) => {
    if (!props.fullPage) sourcesFolded.value = next === "downloaded";
  },
);

watch(
  () => props.releaseId,
  () => {
    releasePageTabPicked.value = false;
    releasePageTab.value = "tracklist";
  },
);

watch(
  detail,
  () => {
    if (!props.fullPage || releasePageTabPicked.value) return;
    let tab = defaultReleasePageTab();
    if (!hasSpine.value && tab === "tracklist") {
      tab = showDownloadsSection.value ? "downloads" : "sources";
    }
    releasePageTab.value = tab;
  },
  { deep: true },
);

watch(showDownloadsSection, (show) => {
  if (show || releasePageTab.value !== "downloads") return;
  releasePageTab.value = hasSpine.value ? "tracklist" : "sources";
});

const spineRowTier = (row: TrackAlignmentRow): QualityTier | null => {
  if (row.sourceTier !== null && isQualityTier(row.sourceTier)) return row.sourceTier;
  if (row.libraryFile === null) return null;
  return classifyAudio({ filename: row.libraryFile, extension: "", bitRate: null });
};

const spineRowStateLabel = (row: TrackAlignmentRow): string => {
  switch (row.kind) {
    case "in_library":
      return "In library";
    case "acquisition_gap": {
      if (row.downloadState === "queued" || row.downloadState === "downloading") return "Transferring";
      if (row.downloadState === "completed") return "Arrived";
      if (row.downloadState === "failed") return "Failed";
      return "Not in library";
    }
    case "skipped":
      return "Skipped";
    case "stale_index":
      return "Index only";
    default: {
      const never: never = row.kind;
      return never;
    }
  }
};

const optInMissingTracks = (): Promise<void> =>
  runAction(async () => {
    await optInIncompleteAlbum(props.releaseId);
    await loadDetail();
    emit("changed");
  });

const queueableGapPositions = computed(() =>
  (trackSpine.value?.rows ?? [])
    .filter((row) => row.kind === "acquisition_gap" && row.sourceFileId !== null)
    .map((row) => row.position),
);

const gapPositions = computed(() =>
  (trackSpine.value?.rows ?? [])
    .filter((row) => row.kind === "acquisition_gap")
    .map((row) => row.position),
);

const showSpineCherry = computed(() => gapPositions.value.length > 0);

const allMissingGapsSelected = computed(
  () => gapPositions.value.length > 0 && gapPositions.value.every((p) => spineGapSelected.value.has(p)),
);

const spineQueueCount = computed(() => trackSpine.value?.queueableGaps ?? 0);

const spineQueueSelectedCount = computed(() =>
  queueableGapPositions.value.filter((position) => spineGapSelected.value.has(position)).length,
);

const syncSpineGapSelection = (): void => {
  const queueable = new Set(queueableGapPositions.value);
  const allGaps = new Set(gapPositions.value);
  const previous = spineGapSelected.value;
  if (previous.size === 0) {
    spineGapSelected.value = queueable;
    return;
  }
  const kept = new Set([...previous].filter((position) => allGaps.has(position)));
  spineGapSelected.value = kept.size > 0 ? kept : queueable;
};

const toggleSpineGap = (position: string): void => {
  const next = new Set(spineGapSelected.value);
  if (next.has(position)) next.delete(position);
  else next.add(position);
  spineGapSelected.value = next;
};

const setAllSpineGaps = (checked: boolean): void => {
  spineGapSelected.value = checked ? new Set(gapPositions.value) : new Set();
};

const gapCount = computed(
  () => trackSpine.value?.rows.filter((row) => row.kind === "acquisition_gap").length ?? 0,
);

const lastHuntWhen = computed(() => {
  const search = detail.value?.latestSearch;
  if (!search) return null;
  return new Date(search.finishedAt ?? search.startedAt).toLocaleDateString(undefined, {
    dateStyle: "medium",
  });
});

const spineHuntNote = computed<string | null>(() => {
  if (gapCount.value === 0) return null;
  const when = lastHuntWhen.value;
  const hadSearch = detail.value?.latestSearch !== null && detail.value?.latestSearch !== undefined;
  if (!hadSearch) return "Hunt on Soulseek to find sources for the gaps.";
  const rest = gapCount.value - spineQueueCount.value;
  if (spineQueueCount.value === 0) {
    return when !== null ? `Last hunt (${when}) found no queueable sources.` : "Last hunt found no queueable sources.";
  }
  if (rest > 0) {
    const prefix = when !== null ? `Last hunt (${when})` : "Last hunt";
    return `${prefix} — ${rest} ${rest === 1 ? "gap still needs" : "gaps still need"} a track hunt.`;
  }
  return null;
});

const canHuntMissing = computed(
  () =>
    gapCount.value > 0 &&
    !["search_queued", "searching", "queued", "downloading"].includes(status.value),
);

const gapRows = computed(
  () => (trackSpine.value?.rows ?? []).filter((row): row is TrackAlignmentRow => row.kind === "acquisition_gap"),
);

const huntTrackRows = computed((): TrackAlignmentRow[] => {
  const byPos = new Map(gapRows.value.map((row) => [row.position, row]));
  return gapPositions.value.flatMap((position) => {
    if (!spineGapSelected.value.has(position)) return [];
    const row = byPos.get(position);
    return row !== undefined ? [row] : [];
  });
});

const spineHuntSelectedCount = computed(() =>
  gapPositions.value.filter((position) => spineGapSelected.value.has(position)).length,
);

const canHuntSelectedTracks = computed(() => canHuntMissing.value && spineHuntSelectedCount.value > 0);

const hadGapHunt = computed(() => detail.value?.latestSearch !== null && detail.value?.latestSearch !== undefined);

const huntAlbumButtonLabel = computed(() =>
  hadGapHunt.value ? "Hunt album again on Soulseek" : "Hunt album on Soulseek",
);

const huntTracksButtonLabel = computed(() => {
  const n = huntTrackRows.value.length;
  const tracks = n === 1 ? "track" : "tracks";
  return hadGapHunt.value ? `Hunt ${n} ${tracks} again` : `Hunt ${n} ${tracks}`;
});

// Tracking alone does not hunt. This does both: keep the album in Incomplete tracklist, then run a fresh Soulseek
// search for it. A downloaded release is only searchable this way (a typed/manual hunt), not via the batch hunt.
const huntMissingTracks = (): Promise<void> =>
  runAction(async () => {
    if (trackSpine.value?.canOptIn) await optInIncompleteAlbum(props.releaseId);
    const release = detail.value?.release;
    const query = release !== undefined ? `${release.artist} ${release.title}`.trim() : "";
    const started = await startReleaseSearch(props.releaseId, query, SEARCH_MODE.release);
    const skipped = started.skipped[0];
    if (skipped !== undefined) throw new Error(`Could not hunt just now: ${skipped.reason}.`);
  });

const huntSelectedGapTracks = (): Promise<void> =>
  runAction(async () => {
    if (trackSpine.value?.canOptIn) await optInIncompleteAlbum(props.releaseId);
    const release = detail.value?.release;
    if (release === undefined || huntTrackRows.value.length === 0) return;
    await huntTracksSequential({
      releaseId: props.releaseId,
      artist: release.artist,
      rows: huntTrackRows.value,
      startSearch: startReleaseSearch,
      fetchDetail: fetchReleaseDetail,
    });
    await loadDetail();
    emit("changed");
  });

const dismissMissingTracks = (): Promise<void> =>
  runAction(async () => {
    await dismissIncompleteAlbum(props.releaseId);
    await loadDetail();
    emit("changed");
  });

const queueSpineMissing = (): Promise<void> =>
  runAction(async () => {
    const positions = [...spineGapSelected.value];
    await queueGapTracks(props.releaseId, { positions });
    await loadDetail();
    emit("changed");
  });

const isSpineRowQueueable = (row: TrackAlignmentRow): boolean =>
  row.kind === "acquisition_gap" && row.sourceFileId !== null;

const queueSpineRow = (row: TrackAlignmentRow): Promise<void> =>
  runAction(async () => {
    if (!isSpineRowQueueable(row) || row.sourceFileId === null) return;
    await queueGapTracks(props.releaseId, {
      positions: [row.position],
      picks: [{ position: row.position, fileId: row.sourceFileId }],
    });
    await loadDetail();
    emit("changed");
  });

const huntSpineRow = (row: TrackAlignmentRow): Promise<void> =>
  runAction(async () => {
    if (row.kind !== "acquisition_gap" || !canHuntMissing.value) return;
    if (trackSpine.value?.canOptIn) await optInIncompleteAlbum(props.releaseId);
    const release = detail.value?.release;
    if (release === undefined) return;
    await huntTracksSequential({
      releaseId: props.releaseId,
      artist: release.artist,
      rows: [row],
      startSearch: startReleaseSearch,
      fetchDetail: fetchReleaseDetail,
    });
    await loadDetail();
    emit("changed");
  });

const showSpineRowActions = computed(() => gapCount.value > 0);

const showSpineQueueCol = computed(
  () => gapPositions.value.length > 1 || spineQueueSelectedCount.value > 0,
);
const showSpineHuntCol = computed(() => canHuntSelectedTracks.value || canHuntMissing.value);
const showSpineIncompleteCol = computed(
  () => trackSpine.value?.canOptIn === true || trackSpine.value?.canDismiss === true,
);

</script>

<template>
  <aside
    ref="panelRef"
    class="panel"
    :class="{ 'panel-page': fullPage }"
    :role="fullPage ? 'main' : 'dialog'"
    aria-label="Release review"
  >
    <div v-if="fullPage" class="page-bar">
      <button type="button" class="link back" @click="emit('close')">
        <AppIcon name="chevron-left" />
        Back
      </button>
    </div>
    <ReleaseDetailHero
      v-if="fullPage"
      :detail="detail"
      :status="status"
      :load-error="loadError"
      :library-file-count="libraryFileCount"
      :removing-want="removingWant"
      show-status-message
      @open-folder="onOpenReleaseFolder"
      @remove-wantlist="removeFromWantlist"
    />
    <template v-else>
      <header class="panel-header">
        <div class="heading">
          <img
            v-if="detail?.release.coverUrl"
            class="cover"
            :src="detail.release.coverUrl"
            :alt="`Cover of ${detail.release.title}`"
            loading="lazy"
            @error="($event.target as HTMLImageElement).style.display = 'none'"
          />
          <div>
            <div class="title-row">
              <h2>{{ releaseHeading }}</h2>
              <StatusPill v-if="detail" :status="status" />
            </div>
            <p class="muted">{{ releaseMeta }}</p>
            <p v-if="conditionLine" class="muted small">{{ conditionLine }}</p>
            <p v-if="detail?.release.collectionNotes" class="notes">{{ detail.release.collectionNotes }}</p>
            <p v-if="detail !== null && detail.release.wantlistAddedAt !== null" class="wanted-note">
              <AppIcon name="bookmark" />
              On your Discogs wantlist since {{ detail.release.wantlistAddedAt.slice(0, 10) }}.
              <button type="button" class="linkish" :disabled="removingWant" @click="removeFromWantlist">
                {{ removingWant ? "Removing…" : "Remove from wantlist" }}
              </button>
              <span class="muted">The next Discogs sync restores it until you remove it there.</span>
            </p>
            <p v-if="(detail?.release.genres.length ?? 0) + (detail?.release.styles.length ?? 0) > 0" class="tags">
              <span v-for="genre in detail?.release.genres" :key="`g-${genre}`" class="tag genre">{{ genre }}</span>
              <span v-for="style in detail?.release.styles" :key="`s-${style}`" class="tag">{{ style }}</span>
            </p>
          </div>
        </div>
        <button type="button" class="close" @click="emit('close')">
          <AppIcon name="x" />
          Close
        </button>
      </header>
      <p class="state">
        <StatusPill :status="status" />
        <span v-if="detail?.release.statusMessage" class="message"> {{ detail.release.statusMessage }}</span>
      </p>
      <p v-if="hasLibraryPath" class="path">
        <button
          type="button"
          class="compact link"
          :title="openReleaseFolderTitle"
          @click="onOpenReleaseFolder"
        >
          <AppIcon name="folder" />
          {{ openReleaseFolderLabel }}
        </button>
      </p>
      <p v-if="showPartialLibraryBanner" class="warning" role="note">
        {{ libraryFileCount }} {{ libraryFileCount === 1 ? "track is" : "tracks are" }} already in your library from
        an earlier download. Anything new is added alongside them.
      </p>
    </template>
    <p v-if="loadError" class="error" role="alert">{{ loadError }}</p>
    <p v-if="actionError" class="error" role="alert">{{ actionError }}</p>

    <div
      class="panel-body"
      :class="{
        'panel-body--page': fullPage && !hasSpine,
        'panel-body--tabbed': fullPage && hasSpine,
        'panel-body--solo': fullPage && !hasSpine,
      }"
    >
      <div v-if="fullPage" class="release-page-chrome">
        <nav class="appearance release-page-tabs" aria-label="Release sections">
          <button
            v-if="hasSpine"
            type="button"
            :class="{ active: releasePageTab === 'tracklist' }"
            :aria-pressed="releasePageTab === 'tracklist'"
            @click="pickReleasePageTab('tracklist')"
          >
            Tracklist
          </button>
          <button
            v-if="showDownloadsSection"
            type="button"
            :class="{ active: releasePageTab === 'downloads' }"
            :aria-pressed="releasePageTab === 'downloads'"
            @click="pickReleasePageTab('downloads')"
          >
            Downloads
            <span v-if="downloadActiveCount > 0" class="count">{{ downloadActiveCount }}</span>
            <span v-else-if="filingPendingOnDownloadsTab" class="tab-dot" aria-hidden="true" />
          </button>
          <button
            type="button"
            :class="{ active: releasePageTab === 'sources' }"
            :aria-pressed="releasePageTab === 'sources'"
            @click="pickReleasePageTab('sources')"
          >
            Sources
          </button>
        </nav>
        <p
          v-if="
            releasePageTab === 'tracklist' &&
            hasSpine &&
            trackSpine &&
            (spineSummaryExtra ||
              spineHuntNote ||
              trackSpine.belowFloorAny ||
              detail?.hasContestedCandidates)
          "
          class="release-page-track-meta muted small"
        >
          <span v-if="spineSummaryExtra">{{ spineSummaryExtra }}</span>
          <span
            v-if="spineSummaryExtra && (spineHuntNote || trackSpine.belowFloorAny)"
            class="meta-sep"
            aria-hidden="true"
            >·</span
          >
          <span v-if="spineHuntNote">{{ spineHuntNote }}</span>
          <span
            v-if="spineHuntNote && trackSpine.belowFloorAny"
            class="meta-sep"
            aria-hidden="true"
            >·</span
          >
          <span
            v-if="trackSpine.belowFloorAny"
            class="tone-attention"
            title="The best available copy of at least one gap is below your quality floor"
            >Below quality floor on a gap</span
          >
          <button
            v-if="detail?.hasContestedCandidates"
            type="button"
            class="compact link release-page-track-meta-action"
            @click="emit('resolve')"
          >
            Compare sources
          </button>
        </p>
      </div>

      <div v-if="showFailedDownloadRetry" class="actions">
        <button
          type="button"
          :disabled="isBusy || !retryEligibility.allowed"
          :title="retryBlockReason ?? undefined"
          @click="retry"
        >
          <AppIcon name="refresh" />
          Try the missing tracks again
        </button>
      </div>

      <section
        v-if="hasSpine && trackSpine && (!fullPage || releasePageTab === 'tracklist')"
        class="track-spine"
        :class="{ 'track-spine--page': fullPage, 'track-spine--drawer': !fullPage }"
      >
        <div v-if="!fullPage" class="spine-head">
          <div class="spine-head-main">
            <h3 class="spine-title">Tracklist</h3>
            <p v-if="spineSummaryExtra" class="muted small spine-summary">{{ spineSummaryExtra }}</p>
          </div>
          <button
            v-if="detail?.hasContestedCandidates"
            type="button"
            class="compact"
            @click="emit('resolve')"
          >
            Compare sources
          </button>
        </div>
        <p v-if="trackSpine.libraryIndexDrift" class="warning small spine-note" role="note">
          Some indexed files are not on disk. Run Tidy the library in Settings when you have edited folders by hand.
        </p>
        <header
          v-if="
            trackSpine.canOptIn ||
            trackSpine.canDismiss ||
            spineQueueSelectedCount > 0 ||
            canHuntMissing
          "
          class="spine-missing-actions"
          :class="{ 'spine-missing-actions--page': fullPage }"
        >
          <p
            v-if="trackSpine.belowFloorAny && !fullPage"
            class="warning small spine-note spine-missing-actions-note"
          >
            The best available copy of at least one gap is below your quality floor. You can still queue it here or
            compare sources.
          </p>
          <div
            v-if="
              showSpineQueueCol ||
              showSpineHuntCol ||
              showSpineIncompleteCol
            "
            class="spine-missing-actions-toolbar spine-actions-grid"
          >
            <section v-if="showSpineQueueCol" class="spine-actions-col" aria-label="Queue missing tracks">
              <h4 class="spine-actions-col-title">
                <AppIcon name="cherry-pick" />
                Queue
              </h4>
              <div class="spine-actions-col-body">
                <button
                  v-if="gapPositions.length > 1"
                  type="button"
                  class="compact link"
                  @click="setAllSpineGaps(!allMissingGapsSelected)"
                >
                  {{ allMissingGapsSelected ? "Clear selection" : "Select all missing" }}
                </button>
                <button
                  v-if="spineQueueSelectedCount > 0"
                  type="button"
                  class="primary compact"
                  :disabled="isBusy || !canPickTracks"
                  @click="queueSpineMissing"
                >
                  <AppIcon name="download" />
                  Queue selected
                </button>
              </div>
            </section>
            <section v-if="showSpineHuntCol" class="spine-actions-col" aria-label="Hunt on Soulseek">
              <h4 class="spine-actions-col-title">
                <AppIcon name="search" />
                Hunt
              </h4>
              <div class="spine-actions-col-body">
                <button
                  v-if="canHuntSelectedTracks"
                  type="button"
                  class="compact"
                  :disabled="isBusy"
                  title="Search Soulseek for each selected missing title (track mode). Results stack with album hunts."
                  @click="huntSelectedGapTracks"
                >
                  <AppIcon name="search" />
                  {{ huntTracksButtonLabel }}
                </button>
                <button
                  v-if="canHuntMissing"
                  type="button"
                  class="compact"
                  :disabled="isBusy"
                  title="Search Soulseek for the whole release (folder mode)."
                  @click="huntMissingTracks"
                >
                  <AppIcon name="search" />
                  {{ huntAlbumButtonLabel }}
                </button>
              </div>
            </section>
            <section
              v-if="showSpineIncompleteCol"
              class="spine-actions-col"
              aria-label="Incomplete tracklist"
            >
              <h4 class="spine-actions-col-title">
                <AppIcon name="bookmark" />
                Incomplete
              </h4>
              <div class="spine-actions-col-body">
                <button
                  v-if="trackSpine.canOptIn"
                  type="button"
                  class="compact"
                  :disabled="isBusy"
                  title="List under Needs you → Incomplete tracklist until every Discogs track is on disk. Does not hunt or download."
                  @click="optInMissingTracks"
                >
                  Add to incomplete
                </button>
                <button
                  v-if="trackSpine.canDismiss"
                  type="button"
                  class="compact"
                  :disabled="isBusy"
                  title="Stop tracking gaps in Needs you → Incomplete tracklist (does not delete files)."
                  @click="dismissMissingTracks"
                >
                  Remove from incomplete
                </button>
              </div>
            </section>
          </div>
        </header>
        <div
          v-if="visibleSpineRows.length > 0"
          class="spine-columns-head small muted"
          :class="{
            'spine-columns-head--cherry': showSpineCherry,
            'spine-columns-head--actions': showSpineRowActions,
          }"
          role="row"
          aria-hidden="true"
        >
          <span v-if="showSpineCherry" class="spine-cherry-head">Queue</span>
          <span class="position">#</span>
          <span class="title">Track</span>
          <span class="spine-state">State</span>
          <span class="spine-source">File or source</span>
          <span class="spine-tier">Quality</span>
          <span v-if="showSpineRowActions" class="spine-row-actions-head" aria-hidden="true" />
        </div>
        <p v-else class="muted small spine-empty" role="status">Nothing in this view.</p>
        <ul
          v-if="visibleSpineRows.length > 0"
          class="spine-tracks"
          :class="{
            'spine-tracks--cherry': showSpineCherry,
            'spine-tracks--actions': showSpineRowActions,
          }"
        >
          <li v-for="row in visibleSpineRows" :key="row.position" :class="`spine-${row.kind}`">
            <label v-if="showSpineCherry && row.kind === 'acquisition_gap'" class="spine-cherry">
              <input
                type="checkbox"
                :checked="spineGapSelected.has(row.position)"
                @change="toggleSpineGap(row.position)"
              />
            </label>
            <span v-else-if="showSpineCherry" class="spine-cherry-empty" aria-hidden="true" />
            <span class="position muted">{{ row.position }}</span>
            <span class="title" :title="row.title">{{ row.title }}</span>
            <span class="spine-state small" :class="`kind-${row.kind}`">{{ spineRowStateLabel(row) }}</span>
            <span
              class="spine-source muted small"
              :title="row.libraryFile ?? row.peerUsername ?? undefined"
            >
              <template v-if="row.libraryFile !== null">{{ row.libraryFile }}</template>
              <template v-else-if="row.kind === 'acquisition_gap'">
                <template v-if="row.peerUsername !== null">
                  {{ row.peerUsername }}<span v-if="row.bitRate !== null"> · {{ row.bitRate }} kbps</span>
                </template>
                <template v-else>{{ detail?.latestSearch ? "No source on last hunt" : "Not hunted yet" }}</template>
              </template>
            </span>
            <span class="spine-tier">
              <DownloadStatePill v-if="row.downloadState !== null" :state="row.downloadState" />
              <TierPill
                v-else-if="spineRowTier(row) !== null"
                :tier="spineRowTier(row)!"
                :below-floor="row.sourceBelowFloor"
              />
            </span>
            <div
              v-if="showSpineRowActions && row.kind === 'acquisition_gap'"
              class="spine-row-actions"
              @click.stop
            >
              <button
                v-if="isSpineRowQueueable(row)"
                type="button"
                class="icon-button"
                aria-label="Queue this track"
                :disabled="isBusy || !canPickTracks"
                :title="queueBlockReason ?? 'Queue this track from the last hunt'"
                @click="queueSpineRow(row)"
              >
                <AppIcon name="download" />
              </button>
              <button
                v-if="canHuntMissing"
                type="button"
                class="icon-button"
                aria-label="Hunt this track on Soulseek"
                :disabled="isBusy"
                title="Search Soulseek for this title (track mode)"
                @click="huntSpineRow(row)"
              >
                <AppIcon name="search" />
              </button>
            </div>
            <span
              v-else-if="showSpineRowActions"
              class="spine-row-actions spine-row-actions--empty"
              aria-hidden="true"
            />
          </li>
        </ul>
      </section>

      <div
        v-if="!fullPage || releasePageTab === 'downloads' || releasePageTab === 'sources'"
        class="panel-secondary"
        :class="{ 'panel-secondary--tab': fullPage }"
      >
    <section v-if="detail && showDownloadsSection && (!fullPage || releasePageTab === 'downloads')">
      <p v-if="fullPage" class="muted small tab-lead">
        Soulseek transfers for this release. Files move into your library when nothing is still queued or downloading.
      </p>
      <h3 v-if="!fullPage">Downloads</h3>
      <div v-if="fullPage" class="release-table downloads-table">
        <div class="release-table-head small muted" role="row" aria-hidden="true">
          <span>File</span>
          <span>From</span>
          <span>Status</span>
        </div>
        <ul class="downloads" role="rowgroup">
          <li
            v-for="entry in downloadEntries"
            :key="entry.row.id"
            class="download-row"
            :data-state="entry.row.state"
            :class="{ nested: entry.nested }"
            role="row"
          >
            <span class="name" role="cell">{{ entry.row.name }}</span>
            <span class="cell-from muted small" role="cell">
              {{ entry.row.peerUsername }}
              <template v-if="entry.row.replacedBy"> · → {{ entry.row.replacedBy }}</template>
              <template v-if="entry.movesOn">
                · <MovesOnCountdown :moves-on="entry.movesOn" />
              </template>
            </span>
            <span class="cell-status" role="cell">
              <DownloadStatePill :state="entry.row.state" />
            </span>
            <div
              v-if="entry.row.state === 'downloading' && entry.row.percentComplete !== null"
              class="progress"
            >
              <progress class="bar" :value="entry.row.percentComplete" max="100" />
              <span class="small muted">{{ progressText(entry.row) }}</span>
              <span class="small muted">{{ speedText(entry.row) }}</span>
            </div>
            <span v-if="entry.row.stalled" class="warning small row-detail">Nothing has arrived for a while.</span>
            <span v-if="entry.row.errorMessage" class="error small row-detail">{{ trackError(entry.row.errorMessage) }}</span>
            <button
              v-if="entry.row.state === 'failed' && sourceForFailed(entry.row) !== null"
              type="button"
              class="compact link get-track row-detail"
              :disabled="isBusy"
              :title="`Get this track from ${sourceForFailed(entry.row)?.username}`"
              @click="redownloadTrack(entry.row)"
            >
              <AppIcon name="download" />
              <span class="get-track-text">Get this track from {{ sourceForFailed(entry.row)?.username }}</span>
            </button>
          </li>
        </ul>
      </div>
      <ul v-else class="downloads">
        <li
          v-for="entry in downloadEntries"
          :key="entry.row.id"
          :data-state="entry.row.state"
          :class="{ nested: entry.nested }"
        >
          <span class="name">{{ entry.row.name }}</span>
          <DownloadStatePill :state="entry.row.state" />
          <span class="meta-line small muted">
            from {{ entry.row.peerUsername }}
            <template v-if="entry.row.replacedBy"> · replaced by {{ entry.row.replacedBy }}</template>
            <template v-if="entry.movesOn"> · <MovesOnCountdown :moves-on="entry.movesOn" /></template>
          </span>
          <div
            v-if="entry.row.state === 'downloading' && entry.row.percentComplete !== null"
            class="progress"
          >
            <progress class="bar" :value="entry.row.percentComplete" max="100" />
            <span class="small muted">{{ progressText(entry.row) }}</span>
            <span class="small muted">{{ speedText(entry.row) }}</span>
          </div>
          <span v-if="entry.row.stalled" class="warning small">Nothing has arrived for a while.</span>
          <span v-if="entry.row.errorMessage" class="error small">{{ trackError(entry.row.errorMessage) }}</span>
          <button
            v-if="entry.row.state === 'failed' && sourceForFailed(entry.row) !== null"
            type="button"
            class="compact link get-track"
            :disabled="isBusy"
            :title="`Get this track from ${sourceForFailed(entry.row)?.username}`"
            @click="redownloadTrack(entry.row)"
          >
            <AppIcon name="download" />
            <span class="get-track-text">Get this track from {{ sourceForFailed(entry.row)?.username }}</span>
          </button>
        </li>
      </ul>
    </section>

    <section v-if="!fullPage || releasePageTab === 'sources'">
      <div class="sources-head">
        <h3 v-if="!fullPage">Sources</h3>
        <div class="sources-head-actions">
          <button
            v-if="hasSpine && !fullPage"
            type="button"
            class="compact link"
            :aria-expanded="!sourcesFolded"
            @click="sourcesFolded = !sourcesFolded"
          >
            {{ sourcesFolded ? "Show sources" : "Hide sources" }}
          </button>
          <button
            v-if="detail?.hasContestedCandidates"
            type="button"
            class="compact"
            @click="emit('resolve')"
          >
            Compare sources
          </button>
        </div>
      </div>
      <template v-if="fullPage || !sourcesFolded || !hasSpine">
      <p class="muted small">{{ searchSummary }}</p>
      <p v-if="candidates.length > 0" class="muted small">{{ RANKING_NOTE }}</p>
      <p v-if="detail && candidates.length === 0" class="muted">
        The last hunt turned up nothing. Try again, or search by hand with different words.
      </p>

      <div v-if="fullPage && candidates.length > 0" class="release-table sources-table">
        <div class="release-table-head sources-table-head small muted" role="row" aria-hidden="true">
          <span>Rank</span>
          <span>Source</span>
          <span>From</span>
          <span>Size</span>
          <span>Availability</span>
          <span>Format</span>
          <span>Check</span>
          <span class="head-dl" aria-hidden="true"> </span>
        </div>
      </div>
      <ol v-if="candidates.length > 0" class="candidates" :class="{ 'sources-table-list': fullPage }">
        <li
          v-for="candidate in visibleCandidates"
          :key="candidate.id"
          class="candidate"
          :class="{ chosen: candidate.isChosen, 'below-floor': candidate.isBelowFloor, best: candidate.rank === 1 }"
        >
          <div
            class="candidate-main"
            :class="{ 'candidate-table-row': fullPage }"
            @click="toggleTracks(candidate)"
          >
            <span class="rank" :title="`Rank ${candidate.rank} of ${candidates.length}`">
              <template v-if="candidate.rank === 1">Best</template>
              <template v-else>#{{ candidate.rank }}</template>
            </span>
            <template v-if="fullPage">
              <button
                type="button"
                class="candidate-toggle"
                :aria-expanded="openCandidateId === candidate.id"
                :aria-controls="`tracks-${candidate.id}`"
                :title="openCandidateId === candidate.id ? 'Hide tracks' : 'Show tracks'"
              >
                <strong class="folder" :title="candidate.files.length === 1 ? candidate.folder : candidate.folderName">
                  {{ candidateLabel(candidate) }}
                </strong>
              </button>
              <span class="cell-peer muted small">{{ candidate.username }}</span>
              <span class="cell-size muted small">
                {{ candidateFileCount(candidate.fileCount) }} · {{ formatBytes(candidate.totalBytes) }}
              </span>
              <span class="cell-slot muted small">
                {{ formatSpeed(candidate.uploadSpeed) }} ·
                {{ candidate.hasFreeUploadSlot ? "ready now" : `${candidate.queueLength} waiting` }}
              </span>
              <span class="cell-tier">
                <TierPill :tier="candidate.tier" :below-floor="candidate.isBelowFloor" />
                <span v-if="bitrateText(candidate)" class="badge bitrate-badge" :title="`Bitrate: ${bitrateText(candidate)}`">
                  {{ bitrateText(candidate) }}
                </span>
                <span v-if="candidate.isBelowFloor" class="badge below-floor-badge">Below floor</span>
              </span>
              <span class="cell-check">
                <span class="badge" :class="`check-${candidate.check.verdict}`" :title="checkNote(candidate)">
                  {{ CHECK_LABELS[candidate.check.verdict] }}
                </span>
              </span>
              <div class="head-actions" @click.stop>
                <button
                  type="button"
                  class="icon-button"
                  aria-label="Download this source"
                  :disabled="!canQueueFolder"
                  :title="folderBlockReason ?? 'Download this source'"
                  @click="queueFolder(candidate)"
                >
                  <AppIcon name="download" />
                </button>
              </div>
            </template>
            <div v-else class="candidate-body">
              <div class="candidate-head">
                <button
                  type="button"
                  class="candidate-toggle"
                  :aria-expanded="openCandidateId === candidate.id"
                  :aria-controls="`tracks-${candidate.id}`"
                  :title="openCandidateId === candidate.id ? 'Hide tracks' : 'Show tracks'"
                >
                  <strong class="folder" :title="candidate.files.length === 1 ? candidate.folder : candidate.folderName">
                    {{ candidateLabel(candidate) }}
                  </strong>
                </button>
                <div class="head-actions" @click.stop>
                  <button
                    type="button"
                    class="icon-button"
                    aria-label="Download this source"
                    :disabled="!canQueueFolder"
                    :title="folderBlockReason ?? 'Download this source'"
                    @click="queueFolder(candidate)"
                  >
                    <AppIcon name="download" />
                  </button>
                </div>
              </div>
              <p class="meta">
                {{ candidate.username }} · {{ candidateFileCount(candidate.fileCount) }} ·
                {{ formatBytes(candidate.totalBytes) }} · {{ formatSpeed(candidate.uploadSpeed) }} ·
                {{ candidate.hasFreeUploadSlot ? "ready now" : `${candidate.queueLength} waiting` }}
              </p>
              <div class="tags">
                <TierPill :tier="candidate.tier" :below-floor="candidate.isBelowFloor" />
                <span v-if="bitrateText(candidate)" class="badge" :title="`Bitrate of the files: ${bitrateText(candidate)}`">
                  {{ bitrateText(candidate) }}
                </span>
                <span class="badge" :class="`check-${candidate.check.verdict}`" :title="checkNote(candidate)">
                  {{ CHECK_LABELS[candidate.check.verdict] }}
                </span>
                <span v-if="candidate.isBelowFloor" class="badge below-floor-badge">
                  Below quality floor
                </span>
              </div>
            </div>
          </div>

          <div v-if="openCandidateId === candidate.id" :id="`tracks-${candidate.id}`" class="tracks" @click.stop>
            <div v-if="selectToggleLabel !== ''" class="actions">
              <button type="button" class="link" :disabled="!canPickTracks" @click="toggleSelection(candidate)">
                {{ selectToggleLabel }}
              </button>
            </div>
            <label
              v-for="file in candidate.files"
              :key="file.id"
              class="track"
              :class="{ wanted: candidate.missingFileIds.includes(file.id) }"
            >
              <input
                type="checkbox"
                :checked="chosenFileIds.has(file.id)"
                :disabled="!canPickTracks"
                @change="toggleFile(file.id)"
              />
              <span class="name">{{ file.name }}</span>
              <span class="meta">
                {{ formatBytes(file.size) }}
                <span v-if="file.bitRate !== null">· {{ file.bitRate }} kbps</span>
                <span v-if="!candidate.missingFileIds.includes(file.id)" class="muted"> · in your library</span>
                <span v-if="fileCheckNote(file)" :class="file.check === 'contradicted' ? 'suspect-text' : 'warning-text'">
                  · {{ fileCheckNote(file) }}
                </span>
              </span>
            </label>
            <button
              type="button"
              class="primary"
              :disabled="!canPickTracks || chosenFileIds.size === 0"
              @click="queueTracks(candidate)"
            >
              <AppIcon name="download" />
              Queue {{ chosenFileIds.size }} selected {{ chosenFileIds.size === 1 ? "track" : "tracks" }}
            </button>
          </div>
        </li>
      </ol>
      <p v-if="!fullPage && hiddenSourceCount > 0" class="sources-more">
        <button
          v-if="!sourcesListExpanded"
          type="button"
          class="compact link"
          @click="sourcesListExpanded = true"
        >
          Show {{ hiddenSourceCount }} more…
        </button>
        <button v-else type="button" class="compact link" @click="sourcesListExpanded = false">
          Show less
        </button>
      </p>
      </template>
    </section>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.panel {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  width: min(560px, 100%);
  overflow-y: auto;
  background: var(--surface);
  border-left: 0.5px solid var(--hairline-strong);
  box-shadow: var(--shadow-lg);
  padding: 20px 20px 96px;
  box-sizing: border-box;
  font-size: 14px;
  color: var(--text);
  z-index: 10;
}
.panel.panel-page {
  position: static;
  width: 100%;
  max-width: 100%;
  margin: 0;
  border: 0;
  box-shadow: none;
  background: transparent;
  padding: 0 4px;
  z-index: 0;
  min-width: 0;
  box-sizing: border-box;
  overflow: visible;
}
.page-bar {
  display: flex;
  align-items: center;
  margin: 0 0 16px;
}
.page-bar .back {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 13px;
  font-weight: 500;
  color: var(--fg-2);
}
@media (hover: hover) and (pointer: fine) {
  .page-bar .back:hover {
    color: var(--fg);
  }
}
.panel-header {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  align-items: flex-start;
  margin-bottom: 4px;
}
.panel-page .state {
  margin-top: 16px;
}
.panel-page section {
  margin-top: 4px;
}
.panel-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-top: 8px;
}
.panel-body--page {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.05fr);
  align-items: start;
  width: 100%;
}
.panel-body--tabbed {
  display: flex;
  flex-direction: column;
  gap: 12px;
  width: 100%;
  max-width: 100%;
}
.release-page-chrome {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 16px;
  margin-bottom: 6px;
}
.release-page-tabs {
  margin-bottom: 0;
  flex-shrink: 0;
}
.release-page-track-meta {
  flex: 1 1 12rem;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 6px 10px;
  margin: 0;
  min-width: 0;
  text-align: right;
  line-height: 1.4;
}
.release-page-track-meta .meta-sep {
  color: var(--muted);
}
.release-page-track-meta-action {
  flex-shrink: 0;
}
@media (max-width: 720px) {
  .release-page-chrome {
    flex-direction: column;
    align-items: stretch;
  }
  .release-page-track-meta {
    justify-content: flex-start;
    text-align: left;
  }
}
.release-page-tabs .count {
  margin-left: 4px;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}
.release-page-tabs button.active .count {
  color: inherit;
}
.release-page-tabs .tab-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  margin-left: 6px;
  border-radius: 50%;
  background: var(--accent);
  vertical-align: middle;
}
.title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}
.title-row h2 {
  margin: 0;
}
.status-message {
  margin: 4px 0 0;
}
.tab-lead {
  margin: 0 0 10px;
}
.panel-secondary--tab section {
  margin-top: 0;
}
.panel-body--solo .panel-secondary {
  grid-column: 1 / -1;
}
.panel-secondary {
  min-width: 0;
}
.panel-body--page .track-spine {
  min-width: 0;
}
.track-spine {
  padding: 10px 12px;
  border: 0.5px solid var(--hairline-strong);
  border-radius: var(--r-md);
  background: color-mix(in srgb, var(--panel) 94%, var(--bg));
}
.track-spine--page {
  padding: 0;
  border: none;
  border-radius: 0;
  background: transparent;
}
.track-spine--page .spine-list-head {
  margin: 0 0 6px;
  padding: 10px 0 6px;
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
}
.track-spine--page .spine-missing-actions--page {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  margin: 0 0 8px;
  padding: 0;
  border: none;
}
.track-spine--page .spine-missing-actions--page .spine-actions-grid {
  width: 100%;
}
.track-spine--page .spine-columns-head {
  padding: 6px 6px 4px;
  border: none;
  border-bottom: 0.5px solid var(--hairline);
  background: transparent;
}
.track-spine--page .spine-tracks {
  border-top: none;
}
.track-spine--page .spine-tracks li {
  padding: 8px 6px;
}
.track-spine--drawer {
  /* drawer keeps .track-spine card chrome */
}
.spine-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px 12px;
  margin-bottom: 10px;
}
.spine-head-main {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px 12px;
  min-width: 0;
}
.spine-filter--head {
  flex: 1 1 auto;
  justify-content: flex-end;
  min-width: 0;
}
@media (max-width: 640px) {
  .spine-head {
    flex-direction: column;
    align-items: stretch;
  }
  .spine-filter--head {
    justify-content: flex-start;
  }
}
.spine-filter .count {
  margin-left: 4px;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}
.spine-filter button.active .count {
  color: inherit;
}
.spine-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--muted);
}
.spine-summary {
  margin: 0;
}
.spine-note {
  margin: 0 0 8px;
}
.spine-empty {
  margin: 8px 0;
}
.spine-columns-head,
.spine-tracks li {
  display: grid;
  grid-template-columns: 30px minmax(0, 2fr) 72px minmax(0, 110px) 92px;
  gap: 8px;
  align-items: center;
}
.panel-page .spine-columns-head,
.panel-page .spine-tracks li {
  grid-template-columns: 36px minmax(6rem, 2.2fr) minmax(4rem, 5.25rem) minmax(5.5rem, 0.75fr) 5.75rem;
  gap: 8px 12px;
}
.panel-page .spine-columns-head--cherry,
.panel-page .spine-tracks--cherry li {
  grid-template-columns: 28px 36px minmax(6rem, 2.2fr) minmax(4rem, 5.25rem) minmax(5.5rem, 0.75fr) 5.75rem;
}
.panel-page .spine-columns-head--cherry.spine-columns-head--actions,
.panel-page .spine-tracks--cherry.spine-tracks--actions li {
  grid-template-columns: 28px 36px minmax(6rem, 2.2fr) minmax(4rem, 5.25rem) minmax(5.5rem, 0.75fr) 5.75rem 56px;
}
.panel-page .spine-columns-head--no-state:not(.spine-columns-head--cherry),
.panel-page .spine-tracks--no-state:not(.spine-tracks--cherry) li {
  grid-template-columns: 36px minmax(6rem, 2.2fr) minmax(5.5rem, 0.85fr) 5.75rem;
}
.panel-page .spine-columns-head--cherry.spine-columns-head--no-state:not(.spine-columns-head--actions),
.panel-page .spine-tracks--cherry.spine-tracks--no-state:not(.spine-tracks--actions) li {
  grid-template-columns: 28px 36px minmax(6rem, 2.2fr) minmax(5.5rem, 0.85fr) 5.75rem;
}
.panel-page .spine-columns-head--cherry.spine-columns-head--no-state.spine-columns-head--actions,
.panel-page .spine-tracks--cherry.spine-tracks--no-state.spine-tracks--actions li {
  grid-template-columns: 28px 36px minmax(6rem, 2.2fr) minmax(5.5rem, 0.85fr) 5.75rem 56px;
}
.spine-columns-head--no-state:not(.spine-columns-head--cherry),
.spine-tracks--no-state:not(.spine-tracks--cherry) li {
  grid-template-columns: 30px minmax(0, 2fr) minmax(0, 110px) 92px;
}
.spine-columns-head--cherry.spine-columns-head--no-state:not(.spine-columns-head--actions),
.spine-tracks--cherry.spine-tracks--no-state:not(.spine-tracks--actions) li {
  grid-template-columns: 28px 30px minmax(0, 2fr) minmax(0, 110px) 92px;
}
.spine-columns-head--cherry.spine-columns-head--no-state.spine-columns-head--actions,
.spine-tracks--cherry.spine-tracks--no-state.spine-tracks--actions li {
  grid-template-columns: 28px 30px minmax(0, 2fr) minmax(0, 110px) 92px 56px;
}
.spine-columns-head--cherry,
.spine-tracks--cherry li {
  grid-template-columns: 28px 30px minmax(0, 2fr) 72px minmax(0, 110px) 92px;
}
.spine-columns-head--cherry.spine-columns-head--actions,
.spine-tracks--cherry.spine-tracks--actions li {
  grid-template-columns: 28px 30px minmax(0, 2fr) 72px minmax(0, 110px) 92px 56px;
}
.spine-columns-head--actions:not(.spine-columns-head--cherry),
.spine-tracks--actions:not(.spine-tracks--cherry) li {
  grid-template-columns: 30px minmax(0, 2fr) 72px minmax(0, 110px) 92px 56px;
}
.spine-cherry {
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.spine-cherry-empty {
  display: block;
  width: 28px;
}
.spine-row-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 2px;
}
.spine-row-actions .icon-button {
  width: 26px;
  height: 26px;
  font-size: 14px;
  color: var(--fg-2);
}
.spine-row-actions--empty {
  display: block;
  min-height: 1px;
}
.panel-page .spine-columns-head {
  border-bottom: 0.5px solid var(--hairline);
}
.spine-columns-head {
  padding: 2px 0 6px;
  border-bottom: 0.5px solid var(--hairline-strong);
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.02em;
}
.spine-columns-head .spine-source,
.spine-columns-head .spine-tier {
  text-align: right;
}
.spine-columns-head .spine-tier {
  text-align: center;
}
.spine-missing-actions {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-bottom: 12px;
  padding-bottom: 0;
  border-bottom: none;
}
.panel-page .spine-missing-actions:not(.spine-missing-actions--page) {
  padding-bottom: 12px;
  border-bottom: 0.5px solid var(--hairline);
}
.spine-missing-actions-note {
  margin: 0;
}
.spine-tracks {
  list-style: none;
  margin: 0;
  padding: 0;
  font-size: 12px;
  max-height: min(48vh, 420px);
  overflow-y: auto;
}
/* Full-page review scrolls with `.main`; the old cap was for the two-column drawer beside Sources. */
.panel-page .spine-tracks {
  max-height: none;
  overflow-y: visible;
}
/* Fixed columns like the Compare-sources spine, plus a state column: position, track, state,
   source (file on disc, or peer + bitrate for a gap), then the quality pill in a 92px column so
   pills line up on every row and nothing wraps inside a row. */
.spine-tracks li {
  padding: 6px 0;
  border-bottom: 0.5px solid var(--hairline);
}
.spine-tracks .title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* The gaps are the point of the card: their titles carry full weight, tracks already on disc stay quiet. */
.spine-tracks li.spine-acquisition_gap .title {
  font-weight: 600;
}
.spine-tracks li.spine-skipped .title {
  color: var(--muted);
}
.spine-state.kind-in_library {
  color: var(--muted);
}
.spine-state.kind-acquisition_gap {
  color: var(--warning);
  font-weight: 600;
}
.spine-state.kind-stale_index,
.spine-state.kind-skipped {
  color: var(--muted);
}
.spine-source {
  min-width: 0;
  overflow: hidden;
  text-align: right;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.panel-page .spine-source,
.panel-page .spine-columns-head .spine-source {
  text-align: left;
}
.panel-page .spine-columns-head .spine-state {
  text-align: left;
}
.panel-page .spine-state {
  white-space: nowrap;
}
.spine-tier {
  display: flex;
  justify-content: center;
  min-width: 0;
}
.sources-head-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  justify-content: flex-end;
}
.sources-more {
  margin: 6px 0 0;
  text-align: center;
}
@media (max-width: 900px) {
  .panel-body--page {
    grid-template-columns: 1fr;
  }
}
.heading {
  display: flex;
  gap: 12px;
  align-items: flex-start;
  min-width: 0;
}
/* Fixed box: a broken image is hidden without shifting the header. */
.cover {
  flex: 0 0 72px;
  width: 72px;
  height: 72px;
  object-fit: cover;
  border-radius: 4px;
  border: 0.5px solid var(--hairline);
  background: var(--hover);
}
.tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin: 6px 0 0;
}
.tag {
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--panel-3);
  color: var(--fg-on-raised);
  font-size: 11px;
  font-weight: 500;
}
.tag.genre {
  background: var(--panel-3);
  color: var(--fg-on-raised);
}
.notes {
  margin: 6px 0 0;
  font-size: 12px;
  color: var(--muted);
  font-style: italic;
}
h2 {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
}
h3 {
  margin: 18px 0 6px;
  font-size: 14px;
  font-weight: 600;
}
.small {
  font-size: 12px;
}
.state {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  margin: 12px 0 2px;
}
.message {
  line-height: 1.45;
  word-break: break-word;
  color: var(--fg-2);
  font-size: 13px;
}
/* A button now, not a path: it has to stay on one line and shorten the folder name rather than break mid-word. */
.path {
  margin: 6px 0 0;
  min-width: 0;
}
.path > button {
  max-width: 100%;
}
.warning {
  color: var(--warning);
  background: var(--warning-bg);
  border-radius: 6px;
  padding: 6px 8px;
  font-size: 13px;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 6px 0;
}
/* One list, one card per source. No inner card: the rank lives in its own gutter on the card's left edge,
   so #1 can be loud without a second border wrapped around it. */
.sources-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 4px;
}
.sources-head h3 {
  margin: 0;
}
.candidates {
  list-style: none;
  margin: 8px 0 0;
  padding: 0;
  display: grid;
  gap: 6px;
}
.candidate {
  display: grid;
  grid-template-columns: 60px minmax(0, 1fr);
  align-items: start;
  border: 0.5px solid var(--hairline);
  border-radius: var(--r-md);
  background: var(--panel-2);
  overflow: hidden;
}
.candidate-main {
  grid-column: 1 / -1;
  display: grid;
  grid-template-columns: subgrid;
  gap: 0 10px;
  padding: 10px 12px 10px 0;
  cursor: pointer;
}
.candidate.chosen {
  border-color: var(--success-border);
  background: var(--success-bg);
}
.candidate.best {
  border-color: var(--accent-border);
  background: color-mix(in srgb, var(--accent-soft) 60%, var(--panel));
}
.candidate.below-floor {
  border-color: var(--danger-border);
}
.candidate-head {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  align-items: center;
}
.folder {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
}
.rank {
  grid-column: 1;
  justify-self: center;
  align-self: start;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 36px;
  height: 20px;
  margin-top: 1px;
  border-radius: 999px;
  background: var(--panel-3);
  color: var(--fg-on-raised);
  font-size: 11px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
}
.candidate.best .rank {
  background: var(--accent-button);
  color: var(--on-accent);
}
.candidate-body {
  grid-column: 2;
  display: grid;
  gap: 3px;
  min-width: 0;
}
.tags {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}
.head-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.icon-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  font-size: 16px;
}
/* The whole rank row toggles the track list. Reset the button look so it reads as a row. */
.candidate-toggle {
  flex: 1;
  min-width: 0;
  gap: 8px;
  padding: 0;
  border: none;
  background: none;
  color: inherit;
  text-align: left;
}
@media (hover: hover) and (pointer: fine) {
  .candidate-toggle:hover {
    background: none;
  }
  .candidate-toggle:hover .folder {
    text-decoration: underline;
  }
}
.meta {
  color: var(--muted);
  font-size: 12px;
  margin: 0;
}
.badge {
  font-size: 12px;
  border: 0.5px solid var(--hairline-strong);
  border-radius: 999px;
  padding: 1px 8px;
  white-space: nowrap;
}
.badge.below-floor-badge {
  color: var(--danger);
  border-color: var(--danger-border);
  background: var(--danger-bg);
}
.badge.check-clean {
  background: var(--success-bg);
  border-color: var(--success-border);
  color: var(--success);
}
.badge.check-unverified {
  color: var(--muted);
}
.badge.check-suspect {
  background: var(--danger-bg);
  border-color: var(--danger-border);
  color: var(--danger);
}
.suspect-text {
  color: var(--danger);
}
.warning-text {
  color: var(--warning);
}
.tracks {
  grid-column: 1 / -1;
  margin: 0;
  padding: 8px 12px 10px;
  border-top: 0.5px solid var(--hairline);
  background: var(--panel);
}
.track {
  display: grid;
  grid-template-columns: 20px 1fr auto;
  gap: 8px;
  align-items: center;
  padding: 8px 0;
  cursor: pointer;
}
.name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.downloads {
  list-style: none;
  padding: 0;
  margin: 0;
}
.downloads li {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 2px 8px;
  padding: 8px 0;
  border-bottom: 0.5px solid var(--hairline);
}
.downloads li.nested {
  padding-left: 16px;
}
.meta-line {
  grid-column: 1 / -1;
}
/* A short sentence, not a banner: the tinted box hugs its text instead of running the width of the page. */
.downloads li > .error,
.downloads li > .warning {
  grid-column: 1 / -1;
  justify-self: start;
  max-width: 100%;
}
/* The peer's name is arbitrary text, so the button may not size to it: it takes the row's width and ellipses,
   rather than pushing past the panel edge the way an unbounded username would. */
.downloads li > .get-track {
  grid-column: 1 / -1;
  justify-self: start;
  max-width: 100%;
  min-width: 0;
}
.get-track-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.progress {
  grid-column: 1 / -1;
  display: grid;
  gap: 2px;
}
.release-table {
  width: 100%;
  box-sizing: border-box;
}
.release-table-head {
  display: grid;
  align-items: center;
  gap: 8px 12px;
  padding: 8px 12px;
  border: 0.5px solid var(--hairline-strong);
  border-radius: var(--r-md) var(--r-md) 0 0;
  background: color-mix(in srgb, var(--panel) 94%, var(--bg));
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.02em;
  text-transform: uppercase;
}
.downloads-table .release-table-head {
  grid-template-columns: minmax(0, 1.6fr) minmax(6rem, 11rem) minmax(7rem, 9.5rem);
}
.downloads-table .downloads {
  margin: 0;
  padding: 0 12px 4px;
  border: 0.5px solid var(--hairline-strong);
  border-top: none;
  border-radius: 0 0 var(--r-md) var(--r-md);
  background: color-mix(in srgb, var(--panel) 94%, var(--bg));
}
.downloads-table .download-row {
  display: grid;
  grid-template-columns: minmax(0, 1.6fr) minmax(6rem, 11rem) minmax(7rem, 9.5rem);
  gap: 8px 12px;
  align-items: center;
}
.downloads-table .download-row .name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.downloads-table .cell-from {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.downloads-table .cell-status {
  justify-self: end;
}
.downloads-table .row-detail,
.downloads-table .progress,
.downloads-table .get-track {
  grid-column: 1 / -1;
}
.sources-table-head {
  grid-template-columns:
    52px minmax(10rem, 1.25fr) minmax(5.5rem, 9rem) minmax(6.5rem, 8.5rem) minmax(7.5rem, 1fr)
    minmax(5.5rem, 8rem) minmax(5.5rem, 7.5rem) 36px;
}
.sources-table-list.candidates {
  margin: 0;
  gap: 0;
  border: 0.5px solid var(--hairline-strong);
  border-top: none;
  border-radius: 0 0 var(--r-md) var(--r-md);
  background: color-mix(in srgb, var(--panel) 94%, var(--bg));
  overflow: hidden;
}
.sources-table-list .candidate {
  display: block;
  margin: 0;
  border: none;
  border-radius: 0;
  border-bottom: 0.5px solid var(--hairline);
  background: transparent;
}
.sources-table-list .candidate:last-child {
  border-bottom: none;
}
.sources-table-list .candidate.best {
  background: color-mix(in srgb, var(--accent-soft) 35%, transparent);
}
.candidate-table-row {
  display: grid;
  grid-template-columns:
    52px minmax(10rem, 1.25fr) minmax(5.5rem, 9rem) minmax(6.5rem, 8.5rem) minmax(7.5rem, 1fr)
    minmax(5.5rem, 8rem) minmax(5.5rem, 7.5rem) 36px;
  gap: 8px 12px;
  align-items: center;
  width: 100%;
  padding: 10px 12px;
  box-sizing: border-box;
}
.candidate-table-row .rank {
  margin-top: 0;
  justify-self: start;
}
.candidate-table-row .cell-peer,
.candidate-table-row .cell-size,
.candidate-table-row .cell-slot {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.candidate-table-row .cell-tier,
.candidate-table-row .cell-check {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.candidate-table-row .bitrate-badge {
  font-size: 11px;
  padding: 0 6px;
}
.candidate-table-row .head-actions {
  justify-self: end;
}
.sources-table-list .tracks {
  border-top: 0.5px solid var(--hairline);
  margin: 0;
}
</style>
