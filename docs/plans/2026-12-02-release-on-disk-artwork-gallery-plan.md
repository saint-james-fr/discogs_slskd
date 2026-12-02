# Release on-disk artwork gallery — implementation plan

**Status:** ready for issue + PR after [#7](https://github.com/saint-james-fr/discogs_slskd/pull/7)  
**Brainstorm:** [2026-12-02-release-on-disk-artwork-gallery-brainstorm.md](../brainstorms/2026-12-02-release-on-disk-artwork-gallery-brainstorm.md)  
**Tracker:** new issue (suggested title `feat(release): on-disk artwork gallery`; link to #6 / Depends on nothing)

## Goal

Show **deduplicated thumbnails** of artwork **actually on disk** for a filed release (embedded tags + `cover.jpg`), with hover/click preview, so the user can confirm before **Use Discogs artwork**.

## Non-goals (v1)

- Background job + notices
- Full-screen lightbox
- Writing or replacing art from the gallery
- Polling / refresh without navigation

## Behavior

| Condition | UI |
|-----------|-----|
| No `libraryFolder` or zero resolvable `filed_path` | **No panel** (hidden) |
| Scan in progress | Quiet inline row: skeleton or spinner; page otherwise usable |
| Scan done, one hash | One thumb + positions caption |
| Scan done, multiple hashes | Horizontal strip, deduped |
| Scan partial (timeout / unreadable files) | Show deduped results + status line *“Read N of M tracks”* |
| Scan failed entirely | Optional one-line error under metrics (no modal) |

**Preview:** hover shows larger image in anchored popover; click toggles pinned popover; Escape dismisses; uses existing focus ring tokens.

**Compare (v1.1 nice):** optional static Discogs thumb from `coverUrl`/`thumbUrl` in the same row, labeled *Catalog* vs *On disk* — include if cheap in the same PR, else follow-up.

## Architecture

```
ReleasePage.vue
  └─ useReleaseArtwork(releaseId)     # TanStack query, enabled when view.libraryFolder
        └─ commands.scanReleaseArtwork
              └─ dss_api::release::scan_release_artwork
                    └─ spawn_blocking → dss_core::library::artwork::scan_release
```

### `dss_core::library::artwork` (new module)

Responsibilities:

1. **Inputs:** `ReleaseId`, library root + album folder resolution (reuse the same path join rules as `library::cover` / filed rows in `release::summary` or a small shared helper — do not invent a third path story).
2. **Per filed track:** resolve absolute path; skip missing files.
3. **Extract:**
   - **Embedded:** `lofty::Probe` with `read_cover_art(true)`; first picture per file; cap raw bytes (e.g. 2 MiB) before decode.
   - **`cover.jpg`:** at most **once** per release folder if present (not per track).
4. **Thumb:** resize server-side to max edge 128px (image crate or `ffmpeg` one-liner — prefer **image** if already in tree; else bounded jpeg from bytes without new dep only if unavoidable).
5. **Dedup:** `sha256` of **full** picture bytes → `ArtworkFingerprint` string; group track positions + sources.
6. **Output:** `Vec<ArtworkVariant>` sorted by track count desc then fingerprint.

**Source enum:** `embedded` | `cover_jpg` (folder loose art is v2 unless trivial).

**Errors:** per-file failures are skipped; only total failure returns `CommandError`.

**Performance (v1 default for open Q2):** soft budget ~8s wall in blocking pool; return partial `scanned_count` / `total_count`; no cancel token yet.

### API / IPC

**Command:** `scan_release_artwork(release: u32) -> ScanReleaseArtworkDto`

```ts
// bindings shape (conceptual)
type ArtworkSource = "embedded" | "cover_jpg";
type ArtworkVariantDto = {
  fingerprint: string;
  thumbBase64: string; // jpeg
  mime: "image/jpeg";
  width: number;
  height: number;
  sources: ArtworkSource[];
  positions: string[]; // track positions
};
type ScanReleaseArtworkDto = {
  variants: ArtworkVariantDto[];
  scannedTracks: number;
  totalTracks: number;
  catalogCoverUrl: string | null; // pass-through for compare chip
};
```

- Register in `src-tauri` specta + `dss-daemon` route parity (`check-route-parity.sh`).
- `just bindings` in PR.

### Web (`web/src/features/release/`)

| File | Role |
|------|------|
| `ReleaseArtworkPanel.vue` | Layout-only panel; composes thumbs + `UiPopover` or existing popover pattern |
| `use-release-artwork.ts` | Query key `["release-artwork", releaseId]`; `enabled: !!libraryFolder` |
| `ReleasePage.vue` | Insert panel **after `ReleaseMetrics`**, before Activity |

**Design:** `design-system.md` — Activity-card chrome; see **Experience** below.

**Primitives:** `UiCover` (Discogs lane), `UiButton`; on-disk thumbs `--size-cover-lg`; compare frame `--size-cover-xl`.

### Experience (ship bar)

| Element | Behavior |
|---------|----------|
| **Placement** | After tracklist, before Activity; when something is filed (or a library folder exists). |
| **Settled** | `settled: true` when there is one on-disk variant and either raw bytes match the fetched Discogs cover or normalized previews match. Panel collapses to a one-line OK status with a checkmark. |
| **Layout** | Two equal lanes (`Discogs` \| hairline \| `On your files`). Same compare frame size (`--size-cover-xl`) in both columns — no lopsided hero vs tiny thumb. |
| **Discogs** | `UiCover` xl + primary **Use Discogs cover** (moved out of … menu). |
| **On disk** | Top: **peek frame** fills on **hover/focus** of a thumb (480px preview); at rest, quiet hint text — **no click-to-expand preview**. Bottom: **horizontal scroll gallery** of deduped thumbs (`--size-cover-lg`, scroll-snap); label shows `N unique` when N &gt; 1; **click** only selects for **Use selected cover**. Server returns every byte-distinct variant (no cap); scan may still time out partial on huge libraries. |
| **Feedback** | Outcome line under lanes; errors inline. Scan progress in header (caption). |
| **A11y** | Thumb `aria-pressed` for selection; peek `role="img"` with source label when hovered. |

No “versus” copy, no third preview panel below the card.

## Tests

| Layer | What |
|-------|------|
| **Rust** `dss-core` | `library::artwork::tests`: temp dir with two identical embedded stubs (or fixture flacs from `cover.rs` tests pattern), assert one variant, two positions; `cover.jpg` only once |
| **Web** | `ReleaseArtworkPanel.test.ts`: variants → N thumbs; dedup caption; popover open on click (jsdom) |
| **Web** | extend `ReleasePage.test.ts`: panel absent when no `libraryFolder` |
| **Manual / agent** | `just test ReleaseArtworkPanel` + `just test ReleasePage` |

## Verification (acceptance for issue)

- [ ] `just test artwork` (or named filter above)
- [ ] `just bindings`
- [ ] `just check-changed`
- [ ] Audit: `yarn dev` → audit release fixture with filed paths → gallery visible ([verify-ui.md](../agents/verify-ui.md))
- [ ] **Screenshot** of release page with gallery attached to PR (required before merge approval)

## Work order

1. **Issue** with acceptance copied from above; label `ready-for-agent`; `Part of #6` optional in body only (#6 closes on #7).
2. **Rust:** `library/artwork.rs` + unit tests (no IPC yet).
3. **API + tauri + daemon route** + bindings.
4. **Vue panel + query + page wire-up**.
5. **Vitest + audit screenshot**.
6. **PR → `develop`** after **#7** merged.

## Risks

| Risk | Mitigation |
|------|------------|
| Large embedded art on NAS | Byte cap + time budget; partial UI |
| MP3 / FLAC picture APIs differ | Table test one of each in corpus fixtures if easy |
| Base64 payload size | Downscale before encode; max ~6 variants shown, rest “+N more” v2 |

## Follow-ups

- Catalog vs on-disk compare chip
- Re-run scan after **Use Discogs artwork** (invalidate query on command success / `Notice::ReleaseChanged`)