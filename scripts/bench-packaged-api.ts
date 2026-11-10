import { performance } from "node:perf_hooks";

const base = process.env["BENCH_BASE_URL"] ?? "http://127.0.0.1:3847";

const paths = [
  "/api/health",
  "/api/auto-hunt",
  "/api/inbox/counts",
  "/api/releases?limit=50&offset=0&facets=0",
  "/api/releases?limit=50&offset=0&facets=1",
  "/api/monitor",
] as const;

const one = async (path: string): Promise<number> => {
  const t0 = performance.now();
  const res = await fetch(`${base}${path}`);
  await res.arrayBuffer();
  if (!res.ok) throw new Error(`${path} ${res.status}`);
  return performance.now() - t0;
};

const summarize = (label: string, xs: number[]): void => {
  const sorted = [...xs].sort((a, b) => a - b);
  const p50 = sorted[Math.floor(sorted.length / 2)]!;
  console.log(
    `${p50.toFixed(1).padStart(7)} ms p50  max=${sorted.at(-1)!.toFixed(1).padStart(7)}  ${label}`,
  );
};

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

console.log("Base:", base);
console.log("--- warm (10 samples) ---");
for (const path of paths) {
  const xs: number[] = [];
  for (let i = 0; i < 10; i += 1) {
    xs.push(await one(path));
    await sleep(200);
  }
  summarize(path, xs);
}

console.log("--- 12s poll window (auto + list, facets=0) ---");
const window: number[] = [];
const end = Date.now() + 12_000;
while (Date.now() < end) {
  window.push(await one("/api/auto-hunt"));
  window.push(await one("/api/releases?limit=50&offset=0&facets=0"));
  await sleep(450);
}
summarize("auto-hunt", window.filter((_, i) => i % 2 === 0));
summarize("releases facets=0", window.filter((_, i) => i % 2 === 1));
