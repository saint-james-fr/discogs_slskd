-- The Jobs table is the live monitor: failed rows are history and are cleared by hand or rotated after a while.
-- This table is the durable record behind it: one row per job that gave up, kept after the queue row is cleared so a
-- release page can always say which track failed and why. It is small (one row per permanent failure, not per
-- attempt) and is deleted with its release.
CREATE TABLE job_failures (
    id         INTEGER PRIMARY KEY,
    release_id INTEGER REFERENCES releases (id) ON DELETE CASCADE,
    -- The track position when the job was about one (a track search, a file, a transfer request).
    track      TEXT,
    kind       TEXT NOT NULL,
    origin     TEXT NOT NULL CHECK (origin IN ('user', 'auto', 'background')),
    attempts   INTEGER NOT NULL CHECK (attempts >= 1),
    reason     TEXT NOT NULL,
    at         INTEGER NOT NULL
) STRICT;

CREATE INDEX job_failures_by_release ON job_failures (release_id, at DESC);

-- Keep the failures the queue already holds: clearing the monitor must not erase the only record of them. Old rows
-- cannot name their track (the payloads are only parsed in Rust), but they keep the release, the kind and the reason.
INSERT INTO job_failures (release_id, track, kind, origin, attempts, reason, at)
SELECT CASE WHEN EXISTS (SELECT 1 FROM releases r WHERE r.id = j.release_id) THEN j.release_id ELSE NULL END,
       NULL,
       j.kind,
       j.origin,
       j.attempts,
       COALESCE(j.last_error, 'the job gave up before recording why'),
       COALESCE(j.last_attempt_at, CAST(strftime('%s', 'now') AS INTEGER) * 1000)
FROM jobs j
WHERE j.state = 'failed';

-- The monitor keeps the 100 most recent failed rows; older ones are dropped from it, never from job_failures. Apply
-- the same rule at upgrade so an existing pile starts bounded.
CREATE INDEX jobs_failed_by_attempt ON jobs (last_attempt_at) WHERE state = 'failed';
DELETE FROM jobs WHERE state = 'failed' AND id NOT IN (
    SELECT id FROM jobs WHERE state = 'failed'
    ORDER BY COALESCE(last_attempt_at, 0) DESC, id DESC LIMIT 100
);
