import { computed, ref, watch, type ComputedRef } from "vue";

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

/** The selection state shared by every lane: one key set, cleared when the lane changes. */
export const createSelectionState = (args: {
  lane: ComputedRef<MaintenanceLane | null>;
  nameRows: ComputedRef<HealthRowDto[]>;
  brokenRows: ComputedRef<HealthRowDto[]>;
  missingPaths: ComputedRef<{ path: string }[]>;
  untrackedPaths: ComputedRef<{ path: string }[]>;
}) => {
  const selected = ref<Set<string>>(new Set());
  watch(args.lane, () => {
    selected.value = new Set();
  });
  const isSelected = (key: string) => selected.value.has(key);
  const toggleSelected = (key: string, on: boolean) => {
    const next = new Set(selected.value);
    if (on) {
      next.add(key);
    } else {
      next.delete(key);
    }
    selected.value = next;
  };
  const selectableKeys = computed((): string[] =>
    selectableKeysForLane({
      lane: args.lane.value,
      nameRows: args.nameRows.value,
      brokenRows: args.brokenRows.value,
      missingPaths: args.missingPaths.value,
      untrackedPaths: args.untrackedPaths.value,
    }),
  );
  const allSelected = computed(
    () => selectableKeys.value.length > 0 && selectableKeys.value.every((key) => selected.value.has(key)),
  );
  const toggleAllSelected = (on: boolean) => {
    selected.value = on ? new Set(selectableKeys.value) : new Set();
  };
  const clearSelection = () => {
    selected.value = new Set();
  };
  return {
    selected,
    isSelected,
    toggleSelected,
    selectableKeys,
    allSelected,
    toggleAllSelected,
    clearSelection,
  };
};
