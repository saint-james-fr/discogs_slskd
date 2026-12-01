/**
 * The daemon's login, from the browser's side: the desktop window never sees it.
 *
 * There is one account and one password. The cookie the login sets is HttpOnly, so this module never reads it: it
 * asks the daemon instead, with a command the login gates.
 */
import { commands } from "@/shared/ipc";
import { inShell } from "@/shared/ipc/transport";

/** Whether this bundle is running without a Tauri shell around it. */
export const inBrowser = (): boolean => !inShell();

/** Whether the daemon would answer a command right now. A refused login is not an error: it is the answer. */
export const signedIn = async (): Promise<boolean> => {
  try {
    await commands.getAppInfo();
    return true;
  } catch (failure) {
    return !isUnauthorized(failure);
  }
};

const isUnauthorized = (failure: unknown): boolean =>
  typeof failure === "object" && failure !== null && "code" in failure && failure.code === "unauthorized";

/** What the login attempt did. */
type SignIn = "ok" | "wrong" | "throttled";

export const signIn = async (password: string): Promise<SignIn> => {
  const response = await fetch("/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password }),
  });
  if (response.ok) {
    return "ok";
  }
  if (response.status === 429) {
    return "throttled";
  }
  if (response.status === 401) {
    return "wrong";
  }
  throw new Error(`the daemon answered ${String(response.status)}`);
};

/** Ends the session and reloads into the login page. The daemon clears the cookie; the page must forget its data. */
export const signOut = async (): Promise<void> => {
  await fetch("/api/logout", { method: "POST" });
  window.location.reload();
};
