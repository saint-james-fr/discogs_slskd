-- 0015 shipped without the backfill for databases that had already applied it. Record the intent for releases a
-- download was queued for, dated now, so a claim can tell the last search predates the intent and run one more.
UPDATE releases
SET download_requested_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE download_requested_at IS NULL
  AND EXISTS (
      SELECT 1 FROM release_history h
      WHERE h.release_id = releases.id AND h.entry LIKE '%"download_queued"%'
  );
