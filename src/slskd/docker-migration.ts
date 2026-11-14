import { execFile } from "node:child_process";

export const RUNTIME_MARKER = ".slskd-runtime";
export const RUNTIME_NATIVE = "native";
export const RUNTIME_DOCKER = "docker";

export type MigrationOutcome =
  | { kind: "not_needed"; reason: "already_native" | "fresh_install" | "docker_absent" }
  | { kind: "stopped_container" }
  | { kind: "failed"; message: string };

export type MigrationDeps = {
  dataDir: string;
  isConfigured: boolean;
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
  if (marker === RUNTIME_NATIVE) return { kind: "not_needed", reason: "already_native" };

  if (!deps.isConfigured) {
    deps.writeMarker?.(RUNTIME_NATIVE);
    return { kind: "not_needed", reason: "fresh_install" };
  }

  const state = await composeSlskdState(deps);
  if (state === null) {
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
    return { kind: "failed", message: `Could not stop the slskd container: ${stop.output}` };
  }
  deps.writeMarker?.(RUNTIME_NATIVE);
  return { kind: "stopped_container" };
};

export const shouldMigrate = (marker: string | null, isConfigured: boolean): boolean =>
  marker !== RUNTIME_NATIVE && marker !== RUNTIME_DOCKER && isConfigured;