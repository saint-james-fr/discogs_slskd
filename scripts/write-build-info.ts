import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(import.meta.url), "..", "..");

const version = (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string }).version;
let commitSha = "unknown";
try {
  commitSha = execSync("git rev-parse --short=7 HEAD", { cwd: root, encoding: "utf8" }).trim();
} catch {
  /* not a git checkout */
}

const payload = JSON.stringify({ version, commitSha }, null, 2);
writeFileSync(join(root, "build-info.json"), `${payload}\n`, "utf8");
