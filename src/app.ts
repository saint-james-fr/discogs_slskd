import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, access } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import fastifyStatic from "@fastify/static";
import { API_ERROR, apiErrorOf } from "./http/api-errors.ts";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";

import type { BatchRunner, StartBatchResult } from "./batches/batch-runner.ts";
import { startBatchesChunked } from "./batches/start-chunked.ts";
import { recoverStuckSearches } from "./batches/recover-stuck-searches.ts";
import { cancelAllActiveDownloads } from "./downloads/cancel-all-downloads.ts";
import { readPendingWork } from "./maintenance/pending-work.ts";
import { stopAutomation } from "./maintenance/stop-automation.ts";
import { restartSlskdEngine, slskdReconnect } from "./maintenance/slskd-engine.ts";
import type { AppConfig } from "./config.ts";
import { dataDir, resourcesDir } from "./paths.ts";
import { RELEASE_STATUS, type ReleaseStatus } from "./db/schema.ts";
import type { DiscogsClient } from "./discogs/client.ts";
import { DiscogsError } from "./discogs/client.ts";
import { enrichReleases } from "./discogs/enrich-releases.ts";
import { syncCollection } from "./discogs/sync-collection.ts";
import { removeWant, WANTLIST_TRACKLIST_BATCH } from "./discogs/sync-wantlist.ts";
import {
  backfillRunningNow,
  fetchTracklistsInBackground,
  releasesWithoutTracklist,
  resolveTracklist,
  TRACKLIST_BACKFILL_BATCH,
} from "./discogs/tracklist-cache.ts";
import type { BulkWorkRunner } from "./bulk/bulk-work-runner.ts";
import { releaseIdsInInboxLane } from "./releases/inbox-lanes.ts";
import { applyIncompleteGapPolicy } from "./gap-incomplete/gap-incomplete-policy.ts";
import { optInIncompleteAlbum } from "./releases/incomplete-album.ts";
import { userFacingFailure } from "./releases/failure-reason.ts";
import { readActiveDownloads } from "./downloads/active-downloads.ts";
import { DownloadError, type QueueInput } from "./downloads/queue-downloads.ts";
import type { ClockStore } from "./downloads/clock-store.ts";
import type { DiskSpaceReport } from "./downloads/disk-guard.ts";
import {
  readerFrom,
  readDiskSpace,
  statfsFreeSpaceAsync,
  type FreeSpaceReader,
} from "./downloads/disk-guard.ts";
import { readVolumeReachability, requireReachableVolumes, volumeOutageMessage } from "./downloads/volume-reachability.ts";
import { readStartupStatus } from "./startup-status.ts";
import type { DownloadService } from "./downloads/download-service.ts";
import { movesOnByDownload } from "./downloads/hedge-downloads.ts";
import { readPendingTelemetry, type Telemetry, type TelemetryStore } from "./downloads/telemetry-store.ts";
import { CollectionCsvError } from "./import/parse-collection-csv.ts";
import { importCollection } from "./import/upsert-releases.ts";
import { gitWorkingTreeDirty, readBuildInfo } from "./build-info.ts";
import { logActivity } from "./monitor/activity-log.ts";
import { buildMonitorSnapshot } from "./monitor/monitor-snapshot.ts";
import { clearCachedReads, emitChange } from "./live/events.ts";
import { buildStatisticsSnapshot } from "./statistics/build-statistics-snapshot.ts";
import {
  countWantlist,
  inboxCounts,
  listFacetSummary,
  listIncompleteOptInCandidates,
  listReleases,
  listReleasesNeedsLiveDownloads,
  releaseIdsForListPage,
  SORT_KEYS,
  isSortKey,
  wantlistStatusCounts,
  type DecadeFilter,
  type SelectionFilter,
} from "./releases/list-releases.ts";
import { isInboxLaneName, isRetryableInboxLane, type InboxLane } from "./releases/inbox-lanes.ts";
import type { AutoHuntOrchestrator } from "./auto-hunt/orchestrator.ts";
import { loadAutoHuntSettings, saveAutoHuntSettings } from "./settings/auto-hunt-settings.ts";
import { gapScoutSnapshot } from "./gap-scout/snapshot.ts";
import { loadGapScoutSettings, saveGapScoutSettings } from "./gap-scout/settings.ts";
import { selectReleaseIds } from "./releases/select-releases.ts";
import { getReleaseDetail } from "./releases/release-detail.ts";
import { isQualityTier, type QualityTier } from "./search/audio.ts";
import { isSearchMode, SEARCH_MODE, SEARCH_MODES } from "./search/search-mode.ts";
import {
  discogsReleaseDetail,
  recentManualSearches,
  resolveManualTarget,
  searchDiscogs,
  targetFromDiscogsId,
  targetOfStoredRelease,
} from "./search/manual-target.ts";
import { removeFromSearch } from "./search/remove-from-search.ts";
import { getResolution } from "./search/resolution.ts";
import {
  isAutoRetryMinutes,
  loadAutoRetrySettings,
  MAX_AUTO_RETRY_MINUTES,
  MAX_MAX_AUTO_RETRY_ATTEMPTS,
  MIN_AUTO_RETRY_MINUTES,
  MIN_MAX_AUTO_RETRY_ATTEMPTS,
  saveAutoRetrySettings,
  type AutoRetrySettings,
} from "./settings/auto-retry-settings.ts";
import { loadOfflineSkipMinutes, saveOfflineSkipMinutes } from "./settings/offline-skip-settings.ts";
import {
  loadSearchTuningSettings,
  saveSearchTuningSettings,
  type SearchTuningSettings,
} from "./settings/search-tuning-settings.ts";
import {
  loadTransferSettings,
  saveTransferSettings,
  type TransferSettings,
} from "./settings/transfer-settings.ts";
import {
  MAX_FREE_DISK_GB,
  MIN_FREE_DISK_GB,
  isMinFreeGb,
  loadDiskSpaceSettings,
  saveDiskSpaceSettings,
  type DiskSpaceSettings,
} from "./settings/disk-space-settings.ts";
import {
  isTierOrder,
  loadMatchSettings,
  saveMatchSettings,
  type MatchSettings,
} from "./settings/match-settings.ts";
import { DEFAULT_PAGE_SIZE, PAGE_SIZES, isPageSize, loadPageSize, savePageSize, type PageSize } from "./settings/page-size.ts";
import { loadRuntimeConfig, saveRuntimeSettings, type RuntimePatch } from "./settings/runtime-settings.ts";
import {
  applySetup,
  patchSlskdHostDirs,
  patchSoulseekSignIn,
  readHostDirsFromEnv,
  readOnboardingState,
  readSoulseekSignIn,
  type SetupInput,
} from "./onboarding/setup.ts";
import { buildSetupStatus } from "./onboarding/setup-status.ts";
import { pickFolder } from "./onboarding/folder-picker.ts";
import { readActivityEntry } from "./monitor/activity-log.ts";
import { buildDoctorReport, runIntegrityCheck, worstStatus } from "./doctor/report.ts";
import { buildDoctorBundle, noteExport } from "./doctor/bundle.ts";
import { readSlskdLogBundleExcerpt, readSlskdLogExcerpt } from "./doctor/host.ts";
import { BUNDLE_LOG_MAX_BYTES, BUNDLE_LOG_MAX_LINES } from "./log-excerpt.ts";
import { trimLogFileIfNeeded } from "./log-trim.ts";
import { readServerLogExcerpt } from "./server-log.ts";
import { serverLogPath, slskdHostDataDir, slskdLogPath } from "./paths.ts";
import { cleanupLibrary } from "./library/cleanup.ts";
import { fillMissingCovers, readCoverProgress } from "./library/cover-art.ts";
import { fillMissingTags, readTagProgress } from "./library/file-tags.ts";
import { openFolder } from "./system/open-folder.ts";

const MAX_CSV_BYTES = 20 * 1024 * 1024;
const MAX_PAGE_SIZE = 500;
const MAX_SEARCH_LENGTH = 200;

// Existence as a boolean for a request handler. access rejects on ENOENT, which is the answer, not an error.
const pathExistsAsync = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );

export type BuildAppOptions = {
  config: AppConfig;
  webDistDir?: string;
  // Where docker-compose.yml lives. The setup wizard runs compose here. Defaults to the resources
  // directory of a packaged build, or the working directory in dev.
  repoRoot?: string;
  // Where the wizard writes .env. Defaults to the data directory, which in a packaged build is outside
  // the .app so an update never overwrites it.
  dataDir?: string;
  // Null when slskd is not configured. Batch endpoints then respond 503.
  batchRunner?: BatchRunner | null;
  bulkWorkRunner?: BulkWorkRunner | null;
  // Null when slskd is not configured. Queue and retry then respond 503.
  downloadService?: DownloadService | null;
  // Live download progress. Read-only here; the download service writes it.
  telemetry: TelemetryStore;
  // Offline peer clock. Read here so the countdown knows whether a second source is skipped. Absent in tests.
  clock?: ClockStore;
  // Replaceable so tests do not open a real file manager.
  openFolder?: (path: string) => void;
  // Null unless DISCOGS_USERNAME and DISCOGS_TOKEN are set. Enrichment and sync then respond 503.
  // Injected so tests never reach the network.
  discogsClient?: DiscogsClient | null;
  // Free space per folder. Defaults to the real disk; tests inject a fixed answer so they never depend on the host.
  freeSpace?: FreeSpaceReader;
  autoHunt?: AutoHuntOrchestrator | null;
};

export type SettingsResponse = MatchSettings & {
  pageSize: PageSize;
  autoRetry: AutoRetrySettings;
  diskSpace: DiskSpaceSettings & {
    // Filled in by the route, never stored: what is left right now, per volume.
    report: DiskSpaceReport;
  };
  transfers: TransferSettings & { offlineSkipMinutes: number };
  searchTuning: SearchTuningSettings;
  batchSize: number;
  searchConcurrency: number;
  searchTimeoutMs: number;
  libraryDir: string;
  downloadsDir: string;
  incompleteDir: string;
  // Values the running process was built with. When these differ from the stored fields above, a restart is needed.
  liveRuntime: { batchSize: number; libraryDir: string; downloadsDir: string; incompleteDir: string };
  slskdConfigured: boolean;
  discogsConfigured: boolean;
  // Username only, never the token. Shown so the user can tell which account is connected.
  discogsUsername: string | null;
  appVersion: string;
  commitSha: string;
};

const isPositiveInt = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value > 0;

const isMixPicks = (value: unknown): value is { candidateId: number; fileId: number }[] =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every(
    (pick) =>
      typeof pick === "object" &&
      pick !== null &&
      isPositiveInt((pick as { candidateId?: unknown }).candidateId) &&
      isPositiveInt((pick as { fileId?: unknown }).fileId),
  );

const parsePositiveIntParam = (value: unknown): number | null => {
  if (typeof value !== "string" || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return isPositiveInt(parsed) ? parsed : null;
};

const isReleaseStatus = (value: string): value is ReleaseStatus =>
  (Object.values(RELEASE_STATUS) as string[]).includes(value);

const DECADE_TOKEN = /^(19|20)\d0$/;

// Accepts "1980,1990,unknown" or repeated decades=1980&decades=1990.
const parseDecades = (value: unknown): DecadeFilter[] | null => {
  if (value === undefined || value === "") return [];
  const raw = Array.isArray(value) ? value.join(",") : value;
  if (typeof raw !== "string") return null;
  const tokens = raw.split(",").map((token) => token.trim()).filter((token) => token !== "");
  const decades: DecadeFilter[] = [];
  for (const token of tokens) {
    if (token === "unknown") {
      decades.push("unknown");
    } else if (DECADE_TOKEN.test(token)) {
      decades.push(Number(token));
    } else {
      return null;
    }
  }
  return decades;
};

const MAX_TAG_FILTERS = 20;
// Genres and styles are repeated params: ?styles=Deep%20House&styles=Disco.
// A comma cannot be the separator because real Discogs values contain one ("Folk, World, & Country").
const parseTagFilter = (value: unknown): string[] | null => {
  if (value === undefined || value === "") return [];
  // One param is one value, verbatim.
  const raw: string[] = Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : typeof value === "string"
      ? [value]
      : [];
  if (raw.length === 0) return null;
  const tokens = raw.map((token) => token.trim()).filter((token) => token !== "");
  if (tokens.length > MAX_TAG_FILTERS) return null;
  return tokens;
};

// The filter half of a release query, as the body of POST /api/batches. Validated like the GET params,
// so the same filter means the same rows whichever endpoint receives it.
const parseSelectionFilter = (value: unknown): SelectionFilter | null => {
  if (typeof value !== "object" || value === null) return null;
  const body = value as Record<string, unknown>;
  const filter: SelectionFilter = {};

  if (body["status"] !== undefined) {
    if (typeof body["status"] !== "string" || !isReleaseStatus(body["status"])) return null;
    filter.status = body["status"];
  }
  if (body["statuses"] !== undefined) {
    if (!Array.isArray(body["statuses"]) || body["statuses"].length === 0) return null;
    if (!body["statuses"].every((entry) => typeof entry === "string" && isReleaseStatus(entry))) return null;
    filter.statuses = body["statuses"] as ReleaseStatus[];
  }
  if (body["q"] !== undefined) {
    if (typeof body["q"] !== "string" || body["q"].length > MAX_SEARCH_LENGTH) return null;
    if (body["q"].trim() !== "") filter.q = body["q"];
  }
  if (body["letter"] !== undefined) {
    if (typeof body["letter"] !== "string" || !/^[A-Za-z#]$/.test(body["letter"])) return null;
    filter.letter = body["letter"].toUpperCase();
  }
  if (body["decades"] !== undefined) {
    const decades = parseDecades(body["decades"]);
    if (decades === null) return null;
    filter.decades = decades;
  }
  if (body["genres"] !== undefined) {
    const genres = stringArrayOf(body["genres"]);
    if (genres === null) return null;
    filter.genres = genres;
  }
  if (body["styles"] !== undefined) {
    const styles = stringArrayOf(body["styles"]);
    if (styles === null) return null;
    filter.styles = styles;
  }
  // The wantlist scope, for "search everything matching" and Auto Hunt. Absent is the collection.
  if (body["wantlist"] !== undefined) {
    if (typeof body["wantlist"] !== "boolean") return null;
    if (body["wantlist"]) filter.wantlist = true;
  }
  return filter;
};

// A JSON array of strings, all or nothing.
const stringArrayOf = (value: unknown): string[] | null => {
  if (!Array.isArray(value)) return null;
  return value.every((entry): entry is string => typeof entry === "string") ? value : null;
};

const parseIntParam = (value: unknown, fallback: number, min: number, max: number): number | null => {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return parsed >= min && parsed <= max ? parsed : null;
};

export const buildApp = (db: DatabaseSync, options: BuildAppOptions): FastifyInstance => {
  const app = Fastify({ logger: false });
  const repoRoot = options.repoRoot ?? resourcesDir();
  const envDir = options.dataDir ?? dataDir();

  // Services capture their settings at boot, but these fields can change in the browser. Reading them
  // through the database means the Settings screen shows what is stored, and the next boot applies it.
  const runtimeConfig = () => loadRuntimeConfig(db, options.config);

  const buildInfo = readBuildInfo();

  const readSettings = (): SettingsResponse => {
    const runtime = runtimeConfig();
    const envDirs = readHostDirsFromEnv(envDir);
    const downloadsDir = envDirs.downloadsDir.trim() !== "" ? envDirs.downloadsDir : runtime.downloadsDir;
    const incompleteDir = envDirs.incompleteDir.trim() !== "" ? envDirs.incompleteDir : runtime.incompleteDir;
    return {
      ...loadMatchSettings(db),
      pageSize: loadPageSize(db),
      autoRetry: loadAutoRetrySettings(db),
      // The stored limit and what is left right now, in one object: the screen shows both together.
      diskSpace: {
        ...loadDiskSpaceSettings(db),
        report: readDiskSpace(db, { downloadsDir: runtime.downloadsDir, libraryDir: runtime.libraryDir }, options.freeSpace),
      },
      transfers: { ...loadTransferSettings(db), offlineSkipMinutes: loadOfflineSkipMinutes(db) },
      searchTuning: loadSearchTuningSettings(db),
      batchSize: runtime.batchSize,
      searchConcurrency: runtime.searchConcurrency,
      searchTimeoutMs: runtime.searchTimeoutMs,
      libraryDir: runtime.libraryDir,
      downloadsDir,
      incompleteDir,
      liveRuntime: {
        batchSize: options.config.batchSize,
        libraryDir: options.config.libraryDir,
        downloadsDir: options.config.downloadsDir,
        incompleteDir: options.config.incompleteDir,
      },
      slskdConfigured: runtime.slskd !== null,
      discogsConfigured: runtime.discogs !== null,
      discogsUsername: runtime.discogs?.username ?? null,
      appVersion: buildInfo.version,
      commitSha: buildInfo.commitSha,
    };
  };

  // The import endpoint takes the raw CSV as the request body.
  app.addContentTypeParser(
    ["text/csv", "text/plain"],
    { parseAs: "string", bodyLimit: MAX_CSV_BYTES },
    (_request, body, done) => done(null, body),
  );

  // The launcher reads this before it shows a window: it answers even when slskd or Redis is down, so the
  // shell can tell "still starting" from "up". `needsSetup` mirrors /api/onboarding without the file checks.
  app.get("/api/health", async () => {
    const runtime = runtimeConfig();
    const startup = readStartupStatus();
    return {
      ok: true,
      // Kept for the launcher and older bundles, which read this field. There is no Redis any more: the live stream
      // is a SQLite table in this same process, so "up" is a statement about the database it already queried.
      redis: "up",
      store: "sqlite",
      slskdConfigured: runtime.slskd !== null,
      needsSetup: readOnboardingState(db, repoRoot, { base: runtime }).needsSetup,
      startup,
    };
  });

  // Shared by batch and single-release search so both answer the same way.
  const sendStartResult = (reply: FastifyReply, result: StartBatchResult) => {
    switch (result.kind) {
      case "started":
        return reply.code(202).send({
          batchId: result.batchId,
          accepted: result.accepted.length,
          skipped: result.skipped,
          // How many batches run before this one. 0 means it starts right away.
          batchesAhead: result.batchesAhead,
        });
      case "nothing_eligible":
        return reply.code(400).send({
          error: "None of the selected releases can be searched right now.",
          skipped: result.skipped,
        });
      default: {
        const unhandled: never = result;
        throw new Error(`Unhandled batch result: ${JSON.stringify(unhandled)}`);
      }
    }
  };

  // Searches one release with the query the user typed. Without a query, uses the default "artist title".
  app.post("/api/releases/:id/search", async (request, reply) => {
    const runner = options.batchRunner;
    if (!runner) {
      return reply.code(503).send({ error: API_ERROR.soulseekNotConfigured });
    }
    const releaseId = parsePositiveIntParam((request.params as { id: string }).id);
    if (releaseId === null) {
      return reply.code(400).send({ error: API_ERROR.releaseNotFound });
    }
    const body = (request.body ?? {}) as { query?: unknown; mode?: unknown };
    if (body.query === undefined) {
      return sendStartResult(reply, runner.start([releaseId]));
    }
    if (typeof body.query !== "string") {
      return reply.code(400).send({ error: API_ERROR.searchQueryNotText });
    }
    if (body.mode !== undefined && !isSearchMode(body.mode)) {
      return reply.code(400).send({ error: API_ERROR.invalidSearchMode });
    }
    const query = body.query.trim();
    if (query === "" || query.length > MAX_SEARCH_LENGTH) {
      return reply.code(400).send({ error: API_ERROR.searchTooShort(MAX_SEARCH_LENGTH) });
    }
    const mode = isSearchMode(body.mode) ? body.mode : SEARCH_MODE.release;
    return sendStartResult(reply, runner.startManual(releaseId, query, mode));
  });

  // The manual search page: what Discogs thinks a typed query names. Read-only, so the page shows the match before
  // anything is searched.
  app.get("/api/manual-search/lookup", async (request, reply) => {
    const client = options.discogsClient ?? null;
    if (client === null) {
      return reply.code(503).send({ error: API_ERROR.discogsNotConfigured });
    }
    const query = (request.query as Record<string, unknown>)["q"];
    if (typeof query !== "string" || query.trim() === "" || query.length > MAX_SEARCH_LENGTH) {
      return reply.code(400).send({ error: API_ERROR.searchTooShort(MAX_SEARCH_LENGTH) });
    }
    try {
      return { suggestions: await searchDiscogs(client, query.trim()) };
    } catch (error) {
      if (error instanceof DiscogsError) {
        return reply.code(error.status === 401 ? 400 : 502).send({ error: apiErrorOf(error, API_ERROR.discogsUnavailable) });
      }
      throw error;
    }
  });

  // The manual searches that are not in the collection. They live nowhere else in the UI, so this is what lets the
  // page list them again after a reload.
  app.get("/api/manual-search/recent", async () => ({ searches: recentManualSearches(db) }));

  // One Discogs release, for the manual search page's left column: its tracklist, its credits and where to open it.
  // Read only. Nothing is written, so reading a release never puts it anywhere near the collection.
  app.get("/api/manual-search/discogs/:id", async (request, reply) => {
    const client = options.discogsClient ?? null;
    if (client === null) {
      return reply.code(503).send({ error: API_ERROR.discogsNotConfigured });
    }
    const discogsReleaseId = parsePositiveIntParam((request.params as { id: string }).id);
    if (discogsReleaseId === null) {
      return reply.code(400).send({ error: API_ERROR.releaseNotFound });
    }
    try {
      return await discogsReleaseDetail({ db, client }, discogsReleaseId);
    } catch (error) {
      if (error instanceof DiscogsError) {
        return reply
          .code(error.status === 404 ? 404 : error.status === 401 ? 400 : 502)
          .send({ error: apiErrorOf(error, API_ERROR.discogsUnavailable) });
      }
      throw error;
    }
  });

  // Runs a manual search. The release is resolved from the typed text through Discogs, or named outright by a pick.
  // Nothing is added to the collection: a release it does not hold gets a tracking row, so its candidates have
  // somewhere to live. When Discogs has no answer the typed words are used as they are and the search still runs.
  app.post("/api/manual-search", async (request, reply) => {
    const runner = options.batchRunner;
    if (!runner) {
      return reply.code(503).send({ error: API_ERROR.soulseekNotConfigured });
    }
    const body = (request.body ?? {}) as { query?: unknown; discogsReleaseId?: unknown; releaseId?: unknown; mode?: unknown };
    if (body.discogsReleaseId !== undefined && !isPositiveInt(body.discogsReleaseId)) {
      return reply.code(400).send({ error: API_ERROR.releaseNotFound });
    }
    if (body.releaseId !== undefined && !isPositiveInt(body.releaseId)) {
      return reply.code(400).send({ error: API_ERROR.releaseNotFound });
    }
    if (body.mode !== undefined && !isSearchMode(body.mode)) {
      return reply.code(400).send({ error: API_ERROR.invalidSearchMode });
    }
    const mode = isSearchMode(body.mode) ? body.mode : SEARCH_MODE.release;
    const query = typeof body.query === "string" ? body.query.trim() : "";
    if (query.length > MAX_SEARCH_LENGTH) {
      return reply.code(400).send({ error: API_ERROR.searchTooShort(MAX_SEARCH_LENGTH) });
    }
    // A pick needs no text. Typed text with no pick is resolved through Discogs.
    const isPick = body.releaseId !== undefined || body.discogsReleaseId !== undefined;
    if (query === "" && !isPick) {
      return reply.code(400).send({ error: "Type what to search for, or pick a release." });
    }

    const deps = { db, client: options.discogsClient ?? null };
    let target;
    try {
      if (body.releaseId !== undefined) {
        const stored = targetOfStoredRelease(db, body.releaseId);
        if (stored === null) return reply.code(404).send({ error: API_ERROR.releaseNotFound });
        target = stored;
      } else if (body.discogsReleaseId !== undefined) {
        target = await targetFromDiscogsId(deps, body.discogsReleaseId);
      } else {
        target = await resolveManualTarget(deps, query);
      }
    } catch (error) {
      if (error instanceof DiscogsError) {
        return reply.code(error.status === 401 ? 400 : 502).send({ error: apiErrorOf(error, API_ERROR.discogsUnavailable) });
      }
      throw error;
    }

    const result = runner.startManual(target.releaseId, isPick ? target.searchText : query, mode);
    switch (result.kind) {
      case "started":
        return reply.code(202).send({
          target,
          searchText: isPick ? target.searchText : query,
          mode,
          batchId: result.batchId,
          batchesAhead: result.batchesAhead,
        });
      case "nothing_eligible":
        // The row was resolved, and possibly created, before the queue refused it. That is normal: the release is
        // already being searched, or has a transfer running.
        return reply.code(409).send({
          error: "That release is already in the search queue or downloading.",
          target,
          skipped: result.skipped,
        });
      default: {
        const unhandled: never = result;
        throw new Error(`Unhandled batch result: ${JSON.stringify(unhandled)}`);
      }
    }
  });

  app.post("/api/batches", async (request, reply) => {
    const runner = options.batchRunner;
    if (!runner) {
      return reply.code(503).send({ error: API_ERROR.soulseekNotConfigured });
    }
    const body = (request.body ?? {}) as { releaseIds?: unknown; filter?: unknown };

    // A filter resolves on the server, so the browser never sends thousands of ids (R26).
    if (body.releaseIds === undefined && body.filter !== undefined) {
      const filter = parseSelectionFilter(body.filter);
      if (filter === null) {
        return reply.code(400).send({ error: API_ERROR.invalidBatchFilter });
      }
      const selection = selectReleaseIds(db, filter);
      if (selection.total === 0) {
        return reply.code(400).send({ error: API_ERROR.noFilterMatches });
      }
      if (selection.ids.length === 0) {
        return reply.code(400).send({ error: API_ERROR.noFilterMatches });
      }
      return sendStartResult(reply, startBatchesChunked(runner, selection.ids));
    }

    const releaseIds = body.releaseIds;
    if (!Array.isArray(releaseIds) || releaseIds.length === 0 || !releaseIds.every(isPositiveInt)) {
      return reply.code(400).send({ error: API_ERROR.releaseSelectionInvalid });
    }

    return sendStartResult(reply, startBatchesChunked(runner, releaseIds));
  });

  // Takes releases out of the search. Their candidates are hidden and they go back to the collection.
  app.post("/api/search/remove", async (request, reply) => {
    const body = (request.body ?? {}) as { releaseIds?: unknown };
    const releaseIds = body.releaseIds;
    if (!Array.isArray(releaseIds) || releaseIds.length === 0 || !releaseIds.every(isPositiveInt)) {
      return reply.code(400).send({ error: API_ERROR.releaseSelectionInvalid });
    }
    return removeFromSearch(db, releaseIds);
  });

  // What is searching now and what is waiting. The Collection and Downloads views poll this while a search runs.
  app.get("/api/search-queue", async (_request, reply) => {
    const runner = options.batchRunner;
    if (!runner) {
      return reply.code(503).send({ error: API_ERROR.soulseekNotConfigured });
    }
    return runner.summary();
  });

  app.get("/api/work-queue", async (_request, reply) => {
    const runner = options.batchRunner;
    const bulk = options.bulkWorkRunner;
    if (!runner || !bulk) {
      return reply.code(503).send({ error: API_ERROR.soulseekNotConfigured });
    }
    return bulk.workQueue();
  });

  // The active transfer set, with the reason each release is where it is. Same query the Monitor snapshot uses.
  app.get("/api/downloads", async () => readActiveDownloads(db, await readPendingTelemetry(db, options.telemetry)));

  // Everything the Monitor view shows: searches and their queue, downloads with reasons, and the log.
  app.get("/api/monitor", async () =>
    buildMonitorSnapshot(
      db,
      options.batchRunner?.describeQueue() ?? null,
      await readPendingTelemetry(db, options.telemetry),
    ),
  );

  // One log line, for the shell's toast. Socket events carry only the id, so this is how a tab learns what a new
  // entry actually says without refetching the whole Monitor snapshot.
  app.get("/api/activity/:id", async (request, reply) => {
    const id = parsePositiveIntParam((request.params as { id: string }).id);
    if (id === null) return reply.code(400).send({ error: API_ERROR.activityNotFound });
    const entry = readActivityEntry(db, id);
    if (entry === null) return reply.code(404).send({ error: API_ERROR.activityNotFound });
    return entry;
  });

  app.get("/api/maintenance/pending-work", async () => {
    const runtime = runtimeConfig();
    return readPendingWork(db, options.batchRunner?.describeQueue() ?? null, runtime.slskd !== null);
  });

  // The Diagnostics page. One sweep, one round trip: a dozen sequential requests would be slower than the problem
  // it diagnoses.
  app.get("/api/doctor", async () => {
    const runtime = runtimeConfig();
    const installDir = dirname(runtime.dbPath);
    return buildDoctorReport({
      db,
      config: runtime,
      volumes: {
        downloadsDir: runtime.downloadsDir,
        incompleteDir: runtime.incompleteDir,
        libraryDir: runtime.libraryDir,
      },
      freeSpace: options.freeSpace,
      autoHunt: options.autoHunt ?? null,
      telemetry: options.telemetry,
      slskd: runtime.slskd,
      appVersion: buildInfo.version,
      dataDir: installDir,
      env: process.env,
    });
  });

  // The full scan, on its own route. Measured at ~390 ms on a 25 MB file, and node:sqlite is synchronous, so making
  // it part of the default sweep would block every other request for that long.
  app.get("/api/doctor/integrity", async () => runIntegrityCheck(db));

  // The bundle the user emails: report, errors, and what they wrote. Built here because the browser cannot read the
  // database, and because a report must be reproducible from the zip alone.
  app.post("/api/doctor/bundle", async (request, reply) => {
    const body = (request.body ?? {}) as { note?: unknown };
    const note = typeof body.note === "string" ? body.note.slice(0, 4_000) : "";
    const runtime = runtimeConfig();
    const installDir = dirname(runtime.dbPath);
    const report = await buildDoctorReport({
      db,
      config: runtime,
      volumes: {
        downloadsDir: runtime.downloadsDir,
        incompleteDir: runtime.incompleteDir,
        libraryDir: runtime.libraryDir,
      },
      freeSpace: options.freeSpace,
      autoHunt: options.autoHunt ?? null,
      telemetry: options.telemetry,
      slskd: runtime.slskd,
      appVersion: buildInfo.version,
      dataDir: installDir,
      env: process.env,
    });
    const integrity = runIntegrityCheck(db);
    const overall = worstStatus([report.overall, integrity.status]);
    noteExport(db, overall);
    trimLogFileIfNeeded(serverLogPath(process.env));
    trimLogFileIfNeeded(slskdLogPath(process.env));
    const bundle = buildDoctorBundle({
      report,
      db,
      note,
      slskdLogExcerpt: readSlskdLogBundleExcerpt(process.env),
      serverLogExcerpt: readServerLogExcerpt(process.env, {
        lines: BUNDLE_LOG_MAX_LINES,
        maxBytes: BUNDLE_LOG_MAX_BYTES,
      }),
      slskdLogPath: slskdLogPath(process.env),
      serverLogPath: serverLogPath(process.env),
      context: {
        commitSha: buildInfo.commitSha,
        workingTreeDirty: gitWorkingTreeDirty(),
        settings: readSettings(),
      },
      integrity,
    });
    return reply
      .header("Content-Type", "application/zip")
      .header("Content-Disposition", `attachment; filename="${bundle.filename}"`)
      .send(bundle.bytes);
  });

  app.post("/api/maintenance/clear-search-queue", async (_request, reply) => {
    const runner = options.batchRunner;
    if (!runner) {
      return reply.code(503).send({ error: API_ERROR.soulseekNotConfigured });
    }
    const flush = runner.flushSearchQueue();
    if (flush.flushedReleases > 0 || flush.cancelledBatches > 0) {
      logActivity(db, {
        level: "warn",
        scope: "search",
        releaseId: null,
        message: `Search queue cleared: ${flush.flushedReleases} ${flush.flushedReleases === 1 ? "release" : "releases"} returned to the collection${flush.cancelledBatches > 0 ? `, ${flush.cancelledBatches} waiting ${flush.cancelledBatches === 1 ? "batch" : "batches"} cancelled` : ""}.`,
      });
    }
    return flush;
  });

  app.post("/api/maintenance/cancel-all-downloads", async (_request, reply) => {
    const downloads = options.downloadService;
    if (!downloads) {
      return reply.code(503).send({ error: API_ERROR.soulseekNotConfigured });
    }
    return cancelAllActiveDownloads(db, downloads);
  });

  app.post("/api/maintenance/stop-automation", async (request, reply) => {
    const runner = options.batchRunner;
    const orchestrator = options.autoHunt;
    if (!runner || orchestrator === null || orchestrator === undefined) {
      return reply.code(503).send({ error: API_ERROR.soulseekNotConfigured });
    }
    const body = (request.body ?? {}) as { cancelDownloads?: unknown };
    return stopAutomation({
      db,
      runner,
      orchestrator,
      downloads: options.downloadService ?? null,
      cancelDownloads: body.cancelDownloads === true,
    });
  });

  app.post("/api/maintenance/slskd-reconnect", async (request, reply) => {
    const denied = rejectRemote(request, reply);
    if (denied !== null) return denied;
    const runtime = runtimeConfig();
    const connection = runtime.slskd;
    if (connection === null) {
      return reply.code(503).send({ error: API_ERROR.soulseekNotConfigured });
    }
    try {
      const link = await slskdReconnect(connection);
      logActivity(db, {
        level: link.loggedIn ? "info" : "warn",
        scope: "system",
        releaseId: null,
        message: `Soulseek reconnect from Settings (state: ${link.state}, loggedIn: ${link.loggedIn}).`,
      });
      return { ok: true, link };
    } catch (error) {
      return reply.code(502).send({ error: apiErrorOf(error, "Soulseek reconnect failed.") });
    }
  });

  app.post("/api/maintenance/slskd-restart-engine", async (request, reply) => {
    const denied = rejectRemote(request, reply);
    if (denied !== null) return denied;
    const runtime = runtimeConfig();
    if (runtime.slskd === null) {
      return reply.code(503).send({ error: API_ERROR.soulseekNotConfigured });
    }
    try {
      const result = await restartSlskdEngine(runtime);
      logActivity(db, {
        level: result.link.loggedIn ? "info" : "warn",
        scope: "system",
        releaseId: null,
        message: `Soulseek engine restart from Settings (${result.message}; state: ${result.link.state}).`,
      });
      return { ok: true, ...result };
    } catch (error) {
      return reply.code(502).send({ error: apiErrorOf(error, "Soulseek engine restart failed.") });
    }
  });

  app.post("/api/maintenance/recover-stuck-searches", async (_request, reply) => {
    const runner = options.batchRunner;
    if (!runner) {
      return reply.code(503).send({ error: API_ERROR.soulseekNotConfigured });
    }
    const result = recoverStuckSearches(db, "The search was stuck. Try again.");
    for (const releaseId of result.affectedReleaseIds) {
      emitChange({ kind: "release", releaseId });
    }
    const resumed = runner.resume();
    if (result.resetSearching > 0 || result.markedFailed > 0 || result.interruptedSearches > 0) {
      logActivity(db, {
        level: "warn",
        scope: "search",
        releaseId: null,
        message: `Cleared stuck searches: ${result.resetSearching} reset, ${result.markedFailed} marked failed, ${result.interruptedSearches} search rows interrupted. Resumed ${resumed} ${resumed === 1 ? "batch" : "batches"}.`,
      });
    }
    return result;
  });

  app.get("/api/statistics", async () => buildStatisticsSnapshot(db));

  app.get("/api/batches/:id", async (request, reply) => {
    const runner = options.batchRunner;
    if (!runner) {
      return reply.code(503).send({ error: API_ERROR.soulseekNotConfigured });
    }
    const { id } = request.params as { id: string };
    const batch = runner.getBatch(id);
    if (batch === undefined) {
      return reply.code(404).send({ error: API_ERROR.batchNotFound });
    }
    return batch;
  });

  // Drops every batch still waiting for a search slot. Releases go back to the collection; a running batch is untouched.
  app.post("/api/batches/cancel-queued", async (_request, reply) => {
    const runner = options.batchRunner;
    if (!runner) {
      return reply.code(503).send({ error: API_ERROR.soulseekNotConfigured });
    }
    return runner.flushSearchQueue();
  });

  // Takes a queued batch out of the search queue. A batch that already started searching cannot be cancelled.
  app.post("/api/batches/:id/cancel", async (request, reply) => {
    const runner = options.batchRunner;
    if (!runner) {
      return reply.code(503).send({ error: API_ERROR.soulseekNotConfigured });
    }
    const { id } = request.params as { id: string };
    const result = runner.cancelBatch(id);
    switch (result.kind) {
      case "cancelled":
        return { removed: result.removed };
      case "not_found":
        return reply.code(404).send({ error: API_ERROR.batchNotFound });
      case "not_queued":
        return reply.code(409).send({ error: API_ERROR.batchNotQueued });
      default: {
        const unhandled: never = result;
        throw new Error(`Unhandled cancel result: ${JSON.stringify(unhandled)}`);
      }
    }
  });

  app.get("/api/releases/:id", async (request, reply) => {
    const releaseId = parsePositiveIntParam((request.params as { id: string }).id);
    if (releaseId === null) {
      return reply.code(400).send({ error: API_ERROR.releaseNotFound });
    }
    const client = options.discogsClient ?? null;
    if (client !== null) {
      const unfetched = db
        .prepare("SELECT tracklist FROM releases WHERE release_id = ?")
        .get(releaseId) as { tracklist: string | null } | undefined;
      if (unfetched?.tracklist === null) {
        try {
          await resolveTracklist(db, client, releaseId);
        } catch (error) {
          // The panel still loads; the spine stays empty until a later open or background fetch succeeds.
          if (!(error instanceof DiscogsError)) throw error;
        }
      }
    }
    const scope = { releaseId };
    const telemetry = await readPendingTelemetry(db, options.telemetry, scope);
    const detail = getReleaseDetail(
      db,
      releaseId,
      telemetry,
      await movesOnByDownload(db, options.clock, telemetry, scope),
    );
    if (detail === null) {
      return reply.code(404).send({ error: API_ERROR.releaseNotFound });
    }
    return detail;
  });

  app.post("/api/releases/:id/queue", async (request, reply) => {
    const downloads = options.downloadService;
    if (!downloads) {
      return reply.code(503).send({ error: API_ERROR.soulseekNotConfigured });
    }
    const releaseId = parsePositiveIntParam((request.params as { id: string }).id);
    if (releaseId === null) {
      return reply.code(400).send({ error: API_ERROR.releaseNotFound });
    }
    const body = (request.body ?? {}) as { candidateId?: unknown; fileIds?: unknown };
    if (!isPositiveInt(body.candidateId)) {
      return reply.code(400).send({ error: API_ERROR.invalidDownloadPicks });
    }
    if (body.fileIds !== undefined && (!Array.isArray(body.fileIds) || !body.fileIds.every(isPositiveInt))) {
      return reply.code(400).send({ error: API_ERROR.invalidDownloadFiles });
    }
    const input: QueueInput = {
      candidateId: body.candidateId,
      ...(body.fileIds !== undefined ? { fileIds: body.fileIds } : {}),
    };
    try {
      return reply.code(202).send(await downloads.queue(releaseId, input));
    } catch (error) {
      if (error instanceof DownloadError) {
        return reply.code(error.status).send({ error: apiErrorOf(error, API_ERROR.downloadActionFailed) });
      }
      throw error;
    }
  });

  // Queues the resolution dialog's mixed plan: one track from each candidate that holds the best copy of it.
  app.post("/api/releases/:id/mix", async (request, reply) => {
    const downloads = options.downloadService;
    if (!downloads) {
      return reply.code(503).send({ error: API_ERROR.soulseekNotConfigured });
    }
    const releaseId = parsePositiveIntParam((request.params as { id: string }).id);
    if (releaseId === null) {
      return reply.code(400).send({ error: API_ERROR.releaseNotFound });
    }
    const body = (request.body ?? {}) as { picks?: unknown; partial?: unknown; wantedPositions?: unknown };
    if (!isMixPicks(body.picks)) {
      return reply.code(400).send({ error: API_ERROR.invalidDownloadPicks });
    }
    const partial = body.partial === true;
    const wantedPositions =
      Array.isArray(body.wantedPositions) && body.wantedPositions.every((entry) => typeof entry === "string")
        ? body.wantedPositions
        : undefined;
    try {
      return reply.code(202).send(await downloads.mix(releaseId, body.picks, { partial, wantedPositions }));
    } catch (error) {
      if (error instanceof DownloadError) {
        return reply.code(error.status).send({ error: apiErrorOf(error, API_ERROR.downloadActionFailed) });
      }
      throw error;
    }
  });

  app.post("/api/releases/:id/queue-gap", async (request, reply) => {
    const downloads = options.downloadService;
    if (!downloads) {
      return reply.code(503).send({ error: API_ERROR.soulseekNotConfigured });
    }
    const releaseId = parsePositiveIntParam((request.params as { id: string }).id);
    if (releaseId === null) {
      return reply.code(400).send({ error: API_ERROR.releaseNotFound });
    }
    const body = (request.body ?? {}) as { positions?: unknown; picks?: unknown };
    const positions =
      Array.isArray(body.positions) && body.positions.every((entry) => typeof entry === "string")
        ? body.positions
        : undefined;
    const picks =
      Array.isArray(body.picks) &&
      body.picks.every(
        (entry) =>
          entry !== null &&
          typeof entry === "object" &&
          typeof (entry as { position?: unknown }).position === "string" &&
          typeof (entry as { fileId?: unknown }).fileId === "number" &&
          Number.isFinite((entry as { fileId: number }).fileId),
      )
        ? (body.picks as { position: string; fileId: number }[])
        : undefined;
    try {
      return reply.code(202).send(await downloads.queueGap(releaseId, { positions, picks }));
    } catch (error) {
      if (error instanceof DownloadError) {
        return reply.code(error.status).send({ error: apiErrorOf(error, API_ERROR.downloadActionFailed) });
      }
      throw error;
    }
  });

  app.post("/api/releases/:id/dismiss-incomplete-album", async (request, reply) => {
    const releaseId = parsePositiveIntParam((request.params as { id: string }).id);
    if (releaseId === null) {
      return reply.code(400).send({ error: API_ERROR.releaseNotFound });
    }
    const now = new Date().toISOString();
    db.prepare("UPDATE releases SET incomplete_album_dismissed_at = ?, updated_at = ? WHERE release_id = ?").run(
      now,
      now,
      releaseId,
    );
    emitChange({ kind: "release", releaseId });
    return reply.code(200).send({ ok: true });
  });

  app.post("/api/releases/:id/opt-in-incomplete-album", async (request, reply) => {
    const releaseId = parsePositiveIntParam((request.params as { id: string }).id);
    if (releaseId === null) {
      return reply.code(400).send({ error: API_ERROR.releaseNotFound });
    }
    try {
      optInIncompleteAlbum(db, releaseId);
      emitChange({ kind: "release", releaseId });
      const downloads = options.downloadService;
      const runtime = options.config;
      if (downloads !== undefined && downloads !== null) {
        await applyIncompleteGapPolicy(
          {
            db,
            queueGap: (id, request) => downloads.queueGap(id, request),
            volumePaths: {
              downloadsDir: runtime.downloadsDir,
              libraryDir: runtime.libraryDir,
              incompleteDir: runtime.incompleteDir,
            },
          },
          releaseId,
        );
      }
      return reply.code(200).send({ ok: true });
    } catch (error) {
      if (error instanceof Error) {
        return reply.code(400).send({ error: userFacingFailure(error.message) });
      }
      throw error;
    }
  });

  app.get("/api/incomplete-album/opt-in-candidates", async (_request, reply) => {
    const result = listIncompleteOptInCandidates(db, { limit: 25, offset: 0, sort: "searched" });
    return reply.code(200).send({ items: result.items, total: result.total });
  });

  app.post("/api/releases/:id/retry", async (request, reply) => {
    const downloads = options.downloadService;
    if (!downloads) {
      return reply.code(503).send({ error: API_ERROR.soulseekNotConfigured });
    }
    const releaseId = parsePositiveIntParam((request.params as { id: string }).id);
    if (releaseId === null) {
      return reply.code(400).send({ error: API_ERROR.releaseNotFound });
    }
    try {
      return reply.code(202).send(await downloads.retry(releaseId));
    } catch (error) {
      if (error instanceof DownloadError) {
        return reply.code(error.status).send({ error: apiErrorOf(error, API_ERROR.downloadActionFailed) });
      }
      throw error;
    }
  });

  // Cancels the files still waiting or transferring for one release. Finished files stay.
  app.post("/api/releases/:id/cancel", async (request, reply) => {
    const downloads = options.downloadService;
    if (!downloads) {
      return reply.code(503).send({ error: API_ERROR.soulseekNotConfigured });
    }
    const releaseId = parsePositiveIntParam((request.params as { id: string }).id);
    if (releaseId === null) {
      return reply.code(400).send({ error: API_ERROR.releaseNotFound });
    }
    try {
      return await downloads.cancel(releaseId);
    } catch (error) {
      if (error instanceof DownloadError) {
        return reply.code(error.status).send({ error: apiErrorOf(error, API_ERROR.downloadActionFailed) });
      }
      throw error;
    }
  });

  // Downloads the top-ranked candidate of every release that is waiting with candidates, or of the releaseIds given.
  app.post("/api/downloads/best", async (request, reply) => {
    const downloads = options.downloadService;
    if (!downloads) {
      return reply.code(503).send({ error: API_ERROR.soulseekNotConfigured });
    }
    const body = (request.body ?? {}) as { releaseIds?: unknown; allowBelowFloor?: unknown };
    const releaseIds = body.releaseIds;
    // One row's own button may overrule the floor. A bulk request may not: that is the guard the floor exists for.
    const allowBelowFloor = body.allowBelowFloor === true && Array.isArray(releaseIds) && releaseIds.length === 1;
    const bulk = options.bulkWorkRunner;
    if (!bulk) {
      return reply.code(503).send({ error: API_ERROR.soulseekNotConfigured });
    }
    if (releaseIds !== undefined) {
      if (!Array.isArray(releaseIds) || releaseIds.length === 0 || !releaseIds.every(isPositiveInt)) {
        return reply.code(400).send({ error: API_ERROR.releaseSelectionInvalid });
      }
      return bulk.enqueueDownloadBest(releaseIds, { allowBelowFloor });
    }
    return bulk.enqueueDownloadBest(undefined);
  });

  app.get("/api/auto-hunt", async () => {
    const orchestrator = options.autoHunt;
    if (orchestrator === null || orchestrator === undefined) {
      return {
        enabled: false,
        filter: {},
        includeWantlist: false,
        counts: { needSearch: 0, searching: 0, needDownload: 0, transferring: 0, diskBlocking: false, pathsBlocking: false },
        scopeTotal: 0,
        pausedReason: null,
        phase: "off" as const,
      };
    }
    return orchestrator.snapshot();
  });

  app.patch("/api/auto-hunt", async (request, reply) => {
    const orchestrator = options.autoHunt;
    if (orchestrator === null || orchestrator === undefined) {
      return reply.code(503).send({ error: API_ERROR.soulseekNotConfigured });
    }
    const body = request.body;
    if (typeof body !== "object" || body === null) {
      return reply.code(400).send({ error: API_ERROR.invalidAutoHuntShape });
    }
    const record = body as Record<string, unknown>;
    const current = loadAutoHuntSettings(db);
    if (record["filter"] !== undefined) {
      if (current.enabled) {
        return reply.code(400).send({ error: API_ERROR.autoHuntFilterWhileOn });
      }
      const filter = parseSelectionFilter(record["filter"]);
      if (filter === null) {
        return reply.code(400).send({ error: API_ERROR.invalidBatchFilter });
      }
      saveAutoHuntSettings(db, { filter });
    }
    if (record["enabled"] !== undefined) {
      if (typeof record["enabled"] !== "boolean") {
        return reply.code(400).send({ error: API_ERROR.invalidAutoHuntShape });
      }
      const wasEnabled = current.enabled;
      saveAutoHuntSettings(db, { enabled: record["enabled"] });
      if (record["enabled"] && !wasEnabled) orchestrator.onEnabledTurnedOn();
      if (!record["enabled"] && wasEnabled) orchestrator.onEnabledTurnedOff();
    }
    // A scope, not a filter: allowed while running, and the next top-up reads it. The persisted filter never
    // carries it, so changing the hunt scope by hand cannot silently turn it on (R24, R25).
    if (record["includeWantlist"] !== undefined) {
      if (typeof record["includeWantlist"] !== "boolean") {
        return reply.code(400).send({ error: API_ERROR.invalidAutoHuntShape });
      }
      saveAutoHuntSettings(db, { includeWantlist: record["includeWantlist"] });
    }
    return orchestrator.snapshot();
  });

  app.get("/api/gap-scout", async () => {
    if (options.batchRunner === null || options.batchRunner === undefined) {
      const settings = loadGapScoutSettings(db);
      return {
        ...settings,
        backlog: 0,
        fullyReadyCount: 0,
        pausedReason: "Soulseek is not set up yet. Open Settings and finish Connections.",
      };
    }
    return gapScoutSnapshot(db, {
      downloadsDir: options.config.downloadsDir,
      libraryDir: options.config.libraryDir,
      incompleteDir: options.config.incompleteDir,
    });
  });

  app.patch("/api/gap-scout", async (request, reply) => {
    if (options.batchRunner === null || options.batchRunner === undefined) {
      return reply.code(503).send({ error: API_ERROR.soulseekNotConfigured });
    }
    const body = request.body;
    if (typeof body !== "object" || body === null) {
      return reply.code(400).send({ error: API_ERROR.invalidGapScoutShape });
    }
    const record = body as Record<string, unknown>;
    const patch: Parameters<typeof saveGapScoutSettings>[1] = {};
    if (record["scoutEnabled"] !== undefined) {
      if (typeof record["scoutEnabled"] !== "boolean") {
        return reply.code(400).send({ error: API_ERROR.invalidGapScoutShape });
      }
      patch.scoutEnabled = record["scoutEnabled"];
    }
    if (record["autoQueueWhenReady"] !== undefined) {
      if (typeof record["autoQueueWhenReady"] !== "boolean") {
        return reply.code(400).send({ error: API_ERROR.invalidGapScoutShape });
      }
      patch.autoQueueWhenReady = record["autoQueueWhenReady"];
    }
    if (record["albumPass"] !== undefined) {
      if (typeof record["albumPass"] !== "boolean") {
        return reply.code(400).send({ error: API_ERROR.invalidGapScoutShape });
      }
      patch.albumPass = record["albumPass"];
    }
    if (record["trackPass"] !== undefined) {
      if (typeof record["trackPass"] !== "boolean") {
        return reply.code(400).send({ error: API_ERROR.invalidGapScoutShape });
      }
      patch.trackPass = record["trackPass"];
    }
    if (Object.keys(patch).length > 0) saveGapScoutSettings(db, patch);
    return gapScoutSnapshot(db, {
      downloadsDir: options.config.downloadsDir,
      libraryDir: options.config.libraryDir,
      incompleteDir: options.config.incompleteDir,
    });
  });

  // Retries the releases picked in the Failed view. Each one gets the retry for its own error.
  app.post("/api/retry", async (request, reply) => {
    const bulk = options.bulkWorkRunner;
    if (!bulk) {
      return reply.code(503).send({ error: API_ERROR.soulseekNotConfigured });
    }
    const body = (request.body ?? {}) as { releaseIds?: unknown };
    const releaseIds = body.releaseIds;
    if (!Array.isArray(releaseIds) || releaseIds.length === 0 || !releaseIds.every(isPositiveInt)) {
      return reply.code(400).send({ error: API_ERROR.releaseSelectionInvalid });
    }
    return bulk.enqueueRetry(releaseIds);
  });

  app.post("/api/retry/lane", async (request, reply) => {
    const bulk = options.bulkWorkRunner;
    if (!bulk) {
      return reply.code(503).send({ error: API_ERROR.soulseekNotConfigured });
    }
    const body = (request.body ?? {}) as { lane?: unknown };
    const lane = body.lane;
    if (typeof lane !== "string" || !isRetryableInboxLane(lane)) {
      return reply.code(400).send({ error: API_ERROR.invalidLaneFilter });
    }
    const releaseIds = releaseIdsInInboxLane(db, lane);
    return bulk.enqueueRetry(releaseIds, lane);
  });

  app.post("/api/bulk-jobs/cancel", async (request, reply) => {
    const bulk = options.bulkWorkRunner;
    if (!bulk) {
      return reply.code(503).send({ error: API_ERROR.soulseekNotConfigured });
    }
    const body = (request.body ?? {}) as { jobId?: unknown };
    const jobId = typeof body.jobId === "string" ? body.jobId : undefined;
    const result = bulk.cancelJob(jobId);
    if (result.kind === "not_found") {
      return reply.code(404).send({ error: API_ERROR.batchNotFound });
    }
    if (result.kind === "not_active") {
      return reply.code(409).send({ error: `Bulk job is already ${result.state}.` });
    }
    return result;
  });

  app.get("/api/settings", async () => readSettings());

  // Read on demand: the disk fills while the app runs, so Settings asks again when the screen is opened
  // or the button is pressed. Never polled, because nothing in the browser listens for a disk getting full.
  // Free space and folder reachability. The shell asks on every page load (to draw its outage banner), the Settings
  // screen asks when it opens, and the download poller answers the same questions every three seconds; none of that
  // has to stat a volume per request. Answers are cached for a few seconds and collected off the event loop, so a
  // slow or dead mount delays this route alone instead of every request queued behind it.
  const DISK_SPACE_TTL_MS = 3_000;
  let diskSpaceCache: { at: number; value: DiskSpaceReport } | null = null;
  let diskSpaceInFlight: Promise<DiskSpaceReport> | null = null;

  const buildDiskSpaceReport = async (read: FreeSpaceReader, deep: boolean): Promise<DiskSpaceReport> => {
    const runtime = runtimeConfig();
    const dirs = {
      downloadsDir: runtime.downloadsDir,
      libraryDir: runtime.libraryDir,
      incompleteDir: runtime.incompleteDir,
    };
    const report = readDiskSpace(db, dirs, read);
    // `deep` is the Settings screen: it probes readability for real, because that is where a user looks when a
    // folder misbehaves. A page load only needs the verdict, and the download poll already keeps that current
    // through its `paths` event, so it never pays a readdir of each volume.
    const paths = await readVolumeReachability(dirs, read, {
      probeReadable: deep,
      honourInjectedReader: options.freeSpace !== undefined,
    });
    const pathsReachable = paths.ok;
    return {
      ...report,
      pathsReachable,
      pathOutageMessage: pathsReachable ? null : volumeOutageMessage(paths),
      ...(paths.denials !== undefined ? { pathDenials: paths.denials } : {}),
    };
  };

  const readDiskSpaceReport = async (deep: boolean): Promise<DiskSpaceReport> => {
    // A test or embedder owns the reader; ask it on every read so a simulated change is seen immediately.
    if (options.freeSpace !== undefined) return await buildDiskSpaceReport(options.freeSpace, deep);
    const runtime = runtimeConfig();
    const answers = await statfsFreeSpaceAsync([runtime.downloadsDir, runtime.libraryDir, runtime.incompleteDir]);
    return await buildDiskSpaceReport(readerFrom(answers), deep);
  };

  app.get("/api/disk-space", async (request) => {
    const deep = (request.query as Record<string, unknown>)["deep"] === "1";
    if (!deep && diskSpaceCache !== null && Date.now() - diskSpaceCache.at < DISK_SPACE_TTL_MS) {
      return diskSpaceCache.value;
    }
    // One read at a time: a burst of navigations shares the scan rather than stacking statfs calls.
    diskSpaceInFlight ??= readDiskSpaceReport(deep)
      .then((value) => {
        diskSpaceCache = { at: Date.now(), value };
        return value;
      })
      .finally(() => {
        diskSpaceInFlight = null;
      });
    return diskSpaceInFlight;
  });

  // Tidies the library this app already wrote. A dry run unless apply is true, since it moves real files.
  app.post("/api/library/cleanup", async (request, reply) => {
    const body = (request.body ?? {}) as { apply?: unknown };
    const libraryDir = runtimeConfig().libraryDir;
    if (libraryDir.trim() === "") {
      return reply.code(400).send({ error: API_ERROR.libraryFolderNotSet });
    }
    if (body.apply !== undefined && typeof body.apply !== "boolean") {
      return reply.code(400).send({ error: API_ERROR.invalidCoverApplyFlag });
    }
    const apply = body.apply === true;
    const runtime = runtimeConfig();
    if (apply) {
      try {
        await requireReachableVolumes(
          {
            downloadsDir: runtime.downloadsDir,
            libraryDir: runtime.libraryDir,
            incompleteDir: runtime.incompleteDir,
          },
          options.freeSpace,
        );
      } catch (error) {
        if (error instanceof DownloadError) {
          return reply.code(error.status).send({ error: apiErrorOf(error, API_ERROR.downloadActionFailed) });
        }
        throw error;
      }
    }
    return cleanupLibrary(db, libraryDir, { apply, discogs: options.discogsClient ?? null });
  });

  // Embeds the Discogs cover inside the audio files of every downloaded release, then drops stray images there.
  // A release whose folder was never recorded is matched to its "Artist - Title" directory. Safe to run twice:
  // art already inside a file is left alone.
  app.post("/api/library/covers", async (_request, reply) => {
    try {
      return await fillMissingCovers(db, { libraryDir: runtimeConfig().libraryDir });
    } catch (error) {
      return reply.code(503).send({ error: apiErrorOf(error, "Could not finish the cover pass.") });
    }
  });

  // Progress of that pass, so Settings can show a bar instead of a button that sits there.
  app.get("/api/library/covers", async () => readCoverProgress());

  app.post("/api/library/tags", async (_request, reply) => {
    try {
      return await fillMissingTags(db, {
        libraryDir: runtimeConfig().libraryDir,
        discogsClient: options.discogsClient ?? null,
      });
    } catch (error) {
      return reply.code(503).send({ error: apiErrorOf(error, "Could not finish the tag pass.") });
    }
  });

  app.get("/api/library/tags", async () => readTagProgress());

  app.put("/api/settings", async (request, reply) => {
    const body = (request.body ?? {}) as {
      mode?: unknown;
      catalogSignal?: unknown;
      pageSize?: unknown;
      tierOrder?: unknown;
      floorTier?: unknown;
      autoRetry?: unknown;
      diskSpace?: unknown;
      batchSize?: unknown;
      searchTimeoutMs?: unknown;
      libraryDir?: unknown;
      downloadsDir?: unknown;
      incompleteDir?: unknown;
      discogs?: unknown;
      transfers?: unknown;
      searchTuning?: unknown;
    };
    const patch: Partial<MatchSettings> = {};
    let pageSize: PageSize | undefined;
    let autoRetry: Partial<AutoRetrySettings> | undefined;
    let diskSpace: Partial<DiskSpaceSettings> | undefined;
    if (body.mode !== undefined) {
      if (body.mode !== "strict" && body.mode !== "loose") {
        return reply.code(400).send({ error: API_ERROR.invalidMatchMode });
      }
      patch.mode = body.mode;
    }
    if (body.catalogSignal !== undefined) {
      if (typeof body.catalogSignal !== "boolean") {
        return reply.code(400).send({ error: API_ERROR.invalidCatalogSignal });
      }
      patch.catalogSignal = body.catalogSignal;
    }
    if (body.tierOrder !== undefined) {
      if (!isTierOrder(body.tierOrder)) {
        return reply.code(400).send({ error: API_ERROR.invalidTierOrder });
      }
      patch.tierOrder = body.tierOrder;
    }
    if (body.floorTier !== undefined) {
      // Null turns the flag off.
      if (body.floorTier !== null && !isQualityTier(body.floorTier)) {
        return reply.code(400).send({ error: API_ERROR.invalidQualityTier });
      }
      patch.floorTier = body.floorTier as QualityTier | null;
    }
    if (body.pageSize !== undefined) {
      if (!isPageSize(body.pageSize)) {
        return reply.code(400).send({ error: API_ERROR.pageSizeInvalid(PAGE_SIZES) });
      }
      pageSize = body.pageSize;
    }
    if (body.autoRetry !== undefined) {
      const raw = body.autoRetry;
      if (typeof raw !== "object" || raw === null) {
        return reply.code(400).send({ error: API_ERROR.invalidAutoRetryShape });
      }
      const { enabled, minutes, escalateOnExhaust, maxAttempts } = raw as {
        enabled?: unknown;
        minutes?: unknown;
        escalateOnExhaust?: unknown;
        maxAttempts?: unknown;
      };
      if (enabled !== undefined && typeof enabled !== "boolean") {
        return reply.code(400).send({ error: API_ERROR.invalidAutoRetryEnabled });
      }
      if (minutes !== undefined && !isAutoRetryMinutes(minutes)) {
        return reply
          .code(400)
          .send({ error: API_ERROR.autoRetryMinutesInvalid(MIN_AUTO_RETRY_MINUTES, MAX_AUTO_RETRY_MINUTES) });
      }
      if (escalateOnExhaust !== undefined && typeof escalateOnExhaust !== "boolean") {
        return reply.code(400).send({ error: API_ERROR.invalidAutoRetryEnabled });
      }
      if (
        maxAttempts !== undefined &&
        (typeof maxAttempts !== "number" ||
          !Number.isInteger(maxAttempts) ||
          maxAttempts < MIN_MAX_AUTO_RETRY_ATTEMPTS ||
          maxAttempts > MAX_MAX_AUTO_RETRY_ATTEMPTS)
      ) {
        return reply
          .code(400)
          .send({
            error: `maxAttempts must be an integer from ${MIN_MAX_AUTO_RETRY_ATTEMPTS} to ${MAX_MAX_AUTO_RETRY_ATTEMPTS}.`,
          });
      }
      autoRetry = {
        enabled: enabled as boolean | undefined,
        minutes: minutes as number | undefined,
        escalateOnExhaust: escalateOnExhaust as boolean | undefined,
        maxAttempts: maxAttempts as number | undefined,
      };
    }
    if (body.transfers !== undefined) {
      const raw = body.transfers;
      if (typeof raw !== "object" || raw === null) {
        return reply.code(400).send({ error: API_ERROR.invalidTransferSettingsShape });
      }
      const { stallMinutes, queueWaitMinutes, offlineSkipMinutes } = raw as {
        stallMinutes?: unknown;
        queueWaitMinutes?: unknown;
        offlineSkipMinutes?: unknown;
      };
      try {
        saveTransferSettings(db, {
          stallMinutes: stallMinutes as number | undefined,
          queueWaitMinutes: queueWaitMinutes as number | undefined,
        });
        if (offlineSkipMinutes !== undefined) {
          saveOfflineSkipMinutes(db, offlineSkipMinutes as number);
        }
      } catch (error) {
        return reply.code(400).send({ error: apiErrorOf(error, "That transfer setting could not be saved.") });
      }
    }
    if (body.searchTuning !== undefined) {
      const raw = body.searchTuning;
      if (typeof raw !== "object" || raw === null) {
        return reply.code(400).send({ error: API_ERROR.invalidSearchTuningShape });
      }
      const { responseLimit, fileLimit } = raw as { responseLimit?: unknown; fileLimit?: unknown };
      try {
        saveSearchTuningSettings(db, {
          responseLimit: responseLimit as number | undefined,
          fileLimit: fileLimit as number | undefined,
        });
      } catch (error) {
        return reply.code(400).send({ error: apiErrorOf(error, "That search setting could not be saved.") });
      }
    }
    if (body.diskSpace !== undefined) {
      const raw = body.diskSpace;
      if (typeof raw !== "object" || raw === null) {
        return reply.code(400).send({ error: API_ERROR.invalidDiskGuardShape });
      }
      const { enabled, minFreeGb } = raw as { enabled?: unknown; minFreeGb?: unknown };
      if (enabled !== undefined && typeof enabled !== "boolean") {
        return reply.code(400).send({ error: API_ERROR.invalidDiskGuardEnabled });
      }
      if (minFreeGb !== undefined && !isMinFreeGb(minFreeGb)) {
        return reply
          .code(400)
          .send({ error: API_ERROR.diskReserveInvalid(MIN_FREE_DISK_GB, MAX_FREE_DISK_GB) });
      }
      diskSpace = { enabled: enabled as boolean | undefined, minFreeGb: minFreeGb as number | undefined };
    }
    saveMatchSettings(db, patch);
    // The floor and tier order shape the cached waiting-lane ranking, and saving settings does not emit a change.
    clearCachedReads();
    if (pageSize !== undefined) savePageSize(db, pageSize);
    if (autoRetry !== undefined) saveAutoRetrySettings(db, autoRetry);
    if (diskSpace !== undefined) saveDiskSpaceSettings(db, diskSpace);

    // Numbers and folders validated in one place, so a bad value is rejected before it is stored.
    let runtimePatch: RuntimePatch = {};
    if (body.batchSize !== undefined) runtimePatch.batchSize = body.batchSize as number;
    if (body.searchTimeoutMs !== undefined) runtimePatch.searchTimeoutMs = body.searchTimeoutMs as number;
    if (body.libraryDir !== undefined) {
      if (typeof body.libraryDir !== "string") {
        return reply.code(400).send({ error: API_ERROR.invalidLibraryFolder });
      }
      runtimePatch.libraryDir = body.libraryDir;
    }
    if (body.discogs !== undefined) {
      if (body.discogs === null) {
        runtimePatch.discogs = null;
      } else {
        const raw = body.discogs as { username?: unknown; token?: unknown };
        if (typeof raw.username !== "string" || typeof raw.token !== "string") {
          return reply.code(400).send({ error: API_ERROR.discogsCredentialsShape });
        }
        if (raw.username.trim() === "" || raw.token.trim() === "") {
          return reply.code(400).send({ error: "Both a Discogs username and token are required." });
        }
        runtimePatch.discogs = { username: raw.username, token: raw.token };
      }
    }
    try {
      saveRuntimeSettings(db, runtimePatch);
    } catch (error) {
      return reply.code(400).send({ error: apiErrorOf(error, "That setting could not be saved.") });
    }
    const slskdDirs: { downloadsDir?: string; incompleteDir?: string } = {};
    if (body.downloadsDir !== undefined) {
      if (typeof body.downloadsDir !== "string") {
        return reply.code(400).send({ error: API_ERROR.invalidDownloadsFolder });
      }
      slskdDirs.downloadsDir = body.downloadsDir;
    }
    if (body.incompleteDir !== undefined) {
      if (typeof body.incompleteDir !== "string") {
        return reply.code(400).send({ error: API_ERROR.invalidIncompleteFolder });
      }
      slskdDirs.incompleteDir = body.incompleteDir;
    }
    if (slskdDirs.downloadsDir !== undefined || slskdDirs.incompleteDir !== undefined) {
      try {
        patchSlskdHostDirs(envDir, slskdDirs);
      } catch (error) {
        return reply.code(400).send({ error: apiErrorOf(error, "Those folders could not be saved.") });
      }
    }
    return readSettings();
  });

  // --- Setup wizard. Only reachable from this machine: it writes a file and can start Docker. ---
  const isLoopback = (address: string | undefined): boolean =>
    address !== undefined &&
    (address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1" || address.startsWith("127."));

  // Every setup route needs this, and the 403 body is the same, so it lives in one place.
  const rejectRemote = (request: { ip: string | undefined }, reply: FastifyReply): FastifyReply | null =>
    isLoopback(request.ip) ? null : reply.code(403).send({ error: "Setup is only available from this machine." });

  app.get("/api/onboarding", async (request, reply) => {
    const denied = rejectRemote(request, reply);
    if (denied !== null) return denied;
    return readOnboardingState(db, repoRoot, { base: options.config });
  });

  // Docker, its daemon, and the slskd image, each with a link when something is missing. Read before the
  // wizard asks anything, so a missing prerequisite is not discovered after both passwords are typed.
  // The image download starts inside this read, so the first response already reports it moving.
  app.get("/api/onboarding/prerequisites", async (request, reply) => {
    const denied = rejectRemote(request, reply);
    if (denied !== null) return denied;
    // Nothing to check: Soulseek runs as the binary the app ships, and the live-update store is the app's own
    // SQLite file. The route stays so an older browser bundle does not break against this server.
    return { ok: true, checks: [] };
  });

  // Opens the native folder dialog on the machine running this app, and returns what was picked.
  // The request stays open while the dialog does, which is why the client does not time it out.
  app.post("/api/onboarding/pick-folder", async (request, reply) => {
    const denied = rejectRemote(request, reply);
    if (denied !== null) return denied;
    const body = (request.body ?? {}) as { startDir?: unknown };
    const start = typeof body.startDir === "string" && body.startDir.trim() !== "" ? body.startDir.trim() : homedir();
    return pickFolder(start);
  });

  app.post("/api/onboarding", async (request, reply) => {
    const denied = rejectRemote(request, reply);
    if (denied !== null) return denied;
    const body = (request.body ?? {}) as Partial<Record<keyof SetupInput, unknown>>;
    const stringField = (key: keyof SetupInput): string =>
      typeof body[key] === "string" ? (body[key] as string) : "";
    const setup: SetupInput = {
      downloadsDir: stringField("downloadsDir"),
      incompleteDir: stringField("incompleteDir"),
      libraryDir: stringField("libraryDir"),
      soulseekUsername: stringField("soulseekUsername"),
      soulseekPassword: stringField("soulseekPassword"),
      discogs: null,
      confirmReplace: body.confirmReplace === true,
    };
    // The last step's choices. Dropped silently before this, so the wizard's quality floor never reached the database.
    const preferences = body.preferences as { floorTier?: unknown; syncDiscogsNow?: unknown; minFreeDiskGb?: unknown } | undefined;
    if (preferences !== undefined && preferences !== null) {
      if (typeof preferences !== "object") {
        return reply.code(400).send({ error: API_ERROR.invalidSetupPreferences });
      }
      if (preferences.floorTier !== undefined && preferences.floorTier !== null && !isQualityTier(preferences.floorTier)) {
        return reply.code(400).send({ error: API_ERROR.invalidQualityTier });
      }
      if (preferences.minFreeDiskGb !== undefined && !isMinFreeGb(preferences.minFreeDiskGb)) {
        return reply
          .code(400)
          .send({ error: API_ERROR.diskReserveInvalid(MIN_FREE_DISK_GB, MAX_FREE_DISK_GB) });
      }
      setup.preferences = {
        floorTier: (preferences.floorTier ?? null) as QualityTier | null,
        syncDiscogsNow: preferences.syncDiscogsNow === true,
        minFreeDiskGb: preferences.minFreeDiskGb as number | undefined,
      };
    }
    const discogs = body.discogs as { username?: unknown; token?: unknown } | null | undefined;
    if (discogs !== null && discogs !== undefined) {
      if (typeof discogs.username !== "string" || typeof discogs.token !== "string") {
        return reply.code(400).send({ error: API_ERROR.discogsCredentialsShape });
      }
      setup.discogs =
        discogs.username.trim() === "" || discogs.token.trim() === ""
          ? null
          : { username: discogs.username, token: discogs.token };
    }
    try {
      return await applySetup(db, setup, { repoRoot, dataDir: envDir });
    } catch (error) {
      return reply.code(400).send({ error: apiErrorOf(error, "Setup failed.") });
    }
  });

  // Re-checks an existing install after the user fixes a credential or the router.
  app.post("/api/onboarding/check", async (request, reply) => {
    const denied = rejectRemote(request, reply);
    if (denied !== null) return denied;
    const runtime = runtimeConfig();
    return buildSetupStatus({
      db,
      config: runtime,
      envDirs: readHostDirsFromEnv(envDir),
    });
  });

  app.get("/api/soulseek/sign-in", async (request, reply) => {
    const denied = rejectRemote(request, reply);
    if (denied !== null) return denied;
    return readSoulseekSignIn(envDir);
  });

  app.patch("/api/soulseek/sign-in", async (request, reply) => {
    const denied = rejectRemote(request, reply);
    if (denied !== null) return denied;
    const body = (request.body ?? {}) as { username?: unknown; password?: unknown; confirmReplace?: unknown };
    const username = typeof body.username === "string" ? body.username : "";
    const password = typeof body.password === "string" ? body.password : "";
    try {
      patchSoulseekSignIn(envDir, { username, password, confirmReplace: body.confirmReplace === true });
      return { ok: true as const };
    } catch (error) {
      return reply.code(400).send({ error: apiErrorOf(error, "Could not save Soulseek sign-in.") });
    }
  });

  app.get("/api/slskd/log", async (request, reply) => {
    const denied = rejectRemote(request, reply);
    if (denied !== null) return denied;
    const query = request.query as { lines?: unknown };
    const rawLines = typeof query.lines === "string" ? Number(query.lines) : 80;
    const lines = Number.isFinite(rawLines) ? Math.min(200, Math.max(1, Math.floor(rawLines))) : 80;
    const runtimeDir = slskdHostDataDir(process.env);
    const excerpt = readSlskdLogExcerpt(runtimeDir, lines);
    return {
      excerpt: excerpt ?? "",
      path: slskdLogPath(process.env),
      found: excerpt !== null && excerpt.trim() !== "",
    };
  });

  app.get("/api/server/log", async (request, reply) => {
    const denied = rejectRemote(request, reply);
    if (denied !== null) return denied;
    const query = request.query as { lines?: unknown };
    const rawLines = typeof query.lines === "string" ? Number(query.lines) : 80;
    const lines = Number.isFinite(rawLines) ? Math.min(200, Math.max(1, Math.floor(rawLines))) : 80;
    const excerpt = readServerLogExcerpt(process.env, { lines });
    return {
      excerpt: excerpt ?? "",
      path: serverLogPath(process.env),
      found: excerpt !== null && excerpt.trim() !== "",
    };
  });

  // Opens the folder where finished albums end up (LIBRARY_DIR) in the file manager.
  app.post("/api/library/open", async (_request, reply) => {
    const libraryDir = runtimeConfig().libraryDir;
    if (libraryDir.trim() === "") {
      return reply.code(400).send({ error: API_ERROR.libraryFolderNotSet });
    }
    // Awaited, not sync: this is a request handler, and a busy library volume would otherwise stall every
    // other request for the length of the mkdir.
    await mkdir(libraryDir, { recursive: true });
    (options.openFolder ?? openFolder)(libraryDir);
    return { ok: true };
  });

  // Opens the folder one downloaded release was moved into.
  app.post("/api/releases/:id/open", async (request, reply) => {
    const releaseId = parsePositiveIntParam((request.params as { id: string }).id);
    if (releaseId === null) {
      return reply.code(400).send({ error: API_ERROR.releaseNotFound });
    }
    const row = db.prepare("SELECT library_path FROM releases WHERE release_id = ?").get(releaseId) as
      | { library_path: string | null }
      | undefined;
    if (row === undefined) {
      return reply.code(404).send({ error: API_ERROR.releaseNotFound });
    }
    if (row.library_path === null || !(await pathExistsAsync(row.library_path))) {
      return reply.code(404).send({ error: API_ERROR.releaseFolderMissing });
    }
    (options.openFolder ?? openFolder)(row.library_path);
    return { ok: true };
  });

  app.get("/api/inbox/counts", async () => {
    const offlinePeers = new Set(await (options.clock?.skippedUsernames() ?? []));
    return inboxCounts(db, offlinePeers);
  });

  app.get("/api/config", async () => {
    const runtime = runtimeConfig();
    return {
      batchSize: runtime.batchSize,
      searchConcurrency: runtime.searchConcurrency,
      pageSize: loadPageSize(db),
      // The resolution modal only offers to fetch a tracklist when Discogs can answer.
      discogsConfigured: runtime.discogs !== null,
      autoHunt: options.autoHunt?.snapshot() ?? null,
    };
  });

  app.get("/api/releases", async (request, reply) => {
    const query = request.query as Record<string, unknown>;

    const statusParam = query["status"];
    let status: ReleaseStatus | undefined;
    if (statusParam !== undefined && statusParam !== "") {
      if (typeof statusParam !== "string" || !isReleaseStatus(statusParam)) {
        return reply.code(400).send({ error: API_ERROR.invalidStatusFilter });
      }
      status = statusParam;
    }

    const searchParam = query["q"];
    if (searchParam !== undefined && (typeof searchParam !== "string" || searchParam.length > MAX_SEARCH_LENGTH)) {
      return reply.code(400).send({ error: API_ERROR.searchTooLong(MAX_SEARCH_LENGTH) });
    }

    const decades = parseDecades(query["decades"]);
    if (decades === null) {
      return reply.code(400).send({ error: API_ERROR.invalidBatchFilter });
    }

  const genres = parseTagFilter(query["genres"]);
  if (genres === null) {
    return reply.code(400).send({ error: API_ERROR.invalidBatchFilter });
  }

  const styles = parseTagFilter(query["styles"]);
  if (styles === null) {
    return reply.code(400).send({ error: API_ERROR.invalidBatchFilter });
  }
    const sortParam = query["sort"];
    if (sortParam !== undefined && sortParam !== "" && !isSortKey(sortParam)) {
      return reply.code(400).send({ error: API_ERROR.invalidListSort });
    }
    const sort = isSortKey(sortParam) ? sortParam : undefined;

    const letterParam = query["letter"];
    let letter: string | undefined;
    if (letterParam !== undefined && letterParam !== "") {
      if (typeof letterParam !== "string" || !/^[A-Za-z#]$/.test(letterParam)) {
        return reply.code(400).send({ error: API_ERROR.invalidListLetter });
      }
      letter = letterParam.toUpperCase();
    }

    const statusesParam = query["statuses"];
    let statuses: ReleaseStatus[] | undefined;
    if (statusesParam !== undefined && statusesParam !== "") {
      const tokens = typeof statusesParam === "string" ? statusesParam.split(",") : [];
      if (tokens.length === 0 || !tokens.every((token) => isReleaseStatus(token))) {
        return reply.code(400).send({ error: API_ERROR.invalidStatusFilter });
      }
      statuses = tokens as ReleaseStatus[];
    }

    const limit = parseIntParam(query["limit"], DEFAULT_PAGE_SIZE, 1, MAX_PAGE_SIZE);
    const offset = parseIntParam(query["offset"], 0, 0, Number.MAX_SAFE_INTEGER);
    if (limit === null || offset === null) {
      return reply.code(400).send({ error: API_ERROR.invalidBatchFilter });
    }

    const includeFacets = query["facets"] !== "0";
    const facetSummary = query["facetSummary"] === "1";
    const huntQueue = query["huntQueue"] === "1" || query["huntQueue"] === "true";
    // ?coverage=short narrows the Collection to albums on disk that are short of their stored tracklist. Anything
    // else is ignored rather than erroring, the same way an unknown URL value is dropped on the browser side.
    const shortAlbumsOnly = query["coverage"] === "short";
    // The tab's count is asked for only when the browser wants it (?shortCount=1), because computing it costs a
    // full coverage pass and the list is re-read on every filter change.
    const includeShortCount = query["shortCount"] === "1";
    // ?wantlist=1 lists the Discogs wantlist instead of the collection. It replaces the scope rather than widening
    // it, and leaves every collection count untouched (KTD3, R11).
    const wantlist = query["wantlist"] === "1" || query["wantlist"] === "true";

    const laneParam = query["lane"];
    let lane: InboxLane | undefined;
    if (laneParam !== undefined && laneParam !== "") {
      if (typeof laneParam !== "string" || !isInboxLaneName(laneParam)) {
        return reply.code(400).send({ error: API_ERROR.invalidLaneFilter });
      }
      lane = laneParam;
    }

    if (facetSummary) {
      if (lane !== undefined || huntQueue) {
        return reply.code(400).send({ error: API_ERROR.invalidBatchFilter });
      }
      return listFacetSummary(db, {
        ...(status !== undefined ? { status } : {}),
        ...(statuses !== undefined ? { statuses } : {}),
        ...(typeof searchParam === "string" ? { q: searchParam } : {}),
        ...(letter !== undefined ? { letter } : {}),
        decades,
        genres,
        styles,
        ...(wantlist ? { wantlist: true } : {}),
        limit: 1,
        offset: 0,
        includeFacets: true,
      });
    }

    const listQuery = {
      ...(status !== undefined ? { status } : {}),
      ...(statuses !== undefined ? { statuses } : {}),
      ...(typeof searchParam === "string" ? { q: searchParam } : {}),
      ...(letter !== undefined ? { letter } : {}),
      ...(sort !== undefined ? { sort } : {}),
      ...(wantlist ? { wantlist: true } : {}),
      decades,
      genres,
      styles,
      limit,
      offset,
      includeFacets,
      ...(lane !== undefined ? { lane } : {}),
      ...(huntQueue ? { huntQueue: true } : {}),
      ...(shortAlbumsOnly ? { shortAlbumsOnly: true } : {}),
      ...(includeShortCount ? { includeShortCount: true } : {}),
    };
    const needsLiveDownloads = listReleasesNeedsLiveDownloads(listQuery);
    const liveScope = needsLiveDownloads ? { releaseIds: releaseIdsForListPage(db, listQuery) } : undefined;
    // The page ids are compared against the page, not joined: a join here let the planner walk `releases` row by row
    // for a 100-id page, and the read answered in ~500 ms from one client while staying flat under plain curl.
    // A hundred integers is far cheaper to match in memory, and this probe runs on every list read.
    const pageNeedsRedisLiveDownloads = ((): boolean => {
      if (!needsLiveDownloads || liveScope === undefined || liveScope.releaseIds.length === 0) return false;
      const liveRows = db
        .prepare("SELECT release_id FROM releases WHERE status IN ('queued', 'downloading')")
        .all() as { release_id: number }[];
      const wanted = new Set(liveScope.releaseIds);
      return liveRows.some((row) => wanted.has(row.release_id));
    })();
    const [telemetry, offlinePeersList] = needsLiveDownloads
      ? await Promise.all([
          pageNeedsRedisLiveDownloads
            ? readPendingTelemetry(db, options.telemetry, liveScope)
            : Promise.resolve(new Map<number, Telemetry>()),
          options.clock?.skippedUsernames() ?? Promise.resolve([]),
        ])
      : [new Map<number, Telemetry>(), [] as string[]];
    const offlinePeers = new Set(offlinePeersList);
    const movesOn =
      pageNeedsRedisLiveDownloads && liveScope !== undefined
        ? await movesOnByDownload(db, options.clock, telemetry, liveScope)
        : new Map();
    const result = listReleases(db, listQuery, telemetry, movesOn, offlinePeers);
    // A row the peer median flagged as short cannot be settled without the release's own track count. Fetch those
    // once, in the background; each one emits a release change, so the row corrects itself without a reload. The
    // route stays as fast as its read, and Discogs is only asked about releases a search already found candidates for.
    const client = options.discogsClient ?? null;
    if (client !== null) fetchTracklistsInBackground(db, client, result.missingTracklists);
    const { missingTracklists: _missing, ...page } = result;
    // The scope switch renders next to the record total on the library list, which is the only place it appears.
    // A lane read has no use for it and pays nothing.
    const body =
      lane === undefined && !huntQueue && result.wantlistCounts === undefined
        ? { ...page, wantlistTotal: result.wantlistTotal ?? countWantlist(db), wantlistCounts: wantlistStatusCounts(db) }
        : page;
    // The shell re-reads what it shows after every live change, and its rows carry live progress, so most of those
    // reads return the same bytes. An ETag over the page lets it ask "still the same?" and get a 304 with no body.
    // Only the list's own content is fingerprinted — not telemetry, which changes on every poll tick — so a tab on a
    // quiet page stops paying 100 KB per refresh, while a real status change still busts the tag.
    const etag = `"${createHash("sha1").update(JSON.stringify(body.items)).update(JSON.stringify(body.counts)).digest("base64url").slice(0, 22)}"`;
    reply.header("ETag", etag);
    if (request.headers["if-none-match"] === etag) return reply.code(304).send();
    return body;
  });

  // What the resolution modal shows: the top candidates of the latest search, each against the release
  // tracklist. Reads what is stored, never calls Discogs, so it is safe to open on every click.
  app.get("/api/releases/:id/resolution", async (request, reply) => {
    const releaseId = parsePositiveIntParam((request.params as { id: string }).id);
    if (releaseId === null) {
      return reply.code(400).send({ error: API_ERROR.releaseNotFound });
    }
    const resolution = getResolution(db, releaseId);
    if (resolution === null) {
      return reply.code(404).send({ error: API_ERROR.releaseNotFound });
    }
    return resolution;
  });

// Fetches the tracklist of a release the browser is about to open, so the panel has it on the first paint instead of
// after a reload. Stored copies cost nothing; a release Discogs has no tracklist for stores "[]" and is not asked twice.
app.post("/api/releases/:id/tracklist", async (request, reply) => {
    const client = options.discogsClient ?? null;
    if (client === null) {
      return reply.code(503).send({ error: API_ERROR.discogsNotConfigured });
    }
    const releaseId = parsePositiveIntParam((request.params as { id: string }).id);
    if (releaseId === null) {
      return reply.code(400).send({ error: API_ERROR.releaseNotFound });
    }
    const exists = db.prepare("SELECT 1 AS found FROM releases WHERE release_id = ?").get(releaseId);
    if (exists === undefined) {
      return reply.code(404).send({ error: API_ERROR.releaseNotFound });
    }
    try {
      await resolveTracklist(db, client, releaseId);
    } catch (error) {
      if (error instanceof DiscogsError) {
        // A release Discogs does not know is the user's problem to see, not a server error.
        return reply.code(error.status === 404 ? 404 : 502).send({ error: apiErrorOf(error, API_ERROR.discogsUnavailable) });
      }
      throw error;
    }
    return getResolution(db, releaseId);
  });

  // Fills genres, styles and covers from Discogs. Only touches rows that already exist.
  app.post("/api/discogs/enrich", async (_request, reply) => {
    const client = options.discogsClient ?? null;
    if (client === null) {
      return reply.code(503).send({ error: API_ERROR.discogsNotConfigured });
    }
    try {
      return await enrichReleases(db, { client });
    } catch (error) {
      if (error instanceof DiscogsError) {
        return reply.code(error.status === 401 ? 400 : 502).send({ error: apiErrorOf(error, API_ERROR.discogsUnavailable) });
      }
      throw error;
    }
  });

  // Adds releases Discogs has and the database does not. Never removes one.
  // `{ full: true }` walks every page, for a record added long ago that the newest-first walk would never reach.
  // The wantlist syncs in the same call, after the collection, so one button keeps both in step (R5).
  app.post("/api/discogs/sync", async (request, reply) => {
    const client = options.discogsClient ?? null;
    if (client === null) {
      return reply.code(503).send({ error: API_ERROR.discogsNotConfigured });
    }
    const full = (request.body as { full?: unknown } | null)?.full === true;
    try {
      const summary = await syncCollection(db, { client, full });
      // A want row with no tracklist cannot be settled or resolved. Fetching 800 of them inside the sync would take
      // a quarter of an hour at Discogs' 60 requests a minute, so a capped batch goes in the background and the
      // next sync takes the next batch. Each arrival emits its own release change (KTD7).
      const missing = summary.wantlist?.withoutTracklist ?? [];
      if (missing.length > 0) fetchTracklistsInBackground(db, client, missing.slice(0, WANTLIST_TRACKLIST_BATCH));
      return summary;
    } catch (error) {
      if (error instanceof DiscogsError) {
        return reply.code(error.status === 401 ? 400 : 502).send({ error: apiErrorOf(error, API_ERROR.discogsUnavailable) });
      }
      throw error;
    }
  });

  // Fetches the tracklist of every release that never got one, in the background, capped per run so a shelf of
  // thousands does not spend an hour of Discogs requests in one click. Each arrival emits its own release change,
  // so rows correct themselves without a reload. A second call picks up where the first stopped.
  app.post("/api/discogs/tracklists", async (_request, reply) => {
    const client = options.discogsClient ?? null;
    if (client === null) {
      return reply.code(503).send({ error: API_ERROR.discogsNotConfigured });
    }
    const missing = releasesWithoutTracklist(db);
    if (missing.length === 0) return { started: 0, remaining: 0, alreadyRunning: false };
    const batch = missing.slice(0, TRACKLIST_BACKFILL_BATCH);
    const busy = backfillRunningNow();
    if (!busy) fetchTracklistsInBackground(db, client, batch);
    // `remaining` is what is still unasked, which only shrinks as the running batch commits. A second click while
    // one runs starts nothing: two streams against Discogs' minute budget trip 429 and stall both.
    return { started: busy ? 0 : batch.length, remaining: missing.length, alreadyRunning: busy };
  });

  // Takes a record off the wantlist, locally. Discogs is not written to, so the next sync restores the flag until
  // it is removed there; the activity line says so (KTD8).
  app.delete("/api/releases/:id/wantlist", async (request, reply) => {
    const releaseId = parsePositiveIntParam((request.params as { id: string }).id);
    if (releaseId === null) {
      return reply.code(400).send({ error: API_ERROR.releaseNotFound });
    }
    if (!removeWant(db, releaseId)) {
      return reply.code(404).send({ error: API_ERROR.releaseNotFound });
    }
    logActivity(db, {
      level: "info",
      scope: "system",
      releaseId,
      message: "Removed from the wantlist here. Discogs still lists it until you remove it there.",
    });
    return { ok: true };
  });

  app.post("/api/imports", async (request, reply) => {
    const text = typeof request.body === "string" ? request.body : "";
    if (text.trim() === "") {
      return reply.code(400).send({ error: "Empty body. Send the CSV as text/csv." });
    }
    const filename = String(request.headers["x-filename"] ?? "upload.csv");
    try {
      return importCollection(db, {
        filename,
        text,
        importedAt: new Date().toISOString(),
      });
    } catch (error) {
      if (error instanceof CollectionCsvError) {
        return reply.code(400).send({ error: apiErrorOf(error, "Could not read that file.") });
      }
      throw error;
    }
  });

  if (options.webDistDir !== undefined && existsSync(options.webDistDir)) {
    app.register(fastifyStatic, { root: options.webDistDir, prefix: "/" });
    // Single-page app: unknown non-API paths serve index.html.
    app.setNotFoundHandler(async (request, reply) => {
      if (request.method === "GET" && !request.url.startsWith("/api/")) {
        return reply.sendFile("index.html");
      }
      return reply.code(404).send({ error: "Not found" });
    });
  }

  return app;
};
