# Deletion review — 94 candidates

Generated 2026-11-21 from `report-final2.md`, after the name gate (`687cf75`) cut the list from 124 to 94.
Nothing here has been deleted. This document is what to read before running the apply pass.

## How the 94 were chosen

A file is a candidate only when **all** of these hold:

1. It is a copy of a file the folder also holds, by the same track name. Names are compared after dropping the
   track position, copy markers, peer site tags and trailing download hashes. A performer credit the other name
   omits is tolerated.
2. Its format ranks lower: lossy is beaten by any lossless copy; a lossless copy is only beaten by a
   strictly better-ranked lossless one (`flac`, `ape`, `wv`, `aiff`, `aif`, `wav`).
3. Its duration matches the kept file within 2 seconds.

Two FLACs of one track never delete each other — that pair can be a genuine second copy.

## The one thing to decide before applying

**Kept files can be damaged, and the pass cannot tell.** It checks that the kept file *exists* and is *named* right;
it never decodes it. Two cases turned up here where the keeper is not trustworthy:

| Release | Deleting | Would keep | Problem |
|---|---|---|---|
| Seawind — *Light The Light* | `02 - Free.mp3` | `02 - Free.flac` | **The FLAC is corrupt.** `flac` reports `invalid residual` / `decode_frame() failed`. |
| Surface Noise — *The Scratch* | `Surface Noise - The Scratch.mp3` | `01-A The Scratch.flac` | The MP3 is a **different recording** (waveform correlation 0.03), not a copy. |

Both are also damaged in the other direction: the Seawind MP3 reports `Header missing`, so neither copy of that track is
clean, and it needs re-acquiring whichever way you go.

**Recommendation:** exclude these two from the deletion, or fix the Seawind FLAC first. Everything else checked out.

## What was verified, and how

- **Durations** for all 94 pairs, measured with `ffprobe`.
- **Decode integrity** of the keeper for the cases that looked suspicious.
- **Titles** for all 94. Nine Gene Harris rows showed `Funkytown Eklablog` on the MP3 against a proper title on the
  WAV; that is a ripper's blog name stamped onto every tag, not a version difference. Filenames and durations agree,
  so those are copies.

Not verified: waveform correlation for all 94. It was run on the suspect subset only, which is why the Surface Noise
mismatch was caught but a systematic scan was not done.

## The rest

The remaining 91 are copies: same track name, same duration, lower-ranked format. A sample of their reasons:

- `Don Ray — The Garden Of Love`: `b3 my desire.mp3` → `06 - My Desire.flac` (452.1s vs 452.0s)
- `Solution (4) — Fully Interlocking`: 3 AIF and 2 MP3 copies of tracks the FLACs already hold
- `Gene Harris — In A Special Way`: 9 MP3s whose keeper is the album's WAV

## Reading the full list

The report itself, with every row and its tags, is `report-final2.md` beside this document. Each release section shows:

- **Tags** — what each file's `ALBUM`, `GENRE`, `LABEL`, `CATALOGNUMBER` and `STYLE` would become.
- **Delete** — the file, the reason, and the file it keeps.
- **Folder holds more than the index knows** — a folder with materially more files than the database tracks.
- **Tracks the database calls missing, whose files are on disk** — a release the app thinks is incomplete.

## If you want the two excluded

There is no per-file exclusion in the pass today; it deletes everything the report lists. Two ways to hold them back:

- Move those two folders out of the library root before applying, then move them back.
- Or apply, then re-acquire Seawind `02 - Free`, which needs re-downloading anyway.
