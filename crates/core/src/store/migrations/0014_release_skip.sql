-- A release the user never wants hunted is `skipped`; it keeps the existing `nothing_wanted` status
-- (the storage value is stable) and carries when it was skipped. A release that merely has no wanted
-- tracks yet, like a fresh wantlist entry, is `not_hunted` and is shown as "Never hunted".
ALTER TABLE releases ADD COLUMN skipped_at INTEGER;
-- Stop hunting pauses automatic work for this release until a manual Hunt. NULL means Auto may pick it up.
ALTER TABLE releases ADD COLUMN hunt_paused_at INTEGER;

-- The 22/11 cleanup retired these collection/other releases by unticking every track: they were skipped.
UPDATE releases
SET skipped_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE status = 'nothing_wanted' AND scope IN ('collection', 'other');

-- Wantlist releases have simply never been chosen: they are Never hunted, not skipped.
UPDATE releases
SET status = 'not_hunted'
WHERE status = 'nothing_wanted' AND scope = 'wantlist';
