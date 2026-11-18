-- The library tools need to know where each filed track actually is: retag/rename, finding duplicates and
-- repointing the root all work on real paths, and `filed_file_id` is only a counter.
ALTER TABLE tracks ADD COLUMN filed_path TEXT;
