-- The peer's path for a transfer, known when it is requested. Resolving it later from the release's ranked sources
-- fails once that source is rejected (failover rejects every file of the peer) or pruned by a later search, and the
-- completed download can then never be filed.
ALTER TABLE transfers ADD COLUMN remote_path TEXT NOT NULL DEFAULT '';
