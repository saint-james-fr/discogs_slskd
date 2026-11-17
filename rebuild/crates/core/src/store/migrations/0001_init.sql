-- Enum columns mirror the domain enums; the CHECKs refuse combinations the Rust types can't express.

CREATE TABLE releases (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    discogs_id    INTEGER UNIQUE,
    artist        TEXT NOT NULL,
    title         TEXT NOT NULL,
    year          INTEGER CHECK (year BETWEEN 1 AND 9999),
    -- JSON arrays of strings, so json_each can filter and count them.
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
    CHECK ((hunt = 'hunting') = (hunting_since IS NOT NULL))
) STRICT;

CREATE TABLE tracks (
    release_id    INTEGER NOT NULL REFERENCES releases (id) ON DELETE CASCADE,
    position      TEXT NOT NULL,
    ordinal       INTEGER NOT NULL,
    title         TEXT NOT NULL,
    duration_ms   INTEGER CHECK (duration_ms >= 0),
    wanted        INTEGER NOT NULL CHECK (wanted IN (0, 1)),
    outcome       TEXT NOT NULL CHECK (outcome IN ('missing', 'filed')),
    filed_file_id INTEGER,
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

CREATE TRIGGER releases_fts_update AFTER UPDATE OF artist, title ON releases BEGIN
    INSERT INTO releases_fts (releases_fts, rowid, artist, title) VALUES ('delete', old.id, old.artist, old.title);
    INSERT INTO releases_fts (rowid, artist, title) VALUES (new.id, new.artist, new.title);
END;
