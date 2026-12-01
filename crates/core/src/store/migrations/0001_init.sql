-- Edited in place until the first release (M6): after pulling a change here, `rm -rf data/scratch`.
-- Enum columns mirror the domain enums; the CHECKs refuse combinations the Rust types can't express.

CREATE TABLE releases (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    discogs_id    INTEGER UNIQUE,
    artist        TEXT NOT NULL,
    title         TEXT NOT NULL,
    year          INTEGER CHECK (year BETWEEN 1 AND 9999),
    -- JSON arrays of strings; `release_genres` holds the genres as rows for filtering.
    genres        TEXT NOT NULL CHECK (json_type(genres) = 'array'),
    styles        TEXT NOT NULL CHECK (json_type(styles) = 'array'),
    label         TEXT,
    catalog_number TEXT,
    format        TEXT,
    cover_url     TEXT,
    thumb_url     TEXT,
    scope         TEXT NOT NULL CHECK (scope IN ('collection', 'wantlist', 'other')),
    added_at      INTEGER,
    tracklist_fetched INTEGER NOT NULL CHECK (tracklist_fetched IN (0, 1)),
    hunt          TEXT NOT NULL CHECK (hunt IN ('not_hunted', 'hunting')),
    hunting_since INTEGER,
    -- `QueryMemory` as JSON, NULL until a search finds something (S8).
    query_memory  TEXT CHECK (json_valid(query_memory)),
    -- The last release search: all three NULL until one finishes.
    last_search_at    INTEGER,
    last_search_query TEXT,
    last_search_found INTEGER CHECK (last_search_found >= 0),
    -- The rollup (`Rollup::of`) and the status it labels, written with every save so the library can filter,
    -- count and page 50k releases without aggregating their tracks.
    track_count           INTEGER NOT NULL CHECK (track_count >= 0),
    wanted_count          INTEGER NOT NULL CHECK (wanted_count BETWEEN 0 AND track_count),
    filed_count           INTEGER NOT NULL CHECK (filed_count BETWEEN 0 AND track_count),
    wanted_missing_count  INTEGER NOT NULL CHECK (wanted_missing_count BETWEEN 0 AND wanted_count),
    active_transfer_count INTEGER NOT NULL CHECK (active_transfer_count >= 0),
    source_count          INTEGER NOT NULL CHECK (source_count >= 0),
    status        TEXT NOT NULL CHECK (status IN
        ('no_tracks', 'nothing_wanted', 'complete', 'transferring', 'candidates_found', 'hunting',
         'not_hunted')),
    CHECK ((hunt = 'hunting') = (hunting_since IS NOT NULL)),
    CHECK ((last_search_at IS NULL) = (last_search_query IS NULL)
       AND (last_search_at IS NULL) = (last_search_found IS NULL))
) STRICT;

-- One per sort key, each ending in id so paging is stable.
CREATE INDEX releases_by_artist ON releases (artist COLLATE NOCASE, title COLLATE NOCASE, id);
CREATE INDEX releases_by_title ON releases (title COLLATE NOCASE, artist COLLATE NOCASE, id);
CREATE INDEX releases_by_year ON releases (year IS NULL, year DESC, artist COLLATE NOCASE, id);
CREATE INDEX releases_by_added ON releases (added_at IS NULL, added_at DESC, artist COLLATE NOCASE, id);
CREATE INDEX releases_by_status ON releases (status);

-- `releases.genres` as rows, written with every save that changes them: the genre filter and facet read this
-- instead of parsing JSON on every release.
CREATE TABLE release_genres (
    genre      TEXT NOT NULL,
    release_id INTEGER NOT NULL REFERENCES releases (id) ON DELETE CASCADE,
    PRIMARY KEY (genre, release_id)
) STRICT, WITHOUT ROWID;

CREATE INDEX release_genres_by_release ON release_genres (release_id);

CREATE TABLE tracks (
    release_id    INTEGER NOT NULL REFERENCES releases (id) ON DELETE CASCADE,
    position      TEXT NOT NULL,
    ordinal       INTEGER NOT NULL,
    title         TEXT NOT NULL,
    duration_ms   INTEGER CHECK (duration_ms >= 0),
    wanted        INTEGER NOT NULL CHECK (wanted IN (0, 1)),
    outcome       TEXT NOT NULL CHECK (outcome IN ('missing', 'filed')),
    filed_file_id INTEGER,
    query_memory  TEXT CHECK (json_valid(query_memory)),
    PRIMARY KEY (release_id, position),
    CHECK ((outcome = 'filed') = (filed_file_id IS NOT NULL))
) STRICT;

CREATE TABLE transfers (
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
                     'transfer_lost', 'size_check_failed', 'library_write', 'engine_unreachable')),
    FOREIGN KEY (release_id, position) REFERENCES tracks (release_id, position) ON DELETE CASCADE,
    CHECK ((state = 'queued_at_peer') = (queued_since IS NOT NULL)),
    CHECK ((state = 'in_progress') = (bytes IS NOT NULL)),
    CHECK ((state = 'failed') = (failure IS NOT NULL))
) STRICT;

CREATE INDEX transfers_by_release ON transfers (release_id, ordinal);

-- At most one active transfer per track (Release::check_invariants).
CREATE UNIQUE INDEX transfers_one_active_per_track ON transfers (release_id, position)
    WHERE state IN ('requested', 'queued_at_peer', 'in_progress');

CREATE TABLE release_history (
    id         INTEGER PRIMARY KEY,
    release_id INTEGER NOT NULL REFERENCES releases (id) ON DELETE CASCADE,
    at         INTEGER NOT NULL,
    entry      TEXT NOT NULL
) STRICT;

CREATE INDEX release_history_by_release ON release_history (release_id, at);

CREATE TABLE settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
) STRICT;

CREATE VIRTUAL TABLE releases_fts USING fts5 (
    artist, title,
    content = 'releases', content_rowid = 'id',
    tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TRIGGER releases_fts_insert AFTER INSERT ON releases BEGIN
    INSERT INTO releases_fts (rowid, artist, title) VALUES (new.id, new.artist, new.title);
END;

CREATE TRIGGER releases_fts_delete AFTER DELETE ON releases BEGIN
    INSERT INTO releases_fts (releases_fts, rowid, artist, title) VALUES ('delete', old.id, old.artist, old.title);
END;

-- Saves rewrite the whole header, so the trigger checks the values actually changed.
CREATE TRIGGER releases_fts_update AFTER UPDATE OF artist, title ON releases
WHEN old.artist IS NOT new.artist OR old.title IS NOT new.title BEGIN
    INSERT INTO releases_fts (releases_fts, rowid, artist, title) VALUES ('delete', old.id, old.artist, old.title);
    INSERT INTO releases_fts (rowid, artist, title) VALUES (new.id, new.artist, new.title);
END;
