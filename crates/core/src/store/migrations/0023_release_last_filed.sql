-- When the release's newest track landed in the library: a finished download, or a file the album folder already
-- held. The Library's "Last finished" sort reads it; it keeps moving while an album is still incomplete, which is why
-- it is not derived from the complete status.
ALTER TABLE releases ADD COLUMN last_filed_at INTEGER;

-- Best effort for releases stored before the column existed: their timeline still holds each filing's timestamp,
-- until a compaction folds old runs into a summary. `track_filed` is the serialized `History` tag.
UPDATE releases
SET last_filed_at = (
    SELECT max(h.at) FROM release_history h
    WHERE h.release_id = releases.id AND h.entry LIKE '%"kind":"track_filed"%'
);

CREATE INDEX releases_by_finished
    ON releases (last_filed_at IS NULL, last_filed_at DESC, artist COLLATE NOCASE, id);
