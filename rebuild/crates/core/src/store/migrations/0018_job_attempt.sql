-- When a job last ran: written when it is claimed, and again when it fails. A failed job can then say when it was
-- tried instead of only how many attempts it spent. Rows that predate this column have no time; the page says so
-- rather than inventing one.
ALTER TABLE jobs ADD COLUMN last_attempt_at INTEGER;
