import { computed, reactive } from "vue";

import { events, type MaintenanceProgress } from "@/shared/ipc";

/**
 * Module-scoped so leaving Maintenance mid-scan or mid-apply and coming back still shows where the
 * pass is (same idea as the manual-search result store).
 */
export type MaintenanceOpState = {
  current: MaintenanceProgress | null;
};

const fresh = (): MaintenanceOpState => ({ current: null });

export const maintenanceOp = reactive<MaintenanceOpState>(fresh());

export const resetMaintenanceOp = () => {
  Object.assign(maintenanceOp, fresh());
};

export const markMaintenanceOpRunning = (op: "scan" | "apply") => {
  maintenanceOp.current = {
    op,
    phase: op === "scan" ? "tags" : "retag",
    done: 0,
    total: 0,
    status: "running",
  };
};

let listening = false;
let clearTimer: number | undefined;

/** One listener for the whole shell — start once from AppShell. */
export const ensureMaintenanceOpListener = (): void => {
  if (listening) {
    return;
  }
  listening = true;
  void events.maintenanceProgress.listen(({ payload }) => {
    maintenanceOp.current = payload;
    if (payload.status === "done" || payload.status === "canceled") {
      if (clearTimer !== undefined) {
        window.clearTimeout(clearTimer);
      }
      clearTimer = window.setTimeout(() => {
        if (
          maintenanceOp.current !== null &&
          (maintenanceOp.current.status === "done" || maintenanceOp.current.status === "canceled")
        ) {
          maintenanceOp.current = null;
        }
        clearTimer = undefined;
      }, 5_000);
    }
  });
};

export const maintenanceOpRunning = computed(() => maintenanceOp.current?.status === "running");

export const maintenanceOpLabel = computed(() => {
  const tick = maintenanceOp.current;
  if (tick === null) {
    return "Working";
  }
  if (tick.op === "scan") {
    switch (tick.phase) {
      case "tags":
        return tick.status === "running" ? "Scanning tags" : "Scan";
      case "health":
        return "Checking folders";
      case "canceled":
        return "Scan stopped";
      case "done":
        return "Scan finished";
      default:
        return "Scanning the library";
    }
  }
  switch (tick.phase) {
    case "retag":
      return "Retagging files";
    case "delete":
      return "Deleting listed copies";
    case "clear_stale":
      return "Clearing broken references";
    case "canceled":
      return "Apply stopped";
    case "done":
      return "Apply finished";
    default:
      return "Applying bulk plan";
  }
});

export const maintenanceOpDetail = computed(() => {
  const tick = maintenanceOp.current;
  if (tick === null) {
    return undefined;
  }
  if (tick.status === "canceled") {
    return "Stopped";
  }
  if (tick.status === "done") {
    return tick.total > 0 ? `${String(tick.total)} of ${String(tick.total)}` : "Done";
  }
  if (tick.total <= 0) {
    return undefined;
  }
  return `${String(tick.done)} of ${String(tick.total)}`;
});
