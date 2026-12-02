import type { DuplicateDto, HealthRowDto } from "@/shared/ipc";

import type { MaintenanceLane } from "./maintenance-lanes";
import { auditRowKey, missingRowKey, untrackedRowKey } from "./maintenance-row-settle";

export const selectableKeysForLane = (args: {
  lane: MaintenanceLane | null;
  nameRows: HealthRowDto[];
  brokenRows: HealthRowDto[];
  missingPaths: { path: string }[];
  untrackedPaths: { path: string }[];
}): string[] => {
  switch (args.lane) {
    case "names":
      return args.nameRows.map((row) => auditRowKey(row));
    case "broken":
      return args.brokenRows.map((row) => auditRowKey(row));
    case "missing":
      return args.missingPaths.map((row) => missingRowKey(row.path));
    case "untracked":
      return args.untrackedPaths.map((row) => untrackedRowKey(row.path));
    case "orphans":
    case "extra":
    case "dupes":
    case "plan":
    case null:
      return [];
    default: {
      const _exhaustive: never = args.lane;
      return _exhaustive;
    }
  }
};

export const dupeGroupKey = (group: DuplicateDto): string => `${String(group.release)}:${group.title}`;
