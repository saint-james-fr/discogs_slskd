import { execSync } from "node:child_process";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");

const run = (command: string): void => {
  execSync(command, { cwd: root, stdio: "inherit", env: process.env });
};

// The native slskd binary is now the Soulseek engine, so a bundle without it cannot download anything. The
// per-target check lives in verify-release-target.ts, which both the mac and Windows builds call, so a payload
// is validated against the platform it is meant for rather than against this machine.
run("yarn test:critical");
run("yarn typecheck");
run("yarn write-build-info && yarn build:web && tsx scripts/build-electron.ts");
run("tsx scripts/verify-release-target.ts --target=darwin-arm64");
run("tsx scripts/verify-packaged-boot.ts");
