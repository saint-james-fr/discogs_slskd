import { execFile, spawn, type ChildProcess } from "node:child_process";

// What must exist before setup can start anything. Checked before the wizard asks a single question,
// so the user learns Docker is missing at step 0 rather than after retyping their Soulseek password at
// step 3. Every failing check carries a short walkthrough, in the order a first-time install does it.
//
// The slskd image is the one slow part (a few hundred MB). It is pulled in the background as soon as
// Docker answers, and its progress is reported here, so filling the rest of the wizard covers the wait
// instead of sitting through it.

export type Prerequisite = {
  id: "docker" | "daemon" | "image";
  label: string;
  ok: boolean;
  // What to do about it, in one sentence.
  detail: string;
  // The same thing as numbered steps. Shown only while the check fails, so a passing check adds no noise.
  steps: string[];
  // Where to go to fix it. Absent when there is nothing to install.
  url?: string;
};

export type PullState = {
  state: "idle" | "pulling" | "done" | "failed";
  // Null until Docker reports a size for at least one layer, which it does a second into the pull.
  percent: number | null;
  detail: string;
};

export type Prerequisites = {
  // True when setup can go ahead. A missing image is not fatal: `docker compose up` pulls it.
  ok: boolean;
  checks: Prerequisite[];
  // The background image download, so the wizard can show it moving rather than a ✕ that never changes.
  pull: PullState;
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

/**
 * Progress of the background pull. Docker prints one line per layer, rewrittten with \r, so the bytes are
 * summed per layer id and the percentage is downloaded/total across the whole image. Anything unparseable
 * only leaves the percentage null; the line is still shown.
 */
let pull: PullState = { state: "idle", percent: null, detail: "" };
const layerBytes = new Map<string, { done: number; total: number }>();

const UNIT_BYTES: Record<string, number> = {
  B: 1,
  kB: 1_000,
  KB: 1_000,
  KiB: 1_024,
  MB: 1_000_000,
  MiB: 1_048_576,
  GB: 1_000_000_000,
  GiB: 1_073_741_824,
};

const SIZE = /([\d.]+)\s*([kKMGT]?i?B)\s*\/\s*([\d.]+)\s*([kKMGT]?i?B)/;
const LAYER_LINE = /^([0-9a-f]{12}):\s*(.*)$/;

const formatPercent = (): number | null => {
  let done = 0;
  let total = 0;
  for (const layer of layerBytes.values()) {
    done += layer.done;
    total += layer.total;
  }
  if (total === 0) return null;
  return Math.min(100, Math.round((done / total) * 100));
};

// Exported so the parser can be tested without a real docker pull running.
export const readPullLine = (line: string): void => {
  const match = LAYER_LINE.exec(line.trim());
  if (match === null) return;
  const id = match[1] ?? "";
  const rest = match[2] ?? "";
  if (rest.startsWith("Pull complete") || rest.startsWith("Already exists")) {
    const known = layerBytes.get(id);
    // A completed layer is done whatever its size; without a size there is nothing to add.
    if (known === undefined) return;
    known.done = known.total;
    // Recompute here too: the last layer to finish moves the bar, and it reports no sizes of its own.
    pull = { ...pull, percent: formatPercent() };
    return;
  }
  const sizes = SIZE.exec(rest);
  if (sizes === null) return;
  const done = Number(sizes[1]) * (UNIT_BYTES[sizes[2] ?? "B"] ?? 1);
  const total = Number(sizes[3]) * (UNIT_BYTES[sizes[4] ?? "B"] ?? 1);
  if (!Number.isFinite(done) || !Number.isFinite(total) || total <= 0) return;
  layerBytes.set(id, { done, total });
  pull = { ...pull, percent: formatPercent(), detail: line.trim() };
};

export const readPullState = (): PullState => pull;

// The running `docker pull`, so a second call is a no-op and a finished one can be abandoned.
let pullChild: ChildProcess | null = null;

// Starts the pull once. Called from the prerequisites read, before anything else, so the very first response
// already says "pulling" and the wizard begins polling. A failed pull is retried on the next read, which is what
// makes "Check again" work; a finished one is left alone, since there is nothing left to fetch.
export const startImagePull = (): void => {
  if (pullChild !== null || (pull.state !== "idle" && pull.state !== "failed")) return;
  layerBytes.clear();
  pull = { state: "pulling", percent: null, detail: "Starting the download…" };
  const child = spawn("docker", ["pull", IMAGE], { stdio: ["ignore", "pipe", "pipe"] });
  pullChild = child;
  const onLine = (chunk: Buffer): void => {
    for (const line of chunk.toString().split(/\r?\n|\r/)) readPullLine(line);
  };
  child.stdout?.on("data", onLine);
  child.stderr?.on("data", onLine);
  child.on("error", () => {
    pullChild = null;
    pull = { state: "failed", percent: null, detail: "The download could not start." };
  });
  child.on("close", (code) => {
    pullChild = null;
    pull =
      code === 0
        ? { state: "done", percent: 100, detail: "The download package is ready." }
        : { state: "failed", percent: null, detail: "The download stopped. Setup will fetch it instead." };
  });
};

// The image was already on disk, so the pull started a moment ago is pointless work.
const stopImagePull = (): void => {
  if (pullChild === null) return;
  pullChild.kill();
  pullChild = null;
  layerBytes.clear();
  pull = { state: "done", percent: 100, detail: "The download package is already on this Mac." };
};

// Only for tests: forget the last pull.
export const resetImagePull = (): void => {
  layerBytes.clear();
  pull = { state: "idle", percent: null, detail: "" };
};

const imageCheck = (downloaded: boolean): Prerequisite => ({
  id: "image",
  label: "Soulseek download",
  ok: downloaded,
  detail: downloaded
    ? "The download package is already on this Mac."
    : pull.state === "pulling"
      ? `Downloading in the background${pull.percent === null ? "" : ` (${pull.percent}%)`}. You can keep going; setup waits for it at the end.`
      : pull.state === "failed"
        ? `The download could not finish. ${pull.detail}`
        : "The download has not started yet. Setup fetches it on the first start; a minute or two of silence is normal.",
  steps: [],
  ...(downloaded ? {} : { url: "https://github.com/slskd/slskd" }),
});

export const readPrerequisites = async (): Promise<Prerequisites> => {
  const checks: Prerequisite[] = [];

  const docker = await run("docker", ["--version"], 8_000);
  // The pull starts as soon as Docker answers, before the image is inspected: otherwise the first response
  // would say "idle", the wizard would never poll, and the progress bar would never appear.
  if (docker.ok) startImagePull();
  checks.push({
    id: "docker",
    label: "Docker Desktop",
    ok: docker.ok,
    detail: docker.ok
      ? docker.output
      : "Not installed yet. Docker Desktop is what runs the Soulseek engine; you install it once and then it just sits there.",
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
  const daemon = docker.ok ? await run("docker", ["info", "--format", "{{.ServerVersion}}"], 10_000) : { ok: false, output: "" };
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

  // Not a failure when absent: compose pulls it on the first `up`, and the background pull usually beats the
  // user to the end of the wizard anyway.
  const image = daemon.ok ? await run("docker", ["image", "inspect", IMAGE, "--format", "{{.Id}}"], 10_000) : { ok: false, output: "" };
  // Nothing to fetch when it is already here, so the pull started above is abandoned rather than left running.
  if (image.ok) stopImagePull();
  checks.push(imageCheck(image.ok));

  // Only Docker and its daemon block setup. A missing image is a download, not a missing prerequisite.
  const ok = checks.filter((check) => check.id !== "image").every((check) => check.ok);
  return { ok, checks, pull: readPullState() };
};
