import type { PickDto, ReleaseView } from "@/shared/ipc";

/**
 * The picks for tracks the plan left out below the floor: the best-ranked source that holds each one. Only ever
 * sent because the user chose "Take anyway"; the plan itself never crosses the floor.
 */
export const belowFloorPicks = (
  view: Pick<ReleaseView, "tracks" | "candidates" | "plan">,
  positions?: readonly string[],
): PickDto[] => {
  const wanted = new Set(
    positions ?? view.plan.leftOut.filter((left) => left.why === "below_floor").map((left) => left.position),
  );
  const picks: PickDto[] = [];
  view.tracks.forEach((track, index) => {
    if (!wanted.has(track.position) || !track.wanted || track.filed) {
      return;
    }
    const candidate = view.candidates.find((each) => (each.tracks[index] ?? null) !== null);
    const file = candidate?.tracks[index] ?? null;
    if (candidate && file) {
      picks.push({
        position: track.position,
        peer: candidate.peer,
        remotePath: file.path,
      });
    }
  });
  return picks;
};
