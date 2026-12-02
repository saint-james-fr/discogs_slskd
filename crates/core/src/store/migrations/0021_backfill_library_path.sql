-- Legacy / desktop stores often filed tracks without writing releases.library_path.
-- Derive the album-folder claim from the parent of any filed path (Unix absolute paths).
UPDATE releases
SET library_path = (
    SELECT substr(
        t.filed_path,
        1,
        length(t.filed_path)
            - length(
                replace(
                    t.filed_path,
                    rtrim(t.filed_path, replace(t.filed_path, '/', '')),
                    ''
                )
            )
            - 1
    )
    FROM tracks AS t
    WHERE t.release_id = releases.id
      AND t.filed_path IS NOT NULL
      AND t.filed_path LIKE '%/%'
    ORDER BY t.ordinal
    LIMIT 1
)
WHERE (library_path IS NULL OR library_path = '')
  AND EXISTS (
      SELECT 1
      FROM tracks AS t
      WHERE t.release_id = releases.id
        AND t.filed_path IS NOT NULL
        AND t.filed_path LIKE '%/%'
  );
