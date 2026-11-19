import type { TransferStateDto } from "@/shared/ipc";

/**
 * The tabs are the three things a transfer can be doing right now, in the order they happen. The reference app's
 * fourth tab (**Failed**) is deliberately absent: in the rebuild a failed transfer either waits for its next automatic
 * try — that is the Handling page — or has run out and asks for a person on Needs you. A "Failed" list here would be a
 * third view of the same rows, which is what the reference has to do because it has no retry ladder to show.
 */
export const TAB_ORDER = ["active", "queued", "downloading"] as const;

export type TransferTab = (typeof TAB_ORDER)[number];

export const tabText: Record<TransferTab, string> = {
  active: "Active",
  queued: "Queued",
  downloading: "Downloading",
};

export const isTransferTab = (value: string): value is TransferTab =>
  (TAB_ORDER as readonly string[]).includes(value);

/** Whether a transfer belongs to a tab. `active` is every transfer in flight, so it is the union of the other two. */
export const inTab = (state: TransferStateDto, tab: TransferTab): boolean => {
  switch (tab) {
    case "active":
      return true;
    case "queued":
      return state.kind === "queued_at_peer" || state.kind === "requested";
    case "downloading":
      return state.kind === "in_progress";
  }
};

/** The tab a single transfer would be counted under: the narrowest one, so the three counts never overlap. */
export const narrowestTab = (state: TransferStateDto): Exclude<TransferTab, "active"> =>
  inTab(state, "downloading") ? "downloading" : "queued";

/** The empty state, in the tab's own words: "nothing queued" and "nothing downloading" are different reassurances. */
export const tabEmpty: Record<TransferTab, { title: string; body: string }> = {
  active: {
    title: "No active transfers",
    body: "Downloads you start show up here with their peer, speed and where they are.",
  },
  queued: {
    title: "Nothing queued at a peer",
    body: "A transfer waits with the peer before it starts; this is that wait.",
  },
  downloading: {
    title: "Nothing downloading",
    body: "Queue tracks from a release that has candidates.",
  },
};
