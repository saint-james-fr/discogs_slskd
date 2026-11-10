export type StartupStatus = {
  busy: boolean;
  message: string;
};

let busy = true;
let message = "Opening library database…";

export const setStartupMessage = (next: string): void => {
  message = next;
};

export const finishStartup = (): void => {
  busy = false;
  message = "";
};

export const readStartupStatus = (): StartupStatus => ({ busy, message });
