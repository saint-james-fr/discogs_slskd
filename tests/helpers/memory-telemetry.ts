import type { Telemetry, TelemetryStore } from "../../src/downloads/telemetry-store.ts";

// In-process stand-in for the Redis telemetry store. Set down to simulate a Redis outage.
export type MemoryTelemetry = TelemetryStore & {
  samples: Map<number, Telemetry>;
  down: boolean;
};

export const createMemoryTelemetry = (): MemoryTelemetry => {
  const samples = new Map<number, Telemetry>();
  const memory: MemoryTelemetry = {
    samples,
    down: false,
    read: async (downloadIds) => {
      if (memory.down) return null;
      const found = new Map<number, Telemetry>();
      for (const id of downloadIds) {
        const sample = samples.get(id);
        if (sample !== undefined) found.set(id, sample);
      }
      return found;
    },
    write: async (rows) => {
      if (memory.down) return false;
      for (const [id, sample] of rows) samples.set(id, sample);
      return true;
    },
    forget: async (downloadIds) => {
      if (memory.down) return false;
      for (const id of downloadIds) samples.delete(id);
      return true;
    },
  };
  return memory;
};
