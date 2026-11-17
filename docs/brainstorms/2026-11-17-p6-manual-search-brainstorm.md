---
date: 2026-11-17
topic: p6-manual-search
parent: 2026-11-17-rust-tauri-rebuild-brainstorm.md
depends_on:
  - 2026-11-17-p5-tracks-first-class-brainstorm.md
  - 2026-11-17-p9-duplicates-brainstorm.md
  - 2026-11-17-p10-tags-renaming-brainstorm.md
status: decided
---

# P6 — Manual search as a first-class path

## What we're building

Manual search stays **free text, like Soulseek**, but its results go through the **same engine** as collection hunts: ranking, size check, duplicates, retries, failover, filing and tags. Picking a result creates a real release in a new **"Other"** scope, so it's listed, retried and handled like any other release.

## Today

- `/search` runs a free-text search with a release/track switch (remembered in `localStorage`).
- A Discogs lookup labels the result card; "Not the release you meant?" picks another Discogs match.
- The release is stored as a hidden **tracking row** (`in_collection = 0`): never listed, counted, filtered, bulk-searched or re-searched. Only the manual search history shows it.

## Key decisions

| Topic | Decision |
|-------|----------|
| Query | **Free text.** Discogs only labels/suggests; it doesn't gate the search. |
| Modes | Release mode (results grouped by **folder**) and track mode (results per **file**), as today. |
| Ranking | Same engine as collection hunts: quality tier, completeness, S2 size check, peer reputation (S7). |
| Picking a result | Creates an **"Other" release** whose tracklist is the chosen folder's file list (P5 fallback). In track mode, an "Other" release with that single track. |
| After picking | Normal pipeline: wanted tracks (P5), per-track retries and failover, duplicate gate (P9), per-track filing. |
| Where they're listed | A **third scope "Other"** next to Collection and Wantlist: same list, filters, statuses, Needs you, retries. |
| Filing | Same library folder and naming as everything else (P10). |
| Discogs link | **Optional, afterwards.** The app suggests a Discogs match. If you confirm, the release takes the Discogs tracklist, full tags (P10) and cover. Without a link, tags come from folder and peer data. |

## User stories

- I type anything in the search box (album, track, half a name), choose release or track mode, and get results ranked by the same rules as my collection hunts.
- Results flagged by the size check (e.g. a 1 MB "FLAC" for a 4-minute track) are ranked last or hidden.
- When I pick a folder, it becomes a release under "Other", and I see its tracks with state as on any release page.
- If a file fails or stalls, the app fails over to other sources from the same search results, like any release.
- "Other" releases appear in their own scope with the usual filters and statuses, and their problems show in Needs you.
- The app suggests a Discogs release for an "Other" release; when I confirm it, the tracklist, tags and cover come from Discogs.
- The manual search page searches Soulseek only; checking what I already have is done from the command palette (P7).

## Consequences

- **"Other" scope** is added to the list API and Library UI. It's included in auto-hunt only if explicitly chosen in the auto scope (like wantlist today).
- Linking an "Other" release to Discogs: if the Discogs release later appears in the collection or wantlist through sync, the two merge into one release (today's "tracking row adopted by sync" behavior, generalized).
- Hidden tracking rows go away.

## Open questions (planning)

- Track mode: one "Other" release per track, or group tracks I pick from manual search into a shared "Loose tracks" release/folder?
- Missing-track hunting (P8) for "Other" releases without a Discogs link: there's no reliable tracklist beyond the picked folder, so does P8 apply only after linking?
- Picking a result that is really a release already in my collection or wantlist: detect it (e.g. when the suggested Discogs match is one I have) and offer to use that release instead of creating an "Other" one?
- Folder name for unlinked "Other" releases (peer folder name vs "Artist - Title" guessed from it).