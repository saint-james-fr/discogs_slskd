-- P8: a missing track keeps its search loop and the wait it earned, so the hunt survives a restart and growing
-- gaps between tries are real intervals, not timers held in memory.
ALTER TABLE tracks ADD COLUMN hunt_misses INTEGER NOT NULL DEFAULT 0 CHECK (hunt_misses >= 0);
ALTER TABLE tracks ADD COLUMN hunt_next_try_at INTEGER;
