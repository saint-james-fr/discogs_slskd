import type { DatabaseSync } from "node:sqlite";

import { readSetting, writeSetting } from "../settings/store.ts";

export type GapScoutSettings = {
  scoutEnabled: boolean;
  autoQueueWhenReady: boolean;
  albumPass: boolean;
  trackPass: boolean;
  roundRobinCursor: number;
  lastScoutAtByRelease: Record<string, string>;
};

const SCOUT_ENABLED = "gap_scout_enabled";
const AUTO_QUEUE = "gap_auto_queue_when_ready";
const ALBUM_PASS = "gap_scout_album_pass";
const TRACK_PASS = "gap_scout_track_pass";
const ROUND_ROBIN = "gap_scout_round_robin";
const LAST_SCOUT = "gap_scout_last_at";

const parseJsonRecord = (raw: string | null): Record<string, string> => {
  if (raw === null || raw.trim() === "") return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return {};
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string") out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
};

const onOff = (value: string | null, defaultOn: boolean): boolean => {
  if (value === null) return defaultOn;
  return value === "on";
};

export const loadGapScoutSettings = (db: DatabaseSync): GapScoutSettings => {
  const cursorRaw = readSetting(db, ROUND_ROBIN);
  const cursor = cursorRaw === null ? 0 : Number.parseInt(cursorRaw, 10);
  return {
    scoutEnabled: onOff(readSetting(db, SCOUT_ENABLED), true),
    autoQueueWhenReady: onOff(readSetting(db, AUTO_QUEUE), true),
    albumPass: onOff(readSetting(db, ALBUM_PASS), true),
    trackPass: onOff(readSetting(db, TRACK_PASS), true),
    roundRobinCursor: Number.isFinite(cursor) ? cursor : 0,
    lastScoutAtByRelease: parseJsonRecord(readSetting(db, LAST_SCOUT)),
  };
};

export const saveGapScoutSettings = (
  db: DatabaseSync,
  patch: Partial<
    Pick<GapScoutSettings, "scoutEnabled" | "autoQueueWhenReady" | "albumPass" | "trackPass" | "roundRobinCursor" | "lastScoutAtByRelease">
  >,
): GapScoutSettings => {
  if (patch.scoutEnabled !== undefined) writeSetting(db, SCOUT_ENABLED, patch.scoutEnabled ? "on" : "off");
  if (patch.autoQueueWhenReady !== undefined) {
    writeSetting(db, AUTO_QUEUE, patch.autoQueueWhenReady ? "on" : "off");
  }
  if (patch.albumPass !== undefined) writeSetting(db, ALBUM_PASS, patch.albumPass ? "on" : "off");
  if (patch.trackPass !== undefined) writeSetting(db, TRACK_PASS, patch.trackPass ? "on" : "off");
  if (patch.roundRobinCursor !== undefined) writeSetting(db, ROUND_ROBIN, String(patch.roundRobinCursor));
  if (patch.lastScoutAtByRelease !== undefined) {
    writeSetting(db, LAST_SCOUT, JSON.stringify(patch.lastScoutAtByRelease));
  }
  return loadGapScoutSettings(db);
};