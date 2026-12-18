/**
 * The one place the web talks to its shell: Tauri IPC inside the desktop app, HTTP in a browser.
 *
 * The generated `commands` and `events` objects go through this module, and so does every test that mocks them,
 * because `mockIPC` installs `__TAURI_INTERNALS__` before a component renders. That is what lets one bundle run in
 * the desktop window and in a browser without a second frontend.
 *
 * The contract:
 * - `invoke(name, args)` resolves with the command's DTO or rejects with `{ code, message }`.
 * - `listen(name, cb)` resolves with an unlisten function; over HTTP the notices arrive as server-sent events.
 * - `mockIPC`/`clearMocks` are the test seam, unchanged.
 */
import { invoke as tauriInvoke, type InvokeArgs, type InvokeOptions } from "@tauri-apps/api/core";
import * as tauriEvent from "@tauri-apps/api/event";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";

export { clearMocks, mockIPC };
export type { InvokeOptions } from "@tauri-apps/api/core";
export type { Event, EventCallback, EventTarget } from "@tauri-apps/api/event";

/** Decided per call, not at import: a test installs its mock before anything renders. */
export const inShell = (): boolean => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** Set once a request has answered: a 401 before that is the bootstrap check, not an expiry. */
let established = false;

/** Long enough for a congested daemon; short enough to replace an infinite skeleton. */
const HTTP_COMMAND_TIMEOUT_MS = 60_000;

/** What both transports reject with, so `errorMessage` reads either. */
type WireError = { code?: string; message?: string };

/** An HTTP failure, as an `Error` so it can be thrown, carrying the same `code` the IPC error has. */
class CommandFailure extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const httpInvoke = async <T>(name: string, args?: InvokeArgs): Promise<T> => {
  const init: RequestInit = {
    method: "POST",
    headers: { "content-type": "application/json" },
    signal: AbortSignal.timeout(HTTP_COMMAND_TIMEOUT_MS),
  };
  if (args !== undefined) {
    init.body = JSON.stringify(args);
  }
  const response = await fetch(`/api/${name}`, init);
  if (!response.ok) {
    if (response.status === 401 && established) {
      // The session expired under a running page: the shell asks for the password again.
      window.dispatchEvent(new Event("session-expired"));
    }
    const body = (await response.json().catch((): WireError => ({}))) as WireError;
    throw new CommandFailure(body.code ?? "internal", body.message ?? response.statusText);
  }
  established = true;
  return (await response.json()) as T;
};

export const invoke = <T>(name: string, args?: InvokeArgs, options?: InvokeOptions): Promise<T> =>
  inShell() ? tauriInvoke<T>(name, args, options) : httpInvoke<T>(name, args);

/**
 * One stream per page, opened on the first `listen`. The daemon does not hello with `invalidate_all` (that
 * duplicated every cold-load query). A reconnect — an open after the first, or after a connection error — synthesizes
 * one so a mid-session gap still resets.
 */
const handlers = new Map<string, Set<(event: tauriEvent.Event<unknown>) => void>>();
let stream: EventSource | null = null;
let streamOpened = false;
let streamGap = false;

const dispatchNotice = (payload: unknown) => {
  for (const handler of handlers.get("notice") ?? []) {
    handler({ event: "notice", id: 0, payload });
  }
};

const ensureStream = () => {
  if (stream !== null || inShell()) {
    return;
  }
  stream = new EventSource("/events");
  stream.addEventListener("error", () => {
    streamGap = true;
  });
  stream.addEventListener("open", () => {
    const reconnected = streamOpened || streamGap;
    streamOpened = true;
    streamGap = false;
    if (reconnected) {
      dispatchNotice({ kind: "invalidate_all" });
    }
  });
  for (const name of ["notice", "lookup-progress", "maintenance-progress"]) {
    stream.addEventListener(name, (raw) => {
      const payload = JSON.parse((raw as MessageEvent<string>).data) as unknown;
      for (const handler of handlers.get(name) ?? []) {
        handler({ event: name, id: 0, payload });
      }
    });
  }
};

export const listen = <T>(name: string, callback: tauriEvent.EventCallback<T>): Promise<() => void> => {
  if (inShell()) {
    return tauriEvent.listen<T>(name, callback);
  }
  ensureStream();
  const handler = (event: tauriEvent.Event<unknown>) => {
    callback(event as tauriEvent.Event<T>);
  };
  const forName = handlers.get(name) ?? new Set();
  forName.add(handler);
  handlers.set(name, forName);
  return Promise.resolve(() => {
    forName.delete(handler);
  });
};

export const once = <T>(name: string, callback: tauriEvent.EventCallback<T>): Promise<() => void> => {
  if (inShell()) {
    return tauriEvent.once<T>(name, callback);
  }
  let unlisten: (() => void) | undefined;
  void listen<T>(name, (event) => {
    unlisten?.();
    callback(event);
  }).then((off) => {
    unlisten = off;
  });
  return Promise.resolve(() => {
    unlisten?.();
  });
};

/** The browser is a listener, not a source: nothing in the app emits, and pretending would hide the difference. */
export const emit = (name: string, payload?: unknown): Promise<void> => {
  if (inShell()) {
    return tauriEvent.emit(name, payload);
  }
  return Promise.reject(
    new Error(
      `\`${name}\` (${payload === undefined ? "without" : "with"} a payload) can only be emitted by the server over HTTP`,
    ),
  );
};

export const emitTo = (
  target: tauriEvent.EventTarget | string,
  name: string,
  payload?: unknown,
): Promise<void> => {
  if (inShell()) {
    return tauriEvent.emitTo(target, name, payload);
  }
  return emit(`${typeof target === "string" ? target : target.kind}:${name}`, payload);
};
