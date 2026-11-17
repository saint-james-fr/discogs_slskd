const listeners: (() => void)[] = [];

/** Remembers a test's notice bridge so `stopNoticeBridges` can end it. Imports nothing, so a test's `vi.mock`
 * still applies to the app modules it loads. */
export const trackNoticeBridge = (unlisten: () => void) => {
  listeners.push(unlisten);
};

/** Runs after each test, before the IPC mocks are cleared. */
export const stopNoticeBridges = () => {
  for (const unlisten of listeners.splice(0)) {
    unlisten();
  }
};
