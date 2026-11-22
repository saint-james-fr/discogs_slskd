import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { buildApp } from "./app.ts";
import { createBulkWorkRunner, recoverInterruptedBulkWork } from "./bulk/bulk-work-runner.ts";
import { createBatchRunner, recoverInterruptedWork } from "./batches/batch-runner.ts";
import { loadConfig } from "./config.ts";
import { envFilePath } from "./paths.ts";
import { openDatabase } from "./db/database.ts";
import { runDeferredSchemaRepairs } from "./db/schema.ts";
import { createClockStore, startClockTicks } from "./downloads/clock-store.ts";
import { createDownloadService, startDownloadPolling } from "./downloads/download-service.ts";
import { createTelemetryStore } from "./downloads/telemetry-store.ts";
import { emitChange, setChangePublisher } from "./live/events.ts";
import { registerLiveSocket } from "./live/socket.ts";
import { createLiveJournal } from "./live/journal.ts";
import { reportError } from "./monitor/activity-log.ts";
import type { RawRedisKeys } from "./db/redis-migration.ts";
import { readRedisState, stopRedisContainer } from "./db/redis-reader.ts";
import { runInstallMigrations } from "./migrations/runner.ts";
import { trimLogFileIfNeeded } from "./log-trim.ts";
import { installServerLogging } from "./server-log.ts";
import { dataDir, serverLogPath, slskdLogPath } from "./paths.ts";
import { createSlskdClient } from "./slskd/client.ts";
import { createDiscogsClient } from "./discogs/client.ts";
import { runPendingInitialSync } from "./discogs/startup-sync.ts";
import { finishStartup, setStartupMessage } from "./startup-status.ts";
import { loadRuntimeConfig, seedRuntimeSettings } from "./settings/runtime-settings.ts";
import { DEFAULT_SEARCH_FILE_LIMIT, DEFAULT_SEARCH_RESPONSE_LIMIT } from "./settings/search-tuning-settings.ts";
import { createAutoHuntOrchestrator } from "./auto-hunt/orchestrator.ts";
import {
  applyIncompleteGapPolicy,
  maybeAutoQueueBacklogTick,
  sweepIncompleteGapAutoQueue,
  type GapIncompletePolicyDeps,
} from "./gap-incomplete/gap-incomplete-policy.ts";
import { createGapScoutScheduler } from "./gap-scout/scheduler.ts";
import {
  finishEscalationAfterSearch,
  queueEscalationSearch,
} from "./downloads/post-retry-escalation.ts";
import { runDownloadStartupRepairs } from "./downloads/startup-repairs.ts";
import { repairLibraryRoot, reindexMissingFiles } from "./library/root-repair.ts";
import { reSearchLowQualityDaily } from "./search/re-search-low-quality.ts";

const DOWNLOAD_POLL_MS = 3_000;
// How often stale telemetry rows are dropped. A week is the Redis TTL the samples used to have.
const TELEMETRY_SWEEP_MS = 60 * 60 * 1000;
// slskd outlives dev server restarts; trim on a timer so Application Support logs do not grow without Electron.
const LOG_MAINTENANCE_MS = 30 * 60 * 1000;

if (existsSync(envFilePath())) {
  process.loadEnvFile(envFilePath());
}

installServerLogging(process.env);

const maintainDiskLogs = (): void => {
  trimLogFileIfNeeded(serverLogPath(process.env));
  trimLogFileIfNeeded(slskdLogPath(process.env));
};
maintainDiskLogs();
setInterval(maintainDiskLogs, LOG_MAINTENANCE_MS);

const baseConfig = loadConfig(process.env);

setStartupMessage("Opening library database…");
const db = openDatabase(baseConfig.dbPath);

// The live-change journal (formerly a Redis stream). Must exist before anything can emit.
const journal = createLiveJournal(db);
// A trim that a burst deferred is caught up here, so a restart cannot leave the table over its cap.
journal.trim();

const installDataDir = dataDir();
const migrationResult = await runInstallMigrations({
  phase: "server",
  dataDir: installDataDir,
  currentVersion: "",
  db,
  redisDeps: {
    readRedis: readRedisState,
    stopRedis: stopRedisContainer,
    log: (message) => reportError(db, { scope: "system", message }),
  },
  log: (message) => reportError(db, { scope: "system", message }),
});
if (!migrationResult.ok) {
  reportError(db, {
    scope: "system",
    message: "Install migration did not finish",
    error: migrationResult.message,
  });
}
let resyncBrowsers = (): void => {};
// Every emit writes a journal row and broadcasts it. A failed write tells the browsers to refetch instead, which is
// what the Redis path did when a publish failed.
setChangePublisher(async (change) => {
  const before = journal.newestId();
  const id = journal.publish(change);
  if (id === "0" && before !== "0") resyncBrowsers();
});

// Offline peer clock (KTD1). It counts only while this process runs.
const clock = createClockStore({
  db,
  now: () => Date.now(),
  startedAt: Date.now(),
  // A store outage is a real incident, not a debug message: it belongs in the log the Doctor reads.
  log: (message) => reportError(db, { scope: "system", message }),
});
startClockTicks(clock);
// Live download progress (KTD5). In the database, so it survives a restart of this process.
const telemetry = createTelemetryStore({
  db,
  log: (message) => reportError(db, { scope: "system", message }),
});

setStartupMessage("Starting web API…");
// .env is the seed, the database wins from the first boot on. Values stored by the setup wizard land here.
seedRuntimeSettings(db, baseConfig);
const config = loadRuntimeConfig(db, baseConfig);

// A library moved while the app was closed leaves every stored path on the old root. Reattaching them here, before
// any service reads a path, is what keeps a moved library from looking empty (and re-downloaded from scratch).
setStartupMessage("Checking library paths…");
repairLibraryRoot(db, config.libraryDir);
// After the repoint: a release whose folder was just reattached must be looked at in its new location.
reindexMissingFiles(db, config.libraryDir);

const slskdClient = config.slskd
  ? createSlskdClient({ baseUrl: config.slskd.baseUrl, apiKey: config.slskd.apiKey })
  : null;

let batchRunner: ReturnType<typeof createBatchRunner> | null = null;
let bulkWorkRunner: ReturnType<typeof createBulkWorkRunner> | null = null;
let autoHunt: ReturnType<typeof createAutoHuntOrchestrator> | null = null;
let gapScoutScheduler: ReturnType<typeof createGapScoutScheduler> | null = null;

const downloadDeps = slskdClient
  ? {
      db,
      client: slskdClient,
      clock,
      telemetry,
      downloadsDir: config.downloadsDir,
      incompleteDir: config.incompleteDir,
      libraryDir: config.libraryDir,
    }
  : null;

let discogsClient: ReturnType<typeof createDiscogsClient> | null = null;

const downloadService = downloadDeps
  ? createDownloadService(downloadDeps, {
      onAutoRetryExhausted: async (releaseId) => {
        if (batchRunner !== null) await queueEscalationSearch(db, batchRunner, releaseId, discogsClient);
      },
    })
  : null;

const gapIncompletePolicyDeps = (): GapIncompletePolicyDeps => ({
  db,
  queueGap: downloadService ? (releaseId, request) => downloadService.queueGap(releaseId, request) : null,
  volumePaths: {
    downloadsDir: config.downloadsDir,
    libraryDir: config.libraryDir,
    incompleteDir: config.incompleteDir,
  },
});

autoHunt = slskdClient
  ? createAutoHuntOrchestrator({
      db,
      getRunner: () => batchRunner,
      getDownloads: () => downloadService,
      dirs: { downloadsDir: config.downloadsDir, libraryDir: config.libraryDir },
      incompleteDir: config.incompleteDir,
    })
  : null;

batchRunner = slskdClient
  ? createBatchRunner({
      db,
      batchSize: config.batchSize,
      concurrency: config.searchConcurrency,
      onBatchCompleted: () => {
        autoHunt?.maybeSweepDownloads();
        autoHunt?.maybeTopUpHunts();
        gapScoutScheduler?.maybeIdleTick();
        void maybeAutoQueueBacklogTick(gapIncompletePolicyDeps());
      },
      search: {
        client: slskdClient,
        searchTimeoutMs: config.searchTimeoutMs,
        responseLimit: DEFAULT_SEARCH_RESPONSE_LIMIT,
        fileLimit: DEFAULT_SEARCH_FILE_LIMIT,
        pollIntervalMs: 1_000,
        clock,
        afterReleaseSearch: downloadDeps
          ? async (releaseId, status) => {
              await finishEscalationAfterSearch(downloadDeps, releaseId, status);
              autoHunt?.onReleaseSearchSettled(releaseId, status);
              await applyIncompleteGapPolicy(gapIncompletePolicyDeps(), releaseId);
            }
          : undefined,
      },
    })
  : null;

gapScoutScheduler =
  batchRunner !== null
    ? createGapScoutScheduler({
        db,
        getRunner: () => batchRunner,
      })
    : null;

discogsClient = config.discogs === null ? null : createDiscogsClient(config.discogs);

bulkWorkRunner =
  batchRunner !== null && downloadService !== null
    ? createBulkWorkRunner({
        db,
        downloads: downloadService,
        batchRunner,
        searchSummary: () => batchRunner!.summary(),
        paceMs: Number(process.env["BULK_PACE_MS"]) || undefined,
        discogsClient,
      })
    : null;
const webDistDir =
  process.env["DARKSOULSEEK_WEB"]?.trim() || fileURLToPath(new URL("../dist/web", import.meta.url));
// Null when either DISCOGS_USERNAME or DISCOGS_TOKEN is missing, so enrichment and sync answer 503.
const app = buildApp(db, {
  config,
  webDistDir,
  batchRunner,
  bulkWorkRunner,
  downloadService,
  telemetry,
  clock,
  discogsClient,
  autoHunt,
});
const live = await registerLiveSocket(app, journal);
resyncBrowsers = live.resyncAll;
// One subscription: the journal already broadcasts in-process, so there is no reader loop to start.
journal.subscribe(({ id, change }) => live.broadcast(id, change));

// Telemetry rows nobody has refreshed in a week are dropped on the same kind of timer the stream trim uses.
const telemetrySweep = setInterval(() => void telemetry.sweep(), TELEMETRY_SWEEP_MS);
telemetrySweep.unref();
void telemetry.sweep();

// Runs at most once, and only when the setup wizard asked for it. On request, not on every launch: after this,
// the collection is updated from Settings.
runPendingInitialSync(db, discogsClient);

await app.listen({ host: config.host, port: config.port });
console.log(`Listening on http://${config.host}:${config.port} (db: ${config.dbPath})`);
if (!config.slskd) {
  console.log("slskd is not configured (SLSKD_API_KEY is empty). Search and download are disabled.");
}

// Yield so the first HTML/JS requests and /api/health are not blocked by heavy SQLite repairs.
setImmediate(() => {
  void (async () => {
    try {
      // Repairs scan every candidate and block the Node thread. Finish them before we report startup done or
      // resume hunts — otherwise GET /api/releases and facet counts time out and the library shows empty tabs.
      await runDeferredSchemaRepairs(db, setStartupMessage);
      finishStartup();
      emitChange({ kind: "collection" });
      setImmediate(() => {
        void (async () => {
        try {
          recoverInterruptedWork(db);
          recoverInterruptedBulkWork(db);
          const repairs = runDownloadStartupRepairs(db);
          if (repairs.unblockedEscalations > 0) {
            console.log(
              `Cleared escalation lock on ${repairs.unblockedEscalations} release(s) that still have failed files.`,
            );
          }
          batchRunner?.resume();
          bulkWorkRunner?.resume();
          autoHunt?.onBoot();
          void sweepIncompleteGapAutoQueue(gapIncompletePolicyDeps());
          if (batchRunner) reSearchLowQualityDaily(db, batchRunner);
          if (downloadService) {
            const interrupted = await downloadService.recover();
            if (interrupted > 0) {
              console.log(`Marked ${interrupted} interrupted download(s) as failed. They can be retried.`);
            }
            startDownloadPolling(
              downloadService,
              DOWNLOAD_POLL_MS,
              (error) => {
                reportError(db, { scope: "system", message: "Download poll failed", error });
              },
              () => {
                autoHunt?.onDownloadPollTick();
                gapScoutScheduler?.maybeIdleTick();
                void maybeAutoQueueBacklogTick(gapIncompletePolicyDeps());
              },
            );
          }
          emitChange({ kind: "collection" });
        } catch (error: unknown) {
          reportError(db, { scope: "system", message: "Deferred work resume failed", error });
        }
        })();
      });
    } catch (error: unknown) {
      reportError(db, { scope: "system", message: "Deferred startup failed", error });
      finishStartup();
    }
  })();
});
