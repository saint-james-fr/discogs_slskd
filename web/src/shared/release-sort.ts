/** One select's worth of sort keys: field and direction together, as the library list uses. */
export const RELEASE_SORT_FIELDS = ["artist", "title", "year", "added", "finished", "searched"] as const;

export type ReleaseSortField = (typeof RELEASE_SORT_FIELDS)[number];

const SORT_DIRECTIONS = ["asc", "desc"] as const;

export type SortDirection = (typeof SORT_DIRECTIONS)[number];

/** The direction each field means before the user flips it: names A–Z, dates and searches newest first. */
export const SORT_DEFAULTS: Record<ReleaseSortField, SortDirection> = {
  artist: "asc",
  title: "asc",
  year: "desc",
  added: "desc",
  finished: "desc",
  searched: "desc",
};

/** The two orders every field offers. The UI names them in one select, never as a separate direction button. */
const sortLabels: Record<ReleaseSortField, Record<SortDirection, string>> = {
  artist: { asc: "Artist (A–Z)", desc: "Artist (Z–A)" },
  title: { asc: "Title (A–Z)", desc: "Title (Z–A)" },
  year: { asc: "Year (oldest)", desc: "Year (newest)" },
  added: { asc: "Added to Discogs (oldest)", desc: "Added to Discogs (newest)" },
  finished: { asc: "Last download finished (oldest)", desc: "Last download finished (newest)" },
  searched: { asc: "Last searched (oldest)", desc: "Last searched (newest)" },
};

/** One select option's value, carrying the field and its direction: `year:desc`. */
export const sortParam = (sort: ReleaseSortField, direction: SortDirection): string => `${sort}:${direction}`;

/** The inverse for that control; null for a value that is not a real field and direction. */
export const parseSortParam = (
  value: string,
): { sort: ReleaseSortField; direction: SortDirection } | null => {
  const [field, direction] = value.split(":");
  const sort = RELEASE_SORT_FIELDS.find((candidate) => candidate === field);
  if (sort === undefined || (direction !== "asc" && direction !== "desc")) {
    return null;
  }
  return { sort, direction };
};

export const sortOptionsForFields = (fields: readonly ReleaseSortField[]) =>
  fields.flatMap((field) =>
    SORT_DIRECTIONS.map((direction) => ({
      value: sortParam(field, direction),
      label: sortLabels[field][direction],
    })),
  );

export type SortableReleaseRow = {
  artist: string;
  title: string;
  lastSearchedAt?: number | null;
};

const compareSearched = (left: number | null | undefined, right: number | null | undefined): number => {
  const hasLeft = left != null;
  const hasRight = right != null;
  if (!hasLeft && !hasRight) {
    return 0;
  }
  if (!hasLeft) {
    return 1;
  }
  if (!hasRight) {
    return -1;
  }
  return left - right;
};

/** Client-side ordering for release rows when the store already sent the page. */
export const compareReleaseRows = (
  left: SortableReleaseRow,
  right: SortableReleaseRow,
  field: ReleaseSortField,
  direction: SortDirection,
): number => {
  const cmp = (() => {
    switch (field) {
      case "artist":
        return left.artist.localeCompare(right.artist);
      case "title":
        return left.title.localeCompare(right.title);
      case "searched":
        return compareSearched(left.lastSearchedAt, right.lastSearchedAt);
      case "year":
      case "added":
      case "finished":
        return 0;
      default: {
        const unhandled: never = field;
        return unhandled;
      }
    }
  })();
  return direction === "asc" ? cmp : -cmp;
};
