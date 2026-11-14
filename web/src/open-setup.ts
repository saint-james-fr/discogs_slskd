import { setupPath } from "./route.ts";

export const openSetupWizard = (): void => {
  window.history.pushState(null, "", setupPath());
  window.dispatchEvent(new PopStateEvent("popstate"));
};