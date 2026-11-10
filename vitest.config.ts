import { defineConfig } from "vitest/config";

/** Suites that keep long-lived ioredis connections. Each pins its own logical DB; they still must not start in parallel. */
export const REDIS_INTEGRATION_TESTS = [
  "tests/clock-store.test.ts",
  "tests/telemetry-store.test.ts",
  "tests/live-stream.test.ts",
  "tests/live-events.test.ts",
  "tests/live-socket.test.ts",
] as const;

export default defineConfig({
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["tests/**/*.test.ts"],
          exclude: [...REDIS_INTEGRATION_TESTS],
        },
      },
      {
        extends: true,
        test: {
          name: "redis",
          include: [...REDIS_INTEGRATION_TESTS],
          // One file at a time: each suite opens several connections to localhost:6380.
          fileParallelism: false,
          maxWorkers: 1,
        },
      },
    ],
  },
});
