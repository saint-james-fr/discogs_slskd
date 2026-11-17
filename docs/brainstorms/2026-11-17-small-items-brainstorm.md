---
date: 2026-11-17
topic: small-items
parent: 2026-11-17-rust-tauri-rebuild-brainstorm.md
status: decided
---

# Smaller decided items — S2, S4b, S6, S7, S8, S11 (and S5 parked)

Specs for the reviewed suggestions that were decided but didn't need their own document. They build on P5 (tracks), P8 (missing tracks) and P9 (duplicates).

---

## S2 — Size vs duration check

**Today:** `src/search/transcode-check.ts` compares each candidate file's size with its claimed quality, using the duration the peer reports (`candidate_files.length`). It only affects **ranking**. When the peer reports no duration, the verdict is "unchecked".

| Topic | Decision |
|-------|----------|
| Before download | A source whose size **clearly contradicts** its claimed quality and duration (e.g. a 1 MB "FLAC" for 4 minutes) is **hidden entirely**: never listed, never downloadable. |
| Weak signals | Weaker hints (e.g. a lossless file somewhat small for its length, today's "inferred") keep today's treatment: ranked lower, still shown. |
| Duration sources | Peer-reported length first; **Discogs track duration** when the peer reports none (needs P5 file↔track matching); none = unchecked (not hidden). |
| After download | The file is checked again with its **real duration** (read from the file). If it fails: **not filed**, removed, the track **fails over** to the next source, and the peer takes a reputation hit (S7). |

Stories:
- Obviously fake or broken files never appear in candidate lists and are never downloaded, automatically or by hand.
- A file that slips through (no duration known before download) is caught after download and replaced by another source, without me doing anything.

Open: exact thresholds for "clearly contradicts" vs "weak hint" (start from the current `LOSSY_FLOOR` / `LOSSLESS_FLOOR` heuristics).

---

## S4b — Peers that refuse non-sharers

**Today:** a refusal marks the peer failed **for that release only** (`markFailedPeers` in `src/downloads/switch-candidate.ts`), every refusal is classified as a generic "Source refused the request", and the retry ladder later tries "the same peer again".

| Topic | Decision |
|-------|----------|
| Detection | From the refusal text when slskd passes it through, **or** after refusals on **2 different releases**. |
| Memory | Peer-level, across all releases, **for 30 days**; then the peer gets another chance. |
| Effect | Skipped in automatic picks for every release; never sent a "same peer again" retry. Feeds S7 (shown in the peer's color). |
| Failure wording | When a track's only sources refuse non-sharers, it says so plainly ("All sources refuse users who don't share files") instead of a generic failure. |

---

## S6 — Per-release history of attempts

| Topic | Decision |
|-------|----------|
| Where | **One timeline on the release page**, covering everything: searches, picks, transfers, failovers, retries, auto-retries, filing, replacements. Not split per track. |
| Content per entry | When, what (search / transfer / filing…), query or peer, track(s) concerned, outcome, reason when it failed. |
| Retention | **Forever, compacted**: full detail for 90 days, then one summary line per attempt (when, query/peer, outcome, reason). |

Stories:
- On a release page I can read why it isn't complete: which queries ran, how many results each got, which peers were tried for which tracks, and why each attempt failed.
- Old releases keep a readable summary of how they were acquired.

---

## S7 — Peer reputation

| Topic | Decision |
|-------|----------|
| Positive signals | Completed transfers, average speed, time to first byte, short queue waits. |
| Negative signals | Queue expiries (exists today), stalls, refusals, refusing non-sharers (S4b), files failing the S2 check after download. |
| Ranking | A ranking input **within the same coverage and quality tier**. Never lifts a worse source above a better one. |
| Visibility | **Color of the peer's name only** (e.g. good / neutral / poor) in candidate lists and transfer rows. No badges, no Peers page. |
| Manual control | **None.** Fully automatic; no block or favor list. |

Open: the window for signals (rolling 30 days?) and how many transfers before a peer leaves "neutral".

---

## S8 — Query memory

**Today:** `src/search/build-query.ts` builds a chain of query variants, longest first (full credit + title → first artist → A side → …). It moves to the next only when one returns nothing, and **every** later search starts again from the first variant.

| Topic | Decision |
|-------|----------|
| What's remembered | Per release (and per track for track searches, P8): the query that last returned **usable** results. |
| Use | Every later search of that release or track **starts with the remembered query**. |
| Remembered query returns nothing | In the same attempt, **continue with the normal variant chain**. If another query finds results, it becomes the remembered one. If nothing finds results, the remembered query is **kept** (likely just peers offline). |
| Typed queries | A query **you typed** that found results becomes the remembered one and is **never replaced automatically**; only you can change it. |

---

## S11 — Schedules

Bandwidth and concurrency limits were **dropped**; only schedules stay.

| Topic | Decision |
|-------|----------|
| Window | **One window for all automation** (e.g. 01:00–08:00), with per-weekday on/off. **Off by default** = automation always allowed. |
| What obeys it | Everything the app starts on its own: auto searches, auto downloads (P11 stages), missing-track hunting (P8), auto-retries. |
| What ignores it | Anything you click (Hunt, Download, Retry, Search now…) runs immediately. |
| When the window closes | Transfers already running **finish**; nothing new starts. Queue and stall timers keep working normally for them. |

Stories:
- I set automation to run only at night; during the day the app starts nothing on its own, but my own clicks still work.
- At the end of the window, downloads already running finish instead of being cut off.

Open: what the UI shows outside the window (e.g. the auto badge reads "Paused until 01:00").

---

## S5 — Playlist export (parked)

Parked until the rebuild files tracks with stable paths and tags (P5, P10). Playlists have to point at real library paths, which only become reliable after per-track filing and renaming. Revisit after the critical path ships.