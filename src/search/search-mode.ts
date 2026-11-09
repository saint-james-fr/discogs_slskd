// What a search is looking for. A release is a folder holding its tracks; a track is one file, which is what a peer
// shares when it only has single songs. The two match differently, so the mode travels with the search.
export const SEARCH_MODE = {
  release: "release",
  track: "track",
} as const;

export type SearchMode = (typeof SEARCH_MODE)[keyof typeof SEARCH_MODE];

export const SEARCH_MODES: readonly SearchMode[] = [SEARCH_MODE.release, SEARCH_MODE.track];

export const isSearchMode = (value: unknown): value is SearchMode =>
  typeof value === "string" && (SEARCH_MODES as readonly string[]).includes(value);

export type SearchModeOption = { value: SearchMode; label: string; hint: string };

// Both modes, as the manual search page's toggle shows them. One list, so the labels cannot drift from the values.
export const SEARCH_MODE_OPTIONS: readonly SearchModeOption[] = [
  {
    value: SEARCH_MODE.release,
    label: "Release",
    hint: "Whole folders: an album or a single, with every track in it. Matched on the folder name.",
  },
  {
    value: SEARCH_MODE.track,
    label: "Track",
    hint: "One file: for a song a peer only shares on its own. Matched on the file name, and inside any folder.",
  },
];
