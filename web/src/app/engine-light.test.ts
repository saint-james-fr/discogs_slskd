import { expect, it } from "vitest";

import type { EngineStatusDto } from "@/shared/ipc";

import { engineLight } from "./engine-light";

const status = (overrides: Partial<EngineStatusDto> = {}): EngineStatusDto => ({
  ready: true,
  severity: "ok",
  detail: "Soulseek is connected and signed in.",
  listenPort: 50300,
  ...overrides,
});

it("is green when Soulseek is connected, and says what the core said", () => {
  expect(engineLight(status(), false)).toEqual({
    state: "ok",
    word: "Connected",
    title: "Soulseek is connected and signed in.",
  });
});

it("is orange while the engine is coming up", () => {
  expect(
    engineLight(status({ ready: false, severity: "pending", detail: "Starting Soulseek…" }), false),
  ).toEqual({
    state: "warn",
    word: "Starting",
    title: "Starting Soulseek…",
  });
  // Nothing read yet is the same state, with a sentence of its own.
  expect(engineLight(undefined, false)).toEqual({
    state: "warn",
    word: "Starting",
    title: "Connecting to Soulseek…",
  });
  // Ready and severity disagree: not green until both say so.
  expect(engineLight(status({ ready: false }), false).state).toBe("warn");
});

it("is red with the reason when the engine failed", () => {
  expect(
    engineLight(status({ ready: false, severity: "fail", detail: "Port 50300 is already in use." }), false),
  ).toEqual({ state: "bad", word: "Offline", title: "Port 50300 is already in use." });
});

it("is red when the status cannot be read at all", () => {
  expect(engineLight(status(), true)).toEqual({
    state: "bad",
    word: "Offline",
    title: "The app could not read the Soulseek status.",
  });
});
