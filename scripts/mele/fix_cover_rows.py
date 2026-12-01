"""One-off, 2026-11-22: clear the track rows that point at a cover image instead of audio.

A folder scan can pair `cover.jpg` with a track position when the release is short a file. Such a row is not
`filed`; it is cleared and the release counters are recomputed. Dry run unless `--apply`; a backup is taken
beside the store.

Historical snapshot of the 2026-11-22 pass.
"""

import os, shutil, sqlite3, sys, time

DB = os.path.expanduser("~/Library/Application Support/com.darksoulseek.rebuild/app.db")
apply = "--apply" in sys.argv
conn = sqlite3.connect(DB)
rows = conn.execute(
    "select release_id, position, filed_path from tracks where filed_path like '%.jpg'"
).fetchall()
print(f"tracks pointing at an image: {len(rows)}")
for rid, pos, path in rows:
    print(f"  release {rid} position {pos}: {os.path.basename(path)}")
if not apply:
    raise SystemExit(0)

backup = f"{DB}.bak-cover-{time.strftime('%Y%m%d-%H%M%S')}"
conn.close()
shutil.copy2(DB, backup)
print("backup:", backup)

conn = sqlite3.connect(DB)
with conn:
    for rid, pos, _ in rows:
        conn.execute(
            "update tracks set outcome='missing', filed_file_id=null, filed_path=null,"
            " tagged_at=null, tagged_size=null where release_id=? and position=?",
            (rid, pos),
        )
    conn.execute(
        """update releases set
             filed_count = (select count(*) from tracks t where t.release_id = releases.id and t.outcome = 'filed'),
             wanted_count = (select count(*) from tracks t where t.release_id = releases.id and t.wanted = 1),
             wanted_missing_count = (select count(*) from tracks t where t.release_id = releases.id
                                     and t.wanted = 1 and t.outcome <> 'filed')"""
    )
print("remaining tracks pointing at an image:", conn.execute(
    "select count(*) from tracks where filed_path like '%.jpg'").fetchone()[0])
