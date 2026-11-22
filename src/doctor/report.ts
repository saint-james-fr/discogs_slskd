import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import type { AppConfig } from "../config.ts";
import type { FreeSpaceReader } from "../downloads/disk-guard.ts";
import { readVolumeReachability, type VolumePaths } from "../downloads/volume-reachability.ts";
import { recentErrors, type ActivityScope } from "../monitor/activity-log.ts";
import type { AutoHuntOrchestrator } from "../auto-hunt/orchestrator.ts";
import type { TelemetryStore } from "../downloads/telemetry-store.ts";
import { dataDir as resolveDataDir, slskdHostDataDir } from "../paths.ts";
import { buildHostDoctorChecks, type HostDoctorDeps } from "./host.ts";
import { fetchSlskdLinkStatus } from "../slskd/link.ts";

// One sweep over every layer, for the Diagnostics page.
//
// The design rule that matters more than any check: a diagnostic that can be misread is worse than no diagnostic.
// Every check therefore reports the evidence behind its verdict, and anything that can legitimately be quiet says
// `idle` with its window rather than `fail`. Three false alarms in one session produced this rule.

export type CheckStatus = "ok" | "warn" | "fail" | "skipped" | "idle";

export type DoctorCheck = {
  id: string;
  label: string;
  status: CheckStatus;
  // One sentence, written to be acted on rather than interpreted.
  detail: string;
  // The numbers the verdict came from. Always present, even when the check passes.
  evidence: Record<string, unknown>;
  // How long the check took, so an expensive one announces itself before it becomes a mystery.
  durationMs: number;
};

export type DoctorReport = {
  generatedAt: string;
  appVersion: string;
  platform: string;
  nodeVersion: string;
  checks: DoctorCheck[];
  // Worst status present, so the page can colour its header without re-deriving the rule.
  overall: CheckStatus;
};

const DAY_MS = 24 * 60 * 60 * 1000;
// An event older than this is reported as idle rather than failed: the app is allowed to be quiet.
const EVENT_IDLE_MS = 10 * 60 * 1000;
// How far back `errors.recent` looks. Long enough to catch the trouble that made someone open this page.
const ERROR_WINDOW_MS = 24 * 60 * 60 * 1000;
const ERROR_ALERT_THRESHOLD = 5;

const STATUS_SEVERITY: Record<CheckStatus, number> = { ok: 0, idle: 0, skipped: 1, warn: 2, fail: 3 };

export const worstStatus = (statuses: readonly CheckStatus[]): CheckStatus =>
  statuses.reduce<CheckStatus>((worst, status) => (STATUS_SEVERITY[status] > STATUS_SEVERITY[worst] ? status : worst), "ok");

// Wraps a probe so one broken check cannot take the page down. A throw becomes a `fail` naming the reason, which is
// still more useful than an empty page.
const run = (id: string, label: string, probe: () => Omit<DoctorCheck, "id" | "label" | "durationMs">): DoctorCheck => {
  const started = performance.now();
  try {
    const result = probe();
    return { id, label, ...result, durationMs: Math.round(performance.now() - started) };
  } catch (error) {
    return {
      id,
      label,
      status: "fail",
      detail: `The check itself failed: ${error instanceof Error ? error.message : String(error)}`,
      evidence: { threw: true },
      durationMs: Math.round(performance.now() - started),
    };
  }
};

// The same wrapper for a probe that has to leave the thread, like a listing on a network share.
const runAsync = async (
  id: string,
  label: string,
  probe: () => Promise<Omit<DoctorCheck, "id" | "label" | "durationMs">>,
): Promise<DoctorCheck> => {
  const started = performance.now();
  try {
    const result = await probe();
    return { id, label, ...result, durationMs: Math.round(performance.now() - started) };
  } catch (error) {
    return {
      id,
      label,
      status: "fail",
      detail: `The check itself failed: ${error instanceof Error ? error.message : String(error)}`,
      evidence: { threw: true },
      durationMs: Math.round(performance.now() - started),
    };
  }
};

export type DoctorDeps = {
  db: DatabaseSync;
  config: AppConfig;
  volumes: VolumePaths;
  freeSpace?: FreeSpaceReader;
  autoHunt?: AutoHuntOrchestrator | null;
  telemetry?: TelemetryStore;
  // Null when slskd is not configured, which is a legitimate install state.
  slskd: { baseUrl: string; apiKey: string } | null;
  // Injected so a test never reaches the network or the filesystem.
  probeSlskd?: (baseUrl: string, apiKey: string) => Promise<{ state: string; loggedIn: boolean; reachable?: boolean; connecting?: boolean }>;
  appVersion: string;
  nowMs?: number;
  // Where .env, slskd.log and .slskd.pid live. Defaults from the database path.
  dataDir?: string;
  env?: NodeJS.ProcessEnv;
  probeListenPort?: HostDoctorDeps["probeListenPort"];
};

export const buildDoctorReport = async (deps: DoctorDeps): Promise<DoctorReport> => {
  const { db, config } = deps;
  const nowMs = deps.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const checks: DoctorCheck[] = [];

  // --- storage -------------------------------------------------------------------------------------------------

  checks.push(
    run("db.path", "Database file", () => ({
      status: "ok",
      detail: "The app is using this database file.",
      // The single most confusing failure of this project was an app reading a different file than expected.
      evidence: { path: config.dbPath },
    })),
  );

  checks.push(
    run("db.journal", "Write-ahead log", () => {
      const mode = (db.prepare("PRAGMA journal_mode;").get() as { journal_mode: string }).journal_mode;
      return {
        status: mode.toLowerCase() === "wal" ? "ok" : "warn",
        detail: mode.toLowerCase() === "wal" ? "WAL is on." : `Journal mode is ${mode}, so readers and writers serialise.`,
        evidence: { journalMode: mode },
      };
    }),
  );

  // Deliberately not part of the default sweep: a full scan is ~390 ms on a 25 MB file and blocks the event loop.
  // Exposed through its own route so it is a decision, not a surprise.

  // --- volumes -------------------------------------------------------------------------------------------------

  checks.push(
    await runAsync("volumes", "Folders", async () => {
      const report = await readVolumeReachability(deps.volumes, deps.freeSpace);
      const unreadable = report.paths.filter((entry) => !entry.reachable).map((entry) => entry.label);
      return {
        status: report.ok ? "ok" : "fail",
        detail: report.ok
          ? "Every configured folder can be read."
          : `Cannot read: ${unreadable.join(", ")}. Mount the volume or fix the path in Settings.`,
        evidence: {
          paths: report.paths.map((entry) => ({ id: entry.id, path: entry.path, reachable: entry.reachable })),
        },
      };
    }),
  );

  // --- behaviour -----------------------------------------------------------------------------------------------

  checks.push(
    run("funnel.arithmetic", "Status counts", () => {
      const row = db
        .prepare(
          `SELECT COUNT(*) AS total,
                  SUM(CASE WHEN status IS NULL OR status = '' THEN 1 ELSE 0 END) AS missing
             FROM releases WHERE in_collection = 1`,
        )
        .get() as { total: number; missing: number };
      const byStatus = db
        .prepare("SELECT status, COUNT(*) AS n FROM releases WHERE in_collection = 1 GROUP BY status")
        .all() as { status: string; n: number }[];
      const summed = byStatus.reduce((sum, entry) => sum + entry.n, 0);
      // An empty status still falls into a GROUP BY bucket, so summing the groups proves nothing on its own. The
      // releases with no status are the ones that vanish from every list, so they are counted explicitly.
      const blank = row.missing ?? 0;
      const ok = summed === row.total && blank === 0;
      return {
        status: ok ? "ok" : "fail",
        detail: ok
          ? `All ${row.total.toLocaleString()} releases have a status.`
          : `${blank} release(s) have no status, so they appear in no list.`,
        evidence: { total: row.total, summed, blank, byStatus },
      };
    }),
  );

  checks.push(
    run("orphans.telemetry", "Orphaned progress", () => {
      const row = db
        .prepare(
          `SELECT COUNT(*) AS n FROM download_telemetry t
             LEFT JOIN downloads d ON d.id = t.download_id WHERE d.id IS NULL`,
        )
        .get() as { n: number };
      return {
        status: row.n === 0 ? "ok" : "warn",
        detail: row.n === 0 ? "No progress rows outlived their download." : `${row.n} progress rows point at downloads that no longer exist.`,
        evidence: { orphans: row.n },
      };
    }),
  );

  checks.push(
    run("orphans.library", "Library accounting", () => {
      const rows = db
        .prepare(
          `SELECT r.release_id, r.artist, r.title FROM releases r
            WHERE r.status = 'downloaded'
              AND NOT EXISTS (SELECT 1 FROM library_files f WHERE f.release_id = r.release_id)`,
        )
        .all() as { release_id: number; artist: string; title: string }[];
      return {
        // warn, never fail: these do not stop anything working, and a red page over them is a false alarm.
        status: rows.length === 0 ? "ok" : "warn",
        detail:
          rows.length === 0
            ? "Every release marked downloaded has files indexed."
            : `${rows.length} release(s) are marked downloaded with no indexed files, so "in library" is over-counted. This is OK if you intentionally removed these files.`,
        evidence: { count: rows.length, releases: rows.slice(0, 50) },
      };
    }),
  );

  checks.push(
    run("events.flowing", "Event log", () => {
      const row = db.prepare("SELECT MAX(created_at) AS newest, COUNT(*) AS total FROM live_events").get() as {
        newest: string | null;
        total: number;
      };
      if (row.newest === null) {
        return { status: "idle", detail: "No events recorded yet.", evidence: { newest: null, total: 0 } };
      }
      const ageMs = nowMs - Date.parse(row.newest);
      const minutes = Math.round(ageMs / 60_000);
      if (ageMs > EVENT_IDLE_MS) {
        // Quiet is not broken. Saying "fail" here is exactly the false alarm this page exists to prevent.
        return {
          status: "idle",
          detail: `Quiet: the last event was ${minutes} minute(s) ago. That is normal when nothing is happening.`,
          evidence: { newest: row.newest, ageMinutes: minutes, total: row.total },
        };
      }
      return {
        status: "ok",
        detail: `Events are flowing (${row.total.toLocaleString()} recorded, last ${minutes} minute(s) ago).`,
        evidence: { newest: row.newest, ageMinutes: minutes, total: row.total },
      };
    }),
  );

  checks.push(
    run("errors.recent", "Internal errors", () => {
      const since = new Date(nowMs - ERROR_WINDOW_MS).toISOString();
      // Only "system" scope. A failed transfer is a thing the app is supposed to report, not a fault in the app:
      // there are 2,584 of them and they already have a home in Needs you. Counting them here made a healthy
      // install show red, which is the precise failure this page exists to prevent.
      const errors = recentErrors(db, since, 50).filter((entry) => entry.scope === "system");
      return {
        status: errors.length === 0 ? "ok" : errors.length < ERROR_ALERT_THRESHOLD ? "warn" : "fail",
        detail:
          errors.length === 0
            ? "No internal errors in the last 24 hours."
            : `${errors.length} internal error(s) in the last 24 hours. Newest: ${errors[0]?.message ?? ""}`,
        evidence: { windowHours: 24, count: errors.length, newest: errors.slice(0, 10) },
      };
    }),
  );

  checks.push(
    run("failures.recent", "Download failures", () => {
      // Reported for context, never as a fault: an offline peer is the network, not the app.
      const since = new Date(nowMs - ERROR_WINDOW_MS).toISOString();
      const rows = db
        .prepare(
          `SELECT scope, COUNT(*) AS n FROM activity_log
            WHERE level = 'error' AND scope <> 'system' AND created_at >= ?
            GROUP BY scope`,
        )
        .all(since) as { scope: string; n: number }[];
      const total = rows.reduce((sum, entry) => sum + entry.n, 0);
      return {
        // Always ok: this is a count to read, not a verdict. A red row here would fire on every offline peer.
        status: "ok" as const,
        detail:
          total === 0
            ? "No download or search failures in the last 24 hours."
            : `${total} download/search failure(s) in the last 24 hours. These are expected when peers are offline, and each one has an entry in Needs you.`,
        evidence: { windowHours: 24, total, byScope: rows },
      };
    }),
  );

  // --- slskd ---------------------------------------------------------------------------------------------------

  const slskd = deps.slskd;
  if (slskd === null) {
    checks.push({
      id: "slskd.api",
      label: "Soulseek",
      status: "skipped",
      detail: "Soulseek is not set up yet. Finish setup in Settings.",
      evidence: { configured: false },
      durationMs: 0,
    });
  } else {
    const started = performance.now();
    try {
      const link =
        deps.probeSlskd !== undefined
          ? await deps.probeSlskd(slskd.baseUrl, slskd.apiKey)
          : await fetchSlskdLinkStatus(slskd, { attempts: 1, gapMs: 0, timeoutMs: 3_000 });
      const reachable = link.reachable ?? true;
      const connecting = link.connecting === true;
      let status: CheckStatus = "fail";
      let detail = "";
      if (!reachable) {
        detail = `slskd did not answer on ${slskd.baseUrl} (${link.state}).`;
      } else if (link.loggedIn) {
        status = "ok";
        detail = `Connected and signed in (${link.state}).`;
      } else if (connecting) {
        status = "idle";
        detail = `Still signing in (${link.state})…`;
      } else {
        detail = `slskd is running but not signed in (${link.state}). Fully quit darksoulseek and reopen it, or run setup again.`;
      }
      checks.push({
        id: "slskd.api",
        label: "Soulseek",
        status,
        detail,
        evidence: {
          baseUrl: slskd.baseUrl,
          state: link.state,
          reachable,
          loggedIn: link.loggedIn,
          connecting,
        },
        durationMs: Math.round(performance.now() - started),
      });
    } catch (error) {
      checks.push({
        id: "slskd.api",
        label: "Soulseek",
        status: "fail",
        detail: `slskd did not answer: ${error instanceof Error ? error.message : String(error)}`,
        evidence: { baseUrl: slskd.baseUrl },
        durationMs: Math.round(performance.now() - started),
      });
    }
  }

  const installDir = deps.dataDir ?? dirname(config.dbPath);
  const resolvedInstall = installDir === "" ? resolveDataDir(deps.env) : installDir;
  checks.push(
    ...(await buildHostDoctorChecks({
      config,
      dataDir: resolvedInstall,
      runtimeDir: slskdHostDataDir(deps.env),
      env: deps.env,
      probeListenPort: deps.probeListenPort,
    })),
  );

  // --- auto hunt -----------------------------------------------------------------------------------------------

  const autoHunt = deps.autoHunt;
  if (autoHunt === null || autoHunt === undefined) {
    checks.push({
      id: "auto.scope",
      label: "Auto mode",
      status: "skipped",
      detail: "Auto mode is not available on this install.",
      evidence: { available: false },
      durationMs: 0,
    });
  } else {
    checks.push(
      await runAsync("auto.scope", "Auto mode", async () => {
        const snapshot = await autoHunt.snapshot();
        const { needSearch, searching, transferring } = snapshot.counts;
        // These are the relationships that are actually invariant. Comparing needSearch to scopeTotal would report a
        // false failure: they count different things (filter scope vs the not_searched slice).
        const problems: string[] = [];
        if (needSearch > snapshot.scopeTotal) {
          problems.push(`${needSearch} to hunt exceeds the ${snapshot.scopeTotal} in scope`);
        }
        if ((snapshot.phase === "paused") !== (snapshot.pausedReason !== null)) {
          problems.push("paused phase disagrees with pausedReason");
        }
        if (snapshot.phase === "done" && (needSearch > 0 || searching > 0 || transferring > 0)) {
          problems.push("reports done while work remains");
        }
        return {
          status: problems.length === 0 ? "ok" : "fail",
          detail:
            problems.length === 0
              ? `Auto mode is ${snapshot.phase}${snapshot.pausedReason === null ? "" : `: ${snapshot.pausedReason}`}.`
              : problems.join("; "),
          evidence: { phase: snapshot.phase, filter: snapshot.filter, counts: snapshot.counts, scopeTotal: snapshot.scopeTotal },
        };
      }),
    );
  }

  return {
    generatedAt: nowIso,
    appVersion: deps.appVersion,
    platform: process.platform,
    nodeVersion: process.versions.node,
    checks,
    overall: worstStatus(checks.map((check) => check.status)),
  };
};

// The expensive scan, on its own route so it is never part of the default sweep.
// Measured: 391 ms on a 25 MB database, and node:sqlite is synchronous, so that is 391 ms where the server answers
// nothing else.
export const runIntegrityCheck = (db: DatabaseSync): DoctorCheck => {
  const started = performance.now();
  const result = (db.prepare("PRAGMA integrity_check;").get() as { integrity_check: string }).integrity_check;
  const violations = db.prepare("PRAGMA foreign_key_check;").all() as unknown[];
  return {
    id: "db.integrity",
    label: "Database integrity",
    status: result === "ok" && violations.length === 0 ? "ok" : "fail",
    detail:
      result === "ok" && violations.length === 0
        ? "Integrity check passed and every foreign key resolves."
        : `Integrity: ${result}. Foreign key violations: ${violations.length}.`,
    evidence: { integrity: result, foreignKeyViolations: violations.length },
    durationMs: Math.round(performance.now() - started),
  };
};

// Errors grouped by scope, for the export. Kept here so the route and the zip agree on the shape.
const errorSummary = (db: DatabaseSync, nowMs = Date.now()): Record<ActivityScope, number> => {
  const since = new Date(nowMs - ERROR_WINDOW_MS).toISOString();
  const rows = db
    .prepare("SELECT scope, COUNT(*) AS n FROM activity_log WHERE level = 'error' AND created_at >= ? GROUP BY scope")
    .all(since) as { scope: ActivityScope; n: number }[];
  const counts: Record<ActivityScope, number> = { search: 0, download: 0, library: 0, system: 0 };
  for (const row of rows) counts[row.scope] = row.n;
  return counts;
};

const doctorRetentionNote = (): string => `Errors are kept for ${ERROR_WINDOW_MS / DAY_MS} day(s) in the report window.`;
