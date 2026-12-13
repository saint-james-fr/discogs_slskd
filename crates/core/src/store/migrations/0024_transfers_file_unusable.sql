-- The failure list gains `file_unusable`: the bytes arrived but the library could not read the container (the tagger
-- could not parse or repair it), so the source is at fault and the track fails over instead of being downloaded
-- again. SQLite cannot widen a CHECK in place, so the table is rebuilt with the same columns and constraints.
CREATE TABLE transfers_rebuilt (
    id           TEXT PRIMARY KEY,
    release_id   INTEGER NOT NULL,
    position     TEXT NOT NULL,
    ordinal      INTEGER NOT NULL,
    peer         TEXT NOT NULL,
    state        TEXT NOT NULL
                 CHECK (state IN ('requested', 'queued_at_peer', 'in_progress', 'completed', 'failed')),
    queued_since INTEGER,
    bytes        INTEGER CHECK (bytes >= 0),
    failure      TEXT CHECK (failure IN (
                     'peer_offline', 'peer_refused', 'peer_refused_non_sharer', 'queue_timeout', 'stalled',
                     'transfer_lost', 'size_check_failed', 'library_write', 'engine_unreachable',
                     'file_unusable')),
    remote_path  TEXT NOT NULL DEFAULT '',
    FOREIGN KEY (release_id, position) REFERENCES tracks (release_id, position) ON DELETE CASCADE,
    CHECK ((state = 'queued_at_peer') = (queued_since IS NOT NULL)),
    CHECK ((state = 'in_progress') = (bytes IS NOT NULL)),
    CHECK ((state = 'failed') = (failure IS NOT NULL))
) STRICT;

INSERT INTO transfers_rebuilt
    (id, release_id, position, ordinal, peer, state, queued_since, bytes, failure, remote_path)
SELECT id, release_id, position, ordinal, peer, state, queued_since, bytes, failure, remote_path
FROM transfers;

DROP TABLE transfers;

ALTER TABLE transfers_rebuilt RENAME TO transfers;

CREATE INDEX transfers_by_release ON transfers (release_id, ordinal);

CREATE UNIQUE INDEX transfers_one_active_per_track ON transfers (release_id, position)
    WHERE state IN ('requested', 'queued_at_peer', 'in_progress');
