import type { ComputedRef, Ref } from "vue";
import { watch } from "vue";

import type { MaintenanceDto } from "@/shared/ipc";

export const bindMaintenanceSessionIdentity = (
  scope: Ref<number | null>,
  scanResult: ComputedRef<MaintenanceDto | undefined>,
  resetLaneEphemeral: () => void,
) => {
  let sessionIdentity: string | undefined;
  watch(
    () => {
      const path = scanResult.value?.jsonPath;
      if (path === undefined) {
        return undefined;
      }
      const scopeKey = scope.value === null ? "hub" : String(scope.value);
      return `${scopeKey}:${path}`;
    },
    (identity) => {
      if (identity === undefined || identity === sessionIdentity) {
        return;
      }
      sessionIdentity = identity;
      resetLaneEphemeral();
    },
  );
};
