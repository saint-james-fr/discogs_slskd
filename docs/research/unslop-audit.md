# Unslop audit — research drafts

Method: [heydamir/unslop](https://github.com/heydamir/unslop) (`signs.md` passes) +
[claudiusararu/unslop-ui-skill](https://github.com/claudiusararu/unslop-ui-skill) (Layer 1 tells),
plus a pass for the thing those checklists do not catch: **features that do not exist**.

**Direction**

- **Product.** A desktop tool for a Discogs collector hunting Soulseek copies at scale.
- **Character.** Calm, exact, instrument-like. Not marketing, not dashboard candy.
- **World.** Night desk, catalog numbers, transfer queues. Not a SaaS hero, not KPI theatre.
- **Moments.** Blue accent on the one primary action. Album rows and batch progress carry the detail.
- **Signature.** Tabular counts, `wave n of N`, monospace peer names.

## Surface tells — found and removed

| Tell | Where it was | Now |
| --- | --- | --- |
| Emoji as UI (◐ ☀ ☾) | Theme switch on every screen | Text: Auto / Light / Dark |
| Uppercase tracked section labels | `.rail .section`, `.eyebrow` | Sentence case. No tracked-caps style exists in the kit |
| Gradient fills on chrome | Selection bar, callouts, cover placeholders, highlighted rows | Flat surfaces, accent on the border |
| Glowing count pills | `.nav-item .n`, `.n.hot` | Mono numerals, one live dot on Needs you |
| Gradient KPI tiles | Needs you | One line of text, on Diagnostics |
| Heavy display tracking | `h1`, stat numbers | −0.012 to −0.02em on display sizes only |
| Pill overload | Status repeated as a pill in every row | State said once: dot, phrase, evidence line |
| Centred empty state with an icon circle | Needs you | Left-aligned, says what would fill it |
| An estimated time the app cannot compute | Hunt, first run | Removed |

## Craft tells — the ones a checklist misses

| Tell | Why it matters | Fix |
| --- | --- | --- |
| ~100 `style=` attributes across the screens | A kit that cannot express its own screens is not a kit | Zero in any screen file; spacing utilities in `draft.css` |
| The light palette written three times | It will drift from dark on the first edit | Both palettes declared once, pointed at by neutral names |
| No `:focus-visible` anywhere | The plan claimed a focus ring and shipped none | One global ring, 2px accent, keyboard-only |
| No `prefers-reduced-motion` | Same: claimed, not shipped | Honoured globally |
| `--fg-3` at 4.1:1 on `--panel` | Fails AA for body text; only shows up if you compute it | `#7d8699`, 4.8:1 |
| macOS traffic lights *and* Windows buttons on one page | Neither platform looks like that | Two variants, side by side, on the chrome page |
| Ragged right edge | 2,000 rows with no shared right margin | Fixed-track grid; the action column has one edge |
| Status stated three times per row | Coloured phrase, pill repeating it, button naming it again | Once |
| Exclusive and additive filters in the same pill shape | The exact sin this document claimed to have fixed | Segmented control = one; chip = any number, with counts |
| 3–9 rows per list | Density is the question; that sample cannot answer it | 13 rows in Library, 23 transfers, 10 log lines |

## Honesty tells — invented features, now deleted

None of these exist in the app, so none of them are drawn: Export list, Export snapshot, Copy
list, Copy log, a global Pause, a "~7 min remaining" estimate, "try catalog spelling" with an
Apply button, "Lower floor to 320", "Retry all peers", a username availability check, and "about
40 seconds left" on the engine image pull.

Features the app has that no earlier draft drew, now present: the whole manual Search
destination, "best of each" across folders, per-track selection and *Queue whole folder*, the
size-check verdicts, Discogs sync and CSV import, the library folder, the cover-art pass, the
library tidy preview, page size, and batch cancel.

The worst single case was Settings: the six-tier reorderable quality ranking plus cutoff had been
replaced by a four-way segmented control, silently deleting a setting the app reads.

## IA fix — Needs you

**Bad:** facet chips that look like filters while every group still shows preview rows underneath.

**Good:** one segmented control picks one queue; exactly one list is visible (CSS `:has()` in the
static mock). The bulk action belongs to the active queue, and the sentence above it says who is
in that queue — which is what makes the button safe to press.

## Still open

- Covers are flat colour blocks. Real sleeves would change judgements about density and contrast.
- No drag-to-reorder for the quality tiers; the up/down buttons are the keyboard path and the
  only one a static mock can show.
- The per-screen theme control is a drafting aid. In the product it lives in Settings → Lists &
  appearance, which is where screen 07 shows it.
