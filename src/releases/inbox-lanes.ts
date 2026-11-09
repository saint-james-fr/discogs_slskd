import { IS_DOWNLOAD_ERROR_SQL } from "./failure-kind.ts";
import { FAILURE_REASON, type FailureReason } from "./failure-reason.ts";
import type { FailureKind } from "./failure-kind.ts";
import type { ReleaseStatus } from "../db/schema.ts";
import { DEFAULT_MAX_AUTO_RETRY_ATTEMPTS } from "../settings/auto-retry-settings.ts";

export type InboxLane =
  | "library"
  | "contested"
  | "below_floor"
  | "search_failed"
  | "download_gave_up"
  | "handling";

export const INBOX_LANES: readonly InboxLane[] = [
  "library",
  "contested",
  "below_floor",
  "search_failed",
  "download_gave_up",
  "handling",
] as const;

export const isInboxLaneName = (value: string): value is InboxLane =>
  (INBOX_LANES as readonly string[]).includes(value);

export type InboxCounts = {
  library: number;
  contested: number;
  below_floor: number;
  search_failed: number;
  download_gave_up: number;
  handling: number;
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
    default: {
      const _exhaustive: never = lane;
      return _exhaustive;
    }
  }
};

export const isInboxLane = (
  lane: InboxLane,
  maxAutoRetryAttempts: number,
  input: {
    status: ReleaseStatus;
    allCandidatesBelowFloor: boolean;
    hasContestedCandidates: boolean;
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
        input.status === "candidates_found" &&
        input.hasContestedCandidates &&
        !input.allCandidatesBelowFloor
      );
    case "below_floor":
      return input.status === "candidates_found" && input.allCandidatesBelowFloor;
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
    default: {
      const _exhaustive: never = lane;
      return _exhaustive;
    }
  }
};
