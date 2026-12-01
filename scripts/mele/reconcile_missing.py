"""One-off, 2026-11-22: mark the tracks whose recorded path no longer exists and fix the release counters.

Input is `/tmp/missing-tracks.txt` (one absolute path per line), produced by comparing the store's
`tracks.filed_path` with the files on the volume. Dry run unless `--apply`; a backup is taken beside the store.

Historical snapshot: it clears the path on every matched row. Re-pointing a row to a renamed file is a
different operation and is deliberately not guessed here.
"""

import os, shutil, sqlite3, sys, time

DB = os.path.expanduser("~/Library/Application Support/com.darksoulseek.rebuild/app.db")
paths = [l for l in open("/tmp/missing-tracks.txt").read().split("\n") if l]

apply = "--apply" in sys.argv
conn = sqlite3.connect(DB)
rows = []
for p in paths:
    hit = conn.execute(
        "select release_id, position from tracks where filed_path = ?", (p,)
    ).fetchall()
    rows.extend(hit)
print(f"paths given: {len(paths)} | track rows matched: {len(rows)}")
if len(rows) != len(paths):
    print("  (some paths matched no row — they may be untracked files)")

if not apply:
    print("dry run")
    raise SystemExit(0)

backup = f"{DB}.bak-missing-{time.strftime('%Y%m%d-%H%M%S')}"
conn.close()
shutil.copy2(DB, backup)
print("backup:", backup)

conn = sqlite3.connect(DB)
with conn:
    updated = 0
    for p in paths:
        updated += conn.execute(
            "update tracks set outcome='missing', filed_file_id=null, filed_path=null,"
            " tagged_at=null, tagged_size=null where filed_path = ?",
            (p,),
        ).rowcount
    conn.execute(
        """update releases set
             filed_count = (select count(*) from tracks t where t.release_id = releases.id and t.outcome = 'filed'),
             wanted_count = (select count(*) from tracks t where t.release_id = releases.id and t.wanted = 1),
             wanted_missing_count = (select count(*) from tracks t where t.release_id = releases.id
                                     and t.wanted = 1 and t.outcome <> 'filed')
           """
    )
print("tracks marked missing:", updated)

bad = conn.execute(
    """select count(*) from releases r where
         r.filed_count <> (select count(*) from tracks t where t.release_id = r.id and t.outcome = 'filed')
      or r.wanted_count <> (select count(*) from tracks t where t.release_id = r.id and t.wanted = 1)"""
).fetchone()[0]
filed = conn.execute("select count(*) from tracks where outcome='filed'").fetchone()[0]
missing = conn.execute("select count(*) from tracks where outcome='missing'").fetchone()[0]
leftover = conn.execute("select count(*) from tracks where outcome='missing' and filed_path is not null").fetchone()[0]
print(f"filed {filed} | missing {missing} | releases disagreeing with their tracks {bad} | missing rows still holding a path {leftover}")
