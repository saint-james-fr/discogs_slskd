import type { DatabaseSync } from "node:sqlite";

import type { ReleaseStatus } from "../db/schema.ts";
import { DEFAULT_MAX_AUTO_RETRY_ATTEMPTS, loadAutoRetrySettings } from "../settings/auto-retry-settings.ts";
import type { FailureKind } from "./failure-kind.ts";
import { FAILURE_KIND, IS_DOWNLOAD_ERROR_SQL } from "./failure-kind.ts";
import { FAILURE_REASON, type FailureReason } from "./failure-reason.ts";

export type InboxLane =
  | "library"
  | "contested"
  | "below_floor"
  | "incomplete_album"
  | "search_failed"
  | "download_gave_up"
  | "handling"
  | "searched_no_match";

export const INBOX_LANES: readonly InboxLane[] = [
  "library",
  "contested",
  "below_floor",
  "incomplete_album",
  "search_failed",
  "download_gave_up",
  "handling",
  "searched_no_match",
] as const;

// Backlog, not an alarm: the hunt ran and found nothing, so it is listed but never added to the Needs-you
// badge. A lane of hundreds of settled records would drown the rows that actually need a decision.
const BACKLOG_LANES: ReadonlySet<InboxLane> = new Set(["searched_no_match"]);

export const isInboxLaneName = (value: string): value is InboxLane =>
  (INBOX_LANES as readonly string[]).includes(value);

export type InboxCounts = {
  library: number;
  contested: number;
  below_floor: number;
  incomplete_album: number;
  incomplete_album_addable: number;
  search_failed: number;
  download_gave_up: number;
  handling: number;
  searched_no_match: number;
  needsYou: number;
};

type Clause = { sql: string; params: (string | number)[] };

const LIBRARY_WHERE = `status = 'failed' AND failure_reason = ?`;
const NOT_LIBRARY = `(failure_reason IS NULL OR failure_reason <> ?)`;

export const inboxLaneClauses = (
  lane: InboxLane,
  maxAutoRetryAttempts = DEFAULT_MAX_AUTO_RETRY_ATTEMPTS,
): Clause[] => {
  switch (lane) {
    case "library":
      return [{ sql: LIBRARY_WHERE, params: [FAILURE_REASON.library_move] }];
    case "search_failed":
      return [
        {
          sql: `status = 'failed' AND NOT (${IS_DOWNLOAD_ERROR_SQL}) AND (failure_reason IS NULL OR failure_reason <> ?)`,
          params: [FAILURE_REASON.library_move],
        },
      ];
    case "download_gave_up":
      return [
        {
          sql: `status = 'failed' AND ${IS_DOWNLOAD_ERROR_SQL} AND auto_retry_count >= ? AND ${NOT_LIBRARY}`,
          params: [maxAutoRetryAttempts, FAILURE_REASON.library_move],
        },
      ];
    case "handling":
      return [
        {
          sql: `status = 'failed' AND ${IS_DOWNLOAD_ERROR_SQL} AND auto_retry_count < ? AND ${NOT_LIBRARY}`,
          params: [maxAutoRetryAttempts, FAILURE_REASON.library_move],
        },
      ];
    case "contested":
    case "below_floor":
      return [{ sql: "status = 'candidates_found'", params: [] }];
    case "incomplete_album":
      return [{ sql: "status = 'downloaded'", params: [] }];
    case "searched_no_match":
      return [{ sql: "status = 'no_good_match'", params: [] }];
    default: {
      const _exhaustive: never = lane;
      return _exhaustive;
    }
  }
};

export type RetryableInboxLane = "library" | "search_failed" | "download_gave_up" | "searched_no_match";

export const isRetryableInboxLane = (lane: string): lane is RetryableInboxLane =>
  lane === "library" || lane === "search_failed" || lane === "download_gave_up" || lane === "searched_no_match";

export const releaseIdsInInboxLane = (db: DatabaseSync, lane: RetryableInboxLane): number[] => {
  const maxAutoRetryAttempts = loadAutoRetrySettings(db).maxAttempts;
  const clause = inboxLaneClauses(lane, maxAutoRetryAttempts)[0]!;
  return (
    db
      .prepare(
        `SELECT release_id FROM releases WHERE in_collection = 1 AND ${clause.sql} ORDER BY release_id`,
      )
      .all(...clause.params) as { release_id: number }[]
  ).map((row) => row.release_id);
};

export const isInboxLane = (
  lane: InboxLane,
  maxAutoRetryAttempts: number,
  input: {
    status: ReleaseStatus;
    allCandidatesBelowFloor: boolean;
    hasContestedCandidates: boolean;
    hasIncompleteAlbum: boolean;
    failureKind: FailureKind | null;
    failureReason: FailureReason | null;
    autoRetryCount: number;
  },
): boolean => {
  switch (lane) {
    case "library":
      return input.status === "failed" && input.failureReason === FAILURE_REASON.library_move;
    case "contested":
      return (
        (input.status === "candidates_found" ||
          (input.status === "failed" &&
            input.failureKind === FAILURE_KIND.download &&
            input.failureReason !== FAILURE_REASON.library_move)) &&
        input.hasContestedCandidates &&
        !input.allCandidatesBelowFloor
      );
    case "below_floor":
      return (
        (input.status === "candidates_found" ||
          (input.status === "failed" &&
            input.failureKind === FAILURE_KIND.download &&
            input.failureReason !== FAILURE_REASON.library_move)) &&
        input.allCandidatesBelowFloor
      );
    case "incomplete_album":
      return input.status === "downloaded" && input.hasIncompleteAlbum;
    case "search_failed":
      return (
        input.status === "failed" &&
        input.failureKind === "search" &&
        input.failureReason !== FAILURE_REASON.library_move
      );
    case "download_gave_up":
      return (
        input.status === "failed" &&
        input.failureKind === "download" &&
        input.autoRetryCount >= maxAutoRetryAttempts &&
        input.failureReason !== FAILURE_REASON.library_move
      );
    case "handling":
      return (
        input.status === "failed" &&
        input.failureKind === "download" &&
        input.autoRetryCount < maxAutoRetryAttempts &&
        input.failureReason !== FAILURE_REASON.library_move
      );
    case "searched_no_match":
      return input.status === "no_good_match";
    default: {
      const _exhaustive: never = lane;
      return _exhaustive;
    }
  }
};
