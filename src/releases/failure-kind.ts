// Why a failed release failed. A download error keeps its file rows, so its failed files can be re-queued.
// Any other failure happened while searching, so the release is searched again.
export const FAILURE_KIND = {
  download: "download",
  search: "search",
} as const;

export type FailureKind = (typeof FAILURE_KIND)[keyof typeof FAILURE_KIND];

// 1 for a download error, else 0. Written against the releases table of the enclosing query.
// Files from an earlier download can outlive a failed search, so the latest search must have completed.
export const IS_DOWNLOAD_ERROR_SQL = `(
  EXISTS (SELECT 1 FROM downloads d WHERE d.release_id = releases.release_id)
  AND COALESCE((SELECT s.state FROM searches s WHERE s.release_id = releases.release_id ORDER BY s.id DESC LIMIT 1), '') = 'completed'
)`;
