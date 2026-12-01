-- What searches found (M2). The query memory and last search are columns of `releases` and `tracks`. Only what the peer said is stored: tier, coverage, size check and rank are computed on
-- read (`search::rank_sources`), so a rule change applies to sources already found.

CREATE TABLE sources (
    id           INTEGER PRIMARY KEY,
    release_id   INTEGER NOT NULL REFERENCES releases (id) ON DELETE CASCADE,
    ordinal      INTEGER NOT NULL,
    peer         TEXT NOT NULL,
    directory    TEXT NOT NULL,
    free_slot    INTEGER NOT NULL CHECK (free_slot IN (0, 1)),
    upload_speed INTEGER NOT NULL CHECK (upload_speed >= 0),
    queue_length INTEGER NOT NULL CHECK (queue_length >= 0),
    match_score  INTEGER NOT NULL CHECK (match_score >= 0),
    found_by     TEXT NOT NULL CHECK (found_by IN ('release_search', 'track_search')),
    -- The track a track search looked for.
    found_for    TEXT,
    UNIQUE (release_id, ordinal),
    CHECK ((found_by = 'track_search') = (found_for IS NOT NULL))
) STRICT;

CREATE TABLE source_files (
    source_id   INTEGER NOT NULL REFERENCES sources (id) ON DELETE CASCADE,
    ordinal     INTEGER NOT NULL,
    path        TEXT NOT NULL,
    size        INTEGER NOT NULL CHECK (size >= 0),
    extension   TEXT NOT NULL,
    bit_rate    INTEGER CHECK (bit_rate >= 0),
    bit_depth   INTEGER CHECK (bit_depth >= 0),
    sample_rate INTEGER CHECK (sample_rate >= 0),
    length_secs INTEGER CHECK (length_secs >= 0),
    PRIMARY KEY (source_id, ordinal)
) STRICT, WITHOUT ROWID;
