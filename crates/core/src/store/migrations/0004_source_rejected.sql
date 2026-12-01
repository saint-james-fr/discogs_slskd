-- A failed transfer marks the source's peer rejected for this release (failover, story 9.2).
ALTER TABLE sources ADD COLUMN rejected_at INTEGER;