#!/usr/bin/env python3
"""Relink the tracks the 22/11 reconciliation marked missing but whose files are on disk.

The live store no longer holds their old path, so this reads the pre-reconciliation backup for the old path
and the live store for the current rows. It proposes a file inside the library for each row, writes a
read-only markdown report, and serves a one-page review UI. Nothing is written to the store until the
operator clicks Apply; every decision is saved as it is made, so the page can be closed and resumed.

    python3 server.py --report-only
    python3 server.py            # http://127.0.0.1:8765

The store must not be open in the app while Apply runs: this writes it directly.
"""

from __future__ import annotations

import argparse
import difflib
import json
import os
import re
import shutil
import sqlite3
import sys
import tempfile
import threading
import unicodedata
from collections import defaultdict
from contextlib import closing
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

AUDIO = {".flac", ".mp3", ".wav", ".aiff", ".aif", ".ape", ".wv", ".m4a", ".alac", ".ogg", ".opus"}
LOSSLESS = {".flac", ".wav", ".aiff", ".aif", ".ape", ".wv", ".alac"}
# A candidate must score this high before the page offers to accept it in one click. Below it the row is
# "needs a choice": the candidates are still shown, but the operator picks.
SUGGEST_MIN = 0.85
# Below this a filename is not even shown; a wrong suggestion is worse than none.
SHOW_MIN = 0.45
# How many candidate files and folders the page carries per row.
MAX_CANDIDATES = 8
MAX_FOLDERS = 4

LIBRARY_ROOT = "/Volumes/storage/darksoulseek/library"


# --------------------------------------------------------------------------- matching


def normalize(text: str | None) -> str:
    """Lowercase, accent-free, punctuation-free words. The comparison language for names."""
    text = unicodedata.normalize("NFKD", text or "")
    text = "".join(char for char in text if not unicodedata.combining(char))
    text = text.lower().replace("&", " and ")
    text = re.sub(r"[^a-z0-9]+", " ", text)
    return " ".join(text.split())


def words(text: str | None) -> set[str]:
    return set(normalize(text).split())


def ratio(left: str, right: str) -> float:
    return difflib.SequenceMatcher(None, left, right).ratio()


def jaccard(left: str, right: str) -> float:
    a, b = words(left), words(right)
    return len(a & b) / len(a | b) if a | b else 0.0


def title_score(title: str, variant: str) -> float:
    """How much `variant` (a filename stem, whole or after a prefix) looks like the track title."""
    wanted, seen = normalize(title), normalize(variant)
    if not wanted or not seen:
        return 0.0
    if wanted == seen:
        return 1.0
    if len(wanted) >= 4 and wanted in seen:
        return 0.92
    if words(wanted) <= words(seen) and len(words(wanted)) >= 2:
        return 0.88
    return max(ratio(wanted, seen), jaccard(wanted, seen) * 0.9)


def file_variants(stem: str, artist: str) -> list[str]:
    """The plausible title parts of a filename: whole stem, position stripped, each ` - ` segment, artist removed."""
    stem = re.sub(r"\.[^.]+$", "", stem)
    out: set[str] = {stem}
    stripped = stem
    for _ in range(3):
        # `01 - `, `A1 `, `1-01 `, `CD01 01. `, `(2) ` at the start.
        next_stripped = re.sub(
            r"^\s*(?:cd\s*\d+\s*)?(?:[a-z]?\d{1,2}|\d{1,3})\s*[)._\-\]]*\s*",
            "",
            stripped,
            flags=re.IGNORECASE,
        )
        if next_stripped == stripped:
            break
        stripped = next_stripped
        out.add(stripped)
    out.update(re.split(r"\s+[-–—]\s+", stem))
    for variant in list(out):
        for separator in (" - ", " – ", " — ", "-"):
            prefix = f"{artist}{separator}"
            if artist and variant.lower().startswith(prefix.lower()):
                out.add(variant[len(prefix):])
    out.update(re.sub(r"\s*\(\d+\)\s*$", "", variant) for variant in list(out))
    return [variant for variant in out if normalize(variant)]


def extension(path: str) -> str:
    return Path(path).suffix.lower()


def is_lossless(path: str) -> bool:
    return extension(path) in LOSSLESS


def split_folder(name: str) -> tuple[str, str]:
    """`Artist - Album [123]` -> (`Artist`, `Album`). A folder without ` - ` has no artist part."""
    cleaned = re.sub(r"\s*\[\d+\]\s*$", "", name).strip()
    parts = re.split(r"\s+[-–—]\s+", cleaned, maxsplit=1)
    return (parts[0], parts[1]) if len(parts) == 2 else ("", cleaned)


def folder_score(old_parent: str, artist: str, album: str, folder: str) -> float:
    """How likely `folder` is the renamed home of a release whose old folder was `old_parent`.

    The artist and the album are scored apart. A shared album title in another artist's folder is not a match
    (`Love & Devotion` exists under Mirage too), and the same artist on another album is not a match either
    (Troubleman's `The First Phase` holds a track called `Where We Stand`, but it is not that release).
    """
    old = normalize(old_parent)
    seen = normalize(folder)
    if not seen:
        return 0.0
    if seen == old:
        return 1.0
    old_ratio = ratio(old, seen)
    if old_ratio >= 0.95 and jaccard(old, seen) >= 0.8:
        return 1.0

    folder_artist, folder_album = split_folder(folder)
    wanted_artist, wanted_album = normalize(artist), normalize(album)
    seen_artist, seen_album = normalize(folder_artist), normalize(folder_album)
    artist_score = max(ratio(wanted_artist, seen_artist), jaccard(wanted_artist, seen_artist))
    if wanted_artist and wanted_artist in seen_artist:
        artist_score = 1.0
    album_score = max(ratio(wanted_album, seen_album), jaccard(wanted_album, seen_album))
    if wanted_album and wanted_album == seen_album:
        album_score = 1.0
    elif wanted_album and wanted_album in seen_album:
        album_score = max(album_score, 0.90)

    score = 0.55 * album_score + 0.35 * artist_score + 0.10 * old_ratio
    # Another album by the same artist is not this release, however similar the old name is.
    if album_score < 0.50:
        score = min(score, 0.45)
    # A generic album title in another artist's folder (`Mirage - ... Love And Devotion`) is not this release.
    if album_score >= 0.80 and artist_score < 0.35:
        score = min(score, 0.55)
    return score


def connect_ro(path: str) -> sqlite3.Connection:
    """Read-only, or a private snapshot when SQLite cannot create the `-shm` a WAL database needs."""
    uri = Path(path).resolve().as_uri() + "?mode=ro"
    try:
        connection = sqlite3.connect(uri, uri=True)
        connection.execute("SELECT 1")
        return connection
    except sqlite3.OperationalError:
        # A WAL database copied without its `-shm` refuses a read-only open ("unable to open database file").
        # Read a private snapshot instead: the app is closed, so this is the same bytes.
        folder = Path(tempfile.mkdtemp(prefix="relink-"))
        snapshot = folder / Path(path).name
        shutil.copy2(path, snapshot)
        for suffix in ("-wal", "-shm"):
            side = Path(f"{path}{suffix}")
            if side.exists():
                shutil.copy2(side, Path(f"{snapshot}{suffix}"))
        return sqlite3.connect(snapshot)


# --------------------------------------------------------------------------- data


def load_rows(
    db_path: str, before_path: str
) -> tuple[list[dict[str, Any]], dict[int, dict[str, Any]], dict[str, dict[str, Any]]]:
    """The rows that were filed in `before` and are missing in the live store, with their old path."""
    with closing(connect_ro(db_path)) as live, closing(connect_ro(before_path)) as before:
        live_tracks = {
            (row[0], row[1]): row
            for row in live.execute(
                "SELECT release_id, position, title, duration_ms, outcome, wanted FROM tracks"
            )
        }
        owners = {
            row[0]: {"release_id": row[1], "position": row[2], "title": row[3]}
            for row in live.execute(
                "SELECT filed_path, release_id, position, title FROM tracks WHERE filed_path IS NOT NULL"
            )
        }
        releases = {
            row[0]: {
                "id": row[0],
                "artist": row[1],
                "album": row[2],
                "hunt": row[3],
                "source_count": row[4],
                "active_transfer_count": row[5],
            }
            for row in live.execute(
                "SELECT id, artist, title, hunt, source_count, active_transfer_count FROM releases"
            )
        }
        rows: list[dict[str, Any]] = []
        for row in before.execute(
            "SELECT release_id, position, title, duration_ms, outcome, filed_path,"
            "       filed_file_id, tagged_at, tagged_size FROM tracks"
        ):
            release_id, position, title, duration_ms, outcome, old_path, file_id, tagged_at, tagged_size = row
            live_row = live_tracks.get((release_id, position))
            # A retired duplicate release has wanted = 0: its tracks are not work any more.
            if (
                live_row is None
                or outcome != "filed"
                or live_row[4] != "missing"
                or live_row[5] != 1
                or not old_path
            ):
                continue
            release = releases.get(release_id)
            if release is None:
                continue
            rows.append(
                {
                    "key": f"{release_id}|{position}",
                    "release_id": release_id,
                    "position": position,
                    "title": title,
                    "duration_ms": duration_ms,
                    "artist": release["artist"],
                    "album": release["album"],
                    "hunt": release["hunt"],
                    "source_count": release["source_count"],
                    "active_transfer_count": release["active_transfer_count"],
                    "old_path": old_path,
                    "old_name": os.path.basename(old_path),
                    "before_file_id": file_id,
                    "before_tagged_at": tagged_at,
                    "before_tagged_size": tagged_size,
                    "candidates": [],
                    "suggested": None,
                    "suggested_score": None,
                    "decision": None,
                    "applied": False,
                }
            )
    return rows, releases, owners


def library_folders(library: str) -> list[str]:
    try:
        with os.scandir(library) as entries:
            return sorted(entry.name for entry in entries if entry.is_dir(follow_symlinks=False))
    except OSError as error:
        raise SystemExit(f"cannot list {library}: {error}") from error


def build_candidates(
    rows: list[dict[str, Any]], folders: list[str], library: str, owners: dict[str, dict[str, Any]]
) -> None:
    by_release: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for row in rows:
        by_release[row["release_id"]].append(row)

    files_cache: dict[str, list[str]] = {}

    def files_in(folder: str) -> list[str]:
        if folder not in files_cache:
            path = os.path.join(library, folder)
            try:
                with os.scandir(path) as entries:
                    files_cache[folder] = [
                        entry.name
                        for entry in entries
                        if entry.is_file() and extension(entry.name) in AUDIO
                    ]
            except OSError:
                files_cache[folder] = []
        return files_cache[folder]

    for release_id, tracks in by_release.items():
        artist = tracks[0]["artist"]
        album = tracks[0]["album"]
        old_parent = os.path.basename(os.path.dirname(tracks[0]["old_path"]))
        # A track can sit under another album folder of the same artist (`The Messenger (Edit)` in
        # `Troubleman - The First Phase`). The album title alone would exclude that folder, so same-artist
        # folders are kept as a fallback, and an exact old filename in one of them wins outright.
        wanted_artist = normalize(artist)
        same_artist = {
            folder
            for folder in folders
            if (folder_artist := normalize(split_folder(folder)[0]))
            and wanted_artist
            and (
                folder_artist == wanted_artist
                or wanted_artist in folder_artist
                or (len(folder_artist) > 3 and folder_artist in wanted_artist)
            )
        }
        scored = []
        for folder in folders:
            value = folder_score(old_parent, artist, album, folder)
            if value >= 0.60:
                scored.append((value, folder))
            elif folder in same_artist:
                scored.append((max(value, 0.65), folder))
        scored.sort(reverse=True)
        scored_folders = scored[:MAX_FOLDERS]
        for track in tracks:
            old_title_score = max(
                (title_score(track["title"], variant) for variant in file_variants(track["old_name"], artist)),
                default=0.0,
            )
            old_has_title = len(normalize(Path(track["old_name"]).stem).split()) >= 2
            found: dict[str, dict[str, Any]] = {}
            for folder_rank, folder in scored_folders:
                for file_name in files_in(folder):
                    best = max(
                        (title_score(track["title"], variant) for variant in file_variants(file_name, artist)),
                        default=0.0,
                    )
                    same_name = file_name == track["old_name"]
                    if same_name:
                        best = 1.0
                    score = round(0.65 * best + 0.35 * folder_rank, 3)
                    if same_name:
                        score = max(score, 0.97)
                    if score < SHOW_MIN:
                        continue
                    path = os.path.join(library, folder, file_name)
                    reason = (
                        "same filename"
                        if same_name
                        else "exact filename"
                        if best >= 0.99
                        else "title in filename"
                        if best >= 0.88
                        else "similar filename"
                    )
                    claimed = owners.get(path)
                    conflict = old_has_title and old_title_score < 0.45 and best >= 0.80
                    candidate = {
                        "path": path,
                        "name": file_name,
                        "score": score,
                        "file_score": round(best, 3),
                        "folder_score": round(folder_rank, 3),
                        "folder": folder,
                        "lossless": is_lossless(path),
                        "reason": "already filed elsewhere" if claimed else
                        "old filename disagrees" if conflict else reason,
                        "conflict": conflict,
                        "claimed_by": claimed,
                    }
                    if path not in found or found[path]["score"] < score:
                        found[path] = candidate
            # The old filename is the strongest evidence there is: if the same basename sits in a same-artist
            # folder, propose it even when the folder's album title differs from the release's.
            for folder in same_artist:
                if track["old_name"] in files_in(folder):
                    path = os.path.join(library, folder, track["old_name"])
                    claimed = owners.get(path)
                    candidate = {
                        "path": path,
                        "name": track["old_name"],
                        "score": 0.99,
                        "file_score": 1.0,
                        "folder_score": 0.65,
                        "folder": folder,
                        "lossless": is_lossless(path),
                        "reason": "same filename, same artist",
                        "conflict": False,
                        "claimed_by": claimed,
                    }
                    if path not in found or found[path]["score"] < candidate["score"]:
                        found[path] = candidate
            candidates = sorted(found.values(), key=lambda item: item["score"], reverse=True)
            track["candidates"] = candidates[:MAX_CANDIDATES]
            track["folder_candidates"] = [
                {"folder": folder, "score": round(score, 3)} for score, folder in scored_folders
            ]

    # One file per track: the same path must not be suggested for two positions. A lossless copy is preferred
    # when it is close, because that is the copy the cleanup rules keep.
    for release_id, tracks in by_release.items():
        used: set[str] = set()
        ordered = sorted(
            tracks,
            key=lambda track: track["candidates"][0]["score"] if track["candidates"] else 0.0,
            reverse=True,
        )
        for track in ordered:
            candidates = track["candidates"]
            if not candidates:
                continue
            # A same-track copy already filed under a sibling release means this row is a duplicate, not a
            # file waiting to be linked. A different track's claimed copy does not disqualify it.
            if any(c["claimed_by"] and c["file_score"] >= 0.85 for c in candidates):
                continue
            best = candidates[0]
            lossless = [
                candidate
                for candidate in candidates
                if candidate["lossless"]
                and not candidate["conflict"]
                and not candidate["claimed_by"]
                and candidate["score"] >= best["score"] - 0.08
                and candidate["score"] >= SUGGEST_MIN
                and candidate["folder_score"] >= 0.60
            ]
            preferred = max(lossless, key=lambda item: item["score"]) if lossless else best
            pick = next(
                (
                    candidate
                    for candidate in [preferred, *candidates]
                    if candidate["score"] >= SUGGEST_MIN
                    and candidate["folder_score"] >= 0.60
                    and not candidate["conflict"]
                    and not candidate["claimed_by"]
                    and candidate["path"] not in used
                ),
                None,
            )
            if pick is None:
                continue
            used.add(pick["path"])
            track["suggested"] = pick["path"]
            track["suggested_score"] = pick["score"]


def counts(rows: list[dict[str, Any]]) -> dict[str, int]:
    accepted = sum(1 for row in rows if row["decision"] and row["decision"]["action"] == "accept")
    skipped = sum(1 for row in rows if row["decision"] and row["decision"]["action"] == "skip")
    return {
        "total": len(rows),
        "releases": len({row["release_id"] for row in rows}),
        "suggested": sum(1 for row in rows if row["suggested"]),
        "with_candidates": sum(1 for row in rows if row["candidates"]),
        "no_candidate": sum(1 for row in rows if not row["candidates"]),
        "claimed": sum(
            1
            for row in rows
            if any(c.get("claimed_by") and c["file_score"] >= 0.85 for c in row["candidates"])
        ),
        "accepted": accepted,
        "skipped": skipped,
        "decided": accepted + skipped,
        "applied": sum(1 for row in rows if row["applied"]),
    }


def relative(path: str, library: str) -> str:
    try:
        return str(Path(path).relative_to(library))
    except ValueError:
        return path


def report_markdown(rows: list[dict[str, Any]], library: str, db_path: str, before_path: str) -> str:
    summary = counts(rows)
    lines = [
        "# Relink report — tracks marked missing whose files were on disk",
        "",
        f"Generated {datetime.now().astimezone().isoformat(timespec='seconds')}.",
        "",
        f"- store: `{db_path}`",
        f"- old paths from: `{before_path}`",
        f"- library: `{library}`",
        "",
        "| | |",
        "|---|---|",
        f"| tracks to relink | **{summary['total']}** |",
        f"| releases | **{summary['releases']}** |",
        f"| high-confidence proposal | **{summary['suggested']}** |",
        f"| needs a choice | **{summary['with_candidates']}** |",
        f"| already filed under a sibling release | **{summary['claimed']}** |",
        f"| no candidate found | **{summary['no_candidate']}** |",
        "",
        "Nothing has been written. Open the page (`python3 server.py`) to accept, skip or pick a path; "
        "Apply writes the store.",
        "",
        "## Proposed (high confidence)",
        "",
        "| Release | Pos | Track | Old file | Proposed file | Score |",
        "|---|---|---|---|---|---|",
    ]
    for row in sorted(rows, key=lambda item: (item["release_id"], item["position"])):
        if not row["suggested"]:
            continue
        lines.append(
            f"| {row['release_id']} — {row['artist']} — {row['album']} | {row['position']} | {row['title']} "
            f"| `{row['old_name']}` | `{relative(row['suggested'], library)}` | {row['suggested_score']:.2f} |"
        )
    lines += ["", "## Needs a choice", "", "The best candidates are shown; the operator picks one or skips.", ""]
    for row in sorted(rows, key=lambda item: (item["release_id"], item["position"])):
        if row["suggested"] or not row["candidates"]:
            continue
        lines.append(f"### {row['release_id']} — {row['artist']} — {row['album']} — {row['position']} · {row['title']}")
        lines.append("")
        lines.append(f"Old: `{row['old_name']}`")
        lines.append("")
        for candidate in row["candidates"][:MAX_CANDIDATES]:
            warning = ""
            if candidate["conflict"]:
                warning += " **old filename disagrees**"
            if candidate["claimed_by"]:
                owner = candidate["claimed_by"]
                warning += f" **already filed by {owner['release_id']}/{owner['position']}**"
            lines.append(
                f"- {candidate['score']:.2f} `{relative(candidate['path'], library)}` "
                f"({candidate['reason']}, {candidate['folder_score']:.2f} folder){warning}"
            )
        lines.append("")
    lines += ["## No candidate found", "", "Leave these missing, or paste a path in the page.", ""]
    for row in sorted(rows, key=lambda item: (item["release_id"], item["position"])):
        if row["candidates"]:
            continue
        lines.append(
            f"- {row['release_id']} — {row['artist']} — {row['album']} — {row['position']} · "
            f"{row['title']} (old: `{row['old_name']}`)"
        )
    lines.append("")
    lines.append("## Already filed under another release")
    lines.append("")
    lines.append(
        "These are **not relink candidates**: the file is already the `filed_path` of another track. They look "
        "like duplicate track/release rows; review them as duplicates instead of linking one file twice."
    )
    lines.append("")
    lines.append("| Release | Pos | Track | Old file | Already filed under |")
    lines.append("|---|---|---|---|---|")
    for row in sorted(rows, key=lambda item: (item["release_id"], item["position"])):
        claimed = next(
            (
                c
                for c in row["candidates"]
                if c["claimed_by"] and c["file_score"] >= 0.85
            ),
            None,
        )
        if claimed is None:
            continue
        owner = claimed["claimed_by"]
        lines.append(
            f"| {row['release_id']} — {row['artist']} — {row['album']} | {row['position']} | {row['title']} "
            f"| `{row['old_name']}` | {owner['release_id']} / {owner['position']} · "
            f"{owner['title']} (`{relative(claimed['path'], library)}`) |"
        )
    lines.append("")
    lines.append("## Decisions")
    lines.append("")
    lines.append(f"- accepted: {summary['accepted']}")
    lines.append(f"- skipped: {summary['skipped']}")
    lines.append("")
    return "\n".join(lines)


# --------------------------------------------------------------------------- decisions


class Decisions:
    """`{release|position: {action, path, at}}`, saved atomically after every click."""

    def __init__(self, path: Path):
        self.path = path
        self.lock = threading.Lock()
        self.data: dict[str, dict[str, Any]] = {}
        self.load()

    def load(self) -> None:
        if not self.path.exists():
            return
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
            self.data = raw.get("decisions", {}) if isinstance(raw, dict) else {}
        except (OSError, ValueError):
            self.data = {}

    def save(self) -> None:
        payload = {"updated_at": datetime.now(timezone.utc).isoformat(), "decisions": self.data}
        temporary = self.path.with_suffix(self.path.suffix + ".tmp")
        temporary.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
        temporary.replace(self.path)

    def get(self, key: str) -> dict[str, Any] | None:
        with self.lock:
            return self.data.get(key)

    def set(self, key: str, action: str, path: str | None) -> None:
        with self.lock:
            if action == "clear":
                self.data.pop(key, None)
            else:
                self.data[key] = {
                    "action": action,
                    "path": path,
                    "at": datetime.now(timezone.utc).isoformat(),
                }
            self.save()


# --------------------------------------------------------------------------- apply


def under_library(path: str, library: str) -> bool:
    real, root = os.path.realpath(path), os.path.realpath(library)
    return real == root or real.startswith(root + os.sep)


def validate_path(path: str, library: str) -> str | None:
    """Why a hand-picked path cannot be used, or None."""
    if not path:
        return "no path"
    if not os.path.isfile(path):
        return "not a file on disk"
    if extension(path) not in AUDIO:
        return f"not an audio extension ({extension(path) or 'none'})"
    if not under_library(path, library):
        return "outside the library root"
    return None


def release_status(tracks: int, wanted: int, wanted_missing: int, active: int, sources: int, hunting: bool) -> str:
    if tracks == 0:
        return "no_tracks"
    if wanted == 0:
        return "nothing_wanted"
    if wanted_missing == 0:
        return "complete"
    if active > 0:
        return "transferring"
    if hunting and sources > 0:
        return "candidates_found"
    if hunting:
        return "hunting"
    return "not_hunted"


def apply_relinks(
    db_path: str,
    rows: list[dict[str, Any]],
    decisions: Decisions,
    library: str,
) -> dict[str, Any]:
    accepted: list[tuple[dict[str, Any], str]] = []
    errors: list[str] = []
    for row in rows:
        decision = decisions.get(row["key"])
        if not decision or decision.get("action") != "accept":
            continue
        path = decision.get("path") or ""
        invalid = validate_path(path, library)
        if invalid:
            errors.append(f"{row['release_id']}/{row['position']}: {invalid}")
            continue
        accepted.append((row, path))

    if not accepted:
        return {"updated": 0, "errors": errors, "backup": None, "integrity": None}

    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    backup = f"{db_path}.bak-relink-{stamp}"
    # The backup API checkpoints a WAL, so this is consistent even if the app was just closed.
    with closing(sqlite3.connect(db_path)) as source, closing(sqlite3.connect(backup)) as destination:
        source.backup(destination)

    connection = sqlite3.connect(db_path)
    connection.execute("PRAGMA busy_timeout=5000")
    connection.execute("BEGIN IMMEDIATE")
    try:
        existing_paths = {
            row[0]
            for row in connection.execute("SELECT filed_path FROM tracks WHERE filed_path IS NOT NULL")
        }
        maximum = connection.execute("SELECT COALESCE(MAX(filed_file_id), 0) FROM tracks").fetchone()[0]
        total = connection.execute("SELECT COUNT(*) FROM tracks").fetchone()[0]
        next_file_id = max(maximum, total) + 1
        updated = 0
        touched_releases: set[int] = set()
        applied: list[dict[str, Any]] = []
        for row, path in accepted:
            current = connection.execute(
                "SELECT outcome FROM tracks WHERE release_id = ? AND position = ?",
                (row["release_id"], row["position"]),
            ).fetchone()
            if current is None or current[0] != "missing":
                errors.append(f"{row['release_id']}/{row['position']}: no longer missing")
                continue
            if path in existing_paths:
                errors.append(f"{row['release_id']}/{row['position']}: path already filed by another track")
                continue
            tagged_at = row["before_tagged_at"]
            tagged_size = row["before_tagged_size"]
            if tagged_size is None:
                try:
                    tagged_size = os.path.getsize(path)
                except OSError:
                    tagged_size = None
            connection.execute(
                "UPDATE tracks SET outcome = 'filed', filed_file_id = ?, filed_path = ?,"
                "                  tagged_at = ?, tagged_size = ?"
                " WHERE release_id = ? AND position = ? AND outcome = 'missing'",
                (
                    next_file_id,
                    path,
                    tagged_at,
                    tagged_size,
                    row["release_id"],
                    row["position"],
                ),
            )
            next_file_id += 1
            existing_paths.add(path)
            touched_releases.add(row["release_id"])
            updated += 1
            applied.append(
                {
                    "release_id": row["release_id"],
                    "position": row["position"],
                    "old_path": row["old_path"],
                    "new_path": path,
                }
            )

        for release_id in touched_releases:
            track_count, wanted, filed, wanted_missing = connection.execute(
                "SELECT COUNT(*),"
                "       COALESCE(SUM(wanted), 0),"
                "       COALESCE(SUM(outcome = 'filed'), 0),"
                "       COALESCE(SUM(wanted = 1 AND outcome <> 'filed'), 0)"
                " FROM tracks WHERE release_id = ?",
                (release_id,),
            ).fetchone()
            hunt, sources, active = connection.execute(
                "SELECT hunt, source_count, active_transfer_count FROM releases WHERE id = ?",
                (release_id,),
            ).fetchone()
            connection.execute(
                "UPDATE releases SET filed_count = ?, wanted_count = ?, wanted_missing_count = ?,"
                "                    status = ? WHERE id = ?",
                (
                    filed,
                    wanted,
                    wanted_missing,
                    release_status(track_count, wanted, wanted_missing, active, sources, hunt == "hunting"),
                    release_id,
                ),
            )
        connection.commit()
        integrity = connection.execute("PRAGMA integrity_check").fetchone()[0]
        applied_path = Path(__file__).with_name(f"relink-applied-{stamp}.json")
        applied_path.write_text(json.dumps(applied, indent=2, ensure_ascii=False), encoding="utf-8")
        return {
            "updated": updated,
            "errors": errors,
            "backup": backup,
            "integrity": integrity,
            "applied_log": str(applied_path),
            "applied": applied,
        }
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


# --------------------------------------------------------------------------- same-title rows


def same_title_groups(
    db_path: str, decisions: "Decisions"
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    """Rows inside one release that share a normalized title: two sides, two tracklists, or two Untitled."""
    with closing(connect_ro(db_path)) as conn:
        releases = {
            row[0]: {"id": row[0], "artist": row[1], "album": row[2]}
            for row in conn.execute("SELECT id, artist, title FROM releases")
        }
        tracks: dict[int, list[dict[str, Any]]] = defaultdict(list)
        for row in conn.execute(
            "SELECT release_id, position, ordinal, title, outcome, wanted FROM tracks"
        ):
            tracks[row[0]].append(
                {
                    "release_id": row[0],
                    "position": row[1],
                    "ordinal": row[2],
                    "title": row[3],
                    "outcome": row[4],
                    "wanted": row[5],
                }
            )
    groups: list[dict[str, Any]] = []
    for release_id, release_tracks in tracks.items():
        by_title: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for track in release_tracks:
            by_title[normalize(track["title"])].append(track)
        for title_key, rows in by_title.items():
            if not title_key or len(rows) < 2:
                continue
            rows.sort(key=lambda item: item["ordinal"])
            key = f"{release_id}|{title_key}"
            decision = decisions.get(key)
            groups.append(
                {
                    "key": key,
                    "release_id": release_id,
                    "artist": releases[release_id]["artist"],
                    "album": releases[release_id]["album"],
                    "title": rows[0]["title"],
                    "rows": [
                        {
                            "position": row["position"],
                            "title": row["title"],
                            "outcome": row["outcome"],
                            "wanted": row["wanted"],
                        }
                        for row in rows
                    ],
                    "decision": decision,
                }
            )
    groups.sort(key=lambda item: (item["release_id"], item["title"].lower()))
    counts = {
        "groups": len(groups),
        "rows": sum(len(group["rows"]) for group in groups),
        "decided": sum(1 for group in groups if group["decision"]),
        "keep_all": sum(
            1 for group in groups if group["decision"] and group["decision"]["action"] == "keep_all"
        ),
        "keep_one": sum(
            1 for group in groups if group["decision"] and group["decision"]["action"] == "keep_one"
        ),
        "leave": sum(
            1 for group in groups if group["decision"] and group["decision"]["action"] == "leave"
        ),
    }
    return groups, counts


def recompute_release(connection: sqlite3.Connection, release_id: int) -> None:
    track_count, wanted, filed, wanted_missing = connection.execute(
        "SELECT count(*),"
        "       COALESCE(SUM(wanted), 0),"
        "       COALESCE(SUM(outcome = 'filed'), 0),"
        "       COALESCE(SUM(wanted = 1 AND outcome <> 'filed'), 0)"
        " FROM tracks WHERE release_id = ?",
        (release_id,),
    ).fetchone()
    hunt = connection.execute("SELECT hunt FROM releases WHERE id = ?", (release_id,)).fetchone()[0]
    active = connection.execute(
        "SELECT count(*) FROM transfers WHERE release_id = ?"
        " AND state IN ('requested', 'queued_at_peer', 'in_progress')",
        (release_id,),
    ).fetchone()[0]
    sources = connection.execute(
        "SELECT count(*) FROM sources WHERE release_id = ?", (release_id,)
    ).fetchone()[0]
    if track_count == 0:
        status = "no_tracks"
    elif wanted == 0:
        status = "nothing_wanted"
    elif wanted_missing == 0:
        status = "complete"
    elif active > 0:
        status = "transferring"
    elif hunt == "hunting" and sources > 0:
        status = "candidates_found"
    elif hunt == "hunting":
        status = "hunting"
    else:
        status = "not_hunted"
    connection.execute(
        "UPDATE releases SET track_count = ?, filed_count = ?, wanted_count = ?,"
        " wanted_missing_count = ?, active_transfer_count = ?, source_count = ?, status = ?"
        " WHERE id = ?",
        (track_count, filed, wanted, wanted_missing, active, sources, status, release_id),
    )


def apply_same_title(db_path: str, decisions: "Decisions") -> dict[str, Any]:
    """Delete the rows the operator chose to drop; keep one position per decided group."""
    groups, _ = same_title_groups(db_path, decisions)
    targets: list[tuple[int, str]] = []
    errors: list[str] = []
    for group in groups:
        decision = group["decision"]
        if not decision or decision.get("action") != "keep_one":
            continue
        keep = decision.get("path")
        positions = [row["position"] for row in group["rows"]]
        if keep not in positions:
            errors.append(f"{group['key']}: keep position {keep!r} is not in {positions}")
            continue
        for row in group["rows"]:
            if row["position"] != keep:
                targets.append((group["release_id"], row["position"]))
    if not targets:
        return {"deleted": 0, "errors": errors, "backup": None, "integrity": None}

    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    backup = f"{db_path}.bak-same-title-{stamp}"
    with closing(sqlite3.connect(db_path)) as source, closing(sqlite3.connect(backup)) as target:
        source.backup(target)

    connection = sqlite3.connect(db_path)
    connection.execute("PRAGMA foreign_keys = ON")
    connection.execute("PRAGMA busy_timeout = 5000")
    affected: set[int] = set()
    connection.execute("BEGIN IMMEDIATE")
    try:
        connection.executemany(
            "DELETE FROM tracks WHERE release_id = ? AND position = ?", targets
        )
        connection.executemany(
            "DELETE FROM title_repairs WHERE release_id = ? AND position = ?", targets
        )
        for release_id, _position in targets:
            affected.add(release_id)
        for release_id in affected:
            recompute_release(connection, release_id)
        connection.execute(
            "DELETE FROM transfer_samples WHERE transfer_id NOT IN (SELECT id FROM transfers)"
        )
        connection.commit()
        integrity = connection.execute("PRAGMA integrity_check").fetchone()[0]
        return {
            "deleted": len(targets),
            "errors": errors,
            "backup": backup,
            "integrity": integrity,
            "releases": sorted(affected),
        }
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


# --------------------------------------------------------------------------- server


class Server:
    def __init__(
        self,
        rows: list[dict[str, Any]],
        releases: dict[int, dict[str, Any]],
        owners: dict[str, dict[str, Any]],
        decisions: Decisions,
        same_decisions: Decisions,
        db_path: str,
        before_path: str,
        library: str,
    ):
        self.rows = rows
        self.releases = releases
        self.owners = owners
        self.decisions = decisions
        self.same_decisions = same_decisions
        self.db_path = db_path
        self.before_path = before_path
        self.library = library
        self.lock = threading.RLock()
        self.generated_at = datetime.now().astimezone().isoformat(timespec="seconds")

    def state(self) -> dict[str, Any]:
        with self.lock:
            for row in self.rows:
                decision = self.decisions.get(row["key"])
                row["decision"] = decision
            return {
                "library": self.library,
                "db": self.db_path,
                "before": self.before_path,
                "generated_at": self.generated_at,
                "counts": counts(self.rows),
                "rows": self.rows,
            }

    def set_decision(self, key: str, action: str, path: str | None) -> dict[str, Any]:
        row = next((item for item in self.rows if item["key"] == key), None)
        if row is None:
            raise ValueError(f"unknown row {key}")
        if action == "accept":
            invalid = validate_path(path or "", self.library)
            if invalid:
                raise ValueError(invalid)
            owner = self.owners.get(path or "")
            if owner is not None and f"{owner['release_id']}|{owner['position']}" != key:
                raise ValueError(
                    f"already filed by release {owner['release_id']} position {owner['position']}"
                )
        elif action == "skip":
            path = None
        elif action != "clear":
            raise ValueError(f"unknown action {action}")
        self.decisions.set(key, action, path)
        return self.state()

    def accept_suggested(self) -> dict[str, Any]:
        with self.lock:
            for row in self.rows:
                if row["suggested"] and self.decisions.get(row["key"]) is None:
                    self.decisions.set(row["key"], "accept", row["suggested"])
            return self.state()

    def skip_release(self, release_id: int) -> dict[str, Any]:
        """Skip every undecided row of one release — the fast path for a duplicate edition."""
        with self.lock:
            for row in self.rows:
                if row["release_id"] == release_id and self.decisions.get(row["key"]) is None:
                    self.decisions.set(row["key"], "skip", None)
            return self.state()

    def same_title(self) -> dict[str, Any]:
        with self.lock:
            groups, summary = same_title_groups(self.db_path, self.same_decisions)
            return {
                "db": self.db_path,
                "groups": groups,
                "counts": summary,
            }

    def set_same_decision(
        self, key: str, action: str, keep_position: str | None
    ) -> dict[str, Any]:
        with self.lock:
            groups, _ = same_title_groups(self.db_path, self.same_decisions)
            group = next((item for item in groups if item["key"] == key), None)
            if group is None:
                raise ValueError(f"unknown same-title group {key}")
            positions = [row["position"] for row in group["rows"]]
            if action == "keep_one":
                if keep_position not in positions:
                    raise ValueError(f"keep position {keep_position!r} is not in {positions}")
                self.same_decisions.set(key, "keep_one", keep_position)
            elif action in ("keep_all", "leave", "clear"):
                self.same_decisions.set(key, action, None)
            else:
                raise ValueError(f"unknown same-title action {action}")
            return self.same_title()

    def apply_same(self) -> dict[str, Any]:
        with self.lock:
            result = apply_same_title(self.db_path, self.same_decisions)
            result["counts"] = same_title_groups(self.db_path, self.same_decisions)[1]
            return result

    def apply(self) -> dict[str, Any]:
        with self.lock:
            result = apply_relinks(self.db_path, self.rows, self.decisions, self.library)
            applied_keys = {
                f"{item['release_id']}|{item['position']}" for item in result.get("applied", [])
            }
            for row in self.rows:
                if row["key"] in applied_keys:
                    row["applied"] = True
            result["counts"] = counts(self.rows)
            return result


class Handler(BaseHTTPRequestHandler):
    server: "HttpServer"

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002 - stdlib signature
        sys.stderr.write(f"{self.address_string()} {format % args}\n")

    def send_json(self, payload: Any, status: int = 200) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def send_text(self, body: str, content_type: str = "text/plain; charset=utf-8", status: int = 200) -> None:
        payload = body.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(payload)

    def read_json(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0 or length > 1_000_000:
            raise ValueError("missing or oversized body")
        return json.loads(self.rfile.read(length).decode("utf-8"))

    def do_GET(self) -> None:  # noqa: N802 - stdlib
        path = self.path.split("?", 1)[0]
        state: Server = self.server.state
        if path in ("/", "/index.html"):
            index = Path(__file__).with_name("index.html")
            self.send_text(index.read_text(encoding="utf-8"), "text/html; charset=utf-8")
        elif path == "/api/state":
            self.send_json(state.state())
        elif path == "/api/same-title":
            self.send_json(state.same_title())
        elif path == "/api/report":
            report = Path(__file__).with_name("relink-report.md")
            self.send_text(report.read_text(encoding="utf-8") if report.exists() else "")
        elif path == "/api/ping":
            self.send_json({"ok": True})
        else:
            self.send_json({"error": "not found"}, 404)

    def do_POST(self) -> None:  # noqa: N802 - stdlib
        path = self.path.split("?", 1)[0]
        state: Server = self.server.state
        try:
            body = self.read_json()
            if path == "/api/decision":
                payload = state.set_decision(
                    str(body.get("key", "")),
                    str(body.get("action", "")),
                    body.get("path"),
                )
                self.send_json(payload)
            elif path == "/api/accept-suggested":
                self.send_json(state.accept_suggested())
            elif path == "/api/skip-release":
                self.send_json(state.skip_release(int(body.get("release_id", 0))))
            elif path == "/api/same-title/decision":
                self.send_json(
                    state.set_same_decision(
                        str(body.get("key", "")),
                        str(body.get("action", "")),
                        body.get("position"),
                    )
                )
            elif path == "/api/same-title/apply":
                if body.get("confirm") is not True:
                    raise ValueError("same-title apply needs confirm: true")
                self.send_json(state.apply_same())
            elif path == "/api/apply":
                if body.get("confirm") is not True:
                    raise ValueError("apply needs confirm: true")
                self.send_json(state.apply())
            else:
                self.send_json({"error": "not found"}, 404)
        except ValueError as error:
            self.send_json({"error": str(error)}, 400)
        except Exception as error:  # noqa: BLE001 - one place to report a failed command
            self.send_json({"error": f"{type(error).__name__}: {error}"}, 500)


class HttpServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, address: tuple[str, int], state: Server):
        super().__init__(address, Handler)
        self.state = state


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--db",
        default=os.path.expanduser("~/Library/Application Support/com.darksoulseek.rebuild/app.db"),
        help="the live store (read only until Apply)",
    )
    parser.add_argument(
        "--before",
        default=os.path.expanduser(
            "~/Library/Application Support/com.darksoulseek.rebuild/app.db.bak-dupes-20261122-223501"
        ),
        help="the backup taken before the paths were cleared",
    )
    parser.add_argument("--library", default=LIBRARY_ROOT)
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--state", default=str(Path(__file__).with_name("relink-state.json")))
    parser.add_argument(
        "--same-state", default=str(Path(__file__).with_name("same-title-state.json"))
    )
    parser.add_argument("--report", default=str(Path(__file__).with_name("relink-report.md")))
    parser.add_argument("--report-only", action="store_true")
    args = parser.parse_args()

    db_path = str(Path(args.db).expanduser())
    before_path = str(Path(args.before).expanduser())
    library = str(Path(args.library).expanduser())
    if not os.path.isfile(db_path):
        raise SystemExit(f"store not found: {db_path}")
    if not os.path.isfile(before_path):
        raise SystemExit(f"backup not found: {before_path}")

    print(f"reading {db_path}", flush=True)
    rows, releases, owners = load_rows(db_path, before_path)
    print(f"{len(rows)} tracks across {len({row['release_id'] for row in rows})} releases", flush=True)
    folders = library_folders(library)
    print(f"{len(folders)} library folders; matching", flush=True)
    build_candidates(rows, folders, library, owners)
    print(f"summary {counts(rows)}", flush=True)

    report = report_markdown(rows, library, db_path, before_path)
    Path(args.report).write_text(report, encoding="utf-8")
    print(f"report: {args.report}", flush=True)

    if args.report_only:
        return 0

    decisions = Decisions(Path(args.state).expanduser())
    same_decisions = Decisions(Path(args.same_state).expanduser())
    for row in rows:
        row["decision"] = decisions.get(row["key"])
    state = Server(
        rows, releases, owners, decisions, same_decisions, db_path, before_path, library
    )
    server = HttpServer(("127.0.0.1", args.port), state)
    print(f"open http://127.0.0.1:{args.port}/", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nstopped", flush=True)
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
