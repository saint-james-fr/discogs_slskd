-- The monitor already keeps the hundred newest failed rows in 0019. This second pass is per release: one release's
-- retry storm must not consume the whole monitor and hide every other release's failures. Idempotent: a database
-- that already ran it (during the transient two-0019 window) simply has its user_version at 20 and skips this file.
DELETE FROM jobs
WHERE state = 'failed'
  AND id NOT IN (
      SELECT id FROM (
          SELECT id, ROW_NUMBER() OVER (
              PARTITION BY release_id
              ORDER BY COALESCE(last_attempt_at, 0) DESC, id DESC
          ) AS rank
          FROM jobs
          WHERE state = 'failed'
      )
      WHERE rank <= 100
  );
