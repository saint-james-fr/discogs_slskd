import { reactive } from "vue";

import type { LookupDto, MatchDto } from "@/shared/ipc";

import { emptyFields, type ManualFields } from "./manual-search";

/** What a click on Download did, per result rank. Several downloads can run at once, so this is keyed, not global. */
export type DownloadState =
  { status: "starting" } | { status: "started"; release: number } | { status: "failed"; error: string };

export type ManualState = {
  fields: ManualFields;
  /** The Discogs release the next search is linked to, when the user picked one from the autocomplete. */
  linked: MatchDto | null;
  /** Names the running request: progress events for anything else are ignored. */
  requestId: string;
  searching: boolean;
  /**
   * The answer on screen. Kept at module scope so leaving the page — to read a release, say — and coming back does
   * not throw the results away and make the user search again.
   */
  result: LookupDto | null;
  error: string;
  /** Which result's tracklist is open, by rank. One at a time keeps the list readable. */
  expanded: number | null;
  downloads: Record<number, DownloadState>;
  /** Announced politely: a download started, from which folder. */
  statusLine: string;
  /** Peers that have answered the running search. slskd 0.26 exposes no answers mid-search, only this count. */
  peers: number;
};

const fresh = (): ManualState => ({
  fields: emptyFields(),
  linked: null,
  requestId: "",
  searching: false,
  result: null,
  error: "",
  expanded: null,
  downloads: {},
  statusLine: "",
  peers: 0,
});

export const manualState = reactive<ManualState>(fresh());

/** Back to a page nobody has searched on. Tests use it; the app only ever starts in this state. */
export const resetManualState = () => {
  Object.assign(manualState, fresh());
};
