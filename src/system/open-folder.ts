import { spawn } from "node:child_process";

const openCommand = (): string => {
  if (process.platform === "darwin") return "open";
  if (process.platform === "win32") return "explorer";
  return "xdg-open";
};

// Opens the folder in the OS file manager. Fire and forget: the app does not wait for the window.
export const openFolder = (path: string): void => {
  const child = spawn(openCommand(), [path], { detached: true, stdio: "ignore" });
  child.on("error", (error) => {
    console.error(`Could not open ${path}`, error);
  });
  child.unref();
};
