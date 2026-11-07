// Discogs genres and styles are stored as JSON arrays (see src/db/schema.ts).
// A NULL column means "not enriched yet", which reads as an empty list.
export const parseStringArray = (value: string | null): string[] => {
  if (value === null || value.trim() === "") return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === "string") : [];
  } catch {
    return [];
  }
};
