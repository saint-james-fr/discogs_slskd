import { execFile } from "node:child_process";

// What must exist before setup can start anything. Checked before the wizard asks a single question,
// so the user learns Docker is missing at step 0 rather than after retyping their Soulseek password at
// step 3. Each failing check carries a link to the page that fixes it.

export type Prerequisite = {
  id: "docker" | "daemon" | "image";
  label: string;
  ok: boolean;
  // What to do about it, in one line.
  detail: string;
  // Where to go to fix it. Absent when there is nothing to install.
  url?: string;
};

export type Prerequisites = {
  // True when setup can go ahead. A missing image is not fatal: `docker compose up` pulls it.
  ok: boolean;
  checks: Prerequisite[];
};

const DOCKER_DOWNLOAD = "https://www.docker.com/products/docker-desktop/";
const IMAGE = "slskd/slskd:latest";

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
    label: "Docker",
    ok: docker.ok,
    detail: docker.ok ? docker.output : "Docker is not installed, or not on your PATH. slskd cannot run without it.",
    ...(docker.ok ? {} : { url: DOCKER_DOWNLOAD }),
  });

  // The CLI existing is not enough: Docker Desktop often sits installed but not started.
  const daemon = docker.ok ? await run("docker", ["info", "--format", "{{.ServerVersion}}"], 10_000) : { ok: false, output: "" };
  checks.push({
    id: "daemon",
    label: "Docker engine running",
    ok: daemon.ok,
    detail: daemon.ok
      ? `Docker ${daemon.output} is running.`
      : "Docker is installed but not running. Start Docker Desktop and try again.",
    ...(daemon.ok ? {} : { url: DOCKER_DOWNLOAD }),
  });

  // Not a failure when absent: compose pulls it on the first `up`. Reported so a slow first start
  // is expected rather than surprising.
  const image = daemon.ok ? await run("docker", ["image", "inspect", IMAGE, "--format", "{{.Id}}"], 10_000) : { ok: false, output: "" };
  checks.push({
    id: "image",
    label: "slskd image",
    ok: image.ok,
    detail: image.ok
      ? `${IMAGE} is already downloaded.`
      : `${IMAGE} is not downloaded yet. Setup downloads it on the first start, which takes a minute or two.`,
    ...(image.ok ? {} : { url: "https://github.com/slskd/slskd" }),
  });

  // Only Docker and its daemon block setup. A missing image is a download, not a missing prerequisite.
  const ok = checks.filter((check) => check.id !== "image").every((check) => check.ok);
  return { ok, checks };
};
