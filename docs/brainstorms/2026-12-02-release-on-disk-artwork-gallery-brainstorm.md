---
date: 2026-12-02
topic: release-on-disk-artwork-gallery
---

# Release page: on-disk artwork gallery

## What We're Building

On the **release page**, after open (when the release has a **library folder** and filed paths), the app **reads real artwork** from disk — embedded pictures in audio files, plus **`cover.jpg`** / folder conventions — and shows a **compact gallery** of **deduplicated** thumbs. Hover or click shows a **larger preview** so you can confirm what art is actually on the files **before** using **Use Discogs artwork** ([#6](https://github.com/saint-james-fr/discogs_slskd/issues/6) / [#7](https://github.com/saint-james-fr/discogs_slskd/pull/7)).

The hero keeps showing **catalog** art (`coverUrl` / Discogs thumb); the gallery answers a different question: **“what’s inside the files?”**

## Why This Approach

### Approach A (recommended): One IPC scan on page load, hash-deduped thumbs

On successful `ReleaseView` load, if `libraryFolder` is set, invoke a new **`scan_release_artwork`** command that walks **filed track paths** (same resolution rules as library maintenance), extracts cover bytes (`lofty` with cover enabled, or existing ffmpeg helpers where needed), computes **content hash**, returns **unique variants** with **which positions** share each image. UI: horizontal strip of thumbs + popover/preview on hover or click. Optional chip: **Discogs** catalog image for side-by-side compare (URL already on `ReleaseView`).

**Pros:** Clear mental model; dedup is natural on server; no polling; fits “fetch when I land on the page.”  
**Cons:** Slow on large releases / network library paths — needs **scoped read** and possibly a **soft timeout** + partial results.  
**Best when:** Manual confirmation matters and filed folder is local or fast LAN.

### Approach B: Background job + notice when scan completes

Same extraction, enqueued as a job; gallery fills when `Notice` arrives.

**Pros:** Doesn’t block first paint.  
**Cons:** More machinery; worse for “glance and confirm”; overkill for YAGNI.

### Approach C: Client-only hero + “open folder”

No gallery; user inspects in Finder.

**Pros:** Zero work.  
**Cons:** Doesn’t solve the stated problem.

**Chosen:** **A**, with **loading / empty / error** states in the panel (not blocking the rest of the page).

## Key Decisions

| Decision | Rationale |
|----------|-----------|
| **Separate from #7 merge scope** | [#7](https://github.com/saint-james-fr/discogs_slskd/pull/7) is the **write** path (apply Discogs art). Gallery is **read-only inspection** — new issue, new PR (or stack after #7). |
| **Dedup by content hash** | Many tracks share one embedded image; gallery shows **one thumb per hash**, caption like “Tracks 1–9” or “+ folder cover.jpg”. |
| **Placement** | New panel **below `ReleaseMetrics`**, above Activity — same full-width rhythm as existing sections (`design-system.md`, 13px, quiet chrome). Reuse row/cover scale from library lane rows (~40px thumb), not a new carousel framework. |
| **Preview interaction** | **Hover** enlarges in a anchored popover (desktop); **click** pins/opens same preview (keyboard: focus + Escape). No full-screen lightbox v1. |
| **Sources labeled** | Each variant: `embedded` \| `cover.jpg` \| `folder` (if we surface a loose image) so mismatches are obvious. |
| **Performance** | Reuse `lofty::ParseOptions` pattern from `report.rs` but **with** cover read for this command only; cap max bytes per picture / max files per request; skip unreadable files. |
| **Verification gate** | Before human approval: **Vitest** (component + dedup mapping), **`verify-ui` audit** route for release fixture with multi-art files, **screenshot** attached to PR (agent or human). No ship on prose alone. |

## Relationship to #6 / #7

- **#6 acceptance** stays: menu action + tests + manual filed release.  
- **Gallery** extends product story: “see what you have → then choose Discogs apply.”  
- Suggested tracker: child issue **“feat(release): on-disk artwork gallery”** blocked by nothing; **optional** `Part of #6` or linked in #6 notes.

## Open Questions

1. ~~When nothing is filed yet~~ → **hide panel** when no `libraryFolder` or zero filed paths (decided).  
2. **Network / slow libraries** — acceptable v1: spinner + “Scanned N of M tracks” partial UI, or hard cap with “Show anyway”?

## Next Steps

1. User answers open Q1 (and Q2 if care).  
2. `gh issue create` + acceptance (IPC DTO, dedup, vitest, audit screenshot).  
3. `/workflows:plan` — command in `dss-api` → `dss_core::library`, Vue `ReleaseArtworkPanel.vue`, bindings.  
4. Land **#7** first; gallery PR targets `develop` after.