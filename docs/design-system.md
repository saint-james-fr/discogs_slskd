# Design system

macOS-native utility: 13px body text, quiet chrome, accent only on actionable controls. **Tokens** hold every raw
value and become Tailwind's theme; **primitives** in `web/src/shared/ui/` choose their utility set from props;
features use the same utilities for layout only.

Before changing a screen: read the matching feature under `web/src/features/` and this document — match spacing,
row height, and what is visible at rest. A cheaper-looking screen is a regression.

This document and `web/src/shared/ui/` are the reference.

## Rules

- **The theme is the design system.** `web/src/shared/ui/tokens.css` is the only place a color, font, spacing,
  radius, shadow, border or stroke width, opacity, z-index or timing is written as a literal. `@theme` maps those
  tokens to Tailwind utilities, and the stock Tailwind namespaces are cleared first: `bg-red-500`, `p-4` and the
  stock shadows do not exist here. Stylelint still fails a literal in CSS; a feature also may not use an arbitrary
  colour, type or spacing value (`bg-[#…]`, `text-[13px]`, `p-[10px]`). Arbitrary values are for layout only:
  `grid-cols-[…]`, `min-w-[5rem]`. Layout dimensions (`width`, `height`, `inset`, grid tracks) belong to the layout
  that sets them.
- **Every `var(--…)` resolves.** `tokens.test.ts` fails a file that references a token `tokens.css` doesn't
  declare. It also fails a component that declares a custom property under a token's name, and a token nothing
  references — by `var()`, by a utility built from it, or by the token a theme alias renames.
- **Primitives own their look.** A primitive in `shared/ui` chooses its utilities from its props/variants; the
  `data-variant` / `data-size` / `data-tone` attributes stay on the DOM for tests and behaviour. A feature composes
  primitives and writes layout only: `display`, `grid-*`, `gap-*`, padding, widths. A new look is a new primitive or
  a new variant, not a feature-local restyle. **Column widths are page layout**: a list page sets its own
  `grid-cols-[…]`; the shared row never bakes in a page's tracks.
- **Element defaults live in `base.css`.** Box sizing, page font and colors, headings, links, the focus ring and
  reduced motion. It is imported in Tailwind's `base` layer, so a utility on an element still wins. There is no other
  global stylesheet.
- **Both appearances are designed.** Every color that differs between appearances is a `light-dark()` pair; the
  few that don't (`--color-on-accent`, `--color-knob`) are one value. Dark surfaces sit further apart than light ones
  and status colors are brighter, rather than inverted. Do not add `dark:` utilities: `light-dark()` is the one
  dual-appearance switch.
- **Tailwind is the vehicle, not a new palette.** Map the tokens below; do not invent a colour, radius or spacing
  step because a utility name is convenient.

### Adding a token

Add the raw value to `tokens.css` and to the table below in the same commit, with its use. `:root` holds values with
no Tailwind namespace (type sizes, spacing steps, row/size dimensions, durations); `@theme` holds values that map to
utilities. A token that exists for one component belongs in that component as a local custom property, not here.
When a token maps to a utility, add the theme key too, so `tokens.test.ts` can see it used.

Rows marked † are designed but not yet in `tokens.css`: they arrive with the first component that uses them,
since an unused token fails the test above. The app shell (M1) brought chrome, the opaque line, the rail width and `--space-2xl`; vibrancy and
`--color-line-strong` wait for a translucent rail. The narrow layout brought the drawer and bottom-sheet motion
(`--radius-lg`, `--shadow-lg`, `--ease-drawer`, `--duration-normal`), the tap size and the shell breakpoint; popovers and menus
(M2) still bring `--shadow-md` and the layers.

## Tailwind theme

`tokens.css` is the one CSS entry: it imports Tailwind's theme and utility layers, imports `base.css` into the base
layer, then declares the tokens. `@theme static` is the design system's utility API, and it still emits the CSS
variables, so `var(--color-panel)` and `bg-panel` are the same value.

| Token family                                                        | Theme namespace                      | Utilities                                                                                                                             |
| ------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `--color-*`                                                         | `--color-*`                          | `bg-panel`, `text-fg-2`, `border-hairline`, `divide-line`                                                                             |
| `--space-*`                                                         | `--spacing-*` (aliases)              | `p-md`, `px-sm`, `gap-lg`                                                                                                             |
| `--font-size-*`, `--line-height-*`                                  | `--text-*` + `--text-*--line-height` | `text-title-2`, `text-body`, `text-callout`                                                                                           |
| `--font-weight-*`                                                   | `--font-weight-*`                    | `font-medium`, `font-semibold`                                                                                                        |
| `--radius-*`                                                        | `--radius-*`                         | `rounded-sm`, `rounded-pill`                                                                                                          |
| `--shadow-*`                                                        | `--shadow-*`                         | `shadow-sm`, `shadow-inset`                                                                                                           |
| `--ease-*`                                                          | `--ease-*`                           | `ease-out`                                                                                                                            |
| `--size-*`, `--duration-*`, `--opacity-*`, `--scale-press`, `--z-*` | no namespace                         | `min-h-(--size-row)`, `size-(--size-control-sm)`, `duration-(--duration-fast)`, `opacity-(--opacity-dimmed)`, `scale-(--scale-press)` |

Layout values stay open in utilities: `grid-cols-[2rem_var(--cover-size)_minmax(0,1fr)]` and `min-w-[5rem]` are
layout, set by the page that lays out. Colour, type, spacing, radius, shadow, opacity, z-index and timing always come
from the theme. `--spacing-0` is the one explicit zero step, so `p-0`, `m-0` and `min-h-0` still resolve after the
numeric spacing scale is cleared.

### List row family

Every release-shaped list uses `UiListRow` (`ListRow`): Needs you, Handling, Hunt, Transfers, Collection, Wantlist,
Other and Maintenance. The row owns the grammar — `pick` · `cover` · record · `state` · `act` — and the cells a
variant opts into:

- `to` — the record is a stretched link, so the whole row opens the release without nesting the checkbox or the
  action inside the anchor.
- `pick` slot — the selection checkbox (library and audit lanes).
- `cover` — `thumbUrl` (`null` keeps the placeholder, `undefined` omits the cell); the `cover` slot overrides content.
- `stateHeadline` / `stateDetail` / `stateTone` — the status cell: a dot in its tone plus a label (colour is never the
  only signal).
- `action` / `actionVariant` / `actionDisabled`, or the `trailing` slot — one primary action, or a page's own controls.
- `compact` — the Maintenance shape: no state cell, and the cover/pick cells are the page's choice.
- `density="compact"` — the library's Compact density: 36px row, smaller art, no meta line.

The page sets the row's tracks. Collection uses
`grid-cols-[2rem_var(--cover-size)_minmax(0,1fr)_minmax(12.5rem,14rem)_8rem]` on both its head and its rows; Hunt
uses the same state column without an action; Maintenance uses
`grid-cols-[auto_var(--size-row)_minmax(0,1fr)_max-content]`. An action cell still reserves its track
(`min-w-[5rem]`) so a row without a verb does not shift its neighbours. Every release list uses the same hairline
separators and the same hover/focus-revealed action; selection and state cells stay opt-in variants of the same row.
Library and tracklist rows keep their verb out of the resting row (`reveal-action` / row focus) so a long list reads
as records, not buttons; keyboard focus reveals it.

The Library and Hunt state cell carries the release's `TrackBar`: a rail whose segments are the tracks that are
filed, found above the floor, downloading, and still to find. It replaces the numeric copy (`0/10 tracks`,
`3 tracks still missing`); the status label stays, so colour is never the only signal, and a release nobody hunts
keeps the rail empty. Hovering the row (its status or its bar) opens a three-column legend — swatch, count, short
name — for every category the release actually has, including the unticked remainder the rail leaves empty. An
empty rail (never hunted, skipped, no tracklist) opens nothing.
Transfers rows use `Progress` instead: a determinate bar beside the transfer line when the source's size is known,
indeterminate while the file waits at the peer.

### Page frame

Every page is one frame, so a reader learns it once:

1. **Header** (`UiPageHeader`): a small section `eyebrow` (`Library`, `Hunt`, `App`, `Insights`, `Support`), the
   `title`, an optional live `status`, a one-line `description` (the live count or the sentence that explains the
   page), and the page's actions on the trailing edge. The title and status stay the window's drag zone.
2. **Toolbar**: the page's own search, filters, sort and view controls, directly under the header. The page owns the
   controls; there is no second page-specific header. A filter that is set stays visibly active (a select fills with
   the accent-soft tone), so a narrowed list never looks unfiltered. Clear filters stays in place but is disabled when
   nothing is narrowing the list.
3. **Content**: an inset list, a grouped settings surface, or the page's canvas.

The **rail** is a native source list: 248px, a Search field that opens the ⌘K palette, the active branch open and
idle branches collapsible (a closed branch keeps a total count), and the app's foot links. The brand, branch glyphs
and foot glyphs share one left edge; branch labels, branch children and foot labels share the text edge after the
glyph. Search is a visible place, not only a shortcut.

The **bottom chrome** is a stack. The transfer strip is pinned to the window foot; the bulk selection bar floats
above it, never through it, and the main column reserves that height so the last row stays reachable.

The **release page** keeps its single-column order — hero, metrics, tracklist, cover art, activity. The primary
action and overflow menu sit at the hero's top right; the hunt tile leads the metrics and Sources is second. Tracklist
row actions reveal on hover or keyboard focus. The row is the action; a button that only repeats the row's
destination is not shipped.

`Settings` and `Auto` use the same frame with grouped native surfaces instead of floating cards; `Manual search`
spends its empty state on how to search rather than a blank page. The Auto scope filter and window save themselves
after a short pause (and on leaving the page); there is no Save button.

### Narrow layout

The browser daemon is usable on phones, so the shell has a second layout mode rather than a shrunken desktop. One
breakpoint decides it: `--breakpoint-shell` (56.25rem / 900px), reached in Tailwind as the `max-shell:` variant. At or
above it, nothing below applies: the rail is in the flow, row actions reveal on hover, and a sources pane docks at the
trailing edge. Below it:

- **Navigation** is the same rail, off-canvas from the start edge behind a scrim. The header's menu button opens it;
  Escape, a scrim tap and every route change close it, and Tab wraps inside it while it is open. The top bar keeps a
  Search control that opens the ⌘K palette without a keyboard. The drawer opens on the page's own branch: idle
  branches are folded and opening one folds the others, so the menu is one screen at touch size. The brand, Search
  and the foot (three across, icon over label) stay put; only the branch list scrolls, and only when the open
  branch's leaves are taller than the viewport (the eight Needs you lanes at 568px).
- **Secondary panes** (Sources, the Maintenance inspector) are bottom sheets: full width, `--radius-lg` top corners,
  the same scrim and `--ease-drawer` motion as the drawer, `--shadow-lg`. Their footer actions sit above
  `env(safe-area-inset-bottom)`; the body scrolls inside the sheet.
- **Page header** actions drop to their own row and wrap instead of squeezing the title. The release header goes
  further: its artwork is a full-width square at the top of the card, with the artist, title, details and a wide primary
  action below it — the phone version of the hero, not a shrunken three-column one.
- **List rows** keep the grammar, but the state cell moves under the record (the page keeps a four-track narrow
  `grid-cols-[…]`), and `revealAction` rows show their verb at rest: touch has no hover to reveal it.
- **Track bar** keeps its slim rail under the state label; the legend a pointer reveals on desktop is shown while the
  row is pressed on touch, so the counts are never hover-only and never add a third line to every row.
- **Bottom chrome** stacks: the transfer strip spans the window, the selection bar floats above it, both padded by
  the safe-area insets. The page content reserves their height.
- **Touch targets** are `--size-tap` (44px) through the primitives: buttons, icon buttons, nav items, tabs, fields,
  selects, segments, checkbox rows, switches, sliders and the source matrix's cells.

Content belonging to neither width uses a container query instead of a window width: the release tracklist scrolls its
six columns when its own box is narrower than 44rem, and the artwork compare stops being two lanes when the panel is
narrower. There, the lanes stack (Discogs, then the files), a thumb is tapped to preview and select it, and each
variant names its pixel size — a phone cannot hover, so the tap does what hover does on the desktop.

### Page header

`UiPageHeader` is the only page header. It takes `title`, `titleId`, `eyebrow`, `description` and the `status`,
`actions` and `leading` slots. The `h1` takes focus on route change; the drag region includes the eyebrow, title,
status and description, never the actions.

## Tokens

The _Today_ column is the name in today's `web/src/tokens.css` or `macos-native.css`, so ports can be read side
by side. Today's legacy aliases (`--text`, `--muted`, `--surface`, `--success`, …) have no equivalent: each maps to
the token in its row.

### Surfaces

| Token                     | Light      | Dark       | Use                                          | Today                  |
| ------------------------- | ---------- | ---------- | -------------------------------------------- | ---------------------- |
| `--color-bg`              | `#f5f5f7`  | `#1c1c1e`  | Window background                            | `--bg`, `--page-bg`    |
| `--color-chrome`          | `#ebebed`  | `#2c2c2e`  | Rail and title area (under vibrancy)         | `--chrome`             |
| `--color-panel`           | `#fff`     | `#2c2c2e`  | Content surfaces: lists, sheets, cards       | `--panel`, `--surface` |
| `--color-panel-2`         | `#f5f5f7`  | `#3a3a3c`  | A surface inside a panel                     | `--panel-2`, `--hover` |
| `--color-panel-3`         | `#e8e8ed`  | `#48484a`  | Raised fills: counts, selected segment track | `--panel-3`            |
| `--color-hover`           | fg 4%      | fg 4%      | Hover overlay on any surface                 | `--surface-hover`      |
| `--color-selected`        | fg 8%      | fg 8%      | Selected row or nav item                     | `--surface-active`     |
| `--color-pressed`         | fg 12%     | fg 12%     | Pressed overlay                              | `--surface-pressed`    |
| `--color-vibrancy-rail` † | chrome 78% | chrome 78% | Rail background, with `--blur-vibrancy`      | `--vibrancy-rail`      |
| `--color-vibrancy-bar` †  | panel 82%  | panel 82%  | Floating bars, sheets, toasts                | `--vibrancy-bar`       |
| `--color-scrim` †         | bg 36%     | bg 36%     | Behind a sheet                               | `--modal-scrim`        |

### Lines

| Token                     | Light     | Dark      | Use                                          | Today                         |
| ------------------------- | --------- | --------- | -------------------------------------------- | ----------------------------- |
| `--color-hairline`        | fg 10%    | fg 10%    | Default divider and control edge             | `--hairline`                  |
| `--color-hairline-strong` | fg 16%    | fg 16%    | Input edges, segment edges                   | `--hairline-strong`           |
| `--color-line`            | `#d2d2d7` | `#3a3a3c` | Opaque divider where a hairline would vanish | `--line`, `--border`          |
| `--color-line-strong` †   | `#c7c7cc` | `#48484a` | Opaque strong divider                        | `--line-2`, `--border-strong` |

Today's `--line-3` is unused and isn't carried over.

### Text

| Token                  | Light     | Dark      | Use                                                                          | Today               |
| ---------------------- | --------- | --------- | ---------------------------------------------------------------------------- | ------------------- |
| `--color-fg`           | `#1d1d1f` | `#f5f5f7` | Primary text                                                                 | `--fg`, `--text`    |
| `--color-fg-2`         | `#5f5f64` | `#a8a8ad` | Secondary text, metadata                                                     | `--fg-2`, `--muted` |
| `--color-fg-3`         | `#86868b` | `#8e8e93` | Tertiary text: disabled labels, hints. Large or non-essential text only      | `--fg-3`            |
| `--color-fg-on-raised` | `#5c5c61` | `#c7c7cc` | Secondary text on `--color-panel-3` (`--color-fg-2` drops under 4.5:1 there) | `--fg-on-raised`    |
| `--color-placeholder`  | `#6e6e73` | `#aeaeb2` | Input placeholders                                                           | `--placeholder`     |
| `--color-link`         | `#0059bc` | `#0a84ff` | Link text (the light accent is only 4.0:1 on white)                          | `--link`            |

### Accent

| Token                       | Light     | Dark      | Use                                           | Today                              |
| --------------------------- | --------- | --------- | --------------------------------------------- | ---------------------------------- |
| `--color-accent`            | `#007aff` | `#0a84ff` | Selected state, focus, progress, toggles      | `--accent`, `--accent-text`        |
| `--color-accent-fill`       | `#0066d6` | `#006edc` | Primary button fill (white text clears 4.5:1) | `--accent-button`                  |
| `--color-accent-fill-hover` | `#0059bc` | `#005bb8` | Primary button hover; still 4.5:1 under white | `--accent-hi`                      |
| `--color-accent-soft`       | `#e8f2ff` | `#1a2a3d` | Selected rail item, accent pill fill          | `--accent-soft`, `--accent-bg`     |
| `--color-accent-line`       | `#b3d7ff` | `#2f5f99` | Accent pill border                            | `--accent-line`, `--accent-border` |
| `--color-on-accent`         | `#fff`    | `#fff`    | Text on `--color-accent-fill`                 | `--on-accent`                      |
| `--color-on-accent-soft`    | `#0059bc` | `#64b5ff` | Text on `--color-accent-soft`                 | `--accent-on-soft`                 |
| `--color-knob`              | `#fff`    | `#fff`    | The switch knob, on either track              | literal                            |

### Status tones

Each tone has text (base), fill (`-soft`) and border (`-line`); the text is 4.5:1 on its own fill. Tones carry
meaning, so a tone is never the only signal: pills always have a label.

| Tone   | Text light / dark     | Fill light / dark     | Border light / dark   | Means                     | Today                       |
| ------ | --------------------- | --------------------- | --------------------- | ------------------------- | --------------------------- |
| `ok`   | `#1f6b44` / `#6fd39a` | `#e7f4ec` / `#10251a` | `#bbe0ca` / `#205134` | In the library, done      | `--ok`, `--success*`        |
| `warn` | `#7d5200` / `#f0c05a` | `#fdf3dd` / `#2a2110` | `#eed8a4` / `#55431a` | Needs a look, below floor | `--warn`, `--warning*`      |
| `bad`  | `#a8352a` / `#ff8178` | `#fcebe9` / `#2b1514` | `#f0c2bb` / `#5c2824` | Failed, refused           | `--bad`, `--danger*`        |
| `info` | `#44567a` / `#9fb2da` | `#edf1f8` / `#192132` | `#c6d2e7` / `#35486c` | Waiting, queued           | `--info`, `--pill-waiting*` |

Today's `--pill-candidates*` (a second blue-grey, close to `info`) is dropped: "has candidates" uses the
accent tone. Today's 7 pill tones become `neutral`, `accent`, `ok`, `warn`, `bad`, `info` (see `Pill`).

### Quality bands

`QualityBadge` colors a tier by the user's floor, not by format: **green above the floor, yellow at it, orange
below**. The label always names the format (`WAV`, `FLAC`, `MP3 320`) and, for a file, the exact thing
(`FLAC 16/44`). A tier below the floor also carries an alert mark and its accessible name says "below your quality
floor" — color is never the only signal. With no floor nothing is held back, so everything bands green.

| Band  | Text light / dark     | Fill light / dark     | Border light / dark   | Means                              |
| ----- | --------------------- | --------------------- | --------------------- | ---------------------------------- |
| above | `--color-ok`          | `--color-ok-soft`     | `--color-ok-line`     | Better than the floor, or no floor |
| at    | `--color-warn`        | `--color-warn-soft`   | `--color-warn-line`   | Exactly the floor                  |
| below | `#9a4b0f` / `#f6ad6b` | `#fdf1e6` / `#2c1d12` | `#f2d2b8` / `#5c3a24` | Below the floor                    |

### Focus

| Token                  | Value            | Use                                                    |
| ---------------------- | ---------------- | ------------------------------------------------------ |
| `--color-focus`        | `--color-accent` | The focus ring on every focusable element (`base.css`) |
| `--focus-ring-width`   | 2px              | Its width                                              |
| `--focus-ring-offset`  | 2px              | Its gap from the element                               |
| `--color-focus-halo`   | accent 28%       | The 3px halo text fields add around their edge         |
| `--color-invalid-halo` | bad 28%          | The same halo on a field with an error                 |

Today has five focus styles (a neutral grey ring for buttons, accent rings for rail links and chips, a grey halo
for inputs). The app has one, in the accent color, like macOS.

### Type

| Token                 | Value | Line height token       | Value | Use                                          |
| --------------------- | ----- | ----------------------- | ----- | -------------------------------------------- |
| `--font-size-title-1` | 22px  | `--line-height-title-1` | 28px  | Page title (`h1`)                            |
| `--font-size-title-2` | 17px  | `--line-height-title-2` | 22px  | Section title (`h2`), sheet title            |
| `--font-size-title-3` | 15px  | `--line-height-title-3` | 20px  | Group title (`h3`), release name on its page |
| `--font-size-body`    | 13px  | `--line-height-body`    | 18px  | Everything by default                        |
| `--font-size-callout` | 12px  | `--line-height-callout` | 16px  | Small controls, pills, table metadata        |
| `--font-size-caption` | 11px  | `--line-height-caption` | 14px  | Counts, keyboard hints, rail section labels  |

`--font-sans` is the system stack (SF Pro on macOS, Segoe UI Variable on Windows); `--font-mono` is the system
monospace for diagnostic payloads and paths. Weights: `--font-weight-medium` 500, `-semibold` 600, `-bold` 700;
regular is the inherited default, so it has no token. Today's 550, 560,
620 and 650 round to the nearest of these. Today's 14px (20 uses) becomes body or title-3 depending on whether
it's text or a heading; 10px, 16px and 18px go the same way.

### Spacing

A 4px grid with the 2px and 6px steps macOS controls use. Today's code already uses these values for 80% of its
gaps and paddings.

| Token         | Value | Typical use                                      |
| ------------- | ----- | ------------------------------------------------ |
| `--space-2xs` | 2px   | Segment track inset, pill vertical padding       |
| `--space-xs`  | 4px   | Inside compact controls, icon-to-count           |
| `--space-sm`  | 6px   | Icon-to-label, between segments                  |
| `--space-md`  | 8px   | Between controls in a toolbar, list cell padding |
| `--space-lg`  | 12px  | Button horizontal padding, between groups        |
| `--space-xl`  | 16px  | Page padding, between sections                   |
| `--space-2xl` | 24px  | Between page regions                             |
| `--space-3xl` | 32px  | Empty state padding                              |

Today's 10px (75 uses) is mostly the compact control's horizontal padding, which is `--size-control-pad-x`;
elsewhere it rounds to 8 or 12. Today's 14px rounds to 12 or 16.

### Sizes

| Token                  | Value | Use                                       | Today             |
| ---------------------- | ----- | ----------------------------------------- | ----------------- |
| `--size-control-sm`    | 24px  | Compact buttons, segments, toolbar fields | `--control-h`     |
| `--size-control-md`    | 28px  | Standard buttons and text fields          | `--control-h-md`  |
| `--size-control-pad-x` | 10px  | Horizontal padding in compact controls    | `--control-pad-x` |
| `--size-icon-sm`       | 12px  | Icons inside pills and segments           | —                 |
| `--size-icon-md`       | 14px  | Rail, toolbar and field icons             | —                 |
| `--size-icon-lg`       | 16px  | Standalone icon buttons                   | —                 |
| `--size-row`           | 52px  | List row (release, candidate, transfer)   | `--row-h`         |
| `--size-row-compact`   | 36px  | List row in compact density               | —                 |
| `--size-rail`          | 248px | Rail width                                | `--rail`          |
| `--size-drag-zone`     | 50px  | Window drag area at the top               | `--shell-drag-h`  |
| `--size-tap`           | 44px  | Touch target: controls under the breakpoint | —                |

Today's list column widths (`--col-*`) are layout, so they move to the list feature that uses them. Today's
coarse-pointer overrides (32/36px controls on touch screens) are replaced by `--size-tap` under the shell breakpoint.

### Breakpoints

| Token                | Value           | Use                                                                                                                                                                                            |
| -------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--breakpoint-shell` | 56.25rem (900px) | The one layout switch. The Tailwind theme key makes the `max-shell:` variant; below it the rail is a drawer, secondary panes are bottom sheets, and list rows stack. Nothing else may choose a width. |

### Strokes and opacity

| Token               | Value | Use                                                  |
| ------------------- | ----- | ---------------------------------------------------- |
| `--border-hairline` | 0.5px | Every control edge and divider                       |
| `--stroke-icon`     | 1.75  | Icon stroke width (today's 2 reads heavy at 12–14px) |
| `--opacity-dimmed`  | 0.5   | Disabled controls                                    |

### Radius, elevation, layers

| Token                    | Value                       | Use                                     | Today                             |
| ------------------------ | --------------------------- | --------------------------------------- | --------------------------------- |
| `--radius-xs`            | 4px                         | Counts, keyboard hints, small badges    | literal 4px, 3px, 2px             |
| `--radius-sm`            | 6px                         | Buttons, fields, segments, rail items   | `--r-sm`                          |
| `--radius-md`            | 8px                         | Cards, popovers, list containers        | `--r-md`                          |
| `--radius-lg`            | 10px                        | Sheets                                  | `--r-lg`                          |
| `--radius-pill`          | 999px                       | Pills                                   | literal 999px                     |
| `--shadow-sm`            | ring + 1px soft             | Selected segment, primary button, cards | `--shadow-sm`                     |
| `--shadow-md` †          | ring + 4px/16px             | Popovers, menus                         | `--shadow-md`, `--shadow-popover` |
| `--shadow-lg`            | ring + 16px/48px            | Sheets, the navigation drawer           | `--shadow-lg`                     |
| `--shadow-inset`         | inset 0.5px                 | Recessed fields, segment track          | literal                           |
| `--shadow-focus`         | 3px `--color-focus-halo`    | Text field focus halo                   | literal                           |
| `--shadow-invalid-focus` | 3px `--color-invalid-halo`  | Focus halo on a field with an error     | literal                           |
| `--blur-vibrancy` †      | `saturate(180%) blur(20px)` | Rail, floating bars, sheets, toasts     | literal (16–24px)                 |
| `--layer-raised` †       | 1                           | Sticky headers inside a list            | literal                           |
| `--layer-popover` †      | 50                          | Popovers and menus                      | literal                           |
| `--layer-sheet` †        | 60                          | Sheets and their scrim                  | literal                           |
| `--layer-toast` †        | 70                          | Toasts, above everything                | literal                           |

Elevation shadows start with a 0.5px hairline ring, which gives macOS edges without a visible border. Their soft
spread is several times darker in dark mode (24% against 6% for `--shadow-sm`), since shadows read less against
dark surfaces. Today's shadows use the same black in both modes.

### Motion

| Token                 | Value                             | Use                                                            |
| --------------------- | --------------------------------- | -------------------------------------------------------------- |
| `--ease-out`          | `cubic-bezier(0.23, 1, 0.32, 1)`  | Things appearing: popovers, toasts, rows expanding             |
| `--ease-in-out`       | `cubic-bezier(0.77, 0, 0.175, 1)` | Things moving on screen                                        |
| `--ease-drawer`       | `cubic-bezier(0.32, 0.72, 0, 1)`  | Sheets and the navigation drawer                               |
| `--duration-press`    | 100ms                             | Press feedback (`scale(0.97)`)                                 |
| `--duration-fast`     | 150ms                             | Hover, color changes                                           |
| `--duration-normal`   | 220ms                             | Appearing, expanding, sliding                                  |
| `--duration-pulse`    | 1400ms                            | One skeleton pulse                                             |
| `--scale-press`       | 0.97                              | Press feedback; utilities write `active:scale-(--scale-press)` |

`prefers-reduced-motion` collapses every transition and animation to an instant (`base.css`), so primitives don't
each handle it.

## Primitives

Each primitive is a component in `web/src/shared/ui/` that owns its look (theme utilities, not a caller's classes)
and has a component test for its props, states and roles. Variants are props, never classes a caller adds; the
component exposes them as `data-*` attributes (`data-variant`, `data-size`, `data-tone`), which its tests and callers'
selectors use. The component chooses the utility set from the prop, so two variants cannot fight over one property.
`Button`, `Cover`, `Checkbox` and `ListRow` are on the theme; primitives not yet touched keep their scoped CSS until
their own pass. Do not add a second styling path to a component you are already changing.
Primitives use native elements (`<button>`, `<input>`, `<dialog>`) so keyboard and screen-reader behavior comes
for free. A primitive wrapping a native control sends `class` and `style` to its root and every other attribute
to the control (`useSplitAttrs` in `split-attrs.ts`), so `name`, `autocomplete` or `aria-*` reach the `<input>`. Component names take the `Ui` prefix (`UiButton.vue`), as Vue's style guide asks of base components;
the tables use the short names.

### First set (milestone D)

What the M1 screens (app shell, library list, release page, onboarding) need first. The rows from `ListRow` on
were moved up from the later list when the doc was approved.

| Primitive          | Purpose                                                                                             | Props                                                                                                                                                                                          | States and roles                                                                                                                                        | Replaces today                                                                                         |
| ------------------ | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `Icon`             | One SVG icon from the icon set, sized by token, colored by `currentColor`                           | `name`, `size` (`sm`·`md`·`lg`)                                                                                                                                                                | `aria-hidden` unless given a `label`                                                                                                                    | `AppIcon` + `icons.ts`                                                                                 |
| `Button`           | Every text button                                                                                   | `variant` (`default`·`primary`·`danger`·`plain`), `size` (`sm`·`md`), `busy`, `disabled`, optional leading `icon`                                                                              | Native `<button type="button">`; `busy` sets `aria-disabled` and blocks clicks while staying focusable; press scales to 0.97                            | `button`, `.compact`, `.primary`, `.danger`, `.link`, `.ghost`, `.quiet`                               |
| `IconButton`       | A button with only an icon                                                                          | `icon`, `label` (required), `variant` (`plain`·`default`·`danger`, default `plain`), `size`, `disabled`                                                                                        | `aria-label` from `label`; native `disabled`                                                                                                            | `.rail-toggle`, `.toast-close`, ad hoc icon buttons                                                    |
| `Pill`             | A short status label with a tone                                                                    | `tone` (`neutral`·`accent`·`ok`·`warn`·`bad`·`info`), optional `icon`                                                                                                                          | Text always present; tone is never the only signal                                                                                                      | `.pill.tone-*`, `StatusPill`, `TierPill`, `DownloadStatePill`                                          |
| `Count`            | A number badge                                                                                      | `value`, `tone` (`neutral`·`accent`·`ok`), `decorative`                                                                                                                                        | Tabular figures, capped at 999+; `decorative` hides it from screen readers when the label already says the number                                       | `.count`, rail `.count.live/.auto-on/.soft`                                                            |
| `SegmentedControl` | Pick one of a few options (filters, density, tabs inside a page)                                    | `options` (`value`, `label`, optional `icon`, optional `count`), `modelValue`, `label` (names the group)                                                                                       | `role="radiogroup"` of `role="radio"` buttons, `aria-checked`, arrow keys move the selection                                                            | `.status-seg`, `.density`, `.appearance`, `.chips`                                                     |
| `TextField`        | Single-line text input with label                                                                   | `modelValue`, `label`, `hideLabel`, `placeholder`, `type` (`text`·`search`·`password`), `size`, `error`                                                                                        | Native `<input>` with `<label>`; `error` sets `aria-invalid` and `aria-describedby`; focus halo                                                         | `input`, `.search-field`, `.field`                                                                     |
| `EmptyState`       | What goes here and how to start                                                                     | `title`, `body`, optional `icon`, default slot for one action                                                                                                                                  | Centered; the page hides filters and toolbars while it shows                                                                                            | `.empty-state*`, `.empty`                                                                              |
| `Skeleton`         | Placeholder while the first fetch is pending                                                        | `lines`, `shape` (`text`·`row`)                                                                                                                                                                | `aria-hidden`; the region it fills sets `aria-busy`                                                                                                     | `.page-skeleton`, `.skel-*`                                                                            |
| `ListRow`          | The one release-shaped list row (Needs you, Handling, Hunt, Transfers, library scopes, Maintenance) | `to`, `thumbUrl`, `artist`, `title`, `meta`, `action`, `actionVariant`, `actionDisabled`, `stateHeadline`, `stateDetail`, `stateTone`, `compact`, `density`; slots `pick`, `cover`, `meta`, `state`, `trailing` | A grid with a stretched record link; the page supplies `grid-cols-[…]`; `compact` drops the state cell; `density="compact"` is the library density; the `state` slot replaces `stateDetail` (the track bar) | `UiReleaseRow`, `LibraryRecordRow`, the Transfers and Library inline rows, `.release-grid`, `.release` |
| `Progress`         | Determinate and indeterminate progress for a long wait                                             | `label`, `detail`, `value`, `max`, `variant` (`default`·`bar`)                                                                                                                                  | `role="progressbar"` with `aria-valuenow`/`aria-valuemax` when the total is known; `bar` is the row shape (rail only), named by the text beside it | `progress.bar`, `.progress` |
| `TrackBar`         | A release's tracks by where they stand: filed, found above the floor, downloading, still to find     | `segments` (`tone`, `value`), `total`, `label`, `legend` (`tone`, `value`, `label`)                                                                                                             | One `role="img"` with a sentence label; the rail carries the album's untracked remainder; hovering the row opens a three-column legend (swatch, count, short name), except on an empty rail; never wider than 200px | —                                                                                                      |
| `PageHeader`       | Page eyebrow, title, live status, description and trailing actions                                  | `title`, `titleId` (for the page's `aria-labelledby`), `eyebrow`, `description`; slots `leading`, `status`, `actions`                                                                          | `h1`; the eyebrow, title, status and description are the window's drag zone (`data-tauri-drag-region`), the actions aren't                              | `.page-header`, `.page-title`                                                                          |
| `Toolbar`          | A row of controls above a list                                                                      | `label`; slots default and `end`                                                                                                                                                               | `role="group"` named by `label`                                                                                                                         | `.library-toolbar`, `.filter-toolbar`, `.list-head`                                                    |
| `NavItem`          | Rail destination with icon, label, count, shortcut                                                  | `label`, `icon`, `href`, `current`, `count`, `countTone`, `shortcut` (`Meta+1` form)                                                                                                           | A link with `aria-current="page"` and `aria-keyshortcuts` from `shortcut`; the visible glyphs (`⌘1`, from `shortcut.ts`) are hidden from screen readers | `.rail-dest`, `.menu-subnav a`                                                                         |
| `Kbd`              | Keyboard shortcut hint                                                                              | `keys`                                                                                                                                                                                         | `<kbd>`                                                                                                                                                 | `.kbd`, `.rail-kbd`                                                                                    |
| `Checkbox`         | Boolean choice, like ticking a track                                                                | `modelValue`, `label`, `hideLabel`, `disabled`                                                                                                                                                 | Native checkbox wrapped in its label                                                                                                                    | native checkbox + `accent-color`                                                                       |
| `Switch`           | A setting that applies at once                                                                      | `modelValue`, `label`, `disabled`                                                                                                                                                              | Native checkbox with `role="switch"`                                                                                                                    | settings checkboxes                                                                                    |
| `Select`           | Choose one from many: facet filters, sort, quality floor (moved up from M2 for the library filters) | `options` (`value`, `label`), `modelValue`, `label`, `hideLabel`, `size`                                                                                                                       | Native `<select>` with `<label>`                                                                                                                        | `select`, `SortSelect`                                                                                 |
| `VisuallyHidden`   | Text for screen readers only                                                                        | default slot                                                                                                                                                                                   | Clipped off screen, still in the accessibility tree; used by `hideLabel`                                                                                | `.visually-hidden`                                                                                     |
| `MenuButton`       | A row's `…` actions: teleported popover, bottom sheet under `max-shell`                              | `label`, `items` (`key`, `label`, `icon`, `danger`, `disabled`), `select`                                                                                                                        | `role="menu"`, focus first item, Escape returns focus, Tab closes, repositions on resize, closes on scroll                                                                           | `.menu`, `.menu-item`                                                                                  |

### Later, with the milestone that first needs them

| Primitive         | Purpose                                  | Milestone          | Replaces today                                      |
| ----------------- | ---------------------------------------- | ------------------ | --------------------------------------------------- |
| `Sheet`           | Modal dialog on a scrim (`<dialog>`)     | M2 (resolution)    | `.modal-backdrop`, `.modal-sheet`, `.confirm-sheet` |
| `Popover`         | Anchored floating panel (the row menu is the first use) | M2 (search editor) | `.search-editor-popover`, `.command-list`           |
| `Toast`           | Transient confirmation                   | M3                 | `ToastHost`                                         |
| `SelectionBar`    | Floating bar for bulk actions            | M4                 | `.selection-bar`                                    |
| `CommandPalette`  | ⌘K palette (composes `Sheet` and `Menu`) | M5                 | `CommandPalette`                                    |

## Today's styles, mapped

Where each of today's shared stylesheets ends up. Anything not listed is page-specific and is rewritten with the
page.

| Today                                                                               | Becomes                                                                                     |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `tokens.css`                                                                        | `tokens.css` (the token tables + the `@theme` mapping; one `light-dark()` per color)        |
| `macos-native.css` `:root` (hairlines, surfaces, vibrancy, shadows)                 | `tokens.css`                                                                                |
| `styles.css` element rules (body, headings, focus, reduced motion)                  | `base.css`, imported into Tailwind's `base` layer                                           |
| `styles.css` buttons, pills, counts, chips, empty state, skeleton, progress, inputs | The primitives above, on theme utilities                                                    |
| `macos-native.css` segments, search field, page header, selection bar, modal        | `SegmentedControl`, `TextField`, `PageHeader`, `SelectionBar`, `Sheet`                      |
| `shell.css` rail, nav, counts                                                       | `NavItem` + the app shell's layout                                                          |
| `release-row.css`                                                                   | `UiListRow` + the library feature's `grid-cols-[…]`                                         |
| `library-record-row.css`                                                            | `UiListRow`'s `compact`/`pick`/`state` variants + the library and Maintenance column grids  |
| `library.css`, `settings.css`                                                       | The library and settings features (layout only)                                             |
| `responsive.css`                                                                    | Dropped. The shell's narrow layout (off-canvas rail, stacked rows and sheets) under `--breakpoint-shell` |
| `drag-drop.css`                                                                     | The feature that accepts drops (M5)                                                         |
| `.muted`, `.visually-hidden`, `.notice`, `.error`                                   | `--color-fg-2` in place; `VisuallyHidden`; `EmptyState` or inline field errors              |
