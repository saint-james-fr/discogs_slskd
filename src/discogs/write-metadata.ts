import type { DatabaseSync } from "node:sqlite";

import type { DiscogsCollectionItem } from "./client.ts";
import { metadataOf } from "./map-item.ts";

export type StoredMetadata = {
  genres: string | null;
  styles: string | null;
  cover_url: string | null;
  thumb_url: string | null;
};

// The incoming metadata, named as the API gives it.
type IncomingMetadata = {
  genres: string | null;
  styles: string | null;
  coverUrl: string | null;
  thumbUrl: string | null;
};

const sameMetadata = (stored: StoredMetadata, next: IncomingMetadata): boolean =>
  stored.genres === next.genres &&
  stored.styles === next.styles &&
  stored.cover_url === next.coverUrl &&
  stored.thumb_url === next.thumbUrl;

export type MetadataWriteSummary = { updated: number; unchanged: number };
// The one place the metadata columns are written, shared by enrichment and by the sync.
// Only these five columns: a CSV-owned field is never touched here (R4, R37).
// Call inside a transaction.
export const writeDiscogsMetadata = (
  db: DatabaseSync,
  items: readonly DiscogsCollectionItem[],
  now: string,
): MetadataWriteSummary => {
  const select = db.prepare("SELECT genres, styles, cover_url, thumb_url FROM releases WHERE release_id = ?");
  const update = db.prepare(
    `UPDATE releases
       SET genres = ?, styles = ?, cover_url = ?, thumb_url = ?, discogs_synced_at = ?, updated_at = ?
     WHERE release_id = ?`,
  );

  let updated = 0;
  let unchanged = 0;
  for (const item of items) {
    const releaseId = item.basic_information.id;
    const stored = select.get(releaseId) as StoredMetadata | undefined;
    // A row inserted moments ago in the same pass has null metadata, so it gets written too.
    if (stored === undefined) continue;
    const metadata = metadataOf(item);
    if (sameMetadata(stored, metadata)) {
      unchanged += 1;
      continue;
    }
    update.run(metadata.genres, metadata.styles, metadata.coverUrl, metadata.thumbUrl, now, now, releaseId);
    updated += 1;
  }
  return { updated, unchanged };
};
