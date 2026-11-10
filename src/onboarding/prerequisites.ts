import { execFile } from "node:child_process";

// What must exist before setup can start anything. Checked before the wizard asks a single question,
// so the user learns Docker is missing at step 0 rather than after retyping their Soulseek password at
// step 3. Every failing check carries a short walkthrough, in the order a first-time install does it.
//
// Soulseek itself is no longer a prerequisite: slskd ships inside the app as a native binary. Docker remains
// because Redis — the live-update event stream — still runs as a container.

export type Prerequisite = {
  id: "docker" | "daemon";
  label: string;
  ok: boolean;
  // What to do about it, in one sentence.
  detail: string;
  // The same thing as numbered steps. Shown only while the check fails, so a passing check adds no noise.
  steps: string[];
  // Where to go to fix it. Absent when there is nothing to install.
  url?: string;
};

export type Prerequisites = {
  // True when setup can go ahead.
  ok: boolean;
  checks: Prerequisite[];
};

const DOCKER_DOWNLOAD = "https://www.docker.com/products/docker-desktop/";

// Runs the command and resolves with its stdout, or null when it could not run at all.
const run = (file: string, args: string[], timeoutMs: number): Promise<{ ok: boolean; output: string }> =>
  new Promise((resolve) => {
    execFile(file, args, { timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      const output = `${stdout}${stderr}`.trim();
      resolve({ ok: error === null, output });
    });
  });

export const readPrerequisites = async (): Promise<Prerequisites> => {
  const checks: Prerequisite[] = [];

  const docker = await run("docker", ["--version"], 8_000);
  checks.push({
    id: "docker",
    label: "Docker Desktop",
    ok: docker.ok,
    detail: docker.ok
      ? docker.output
      : "Not installed yet. Docker Desktop runs the live-update service; you install it once and then it just sits there.",
    // The install is the part a first-timer cannot guess, so it is spelled out rather than linked to.
    steps: docker.ok
      ? []
      : [
          "Download Docker Desktop for Mac from the link below. Apple chip if your Mac is from 2021 or later, Intel otherwise (Apple menu → About This Mac).",
          "Open the downloaded .dmg, then drag the whale into Applications.",
          "Open Docker Desktop once and accept the terms. It asks for your password to install its components.",
          "Leave it running and wait until the whale in the menu bar stops animating, then press Check again.",
        ],
    ...(docker.ok ? {} : { url: DOCKER_DOWNLOAD }),
  });

  // The CLI existing is not enough: Docker Desktop often sits installed but not started. Only claim that
  // once the CLI is actually there, so a machine with no Docker gets the install steps and not a bad guess.
  const daemon = docker.ok
    ? await run("docker", ["info", "--format", "{{.ServerVersion}}"], 10_000)
    : { ok: false, output: "" };
  checks.push({
    id: "daemon",
    label: "Docker engine running",
    ok: daemon.ok,
    detail: daemon.ok
      ? `Docker ${daemon.output} is running.`
      : docker.ok
        ? "Docker Desktop is installed but not open. It has to stay open while darksoulseek runs."
        : "Waiting on the install above. Come back here once Docker Desktop is open.",
    steps: daemon.ok
      ? []
      : [
          "Open Docker Desktop from Applications, or with Spotlight (Cmd+Space, type Docker).",
          "Wait for the whale in the menu bar to stop animating. That animation is the engine starting; it takes a moment after a login.",
          "Press Check again.",
        ],
    ...(daemon.ok ? {} : { url: DOCKER_DOWNLOAD }),
  });

  const ok = checks.every((check) => check.ok);
  return { ok, checks };
};
