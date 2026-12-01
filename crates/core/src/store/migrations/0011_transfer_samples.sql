-- Row 6.1's speed: one sample per transfer per monitor poll, so a rate can be measured from two of them.
--
-- The transfer itself carries a cumulative byte count, which is enough for progress and not enough for a rate: a rate
-- is a difference over time, and it needs two observations. Keeping the samples in the store rather than in memory means
-- the page can show a speed immediately after a restart instead of starting from nothing.
--
-- Only the last few minutes are kept: `speed::trim` drops what is older than the window, because a sample older than
-- that says nothing about *now*.
CREATE TABLE transfer_samples (
    transfer_id TEXT NOT NULL,
    at          INTEGER NOT NULL,
    bytes       INTEGER NOT NULL CHECK (bytes >= 0)
) STRICT;

CREATE INDEX transfer_samples_by_transfer ON transfer_samples (transfer_id, at);
