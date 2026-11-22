"""One-off, 2026-11-22: mark the rows whose tags the mele pass already wrote.

The tag pass ran on mele (`/mnt/storage`) and could not find the Mac's `/Volumes/storage/...` rows, so
`tracks.tagged_at` stayed NULL and the next pass would re-read every file. `/tmp/markers.tsv` was produced on
mele as `path<TAB>tagged_at<TAB>size`; this updates the Mac store from it, dry run unless `--apply`.

Historical snapshot; it assumes the old `/tmp/markers.tsv` input.
"""

import os, shutil, sqlite3, sys, time

DB = os.path.expanduser("~/Library/Application Support/com.darksoulseek.rebuild/app.db")
rows = []
for line in open("/tmp/markers.tsv"):
    line = line.rstrip("\n")
    if not line:
        continue
    path, tagged_at, size = line.split("\t")
    rows.append((path, int(tagged_at), int(size)))

apply = "--apply" in sys.argv
conn = sqlite3.connect(DB)
matched = sum(1 for p, _, _ in rows if conn.execute("select 1 from tracks where filed_path = ?", (p,)).fetchone())
print(f"markers: {len(rows)} | rows present in the Mac DB: {matched}")
if not apply:
    raise SystemExit(0)

backup = f"{DB}.bak-markers-{time.strftime('%Y%m%d-%H%M%S')}"
conn.close()
shutil.copy2(DB, backup)
print("backup:", backup)

conn = sqlite3.connect(DB)
with conn:
    updated = 0
    for path, tagged_at, size in rows:
        updated += conn.execute(
            "update tracks set tagged_at = ?, tagged_size = ? where filed_path = ?",
            (tagged_at, size, path),
        ).rowcount
print("rows marked tagged:", updated)
print("tracks now carrying a marker:", conn.execute("select count(*) from tracks where tagged_at is not null").fetchone()[0])
