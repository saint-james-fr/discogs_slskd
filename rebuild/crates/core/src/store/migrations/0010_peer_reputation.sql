-- S7 peer reputation: how many times a peer let a queued transfer expire. A count rather than a timestamp, because the
-- record is what ranks the peer lower next time and it does not expire on its own: a peer that burned a queue last
-- year is still one to offer second.
CREATE TABLE peer_queue_expiries (
    peer  TEXT PRIMARY KEY,
    burns INTEGER NOT NULL CHECK (burns >= 0)
) STRICT;
