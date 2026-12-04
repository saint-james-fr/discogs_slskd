// Line icons on a 24px grid; UiIcon draws them with `--stroke-icon`. Each entry is a list of SVG path data.
const CIRCLE = "M22 12a10 10 0 1 1-20 0a10 10 0 1 1 20 0z";

export const ICON_PATHS = {
  library: ["M4 4v16", "M8 8v12", "M12 6v14", "M16 6l4 14"],
  clock: [CIRCLE, "M12 6v6l4 2"],
  download: ["M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", "M7 10l5 5 5-5", "M12 15V3"],
  alert: [CIRCLE, "M12 8v4", "M12 16h.01"],
  activity: ["M22 12h-4l-3 9L9 3l-3 9H2"],
  sliders: [
    "M21 4h-7",
    "M10 4H3",
    "M21 12h-9",
    "M8 12H3",
    "M21 20h-5",
    "M12 20H3",
    "M14 2v4",
    "M8 10v4",
    "M16 18v4",
  ],
  folder: ["M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"],
  link: [
    "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71",
    "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71",
  ],
  search: ["M21 21l-4.35-4.35", "M19 11a8 8 0 1 1-16 0a8 8 0 1 1 16 0z"],
  x: ["M18 6L6 18", "M6 6l12 12"],
  "x-circle": [CIRCLE, "M15 9l-6 6", "M9 9l6 6"],
  "minus-circle": [CIRCLE, "M8 12h8"],
  trash: [
    "M3 6h18",
    "M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2",
    "M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6",
    "M10 11v6",
    "M14 11v6",
  ],
  refresh: ["M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8", "M21 3v5h-5"],
  list: ["M8 6h13", "M8 12h13", "M8 18h13", "M3 6h.01", "M3 12h.01", "M3 18h.01"],
  menu: ["M4 7h16", "M4 12h16", "M4 17h16"],
  ellipsis: ["M5 12h.01", "M12 12h.01", "M19 12h.01"],
  check: ["M20 6L9 17l-5-5"],
  music: ["M9 18V5l12-2v13", "M9 18a3 3 0 1 1-6 0a3 3 0 1 1 6 0z", "M21 16a3 3 0 1 1-6 0a3 3 0 1 1 6 0z"],
  plus: ["M12 5v14", "M5 12h14"],
  save: ["M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z", "M17 21v-8H7v8", "M7 3v5h8"],
  // Bonfire silhouette (simplified; full art is electron/assets/darksoulseek/darksoulseek.png).
  flame: [
    "M12 2c-1.5 4.5-2 8.5-.5 12.5s1 3.5 1.5 6.5",
    "M9 21c-1.5-4.5-.5-9 2.5-13.5",
    "M15 21c1.5-4.5 .5-9-2.5-13.5",
    "M12 8c-1 2-1.5 4-.5 6s1.5 3 1.5 5",
    "M6.5 22h11",
    "M7.5 22l2.5-2",
    "M16.5 22l-2.5-2",
  ],
  dot: ["M12 12h.01"],
  crosshair: ["M12 2v5", "M12 17v5", "M2 12h5", "M17 12h5", CIRCLE],
  sun: [
    "M12 3v2",
    "M12 19v2",
    "M5 5l1.5 1.5",
    "M17.5 17.5L19 19",
    "M3 12h2",
    "M19 12h2",
    "M5 19l1.5-1.5",
    "M17.5 6.5L19 5",
    "M16 12a4 4 0 1 1-8 0a4 4 0 0 1 8 0",
  ],
  moon: ["M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z"],
  monitor: ["M3 4h18v12H3z", "M8 20h8", "M12 16v4"],
  "chevron-up": ["M18 15l-6-6-6 6"],
  "chevron-down": ["M6 9l6 6 6-6"],
  "chevron-left": ["M15 18l-6-6 6-6"],
  "chevron-right": ["M9 18l6-6-6-6"],
  // Two bars pointing opposite ways: the mark on a sort control, so "order" is not mistaken for a filter.
  sort: ["M7 4v16", "M3 16l4 4 4-4", "M17 20V4", "M13 8l4-4 4 4"],
  // A select's own arrow pair, drawn in place of the browser's (the control is styled, the arrow should match).
  "chevron-up-down": ["M8 9l4-4 4 4", "M16 15l-4 4-4-4"],
  // The pan grip: a horizontal double arrow. It is an affordance, not a button, so a reader can drag the matrix.
  "move-horizontal": ["M3 12h18", "M7 8l-4 4 4 4", "M17 8l4 4-4 4"],
  help: [CIRCLE, "M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3", "M12 17h.01"],
  chart: ["M3 20h18", "M7 16V10", "M12 16V6", "M17 16v-4"],
  // Full release: vinyl disc.
  album: [CIRCLE, "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z"],
  // The artist field: a person, not a search.
  user: ["M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2", "M12 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8z"],
  // On the Discogs wantlist: a saved-for-later bookmark.
  bookmark: ["M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1z"],
  // Subset of tracks: checklist with two picks.
  "cherry-pick": ["M5 7l2 2 4-4", "M13 6h8", "M5 13l2 2 4-4", "M13 12h8", "M13 18h8"],
  play: ["M7 5v14l11-7l-11-7z"],
  pause: ["M6 5h4v14H6zm8 0h4v14h-4z"],
} as const;

export type IconName = keyof typeof ICON_PATHS;
