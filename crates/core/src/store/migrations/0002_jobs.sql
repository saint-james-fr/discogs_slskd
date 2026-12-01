-- Durable work queue. A finished job is deleted; a failed one stays for diagnostics. Slot limits per group
-- live in code (jobs/kinds.rs) and are joined in by the claim query.

CREATE TABLE jobs (
    id           INTEGER PRIMARY KEY,
    kind         TEXT NOT NULL,
    release_id   INTEGER,
    payload      TEXT NOT NULL,
    origin       TEXT NOT NULL CHECK (origin IN ('user', 'auto', 'background')),
    priority     INTEGER NOT NULL CHECK (priority BETWEEN 0 AND 2),
    slot_group   TEXT NOT NULL,
    serial_key   TEXT,
    dedupe_key   TEXT,
    state        TEXT NOT NULL CHECK (state IN ('queued', 'running', 'failed')),
    run_after    INTEGER NOT NULL,
    lease_until  INTEGER,
    attempts     INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    max_attempts INTEGER NOT NULL CHECK (max_attempts >= 1),
    last_error   TEXT,
    CHECK ((state = 'running') = (lease_until IS NOT NULL)),
    CHECK (priority = CASE origin WHEN 'user' THEN 0 WHEN 'auto' THEN 1 ELSE 2 END)
) STRICT;

-- The claim walks this in priority order and stops at the first job it may run.
CREATE INDEX jobs_claimable ON jobs (priority, run_after, id) WHERE state = 'queued';

CREATE INDEX jobs_running_by_group ON jobs (slot_group) WHERE state = 'running';

CREATE INDEX jobs_running_by_serial_key ON jobs (serial_key) WHERE state = 'running' AND serial_key IS NOT NULL;

CREATE INDEX jobs_running_by_lease ON jobs (lease_until) WHERE state = 'running';

-- A release's search activity, read with every list row.
CREATE INDEX jobs_searches_by_release ON jobs (release_id, state)
    WHERE slot_group = 'search' AND state IN ('queued', 'running');

-- Work already queued or running is not queued twice (see JobMeta.dedupe_key for why running counts).
CREATE UNIQUE INDEX jobs_dedupe ON jobs (dedupe_key) WHERE dedupe_key IS NOT NULL AND state <> 'failed';
