-- What the last successful tag write left, so a later pass reads only files that changed.
--
-- The report compares each file's tags against Discogs, and reading a file costs ~40 ms on a network share while a
-- stat costs ~4 ms. A file the pass wrote is not worth re-reading until something external changes it, and a changed
-- size is the cheap signal for that. NULL means never tagged by this app, so its tags are unknown and it is read.
ALTER TABLE tracks ADD COLUMN tagged_at INTEGER;
ALTER TABLE tracks ADD COLUMN tagged_size INTEGER;
