#!/usr/bin/env python3
"""One-off, 2026-11-22: backfill genres/styles in the rebuild store from the legacy app's store.

The rebuild lost genres and styles for 566 releases that the legacy app has, matched by
`releases.discogs_id` == legacy `releases.release_id`. Nothing here talks to Discogs: the data is already on disk.
Run this on the Mac (it reads the legacy `data/app.db`), not on mele.

    python3 backfill_genres_styles.py           # dry run, prints what would change
    python3 backfill_genres_styles.py --apply   # backs up, then writes one transaction
"""

from __future__ import annotations

import json
import os
import shutil
import sqlite3
import sys
import time

LEGACY = "/Users/maxencerobinet/code/apps/discogs_slskd/data/app.db"
REBUILD = os.path.expanduser(
    "~/Library/Application Support/com.darksoulseek.rebuild/app.db"
)


def load_legacy(conn: sqlite3.Connection) -> dict[str, tuple[list[str], list[str]]]:
    out = {}
    for release_id, genres, styles in conn.execute(
        "select release_id, genres, styles from releases"
    ):
        out[str(release_id)] = (
            json.loads(genres or "[]"),
            json.loads(styles or "[]"),
        )
    return out


def main() -> int:
    apply = "--apply" in sys.argv
    legacy = sqlite3.connect(f"file:{LEGACY}?mode=ro", uri=True)
    by_id = load_legacy(legacy)
    rebuild = sqlite3.connect(REBUILD)

    changes = []
    for rid, discogs_id, genres, styles in rebuild.execute(
        "select id, discogs_id, genres, styles from releases"
    ):
        pair = by_id.get(str(discogs_id))
        if pair is None:
            continue
        old_genres, old_styles = json.loads(genres or "[]"), json.loads(styles or "[]")
        new_genres, new_styles = pair
        want_genres = new_genres if len(new_genres) > len(old_genres) else None
        want_styles = new_styles if len(new_styles) > len(old_styles) else None
        if want_genres is None and want_styles is None:
            continue
        changes.append((rid, want_genres, want_styles))

    releases_genres = sum(1 for _, g, _ in changes if g is not None)
    releases_styles = sum(1 for _, _, s in changes if s is not None)
    print(f"releases to touch: {len(changes)}")
    print(f"  genres backfilled: {releases_genres}")
    print(f"  styles backfilled: {releases_styles}")

    if not apply:
        print("\ndry run — nothing written. Pass --apply to write.")
        return 0

    backup = f"{REBUILD}.bak-{time.strftime('%Y%m%d-%H%M%S')}"
    rebuild.close()
    shutil.copy2(REBUILD, backup)
    print(f"backup: {backup}")

    rebuild = sqlite3.connect(REBUILD)
    with rebuild:
        for rid, want_genres, want_styles in changes:
            if want_genres is not None:
                rebuild.execute(
                    "update releases set genres = ? where id = ?",
                    (json.dumps(want_genres, ensure_ascii=False), rid),
                )
                rebuild.execute("delete from release_genres where release_id = ?", (rid,))
                rebuild.executemany(
                    "insert or ignore into release_genres (genre, release_id) values (?, ?)",
                    [(genre, rid) for genre in want_genres if genre],
                )
            if want_styles is not None:
                rebuild.execute(
                    "update releases set styles = ? where id = ?",
                    (json.dumps(want_styles, ensure_ascii=False), rid),
                )
                rebuild.execute("delete from release_styles where release_id = ?", (rid,))
                rebuild.executemany(
                    "insert or ignore into release_styles (style, release_id) values (?, ?)",
                    [(style, rid) for style in want_styles if style],
                )
    rebuild.close()
    print("written.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
