import type { RouteLocationRaw } from "vue-router";

import type { IconName } from "./icons";
import type { PillTone } from "./UiPill.vue";

/** One cell of the strip: a number and what it counts. `to` makes the cell a link to the list that number means. */
export type SummaryCell = {
  label: string;
  value: number;
  icon: IconName;
  tone?: PillTone;
  to?: RouteLocationRaw;
  /** Inline caption-size actions beside the label (e.g. `.md` / `.json`). */
  links?: readonly {
    label: string;
    onClick: () => void;
  }[];
};
