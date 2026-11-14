import { computed, ref } from "vue";

type ShellBridge = { restartServer?: () => Promise<boolean>; relaunchApp?: () => Promise<void> };

const bridgeOf = (): ShellBridge | undefined =>
  (window as unknown as { darksoulseek?: ShellBridge }).darksoulseek;

export const useServerRestart = () => {
  const isRestarting = ref(false);
  const restartFailed = ref(false);

  const canRestart = computed(() => bridgeOf()?.restartServer !== undefined);
  const canRelaunchApp = computed(
    () => bridgeOf()?.relaunchApp !== undefined || bridgeOf()?.restartServer !== undefined,
  );

  const restartNow = async (): Promise<boolean> => {
    const restart = bridgeOf()?.restartServer;
    if (restart === undefined) return false;
    isRestarting.value = true;
    restartFailed.value = false;
    try {
      const healthy = await restart();
      if (healthy) {
        window.location.reload();
        return true;
      }
      restartFailed.value = true;
      return false;
    } catch {
      restartFailed.value = true;
      return false;
    } finally {
      isRestarting.value = false;
    }
  };

  const relaunchAppNow = async (): Promise<boolean> => {
    const relaunch = bridgeOf()?.relaunchApp;
    if (relaunch !== undefined) {
      isRestarting.value = true;
      restartFailed.value = false;
      try {
        await relaunch();
        return true;
      } catch {
        restartFailed.value = true;
        return false;
      } finally {
        isRestarting.value = false;
      }
    }
    return restartNow();
  };

  return { canRestart, canRelaunchApp, isRestarting, restartFailed, restartNow, relaunchAppNow };
};
