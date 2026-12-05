import type { Ref } from "vue";

import { errorMessage, type BatchResultDto, type BatchRowDto } from "@/shared/ipc";

const MAINTENANCE_BATCH_CHUNK = 25;

export const maintenanceFilesLabel = (count: number): string =>
  `${String(count)} ${count === 1 ? "file" : "files"}`;

const toBatchRow = (row: { release: number; position: string; path: string }): BatchRowDto => ({
  release: row.release,
  position: row.position,
  path: row.path,
});

type BatchRunState = {
  running: Ref<boolean>;
  stopRequested: Ref<boolean>;
  progress: Ref<string | undefined>;
  batchError: Ref<string | undefined>;
  logError: Ref<string | undefined>;
};

export const runMaintenanceBatch = async <T extends { release: number; position: string; path: string }>(
  kind: "rename" | "file",
  targets: T[],
  call: (rows: BatchRowDto[]) => Promise<BatchResultDto>,
  settle: (row: T) => void,
  state: BatchRunState,
  shouldStop: () => boolean,
) => {
  state.running.value = true;
  state.stopRequested.value = false;
  state.batchError.value = undefined;
  state.logError.value = undefined;
  let changed = 0;
  let failed = 0;
  const verb = kind === "rename" ? "Renaming" : "Filing";
  state.progress.value = `${verb} ${maintenanceFilesLabel(targets.length)}…`;

  for (let index = 0; index < targets.length; index += MAINTENANCE_BATCH_CHUNK) {
    if (shouldStop()) {
      break;
    }
    const chunk = targets.slice(index, index + MAINTENANCE_BATCH_CHUNK);
    try {
      const result = await call(chunk.map(toBatchRow));
      for (const done of result.done) {
        const row = chunk.find((each) => each.release === done.release && each.position === done.position);
        if (row !== undefined) {
          settle(row);
        }
      }
      changed += result.done.length;
      failed += result.failed.length;
      if (result.logError !== null) {
        state.logError.value = result.logError;
      }
      state.progress.value = `${verb} ${String(changed + failed)} of ${String(targets.length)}…`;
    } catch (failure) {
      state.batchError.value = errorMessage(failure);
      break;
    }
  }

  state.running.value = false;
  state.progress.value =
    kind === "rename"
      ? `Renamed ${maintenanceFilesLabel(changed)}${failed > 0 ? `, ${maintenanceFilesLabel(failed)} failed` : ""}.`
      : `Filed ${maintenanceFilesLabel(changed)}${failed > 0 ? `, ${maintenanceFilesLabel(failed)} failed` : ""}.`;
  if (shouldStop()) {
    state.progress.value += " Stopped before the end.";
  }
};
