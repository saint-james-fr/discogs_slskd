import type { ReleaseView } from "@/shared/ipc";

export type PrimaryKind = ReleaseView["primary"]["kind"];
export type PrimaryAction = ReleaseView["primary"];

/** Hero primary from the server read model (`domain::primary_action`). */
export const primaryAction = (view: Pick<ReleaseView, "primary">): PrimaryAction => view.primary;
