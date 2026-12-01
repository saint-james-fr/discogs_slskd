/**
 * The one place the web talks to its shell.
 *
 * Every generated command and every event goes through this module, so a second transport — the daemon's HTTP API —
 * can implement the same surface without touching `bindings.ts` or the tests that mock through `mockCommands`.
 * Today this is a thin re-export of Tauri's IPC, and that is deliberately the whole file.
 *
 * The contract a replacement must keep:
 * - `invoke(name, args)` resolves with the command's DTO or rejects with `{ code, message }`.
 * - `listen(name, cb)` resolves with an unlisten function.
 * - `mockIPC(handler)` intercepts `invoke` for tests and returns a cleanup function.
 */
export { invoke, type InvokeOptions } from "@tauri-apps/api/core";
export {
  emit,
  emitTo,
  listen,
  once,
  type Event,
  type EventCallback,
  type EventTarget,
} from "@tauri-apps/api/event";
export { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
