/**
 * Starts a slow bulk download-best job against the running dev API for footer UI testing.
 * Usage: BULK_PACE_MS=800 yarn dev:server  (then) npx tsx scripts/demo-bulk-queue-ui.ts
 * Open http://127.0.0.1:5173/handling while the job runs.
 */
const API = process.env["DEMO_API"] ?? "http://127.0.0.1:3000";

const main = async (): Promise<void> => {
  const list = (await fetch(
    `${API}/api/releases?statuses=candidates_found&limit=20&offset=0&facets=false`,
  ).then((r) => r.json())) as { items: { releaseId: number }[] };
  const releaseIds = list.items.map((row) => row.releaseId).slice(0, 10);
  if (releaseIds.length < 3) {
    console.error("Need at least 3 releases with candidates_found.");
    process.exit(1);
  }
  const enqueued = (await fetch(`${API}/api/downloads/best`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ releaseIds }),
  }).then((r) => r.json())) as { kind: string; jobId?: string; accepted?: number[] };
  console.log("Enqueued download best:", enqueued);
  const queue = await fetch(`${API}/api/work-queue`).then((r) => r.json());
  console.log("Work queue bulk:", JSON.stringify(queue.bulk, null, 2));
  console.log("→ Browser: http://127.0.0.1:5173/handling (footer: progress + Stop)");
};

void main();
