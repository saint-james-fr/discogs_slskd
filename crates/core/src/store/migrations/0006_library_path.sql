-- Where this release's album folder lives on disk (absolute path). Set on first successful filing.
ALTER TABLE releases ADD COLUMN library_path TEXT;