import type { ReleaseView } from "@/shared/ipc";

type PrimaryKind = "hunt" | "hunt-missing" | "download" | "take-anyway" | "cancel" | "unskip" | "none";

export type PrimaryAction = { kind: PrimaryKind; label: string };

type Input = Pick<ReleaseView, "release" | "tracks" | "plan" | "activeTransfers">;

/**
 * The one action the page offers for its state. Everything else lives under "More"; the rule is the state table in
 * the plan, and it must not offer a download the plan cannot fill.
 */
export const primaryAction = (view: Input): PrimaryAction => {
  if (view.release.status === "nothing_wanted") {
    return { kind: "unskip", label: "Unskip & hunt" };
  }
  const missing = view.tracks.filter((track) => track.wanted && !track.filed).length;
  if (missing === 0) {
    return { kind: "none", label: "" };
  }
  if (view.plan.picks.length > 0) {
    return { kind: "download", label: `Download ${String(view.plan.picks.length)}` };
  }
  if (view.plan.leftOut.some((left) => left.why === "below_floor")) {
    return { kind: "take-anyway", label: "Take anyway" };
  }
  if (view.activeTransfers.length > 0) {
    return { kind: "cancel", label: "Cancel downloads" };
  }
  if (view.release.hunting) {
    return { kind: "hunt-missing", label: "Hunt missing now" };
  }
  return { kind: "hunt", label: "Hunt" };
};
