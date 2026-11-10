import { performance } from "node:perf_hooks";

const base = process.env["BENCH_BASE_URL"] ?? "http://127.0.0.1:3847";
const path = "/api/auto-hunt";

const one = async (): Promise<number> => {
  const t0 = performance.now();
  const res = await fetch(`${base}${path}`);
  await res.arrayBuffer();
  if (!res.ok) throw new Error(`${res.status}`);
  return performance.now() - t0;
};

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const summarize = (label: string, xs: number[]): void => {
  const sorted = [...xs].sort((a, b) => a - b);
  const p50 = sorted[Math.floor(sorted.length / 2)]!;
  const p95 = sorted[Math.floor(sorted.length * 0.95)]!;
  console.log(
    `${p50.toFixed(1).padStart(7)} ms p50  p95=${p95.toFixed(1).padStart(7)}  max=${sorted.at(-1)!.toFixed(1).padStart(7)}  ${label}`,
  );
};

console.log("Base:", base, path);
const warm: number[] = [];
for (let i = 0; i < 30; i += 1) {
  warm.push(await one());
  await sleep(100);
}
summarize("warm 30 @ 100ms", warm);

console.log("--- 15s through download poll (~3s) ---");
const duringPoll: number[] = [];
const end = Date.now() + 15_000;
while (Date.now() < end) {
  duringPoll.push(await one());
  await sleep(250);
}
summarize("during poll", duringPoll);
