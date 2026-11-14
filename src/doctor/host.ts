import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { AppConfig } from "../config.ts";
import { BUNDLE_LOG_MAX_BYTES, BUNDLE_LOG_MAX_LINES, readRotatedLogTail } from "../log-excerpt.ts";
import { checkListenPort } from "../onboarding/setup.ts";
import { slskdHostDataDir, slskdLogPath } from "../paths.ts";
import { SLSKD_HTTP_PORT, SLSKD_LISTEN_PORT } from "../slskd/env.ts";
import type { DoctorCheck } from "./report.ts";

const SLSKD_PID_FILE = ".slskd.pid";

const LOG_TAIL_LINES = 40;

const readEnv = (env: NodeJS.ProcessEnv, name: string): string => {
  const raw = env[name]?.trim() ?? "";
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) return raw.slice(1, -1).replace(/\\"/g, '"');
  return raw;
};

const redactLine = (line: string): string =>
  line.replace(/(password|passwd|token|apikey)\s*[:=]\s*\S+/gi, "$1=***");

export const readSlskdLogExcerpt = (dataDir: string, lines = LOG_TAIL_LINES): string | null =>
  readRotatedLogTail(join(dataDir, "slskd.log"), { lines, redact: redactLine });

export const readSlskdLogBundleExcerpt = (env: NodeJS.ProcessEnv = process.env): string | null =>
  readRotatedLogTail(slskdLogPath(env), {
    lines: BUNDLE_LOG_MAX_LINES,
    maxBytes: BUNDLE_LOG_MAX_BYTES,
    redact: redactLine,
  });

const probeWritable = (dir: string): "ok" | "missing" | "not writable" => {
  if (dir.trim() === "") return "missing";
  if (!existsSync(dir)) return "missing";
  const probe = join(dir, `.darksoulseek-write-${Date.now()}.tmp`);
  try {
    writeFileSync(probe, "ok", "utf8");
    unlinkSync(probe);
    return "ok";
  } catch {
    return "not writable";
  }
};

const enginePid = (dataDir: string): number | null => {
  const path = join(dataDir, SLSKD_PID_FILE);
  if (!existsSync(path)) return null;
  try {
    const pid = Number(readFileSync(path, "utf8").trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
};

const pidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export type HostDoctorDeps = {
  config: AppConfig;
  dataDir: string;
  /** Where .slskd.pid and slskd.log live (may differ from dataDir in yarn dev). */
  runtimeDir?: string;
  env?: NodeJS.ProcessEnv;
  probeListenPort?: (port?: number) => Promise<{ reachable: boolean; detail: string }>;
};

export const buildHostDoctorChecks = async (deps: HostDoctorDeps): Promise<DoctorCheck[]> => {
  const env = deps.env ?? process.env;
  const runtimeDir = deps.runtimeDir ?? slskdHostDataDir(env);
  const probePort = deps.probeListenPort ?? checkListenPort;
  const checks: DoctorCheck[] = [];

  const push = (id: string, label: string, build: () => Omit<DoctorCheck, "id" | "label" | "durationMs">): void => {
    const slice = performance.now();
    try {
      const result = build();
      checks.push({ id, label, ...result, durationMs: Math.round(performance.now() - slice) });
    } catch (error) {
      checks.push({
        id,
        label,
        status: "fail",
        detail: `The check itself failed: ${error instanceof Error ? error.message : String(error)}`,
        evidence: { threw: true },
        durationMs: Math.round(performance.now() - slice),
      });
    }
  };

  push("host.credentials", "Soulseek sign-in file", () => {
    const username = readEnv(env, "SLSKD_SLSK_USERNAME");
    const password = readEnv(env, "SLSKD_SLSK_PASSWORD");
    const apiKey = readEnv(env, "SLSKD_API_KEY");
    const missing: string[] = [];
    if (username === "") missing.push("username");
    if (password === "") missing.push("password");
    if (apiKey === "") missing.push("API key");
    return {
      status: missing.length === 0 ? "ok" : "fail",
      detail:
        missing.length === 0
          ? `Saved sign-in for “${username}”. Password and API key are present (not shown here).`
          : `Incomplete .env: missing ${missing.join(", ")}. Run setup again.`,
      evidence: {
        envPath: join(deps.dataDir, ".env"),
        usernameSet: username !== "",
        username,
        passwordSet: password !== "",
        hasApiKey: apiKey !== "",
      },
    };
  });

  push("host.folders.write", "Soulseek folders (write)", () => {
    const downloads = probeWritable(deps.config.downloadsDir);
    const incomplete = probeWritable(deps.config.incompleteDir);
    const rows = [
      { id: "downloads", path: deps.config.downloadsDir, result: downloads },
      { id: "incomplete", path: deps.config.incompleteDir, result: incomplete },
    ];
    const bad = rows.filter((row) => row.result !== "ok");
    return {
      status: bad.length === 0 ? "ok" : "fail",
      detail:
        bad.length === 0
          ? "Downloads and incomplete folders accept writes."
          : `slskd cannot stage files: ${bad.map((row) => `${row.id} (${row.result})`).join(", ")}.`,
      evidence: { folders: rows },
    };
  });

  push("host.engine", "Soulseek engine process", () => {
    const pidFile = join(runtimeDir, SLSKD_PID_FILE);
    const pid = enginePid(runtimeDir);
    if (pid === null) {
      return {
        status: "warn",
        detail: "No .slskd.pid file yet. The engine may not have started, or darksoulseek is not running.",
        evidence: { pid: null, pidFile, runtimeDir },
      };
    }
    const alive = pidAlive(pid);
    return {
      status: alive ? "ok" : "fail",
      detail: alive ? `slskd is running (PID ${pid}).` : `PID ${pid} in .slskd.pid is not running (stale pid file).`,
      evidence: { pid, alive, httpPort: SLSKD_HTTP_PORT, listenPort: SLSKD_LISTEN_PORT, runtimeDir },
    };
  });

  const portStarted = performance.now();
  try {
    const port = await probePort(SLSKD_LISTEN_PORT);
    checks.push({
      id: "host.port.internet",
      label: "Port from the internet",
      status: port.reachable ? "ok" : "warn",
      detail: port.detail,
      evidence: { port: SLSKD_LISTEN_PORT, reachable: port.reachable },
      durationMs: Math.round(performance.now() - portStarted),
    });
  } catch (error) {
    checks.push({
      id: "host.port.internet",
      label: "Port from the internet",
      status: "warn",
      detail: `Could not run the port check: ${error instanceof Error ? error.message : String(error)}`,
      evidence: { port: SLSKD_LISTEN_PORT },
      durationMs: Math.round(performance.now() - portStarted),
    });
  }

  push("host.slskd.log", "Soulseek engine log", () => {
    const logFile = join(runtimeDir, "slskd.log");
    const excerpt = readSlskdLogExcerpt(runtimeDir, LOG_TAIL_LINES);
    if (excerpt === null || excerpt === "") {
      return {
        status: "idle",
        detail: "No slskd.log yet, or it is empty.",
        evidence: { logFile, lines: 0, runtimeDir },
      };
    }
    const lower = excerpt.toLowerCase();
    const refused = lower.includes("not writeable");
    const loginTrouble = lower.includes("login failed") || lower.includes("invalid credentials");
    const status = refused || loginTrouble ? "warn" : "ok";
    return {
      status,
      detail: refused
        ? "The log mentions a folder slskd could not write to."
        : loginTrouble
          ? "The log mentions a login problem."
          : `Last ${LOG_TAIL_LINES} log lines captured in the export (slskd-log.txt).`,
      evidence: { logFile, lineCount: excerpt.split("\n").length, runtimeDir },
    };
  });

  push("host.discogs", "Discogs", () => {
    if (deps.config.discogs === null) {
      return {
        status: "idle",
        detail: "Discogs is not configured. CSV import still works.",
        evidence: { configured: false },
      };
    }
    return {
      status: "ok",
      detail: `Discogs token stored for ${deps.config.discogs.username}.`,
      evidence: { configured: true, username: deps.config.discogs.username },
    };
  });

  return checks;
};