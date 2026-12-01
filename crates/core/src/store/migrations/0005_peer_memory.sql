-- Offline skips (accrued only while the app runs) and non-sharer refusals (S4b).
CREATE TABLE peer_offline_skips (
    peer       TEXT PRIMARY KEY,
    accrued_ms INTEGER NOT NULL CHECK (accrued_ms >= 0),
    window_ms  INTEGER NOT NULL CHECK (window_ms > 0)
) STRICT;

CREATE TABLE peer_non_sharer (
    peer  TEXT PRIMARY KEY,
    until INTEGER NOT NULL
) STRICT;