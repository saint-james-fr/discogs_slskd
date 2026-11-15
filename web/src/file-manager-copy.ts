type ClientPlatform = "darwin" | "win32" | "linux" | "unknown";

const clientPlatform = (): ClientPlatform => {
  const fromDom = document.documentElement.dataset.platform;
  if (fromDom === "darwin" || fromDom === "win32" || fromDom === "linux") return fromDom;
  if (typeof navigator !== "undefined" && /Win/i.test(navigator.userAgent)) return "win32";
  if (typeof navigator !== "undefined" && /Mac/i.test(navigator.userAgent)) return "darwin";
  if (typeof navigator !== "undefined" && /Linux/i.test(navigator.userAgent)) return "linux";
  return "unknown";
};

const fileManagerName = (): string | null => {
  switch (clientPlatform()) {
    case "darwin":
      return "Finder";
    case "win32":
      return "File Explorer";
    default:
      return null;
  }
};

export const showReleaseInFileManagerLabel = (): string => {
  const name = fileManagerName();
  return name === null ? "Show release folder" : `Show release in ${name}`;
};

export const showReleaseInFileManagerTitle = (): string => {
  const name = fileManagerName();
  return name === null ? "Open this release's folder" : `Open this release's folder in ${name}`;
};