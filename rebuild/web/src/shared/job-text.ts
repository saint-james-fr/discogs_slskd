/** Job kinds and origins, in the words the user reads. Shared by the Jobs monitor and the release page. */
const KIND_LABELS: Record<string, string> = {
  cancel_transfers: "Cancel transfers",
  cover_art: "Write cover art",
  discogs_sync: "Sync Discogs",
  fetch_release: "Fetch tracklist",
  file_track: "File track",
  release_search: "Search release",
  request_transfers: "Request transfers",
  track_search: "Search track",
};

const ORIGIN_LABELS: Record<string, string> = {
  auto: "Auto",
  background: "Background",
  mixed: "Mixed origins",
  user: "You",
};

export const jobKindLabel = (kind: string): string => {
  const known = KIND_LABELS[kind];
  if (known !== undefined) {
    return known;
  }
  const words = kind.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};

export const jobOriginLabel = (origin: string): string => ORIGIN_LABELS[origin] ?? origin;
