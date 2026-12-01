-- The user asked this release to download. A release search that runs after a source failed may then hand the
-- release to the best new source without another click (the intent is cleared by Cancel).
ALTER TABLE releases ADD COLUMN download_requested_at INTEGER;

-- Backfill it for releases a download was already queued for before the column existed. The repair search for a
-- hunting release may then continue automatically instead of needing another click.
UPDATE releases
SET download_requested_at = (
    SELECT max(h.at) FROM release_history h
    WHERE h.release_id = releases.id AND h.entry LIKE '%"download_queued"%'
)
WHERE EXISTS (
    SELECT 1 FROM release_history h
    WHERE h.release_id = releases.id AND h.entry LIKE '%"download_queued"%'
);
