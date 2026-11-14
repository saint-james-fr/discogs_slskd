/**
 * Dev-only: block `vite` until the API accepts /api/health so the proxy does not spam ECONNREFUSED on first paint.
 */
const host = process.env["APP_HOST"]?.trim() || "127.0.0.1";
const port = Number(process.env["APP_PORT"]?.trim() || "3000");
const url = `http://${host}:${port}/api/health`;
const deadline = Date.now() + 60_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

while (Date.now() < deadline) {
  try {
    const response = await fetch(url);
    if (response.ok) process.exit(0);
  } catch {
    /* server still booting */
  }
  await sleep(250);
}

console.error(
  [
    `API did not respond at ${url} within 60s.`,
    "",
    "Check the server log for errors. Common causes:",
    "  • Quit the installed darksoulseek.app (dev-guard blocks when it is running)",
    "  • Node 26: run `nvm use` in this repo",
    "  • Port in use: set APP_PORT in .env",
  ].join("\n"),
);
process.exit(1);