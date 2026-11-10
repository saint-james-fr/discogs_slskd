import { execFile } from "node:child_process";

// One-way move from a Docker-run slskd to the native one, on an install that already has a container.
//
// The only thing that can go wrong is two slskd instances at once: the container holds port 5030, so the native
// process cannot bind, and both would write into the same data directory. So the container is stopped first, and
// only then is the marker written. Nothing is deleted: the compose service, the image and the bind mounts stay on
// disk, which is what makes DARKSOULSEEK_SLSKD_RUNTIME=docker a complete rollback.

export const RUNTIME_MARKER = ".slskd-runtime";
export const RUNTIME_NATIVE = "native";
export const RUNTIME_DOCKER = "docker";

export type MigrationOutcome =
  | { kind: "not_needed"; reason: "already_native" | "fresh_install" | "docker_absent" }
  | { kind: "stopped_container" }
  | { kind: "failed"; message: string };

export type MigrationDeps = {
  // Where the marker lives: the app data directory, beside .env.
  dataDir: string;
  // True when .env holds a filled slskd key, i.e. this install has been configured before.
  isConfigured: boolean;
  // Injected so the migration can be tested without Docker.
  runDocker?: (args: string[]) => Promise<{ ok: boolean; output: string }>;
  composeDir: string;
  envFile: string;
  readMarker?: () => string | null;
  writeMarker?: (value: string) => void;
};

const runCompose = async (
  deps: Pick<MigrationDeps, "composeDir" | "envFile">,
  args: string[],
): Promise<{ ok: boolean; output: string }> =>
  new Promise((resolve) => {
    execFile(
      "docker",
      ["compose", "--project-name", "darksoulseek", "--env-file", deps.envFile, ...args],
      { cwd: deps.composeDir, timeout: 60_000, env: process.env },
      (error, stdout, stderr) => {
        const output = `${stdout}${stderr}`.trim();
        resolve({ ok: error === null, output: output === "" && error !== null ? error.message : output });
      },
    );
  });

// "running" | "stopped" | "absent" for the slskd service, or null when Docker cannot answer at all.
export const composeSlskdState = async (deps: MigrationDeps): Promise<"running" | "stopped" | "absent" | null> => {
  const run = deps.runDocker ?? ((args: string[]) => runCompose(deps, args));
  const all = await run(["ps", "-a", "--format", "{{.Service}} {{.State}}"]);
  if (!all.ok) return null;
  const line = all.output
    .split("\n")
    .map((entry) => entry.trim())
    .find((entry) => entry.startsWith("slskd"));
  if (line === undefined) return "absent";
  return line.includes("running") ? "running" : "stopped";
};

export const migrateSlskdRuntime = async (deps: MigrationDeps): Promise<MigrationOutcome> => {
  const marker = deps.readMarker?.() ?? null;
  if (marker === RUNTIME_DOCKER) return { kind: "not_needed", reason: "already_native" };
  // The marker being native means an earlier boot already did this.
  if (marker === RUNTIME_NATIVE) return { kind: "not_needed", reason: "already_native" };

  // A fresh install never had a container. Probing Docker there would only add a failure mode.
  if (!deps.isConfigured) {
    deps.writeMarker?.(RUNTIME_NATIVE);
    return { kind: "not_needed", reason: "fresh_install" };
  }

  const state = await composeSlskdState(deps);
  if (state === null) {
    // Docker not installed (or its daemon is down). A native install does not need it, so proceed.
    deps.writeMarker?.(RUNTIME_NATIVE);
    return { kind: "not_needed", reason: "docker_absent" };
  }
  if (state === "stopped" || state === "absent") {
    deps.writeMarker?.(RUNTIME_NATIVE);
    return { kind: "not_needed", reason: "already_native" };
  }

  const run = deps.runDocker ?? ((args: string[]) => runCompose(deps, args));
  const stop = await run(["stop", "slskd"]);
  if (!stop.ok) {
    // Do not write the marker: the next launch retries rather than leaving two engines fighting for the port.
    return { kind: "failed", message: `Could not stop the slskd container: ${stop.output}` };
  }
  deps.writeMarker?.(RUNTIME_NATIVE);
  return { kind: "stopped_container" };
};

// Test seam: the pure decision, with Docker's answer supplied instead of queried.
export const shouldMigrate = (marker: string | null, isConfigured: boolean): boolean =>
  marker !== RUNTIME_NATIVE && marker !== RUNTIME_DOCKER && isConfigured;
