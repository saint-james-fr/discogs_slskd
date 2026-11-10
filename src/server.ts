import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { buildApp } from "./app.ts";
import { createBulkWorkRunner, recoverInterruptedBulkWork } from "./bulk/bulk-work-runner.ts";
import { createBatchRunner, recoverInterruptedWork } from "./batches/batch-runner.ts";
import { loadConfig, requireRedisUrl } from "./config.ts";
import { envFilePath } from "./paths.ts";
import { openDatabase } from "./db/database.ts";
import { runDeferredSchemaRepairs } from "./db/schema.ts";
import { createClockStore, startClockTicks } from "./downloads/clock-store.ts";
import { createDownloadService, startDownloadPolling } from "./downloads/download-service.ts";
import { createTelemetryStore } from "./downloads/telemetry-store.ts";
import { emitChange, setChangePublisher } from "./live/events.ts";
import { registerLiveSocket } from "./live/socket.ts";
import {
  createRedis,
  createStreamPublisher,
  READER_TIMEOUT_MS,
  resyncOnFailure,
  startStreamReader,
  WRITER_COMMAND_TIMEOUT_MS,
} from "./live/stream.ts";
import { createSlskdClient } from "./slskd/client.ts";
import { createDiscogsClient } from "./discogs/client.ts";
import { runPendingInitialSync } from "./discogs/startup-sync.ts";
import { finishStartup, setStartupMessage } from "./startup-status.ts";
import { loadRuntimeConfig, seedRuntimeSettings } from "./settings/runtime-settings.ts";
import { createAutoHuntOrchestrator } from "./auto-hunt/orchestrator.ts";
import { finishEscalationAfterSearch, queueEscalationSearch } from "./downloads/post-retry-escalation.ts";
import { reSearchLowQualityDaily } from "./search/re-search-low-quality.ts";

const DOWNLOAD_POLL_MS = 3_000;
// How long startup waits for Redis before carrying on. Long enough for a local connection to open, short enough that
// a laptop without the container up still boots and shows the app.
const REDIS_CONNECT_WAIT_MS = 300;

if (existsSync(envFilePath())) {
  process.loadEnvFile(envFilePath());
}

const baseConfig = loadConfig(process.env);
const redisUrl = requireRedisUrl(process.env);
// Writes and replays share one connection. The reader blocks on its own connection.
const redis = createRedis(redisUrl, WRITER_COMMAND_TIMEOUT_MS);
const streamReader = createRedis(redisUrl, READER_TIMEOUT_MS);
// Awaited briefly, so the first clock tick does not run against a connection that is still opening: with the offline
// queue off, that tick would log an outage that is not one. The wait is capped because ioredis keeps retrying rather
// than rejecting while Redis is down, and a real outage must pause the clock, not block startup.
const connectRedis = (client: typeof redis): Promise<void> =>
  Promise.race([
    client.connect().catch((error: unknown) => console.error("Redis connection failed, retrying", error)),
    new Promise<void>((resolve) => setTimeout(resolve, REDIS_CONNECT_WAIT_MS)),
  ]);
await Promise.all([connectRedis(redis), connectRedis(streamReader)]);
// Offline peer clock (KTD1). It counts only while this process runs.
const clock = createClockStore({ redis, now: () => Date.now(), startedAt: Date.now() });
startClockTicks(clock);
// Live download progress (KTD5). Kept in Redis, so it survives a restart of this process.
const telemetry = createTelemetryStore({ redis });
// The socket starts later, so resync is bound then. Until then a failed publish has no browser to tell.
let resyncBrowsers = (): void => {};
setChangePublisher(resyncOnFailure(createStreamPublisher(redis), () => resyncBrowsers()));

setStartupMessage("Opening library database…");
const db = openDatabase(baseConfig.dbPath);
setStartupMessage("Starting web API…");
// .env is the seed, the database wins from the first boot on. Values stored by the setup wizard land here.
seedRuntimeSettings(db, baseConfig);
const config = loadRuntimeConfig(db, baseConfig);

const slskdClient = config.slskd
  ? createSlskdClient({ baseUrl: config.slskd.baseUrl, apiKey: config.slskd.apiKey })
  : null;

let batchRunner: ReturnType<typeof createBatchRunner> | null = null;
let bulkWorkRunner: ReturnType<typeof createBulkWorkRunner> | null = null;
let autoHunt: ReturnType<typeof createAutoHuntOrchestrator> | null = null;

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

const downloadService = downloadDeps
  ? createDownloadService(downloadDeps, {
      onAutoRetryExhausted: (releaseId) => {
        if (batchRunner !== null) queueEscalationSearch(db, batchRunner, releaseId);
      },
    })
  : null;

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
      onBatchCompleted: () => autoHunt?.maybeTopUpHunts(),
      search: {
        client: slskdClient,
        searchTimeoutMs: config.searchTimeoutMs,
        responseLimit: 100,
        fileLimit: 10_000,
        pollIntervalMs: 1_000,
        clock,
        afterReleaseSearch: downloadDeps
          ? async (releaseId, status) => {
              await finishEscalationAfterSearch(downloadDeps, releaseId, status);
              autoHunt?.onReleaseSearchSettled(releaseId, status);
            }
          : undefined,
      },
    })
  : null;

bulkWorkRunner =
  batchRunner !== null && downloadService !== null
    ? createBulkWorkRunner({
        db,
        downloads: downloadService,
        batchRunner,
        searchSummary: () => batchRunner!.summary(),
        paceMs: Number(process.env["BULK_PACE_MS"]) || undefined,
      })
    : null;
const webDistDir =
  process.env["DARKSOULSEEK_WEB"]?.trim() || fileURLToPath(new URL("../dist/web", import.meta.url));
// Null when either DISCOGS_USERNAME or DISCOGS_TOKEN is missing, so enrichment and sync answer 503.
const discogsClient = config.discogs === null ? null : createDiscogsClient(config.discogs);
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
  redisStatus: () => (redis.status === "ready" ? "up" : "down"),
});
const live = await registerLiveSocket(app, redis);
resyncBrowsers = live.resyncAll;
startStreamReader({
  redis: streamReader,
  onChange: live.broadcast,
  onRecovered: live.resyncAll,
});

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
      setStartupMessage("Resuming searches and downloads…");
      recoverInterruptedWork(db);
      recoverInterruptedBulkWork(db);
      batchRunner?.resume();
      bulkWorkRunner?.resume();
      autoHunt?.onBoot();
      if (batchRunner) reSearchLowQualityDaily(db, batchRunner);
      if (downloadService) {
        const interrupted = downloadService.recover();
        if (interrupted > 0) {
          console.log(`Marked ${interrupted} interrupted download(s) as failed. They can be retried.`);
        }
        startDownloadPolling(downloadService, DOWNLOAD_POLL_MS, (error) => {
          console.error("Download poll failed", error);
        });
      }
      finishStartup();
      await runDeferredSchemaRepairs(db, setStartupMessage);
      emitChange({ kind: "collection" });
    } catch (error: unknown) {
      console.error("Deferred startup failed", error);
      finishStartup();
    }
  })();
});
