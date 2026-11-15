import type { NextAction } from "./next-action.ts";
import type { GapReadiness } from "./gap-readiness.ts";

export const nextForIncompleteGap = (readiness: GapReadiness, base: NextAction): NextAction => {
  if (!readiness.fullyReady) return base;
  return {
    kind: "review",
    headline: "Ready to queue",
    detail: "All missing tracks have sources above your floor",
    label: base.label,
    tone: "ok",
  };
};