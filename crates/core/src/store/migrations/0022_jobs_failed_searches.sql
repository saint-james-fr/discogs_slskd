-- The Needs you prefilter asks whether a release has a failed search job, both per candidate release and once to
-- build the stopped-search set. `jobs_searches_by_release` covers only queued and running searches, so those reads
-- walked the whole jobs table. A partial index keeps them to one release's failed searches.
CREATE INDEX jobs_failed_searches_by_release ON jobs (release_id)
    WHERE slot_group = 'search' AND state = 'failed';
