import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { app } from "electron";

export const readPackagedBuildInfo = (): { commitSha: string } => {
  const candidates = [
    join(app.getAppPath(), "dist", "electron", "build-info.json"),
    join(app.getAppPath(), "build-info.json"),
  ];
  for (const path of candidates) {
    if (!existsSync(path)) continue;
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { commitSha?: string };
    if (typeof parsed.commitSha === "string") return { commitSha: parsed.commitSha };
  }
  return { commitSha: "dev" };
};
