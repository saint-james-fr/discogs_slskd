import { existsSync } from "node:fs";

import type { AppConfig, SlskdConnection } from "../config.ts";
import { slskdRuntime, startSlskd, stopSlskdListener } from "../../electron/slskd.ts";
import { envFilePath, dataDir, resourcesDir } from "../paths.ts";
import { slskdEnvFromConfig } from "../slskd/env.ts";
import { fetchSlskdLinkStatus, type SlskdLinkStatus } from "../slskd/link.ts";

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export const slskdReconnect = async (connection: SlskdConnection): Promise<SlskdLinkStatus> => {
  const response = await fetch(`${connection.baseUrl.replace(/\/$/, "")}/api/v0/server`, {
    method: "PUT",
    headers: { "X-API-Key": connection.apiKey },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`slskd rejected reconnect (HTTP ${response.status})`);
  }
  await pause(3_000);
  return fetchSlskdLinkStatus(connection, { attempts: 4, gapMs: 1_500, timeoutMs: 8_000 });
};

export type SlskdEngineRestartResult = {
  started: boolean;
  reattached: boolean;
  message: string;
  link: SlskdLinkStatus;
};

// Stops slskd and starts it again so it re-reads SLSKD_SLSK_* from .env. The Electron watchdog does the same on a
// timer; this is the manual path from Settings.
export const restartSlskdEngine = async (config: AppConfig): Promise<SlskdEngineRestartResult> => {
  if (config.slskd === null) throw new Error("Soulseek is not configured.");
  const envPath = envFilePath();
  if (existsSync(envPath)) process.loadEnvFile(envPath);
  const runtime = slskdRuntime(resourcesDir(), dataDir());
  await stopSlskdListener(runtime);
  const childEnv = slskdEnvFromConfig(config);
  const outcome = await startSlskd(runtime, childEnv);
  if (outcome.kind === "failed") {
    throw new Error(outcome.message);
  }
  if (outcome.kind === "refused_folders") {
    throw new Error(`slskd refused folders:\n${outcome.folders.join("\n")}`);
  }
  await pause(2_000);
  const link = await fetchSlskdLinkStatus(config.slskd, { attempts: 20, gapMs: 1_500, timeoutMs: 5_000 });
  return {
    started: !outcome.reattached,
    reattached: outcome.reattached,
    message: outcome.reattached
      ? "Reattached to the engine that was already running."
      : "Started a fresh Soulseek engine with your saved sign-in.",
    link,
  };
};