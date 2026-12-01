-- Discogs styles as rows, beside `release_genres`.
--
-- Genres ("Electronic") are too coarse to filter a collection of any size: the useful axis is the style ("House",
-- "IDM", "Ambient"). The JSON column has always held them; this mirrors it the way genres are mirrored, so the
-- facet and the filter read one indexed table rather than parsing JSON per release.
CREATE TABLE release_styles (
    style      TEXT NOT NULL,
    release_id INTEGER NOT NULL REFERENCES releases (id) ON DELETE CASCADE,
    PRIMARY KEY (style, release_id)
) STRICT, WITHOUT ROWID;

CREATE INDEX release_styles_by_release ON release_styles (release_id);
