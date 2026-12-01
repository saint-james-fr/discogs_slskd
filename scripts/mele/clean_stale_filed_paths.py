#!/usr/bin/env python3
"""Clear `tracks.filed_path` rows whose file no longer exists, and recompute the release rollups.

The library can be cleaned outside the app: folders renamed, duplicate copies deleted, a release removed. When
that happens the store can still hold `outcome='filed'` for a path that is gone, so the app lies about the
library until something touches the row. This marks those rows `missing` (path, file id and tag markers cleared)
and recomputes `filed_count`, `wanted_count`, `wanted_missing_count` and `status` from the tracks.

Dry run by default. `--apply` takes a backup beside the store, writes one transaction, checkpoints the WAL and
runs `PRAGMA integrity_check`.

    python3 clean_stale_filed_paths.py                 # report only, against the live store
    python3 clean_stale_filed_paths.py --db /tmp/copy.db --apply

Safety: the library root must be readable, and a run that would clear more than a fifth of the filed paths
aborts unless `--force`. That catches an unmounted share, which would otherwise look like an empty library.

It clears paths; it does not try to re-point a renamed file. Relinking needs the new folder and a reviewed
match, and is deliberately not guessed here.
"""

from __future__ import annotations

import argparse
import os
import shutil
import sqlite3
import sys
import time
from concurrent.futures import ThreadPoolExecutor

DEFAULT_DB = os.path.expanduser("~/Library/Application Support/com.darksoulseek.rebuild/app.db")
LIBRARY_ROOT = "/Volumes/storage/darksoulseek/library"

STATUS_SQL = """CASE
    WHEN track_count = 0 THEN 'no_tracks'
    WHEN wanted_count = 0 THEN 'nothing_wanted'
    WHEN wanted_missing_count = 0 THEN 'complete'
    WHEN active_transfer_count > 0 THEN 'transferring'
    WHEN hunt = 'hunting' AND source_count > 0 THEN 'candidates_found'
    WHEN hunt = 'hunting' THEN 'hunting'
    ELSE 'not_hunted'
END"""

ROLLUP_SQL = f"""
UPDATE releases SET
    filed_count = (SELECT count(*) FROM tracks t WHERE t.release_id = releases.id AND t.outcome = 'filed'),
    wanted_count = (SELECT count(*) FROM tracks t WHERE t.release_id = releases.id AND t.wanted = 1),
    wanted_missing_count = (SELECT count(*) FROM tracks t
                            WHERE t.release_id = releases.id AND t.wanted = 1 AND t.outcome <> 'filed'),
    status = {STATUS_SQL}
"""


def file_exists(path: str) -> bool:
    try:
        return os.path.isfile(path)
    except OSError:
        return False


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--db", default=DEFAULT_DB, help="store to read (default: the live rebuild store)")
    ap.add_argument("--apply", action="store_true", help="write; without it this is a report")
    ap.add_argument("--workers", type=int, default=16, help="parallel file checks (default 16)")
    ap.add_argument("--report", help="TSV of cleared rows (default: /tmp/stale-filed-<stamp>.tsv)")
    ap.add_argument("--force", action="store_true", help="apply even if an implausible share looks unmounted")
    args = ap.parse_args()

    if not os.path.isfile(args.db):
        print(f"no store at {args.db}", file=sys.stderr)
        return 2
    if not os.path.isdir(LIBRARY_ROOT):
        print(f"library root is not readable: {LIBRARY_ROOT}", file=sys.stderr)
        print("refusing: an unmounted share would look like an empty library", file=sys.stderr)
        return 2

    stamp = time.strftime("%Y%m%d-%H%M%S")
    report = args.report or f"/tmp/stale-filed-{stamp}.tsv"

    conn = sqlite3.connect(args.db)
    conn.execute("PRAGMA busy_timeout = 10000")
    rows = conn.execute(
        "SELECT release_id, position, filed_path FROM tracks WHERE filed_path IS NOT NULL ORDER BY release_id, ordinal"
    ).fetchall()
    print(f"store: {args.db}")
    print(f"filed paths to check: {len(rows)}")

    stale: list[tuple[int, str, str]] = []
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        for (release_id, position, path), exists in zip(
            rows, pool.map(lambda row: file_exists(row[2]), rows), strict=True
        ):
            if not exists:
                stale.append((release_id, position, path))

    print(f"filed paths that do not resolve: {len(stale)}")
    by_release: dict[int, int] = {}
    for release_id, _, _ in stale:
        by_release[release_id] = by_release.get(release_id, 0) + 1
    print(f"releases affected: {len(by_release)}")
    for release_id, count in sorted(by_release.items(), key=lambda item: (-item[1], item[0]))[:15]:
        print(f"  release {release_id}: {count}")

    with open(report, "w", encoding="utf-8") as out:
        out.write("release_id\tposition\tfiled_path\n")
        for release_id, position, path in stale:
            out.write(f"{release_id}\t{position}\t{path}\n")
    print(f"report: {report}")

    if not stale:
        conn.close()
        return 0
    if not args.apply:
        print("\ndry run — nothing written. Pass --apply to clear these rows.")
        conn.close()
        return 0
    if len(stale) * 5 > len(rows) and not args.force:
        print(
            f"\nrefusing: {len(stale)} of {len(rows)} filed paths are gone (>20%). "
            "Check the share is mounted; pass --force if that is real.",
            file=sys.stderr,
        )
        conn.close()
        return 2

    backup = f"{args.db}.bak-stale-{stamp}"
    conn.close()
    shutil.copy2(args.db, backup)
    print(f"backup: {backup}")

    conn = sqlite3.connect(args.db)
    conn.execute("PRAGMA busy_timeout = 10000")
    try:
        with conn:
            conn.executemany(
                """UPDATE tracks
                   SET outcome = 'missing', filed_file_id = NULL, filed_path = NULL,
                       tagged_at = NULL, tagged_size = NULL
                   WHERE release_id = ? AND position = ? AND filed_path = ?""",
                stale,
            )
            conn.execute(ROLLUP_SQL)
        conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        integrity = conn.execute("PRAGMA integrity_check").fetchone()[0]
        remaining = conn.execute(
            "SELECT count(*) FROM tracks WHERE filed_path IS NOT NULL AND outcome <> 'filed'"
        ).fetchone()[0]
        disagreement = conn.execute(
            """SELECT count(*) FROM releases r WHERE
                 r.filed_count <> (SELECT count(*) FROM tracks t WHERE t.release_id = r.id AND t.outcome = 'filed')
              OR r.wanted_count <> (SELECT count(*) FROM tracks t WHERE t.release_id = r.id AND t.wanted = 1)
              OR r.wanted_missing_count <> (SELECT count(*) FROM tracks t
                                            WHERE t.release_id = r.id AND t.wanted = 1 AND t.outcome <> 'filed')"""
        ).fetchone()[0]
        remaining_stale = conn.execute(
            "SELECT count(*) FROM tracks WHERE filed_path IS NOT NULL"
        ).fetchone()[0]
    finally:
        conn.close()

    print(f"cleared {len(stale)} row(s), recomputed every release rollup")
    print(f"integrity_check: {integrity}")
    print(f"missing rows still holding a path: {remaining}")
    print(f"releases disagreeing with their tracks: {disagreement}")
    print(f"filed rows left: {remaining_stale}")
    return 0 if integrity == "ok" and remaining == 0 and disagreement == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
