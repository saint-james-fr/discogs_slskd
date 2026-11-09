---
title: Post-download Rekordbox-safe metadata tagging
type: feat
status: completed
date: 2026-11-10
brainstorm: docs/brainstorms/2026-11-10-file-metadata-tagging-brainstorm.md
---

# feat: Post-download Rekordbox-safe metadata tagging

**Brainstorm:** [2026-11-10 file metadata tagging](../brainstorms/2026-11-10-file-metadata-tagging-brainstorm.md) — decisions on fill-empty, formats, WAV RIFF INFO vs ID3, Settings UX.

## Overview

Write **album- and track-level tags** into library audio after download (and via Settings bulk pass) using data already in SQLite (CSV + Discogs enrich). Tags must match **what rekordbox reads per container**—not “ID3 everywhere.” Covers stay on **ffmpeg**; text tags use a **read–merge–write** tagger.

## Problem Statement / Motivation

Soulseek files often arrive with wrong or empty tags. The app already embeds Discogs **cover art** and stores rich **release metadata** in the DB, but rekordbox / other DJ tools only see what is **in the files**. Users want archival consistency and rekordbox-ready fields without manual Mp3tag work.

## Proposed Solution

Mirror the **cover pass** architecture:

| Cover (existing) | Tags (new) |
|------------------|------------|
| `src/library/cover-art.ts` | `src/library/file-tags.ts` |
| `ensureCoverArt` on settle | `ensureFileTags` on settle |
| `fillMissingCovers` | `fillMissingTags` |
| `readCoverProgress` | `readTagProgress` |
| `POST/GET /api/library/covers` | `POST/GET /api/library/tags` |
| Settings “Fill missing covers” | Settings “Write metadata tags” |

**Policy:** fill-empty only—never overwrite non-empty tag values (define empty: `null`/`undefined`, trim, and placeholders `unknown` / `n/a` case-insensitive).

**Triggers (v1):**

1. **On download:** when poll sees `status === 'downloaded'`, fire `void ensureFileTags(...)` next to `ensureCoverArt` (not awaited).
2. **Settings:** separate button + 1s progress poll (copy `runCovers` pattern in `SettingsPanel.vue`).

**Out of scope (v1):** BPM/key, M4A, file renames, auto-tag on Discogs enrich-only, styles in file tags, Discogs URL/ID in files.

## Rekordbox tag map (source of truth)

[Pioneer: rekordbox metadata](https://forums.pioneerdj.com/hc/en-us/articles/205021569-rekordbox-metadata)

| Logical field | MP3 (ID3v2.3) | AIFF (ID3v2.4) | FLAC (Vorbis) | WAV (RIFF INFO only) |
|---------------|---------------|----------------|---------------|----------------------|
| Track title | `TIT2` | `TIT2` | `TITLE` | `INAM` |
| Track artist | `TPE1` | `TPE1` | `ARTIST` | `IART` |
| Album | `TALB` | `TALB` | `ALBUM` | `IPRD` |
| Album artist | `TPE2` | `TPE2` | `ALBUMARTIST` | — |
| Genre | `TCON` | `TCON` | `GENRE` | `IGNR` |
| Year | `TYER` or `TDRC` | `TDRC` | `DATE` | `ICRD` (best-effort) |
| Label | `TPUB` | `TPUB` | `LABEL` | — |
| Catalog # | `TXXX:CATALOGNUMBER` or spare `COMM` | same | `CATALOGNUMBER` / `COMMENT` | `ICMT` if comment empty |
| Track # | `TRCK` | `TRCK` | `TRACKNUMBER` | — |

**DB → patch:**

- `artist_normalized` → album artist + default track artist when no track match
- `title` → album
- `released_year` → year
- `genres` → split/join for `TCON`/`GENRE` (genres column only; styles not written)
- `label`, `catalog_number` → as above
- Tracklist row → title + track number via `trackKeyOf(remote_filename, artist)` + `looseTrackKeyOf` heuristics

## Technical Considerations

### Dependency choice (research conclusion)

**Recommend:** [`@akabeko/music-metadata-editor`](https://www.npmjs.com/package/@akabeko/music-metadata-editor) (MME)

- Node **≥ 24** (project: Node 26 ✓)
- Read/write: MP3, FLAC, AIFF, **WAV LIST INFO**
- High-level API matches fill-empty: `loadTrack` → merge only empty fields → `saveTrack` with `undefined` = keep existing ([docs](https://github.com/akabekobeko/npm-music-metadata-editor))

**Spike required before merge:**

1. **WAV:** MME documents LIST INFO + ID3 chunk. Rekordbox goal is **INFO only**—verify written bytes (or `mme` options) do not add ID3 that confuses other apps; if MME always writes ID3, use **`wavefile`** for WAV only and MME for MP3/FLAC/AIFF.
2. **MP3:** Prefer **ID3v2.3** for rekordbox (`tagPriority` / write options).
3. **VBR MP3:** MME documents CBR-only duration—tagging still OK; do not use MME for duration logic.

**Rejected:**

- ffmpeg `-metadata` — no fill-empty read; wrong WAV semantics
- CLI taggers — bad for Electron bundle
- `music-metadata` alone — read-only

### Shared library layout

Extract minimal shared pieces from `cover-art.ts` (avoid duplicating folder logic):

```
src/library/
  release-folder.ts   # folderFor, claimedFolders, audioFilesIn, TAG_ROW_SQL columns
  cover-art.ts        # imports release-folder
  file-tags.ts        # tagging + progress
  tag-patch.ts        # LogicalTagPatch, isTagEmpty, mergeFillEmpty, per-format emit
```

`TAG_ROWS_SQL`: same eligibility as `COVER_ROWS_SQL` but SELECT adds `genres`, `label`, `catalog_number`, `released_year`, `tracklist`.

### On-download vs bulk Discogs

`DownloadDeps` has **no Discogs client** (by design).

| Path | Tracklist |
|------|-----------|
| **On download** | Use cached `releases.tracklist` JSON if present; album-level tags always; per-track only when cache hit |
| **Bulk Settings** | `fillMissingTags(db, { libraryDir, discogsClient? })` — call `resolveTracklist` when null and Discogs configured; respect 60/min (sequential loop, same as enrich) |

### Volume / path safety

If library root unreachable (`readVolumeReachability`), bulk pass should fail fast with 503 (like covers + future volume gate). Per-file `ENOENT` → count `failed`, continue.

### Live updates

Tagging does **not** write SQL except `resolveTracklist` (already `emitChange`). No new polling in the browser. Optional `logActivity` on bulk completion only (activity emits itself).

### Electron packaging

Add MME to `dependencies` (not devDependencies). Confirm `electron-builder` bundles it (pure JS). No new user-facing binary.

## Implementation Phases

### Phase 1: Core tagging module

- [x] Add `@akabeko/music-metadata-editor` (and `wavefile` only if WAV spike fails)
- [x] `tag-patch.ts` — logical fields + `mergeFillEmpty(loaded, desired)`
- [x] `file-tags.ts` — `tagOneFile`, `tagReleaseFolder`, `ensureFileTags`, `fillMissingTags`, in-memory `TagProgress`
- [x] Unit tests with tiny generated FLAC/MP3 (ffmpeg like `tests/cover-art.test.ts`) + hand-built WAV INFO fixture

### Phase 2: API + download hook

- [x] `POST /api/library/tags`, `GET /api/library/tags` in `src/app.ts` (mirror covers error handling)
- [x] `poll-downloads.ts`: `void ensureFileTags(deps.db, releaseId, deps.libraryDir).catch(() => false)`
- [x] Inject `DiscogsClient` into bulk handler only (`buildApp` already has client)

### Phase 3: Settings UI

- [x] `web/src/api.ts` — `TagSummary`, `TagProgress`, `fillMissingTags`, `fetchTagProgress`
- [x] `SettingsPanel.vue` — section below covers, same progress bar pattern
- [x] Copy: Rekordbox-oriented; note WAV limitations (no label/track#/album artist in file)

### Phase 4: Hardening

- [x] Refactor `cover-art.ts` to use `release-folder.ts`
- [ ] Document WAV/ICRD manual check in test plan (optional rekordbox “Reload tag” smoke)
- [x] README one-liner under library maintenance

## Acceptance Criteria

### Functional

- [ ] After a release reaches `downloaded`, library audio under that release gets **fill-empty** album tags when fields were blank
- [ ] Settings bulk pass reports `{ tagged, skipped, failed, total }` + running progress on GET
- [ ] **Fill-empty:** pre-tagged album title on a fixture is unchanged after pass
- [ ] **FLAC + MP3 + AIFF:** album artist, album, genre (from DB), year, label (when column set) written when empty
- [ ] **WAV:** `INAM`/`IART`/`IPRD`/`IGNR`/`ICMT` via RIFF INFO; no reliance on ID3 for rekordbox
- [ ] Per-track title/number when `tracklist` cached and `trackKeyOf` matches filename
- [ ] Bulk pass fetches tracklist when Discogs configured and cache null (one release integration test with fake client)
- [ ] Second concurrent bulk POST returns current progress without starting duplicate run (`progress.running` guard)

### Non-functional

- [ ] No audio re-encode (tag container edits only)
- [ ] `yarn test:critical` and `yarn typecheck` pass
- [ ] New `tests/file-tags.test.ts` covers fill-empty + at least one format per family (FLAC, MP3, WAV)

### Regression

- [ ] `tests/cover-art.test.ts` unchanged behavior after folder extract
- [ ] Download critical path still completes with tags hook present (fire-and-forget)

## SpecFlow / edge cases

| Case | Behavior |
|------|----------|
| Various Artists | `artist_normalized` → `TPE2`; track artist from tracklist row or filename |
| No library folder resolved | `skipped` (same as covers) |
| Empty `genres` | skip genre field |
| Multi-file album, one bad file | count `failed`, continue siblings |
| Discogs not configured | bulk: album tags only; no tracklist fetch |
| `tracklist` = `[]` | album tags only |
| File extension `.aif` | treat as AIFF |
| Placeholder tags `"Unknown Artist"` | treat as empty (configurable list in `isTagEmpty`) |

## Success Metrics

- User can import a completed hunt folder into rekordbox with recognizable artist/album/genre without hand-editing
- Bulk pass idempotent: second run → mostly `skipped`

## Dependencies & Risks

| Risk | Mitigation |
|------|------------|
| MME writes ID3 on WAV | WAV-only `wavefile` path |
| Large libraries block event loop | Sequential files; same as covers (v1); batch size note in code comment |
| Discogs rate limit on bulk | Sequential `resolveTracklist`; skip when token missing |
| VBR MP3 edge cases | Tag anyway; ignore duration warnings |

## References & Research

### Internal

- Cover pass: `src/library/cover-art.ts` (`ensureCoverArt`, `fillMissingCovers`, `readCoverProgress`)
- Poll hook: `src/downloads/poll-downloads.ts:250`
- Routes: `src/app.ts:936-945`
- Settings UI: `web/src/components/SettingsPanel.vue` (`runCovers`)
- Tracklist: `src/discogs/tracklist-cache.ts` (`resolveTracklist`)
- Track match: `src/search/track-key.ts`
- Audio extensions: `src/search/audio.ts` (`AUDIO_EXTENSIONS`)
- Test pattern: `tests/cover-art.test.ts`

### External

- [Pioneer rekordbox metadata fields](https://forums.pioneerdj.com/hc/en-us/articles/205021569-rekordbox-metadata)
- [@akabeko/music-metadata-editor](https://www.npmjs.com/package/@akabeko/music-metadata-editor)
- [wavefile RIFF INFO](https://github.com/rochars/wavefile/) (WAV fallback)

### Testing checklist (fixtures)

- `tests/fixtures/tags/blank.flac` — ffmpeg-generated, no tags
- `tests/fixtures/tags/prefilled-title.mp3` — has `TIT2`, assert unchanged
- `tests/fixtures/tags/minimal.wav` — INFO written, assert chunk via `music-metadata` read or hex sniff

---

## Deepen: implementation detail (2026-11-10)

### MME `TagData` mapping (use unified names only)

Do **not** hand-roll frame IDs in application code—build a `SavableTrack` from [MME field-mapping](https://github.com/akabekobeko/npm-music-metadata-editor/blob/main/docs/field-mapping.md):

| Discogs / DB | `track.tag` field | Notes |
|--------------|-------------------|-------|
| Track title (matched) | `title` | Per file |
| Track artist | `artist` | Defaults to album artist when no match |
| Album title | `album` | `releases.title` |
| Album artist | `albumArtist` | `artist_normalized` |
| Genre | `genre` | `releases.genres` — split `"; "` from CSV storage if needed |
| Year | `year` | `released_year` number |
| Label | `publisher` | maps to `TPUB` / Vorbis / not WAV |
| Catalog | `productId` | maps to `CATALOGNUMBER` |
| Spare catalog | `comment` | only if `comment` empty and `productId` insufficient |

**Fill-empty merge (canonical):**

```ts
const fill = (current: string | undefined, next: string | undefined): string | undefined =>
  isTagEmpty(current) && next !== undefined && next.trim() !== "" ? next : undefined;

const tag = {
  ...loaded.tag,
  title: fill(loaded.tag.title, patch.title),
  artist: fill(loaded.tag.artist, patch.artist),
  // ...same for album, albumArtist, genre, year, publisher, productId, comment, trackNumber
};
await saveTrack({ ...loaded, tag }, { source: path });
```

Omit keys entirely when `fill` returns `undefined` so MME keeps on-disk values.

### MP3 ID3 version

Rekordbox documents **ID3v2.3** for MP3. MME writes both 2.3 and 2.4 depending on reader state—**spike test:** write blank MP3, `saveTrack`, parse first bytes / use `readMetadata` to confirm v2.3 header if possible. If writer defaults to 2.4, check `writeMetadata` options in low-level API or open upstream issue; acceptable interim: 2.4 MP3 if rekordbox still reads (Pioneer lists both AIFF 2.4 and MP3 2.3 separately).

### WAV dual-chunk risk (critical spike)

MME documents WAV write as **LIST INFO + BEXT + ID3 chunk**. Rekordbox reads **INFO only**; ID3-on-WAV breaks some Traktor builds (Pioneer forums).

**Decision tree (Phase 1 spike, block merge until done):**

1. Tag silent WAV with MME; hex-scan for `id3 ` / `ID3 ` chunks.
2. If ID3 chunk appears when only `tag.title` set → implement **`writeWavInfoOnly(path, patch)`** via `wavefile` (`setTag('INAM', …)` etc.) and **do not** call MME for `.wav`.
3. If MME can suppress ID3 write (undocumented)—prefer that only with test proof.

MME maps `year` ↔ `ICRD` first 4 chars on WAV—aligns with brainstorm best-effort year.

### Track matching algorithm

Reuse `trackKeyOf(filename, artist_normalized)` on **library basename** (not Soulseek remote path).

```
matchTrack(fileName, tracklist, artist):
  key = trackKeyOf(fileName, artist)
  for entry in tracklist:
    if normalize(entry.title) === normalize(key) → use entry
    if loose match: normalize(entry.title) === normalize(looseTrackKeyOf(fileName, artist))
  parse leading track number from filename regex / entry.position (e.g. "A1", "1-02")
  trackNumber: parseInt from position when single-track album side
```

When no match: apply **album-level** tags only; leave per-file `title` empty if already empty (do not invent from filename in v1 unless heuristic confidence high—document in code).

### `release-folder.ts` extract (minimal)

Move from `cover-art.ts` without behavior change:

- `folderFor`, `claimedFolders`, `audioFilesIn` (import `AUDIO_EXTENSIONS`)
- Shared `TAG_ROW_COLUMNS` / SQL (tags need extra columns vs cover)

Keep `CoverRow` / `TagRow` as separate types; same `folderFor` signature.

### API contract

```ts
// POST /api/library/tags → TagSummary
type TagSummary = { tagged: number; skipped: number; failed: number };
type TagProgress = TagSummary & { running: boolean; done: number; total: number };

// 503 when libraryDir unset or volume gate (when wired)
// 409 or return in-progress progress when progress.running (mirror covers: covers returns early progress object)
```

### `buildApp` wiring

```ts
app.post("/api/library/tags", async (_request, reply) => {
  const client = options.discogsClient ?? null;
  try {
    return await fillMissingTags(db, {
      libraryDir: runtimeConfig().libraryDir,
      discogsClient: client,
    });
  } catch (error) {
    return reply.code(503).send({ error: apiErrorOf(error, "Could not finish the tag pass.") });
  }
});
app.get("/api/library/tags", async () => readTagProgress());
```

`ensureFileTags(db, releaseId, libraryDir)` — **no Discogs** on poll path.

### Performance

- Covers: one ffmpeg per file with art; tags: one read/write per audio file (lighter than ffmpeg).
- Same single-flight `progress.running` guard.
- ponytail: no Worker threads in v1; 5k files acceptable offline batch.

### Security

- Tags are local paths only under resolved `libraryDir` + recorded `library_path` (same trust model as covers).
- No tag content from browser; server-only.

### Electron / bundle

- `@akabeko/music-metadata-editor` pure ESM; ensure `esbuild` electron bundle includes it (same as other deps).
- Optional `wavefile` ~small if WAV split path.

### Test matrix (deepen)

| Case | File | Assert |
|------|------|--------|
| Fill album | `blank.flac` | `tag.album` after |
| Preserve title | `prefilled-title.mp3` | title unchanged |
| WAV INFO | `minimal.wav` | `listTags()` has `IPRD`, no test failure on spike ID3 rule |
| No folder | release `library_path` null | `ensureFileTags` → false |
| Tracklist match | flac + JSON tracklist in DB | `trackNumber` set |
| `isTagEmpty('Unknown')` | mp3 with TIT2 Unknown | overwritten |

### Documentation updates

- `README.md` — one bullet under library maintenance (tags + Rekordbox note)
- `AGENTS.md` — optional one line: file tags do not emit live events (no DB)

### Alternative considered in deepen: `node-id3` + `wavefile` à la carte

| Piece | Library |
|-------|---------|
| MP3 write | `node-id3` |
| FLAC write | `flac-tag` or manual vorbis |
| AIFF | harder |

Rejected: three writers + divergent fill-empty; MME single `TagData` wins except possible WAV fork.
