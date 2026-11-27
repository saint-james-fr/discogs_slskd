#!/usr/bin/env python3
"""Build the standalone track-identity review page from an audit report.

The page needs no backend: every unresolved file becomes one card with the release's full Discogs tracklist, the
file's current position/title/tags and an audio attempt, and the reviewer's decision is kept in localStorage and
exported as JSON. Feed that JSON back to the agent; do not invent assignments from the CLI.

Usage (from `rebuild/`):
  python3 scripts/manual_review.py --store /tmp/dss-repaired/app.db \
      --audit ../docs/reports/2026-11-27-library-audit-final3.jsonl \
      --out ../docs/reports/2026-11-27-manual-review.html
"""

import argparse
import json
import os
import sqlite3


def audit_rows(path: str) -> list[dict]:
    rows = []
    with open(path, encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            row = json.loads(line)
            if row.get("class") in {"name_wrong", "disagree"}:
                rows.append(row)
    return rows


def tracks_of(db: sqlite3.Connection, release: int) -> list[dict]:
    query = """
        SELECT t.position, t.title, t.duration_ms, COALESCE(t.filed_path, '')
        FROM tracks t WHERE t.release_id = ? ORDER BY t.ordinal
    """
    out = []
    for position, title, duration_ms, filed in db.execute(query, (release,)):
        out.append(
            {
                "position": position,
                "title": title,
                "duration_ms": duration_ms,
                "has_file": bool(filed),
                "file": os.path.basename(filed) if filed else "",
            }
        )
    return out


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--store", required=True, help="the library store (read-only)")
    parser.add_argument("--audit", required=True, help="the audit JSONL")
    parser.add_argument("--out", required=True, help="the HTML to write")
    parser.add_argument("--template", default="scripts/manual_review.template.html")
    args = parser.parse_args()

    rows = audit_rows(args.audit)
    db = sqlite3.connect(f"file:{args.store}?mode=ro", uri=True)
    by_release: dict[int, list[dict]] = {}
    items = []
    seen = set()
    for row in rows:
        path = row["path"]
        if path in seen:
            continue
        seen.add(path)
        release = row["release"]
        if release not in by_release:
            by_release[release] = tracks_of(db, release)
        items.append(
            {
                "id": f"{release}|{row['position']}|{path}",
                "release": release,
                "discogs": row.get("discogs"),
                "artist": row["artist"],
                "album": row["album"],
                "position": row["position"],
                "stored": row["stored"],
                "tag": row.get("tag"),
                "tag_track": row.get("tag_track"),
                "file": row["file"],
                "path": path,
                "length_ms": row.get("length_ms"),
                "tracks": by_release[release],
            }
        )
    items.sort(key=lambda item: (item["discogs"] or 0, item["position"]))
    data = {
        "releaseCount": len(by_release),
        "items": items,
    }
    with open(args.template, encoding="utf-8") as handle:
        template = handle.read()
    payload = json.dumps(data, ensure_ascii=False).replace("</", "<\\/")
    page = template.replace("/*__DATA__*/ null", payload)
    with open(args.out, "w", encoding="utf-8") as handle:
        handle.write(page)
    print(f"wrote {args.out}: {len(items)} file(s) in {len(by_release)} release(s)")


if __name__ == "__main__":
    main()
