import { defineConfig } from "vitest/config";

// There is no external store to serialise around any more: the live stream, telemetry and peer clocks are all
// SQLite tables inside the same process, so every suite runs in parallel.
export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
  },
});
