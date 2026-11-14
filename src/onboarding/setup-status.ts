import { accessSync, constants } from "node:fs";
import type { DatabaseSync } from "node:sqlite";

import type { AppConfig } from "../config.ts";
import type { SlskdLinkStatus } from "../slskd/link.ts";
import { readSetting } from "../settings/store.ts";
import { checkListenPort, checkSlskdHealth } from "./setup.ts";

const ONBOARDING_DONE_KEY = "onboarding_done";

export type SlskdStatusSeverity = "ok" | "pending" | "fail";

export type SlskdCheckPresentation = SlskdLinkStatus & {
  detail: string;
  severity: SlskdStatusSeverity;
};

export const formatSlskdStatus = (status: SlskdLinkStatus): SlskdCheckPresentation => {
  if (status.loggedIn) {
    return { ...status, severity: "ok", detail: "Soulseek is connected and signed in." };
  }
  if (status.connecting) {
    return { ...status, severity: "pending", detail: `Soulseek is still signing in (${status.state})…` };
  }
  if (status.reachable) {
    return {
      ...status,
      severity: "fail",
      detail: `The Soulseek engine is running but not signed in (${status.state}). Fully quit darksoulseek and open it again so it reloads your saved sign-in. If you changed your password, run setup again.`,
    };
  }
  if (status.state === "not configured") {
    return { ...status, severity: "fail", detail: "Soulseek is not set up yet. Finish the setup wizard." };
  }
  return {
    ...status,
    severity: "fail",
    detail: "Soulseek is not answering yet. Fully quit darksoulseek and open it again.",
  };
};

const folderReadable = (path: string): boolean => {
  if (path.trim() === "") return false;
  try {
    accessSync(path.trim(), constants.R_OK | constants.W_OK);
    return true;
  } catch {
    return false;
  }
};

export type SetupCheckSnapshot = {
  platform: NodeJS.Platform;
  onboardingDone: boolean;
  folders: {
    downloads: string;
    incomplete: string;
    library: string;
    downloadsOk: boolean;
    incompleteOk: boolean;
    libraryOk: boolean;
  };
  slskd: SlskdCheckPresentation;
  port: { reachable: boolean; detail: string };
  discogs: { configured: boolean; username: string | null };
};

export type BuildSetupStatusInput = {
  db: DatabaseSync;
  config: AppConfig;
  envDirs: { downloadsDir: string; incompleteDir: string };
};

export const buildSetupStatus = async (input: BuildSetupStatusInput): Promise<SetupCheckSnapshot> => {
  const downloadsDir = input.envDirs.downloadsDir.trim() !== "" ? input.envDirs.downloadsDir : input.config.downloadsDir;
  const incompleteDir =
    input.envDirs.incompleteDir.trim() !== "" ? input.envDirs.incompleteDir : input.config.incompleteDir;
  const libraryDir = input.config.libraryDir;
  const slskdRaw = await checkSlskdHealth(input.config.slskd);
  const port = await checkListenPort();
  return {
    platform: process.platform,
    onboardingDone: readSetting(input.db, ONBOARDING_DONE_KEY) === "1",
    folders: {
      downloads: downloadsDir,
      incomplete: incompleteDir,
      library: libraryDir,
      downloadsOk: folderReadable(downloadsDir),
      incompleteOk: folderReadable(incompleteDir),
      libraryOk: folderReadable(libraryDir),
    },
    slskd: formatSlskdStatus(slskdRaw),
    port,
    discogs: {
      configured: input.config.discogs !== null,
      username: input.config.discogs?.username ?? null,
    },
  };
};