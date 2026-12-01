import type { ReleaseView } from "@/shared/ipc";

export type PrimaryKind = "download" | "take-anyway" | "cancel" | "unskip" | "none";

export type PrimaryAction = { kind: PrimaryKind; label: string };

type Input = Pick<ReleaseView, "release" | "tracks" | "plan" | "activeTransfers">;

/**
 * Hero primary: one **outcome** verb beside the tracklist. Hunt on/off lives on the metrics tile only.
 *
 * | Situation | Primary | Hunt tile | … More (typical) |
 * |-----------|---------|-----------|------------------|
 * | Skipped (`nothing_wanted`) | Unskip & hunt | hidden | Check if filed, Remove |
 * | No wanted tracks / complete (`missing === 0`) | none | tile if wanted>0 & !skipped | Skip, Check, Remove |
 * | Plan has picks | Download n | Hunt/Hunting | Skip, Cancel†, Anyway‡, … |
 * | Below floor only (no picks) | Take anyway | Hunt/Hunting | Skip, Cancel†, … |
 * | Transferring, nothing to queue | Cancel downloads | Hunting | Skip, … |
 * | Not hunted / hunting idle, gaps remain | none | Hunt/Hunting | Skip, Anyway‡, … |
 *
 * † Cancel omitted when it is already primary. ‡ Anyway when below-floor leftouts exist and primary is not Take anyway.
 * Picks beat cancel: you can queue downloads while transfers run.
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
  return { kind: "none", label: "" };
};
