import type { PrimaryKind } from "./release-action";
import type { ReleaseView } from "@/shared/ipc";

export type MenuActionKey =
  "skip" | "cancel" | "anyway" | "check" | "manual" | "repick" | "delete-files" | "remove";

export type MenuContext = {
  skipped: boolean;
  hasFiled: boolean;
  scope: ReleaseView["release"]["scope"];
  activeTransferCount: number;
  belowFloorCount: number;
  primaryKind: PrimaryKind;
};

/**
 * Keys for … More, in display order. Primary duplicates are stripped (`cancel`, `anyway`).
 * Hunt never appears here; Discogs is on the title, not the menu.
 */
export const menuActionKeys = (ctx: MenuContext): MenuActionKey[] => {
  const keys: MenuActionKey[] = [];
  if (!ctx.skipped) {
    keys.push("skip");
  }
  if (ctx.activeTransferCount > 0 && ctx.primaryKind !== "cancel") {
    keys.push("cancel");
  }
  if (ctx.belowFloorCount > 0 && ctx.primaryKind !== "take-anyway") {
    keys.push("anyway");
  }
  if (ctx.hasFiled) {
    keys.push("check");
  }
  keys.push("manual");
  if (ctx.scope === "other") {
    keys.push("repick");
  }
  if (ctx.hasFiled) {
    keys.push("delete-files");
  }
  keys.push("remove");
  return keys;
};

export const repickMenuLabel = (discogsUrl: string | null | undefined): string =>
  discogsUrl ? "Not the release you meant?" : "Enrich with Discogs";
