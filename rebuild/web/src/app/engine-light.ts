import type { EngineStatusDto } from "@/shared/ipc";

/**
 * The engine's light, in one mapping used by the rail and by Settings: green when Soulseek is connected, orange
 * while it is coming up, red when it is not working. The `title` is the sentence a person reads, so the rail's dot
 * says why without a page of its own.
 */
export type EngineLight = { state: "ok" | "warn" | "bad"; word: string; title: string };

export const engineLight = (status: EngineStatusDto | undefined, unreadable: boolean): EngineLight => {
  const detail = (status?.detail ?? "").trim();
  if (unreadable) {
    return { state: "bad", word: "Offline", title: "The app could not read the Soulseek status." };
  }
  if (status?.severity === "fail") {
    return { state: "bad", word: "Offline", title: detail || "Soulseek is not available." };
  }
  if (!status || status.severity === "pending" || !status.ready) {
    return { state: "warn", word: "Starting", title: detail || "Connecting to Soulseek…" };
  }
  return { state: "ok", word: "Connected", title: detail || "Soulseek is connected and signed in." };
};
