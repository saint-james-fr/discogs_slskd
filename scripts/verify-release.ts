import { execSync } from "node:child_process";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");

const run = (command: string): void => {
  execSync(command, { cwd: root, stdio: "inherit", env: process.env });
};

run("yarn test:critical");
run("yarn typecheck");
run("yarn write-build-info && yarn build:web && tsx scripts/build-electron.ts");
run("tsx scripts/verify-packaged-boot.ts");
