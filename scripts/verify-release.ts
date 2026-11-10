import { execSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");

const run = (command: string): void => {
  execSync(command, { cwd: root, stdio: "inherit", env: process.env });
};

// The native slskd binary is now the Soulseek engine, so a bundle without it cannot download anything. Checked
// after the bundle build and before the boot smoke test, so the failure names the missing binary instead of
// surfacing later as a splash screen that says "Soulseek couldn't start".
const requireSlskdBinary = (): void => {
  const binary = join(root, "dist", "slskd", "slskd");
  if (!existsSync(binary)) {
    throw new Error(`verify-release: ${binary} is missing. Run \`yarn slskd:fetch\` and rebuild.`);
  }
  const mode = statSync(binary).mode;
  // Slskd is spawned directly; without the execute bit the spawn fails with EACCES at runtime, not at build time.
  if ((mode & 0o111) === 0) {
    throw new Error(`verify-release: ${binary} is not executable (mode ${mode.toString(8)}).`);
  }
  const version = execSync(`"${binary}" --version`, { encoding: "utf8" }).trim();
  if (!/^\d+\.\d+/.test(version)) {
    throw new Error(`verify-release: slskd --version printed "${version}", which is not a version.`);
  }
  console.log(`verify-release: slskd ${version.split(" ")[0]} ready`);
};

run("yarn test:critical");
run("yarn typecheck");
run("yarn write-build-info && yarn build:web && tsx scripts/build-electron.ts");
requireSlskdBinary();
run("tsx scripts/verify-packaged-boot.ts");
