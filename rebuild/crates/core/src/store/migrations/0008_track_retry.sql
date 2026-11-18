-- 10.2: a failed download's automatic retry budget and its next try, on the track so a restart keeps them.
ALTER TABLE tracks ADD COLUMN retry_attempts INTEGER NOT NULL DEFAULT 0 CHECK (retry_attempts >= 0);
ALTER TABLE tracks ADD COLUMN retry_next_try_at INTEGER;
