import type { TransferStateDto } from "@/shared/ipc";

/**
 * The two things a transfer can be doing, in the order a person cares about them: moving, then waiting. There is no
 * "Active" union tab — it would only repeat the two lists under a third name.
 */
export const TAB_ORDER = ["downloading", "queued"] as const;

export type TransferTab = (typeof TAB_ORDER)[number];

export const tabText: Record<TransferTab, string> = {
  downloading: "Downloading",
  queued: "Queued",
};

export const isTransferTab = (value: string): value is TransferTab =>
  (TAB_ORDER as readonly string[]).includes(value);

/** Whether a transfer belongs to a tab. `requested` is still a wait, so it belongs with the queued ones. */
export const inTab = (state: TransferStateDto, tab: TransferTab): boolean =>
  tab === "downloading" ? state.kind === "in_progress" : state.kind !== "in_progress";

/** The tab a transfer is counted under. Every transfer is in exactly one of the two. */
export const narrowestTab = (state: TransferStateDto): TransferTab =>
  inTab(state, "downloading") ? "downloading" : "queued";

/** The empty state, in the tab's own words: "nothing queued" and "nothing downloading" are different reassurances. */
export const tabEmpty: Record<TransferTab, { title: string; body: string }> = {
  queued: {
    title: "Nothing queued at a peer",
    body: "A transfer waits with the peer before it starts; this is that wait.",
  },
  downloading: {
    title: "Nothing downloading",
    body: "Queue tracks from a release that has candidates.",
  },
};
