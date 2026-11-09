import { computed, ref, type Ref } from "vue";

import { RELEASE_STATUS, type ReleaseStatus } from "../../src/db/schema.ts";
import type { DecadeFilter, SelectionFilter } from "../../src/releases/list-releases.ts";
import { type BatchFilter, fetchReleases } from "./api.ts";

export const FACET_DECADE_OPTIONS: DecadeFilter[] = [1960, 1970, 1980, 1990, 2000, 2010, 2020, "unknown"];
export const FACET_LETTER_OPTIONS = ["#", ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];

const GENRE_ROW_LIMIT = 14;
const STYLE_ROW_LIMIT = 20;

const optionList = (
  counts: Record<string, number>,
  selected: readonly string[],
  limit: number,
): { value: string; count: number; active: boolean }[] =>
  Object.entries(counts)
    .map(([value, count]) => ({ value, count, active: selected.includes(value) }))
    .filter((option) => option.count > 0 || option.active)
    .sort((a, b) => (a.active === b.active ? b.count - a.count : a.active ? -1 : 1))
    .filter((option, index) => index < limit || option.active);

/** Auto hunt scope tab: all default “need search” statuses, or one status to narrow the slice. */
export const AUTO_HUNT_NEED_SEARCH = "need_search" as const;
export type AutoHuntStatusTab = ReleaseStatus | typeof AUTO_HUNT_NEED_SEARCH;

export type SelectionFilterFacetFields = {
  searchText: Ref<string>;
  statusFilter: Ref<AutoHuntStatusTab>;
  decadeFilter: Ref<DecadeFilter[]>;
  genreFilter: Ref<string[]>;
  styleFilter: Ref<string[]>;
  letterFilter: Ref<string>;
};

export const applySelectionFilterToFields = (filter: SelectionFilter, fields: SelectionFilterFacetFields): void => {
  fields.searchText.value = filter.q ?? "";
  fields.statusFilter.value = filter.status ?? AUTO_HUNT_NEED_SEARCH;
  fields.decadeFilter.value = filter.decades ? [...filter.decades] : [];
  fields.genreFilter.value = filter.genres ? [...filter.genres] : [];
  fields.styleFilter.value = filter.styles ? [...filter.styles] : [];
  fields.letterFilter.value = filter.letter ?? "all";
};

export const buildBatchFilterFromFields = (fields: SelectionFilterFacetFields): BatchFilter => {
  const filter: BatchFilter = {};
  const q = fields.searchText.value.trim();
  if (q !== "") filter.q = q;
  if (fields.statusFilter.value !== AUTO_HUNT_NEED_SEARCH) {
    filter.status = fields.statusFilter.value;
  }
  if (fields.decadeFilter.value.length > 0) filter.decades = [...fields.decadeFilter.value];
  if (fields.genreFilter.value.length > 0) filter.genres = [...fields.genreFilter.value];
  if (fields.styleFilter.value.length > 0) filter.styles = [...fields.styleFilter.value];
  if (fields.letterFilter.value !== "all") filter.letter = fields.letterFilter.value;
  return filter;
};

export const useSelectionFilterFacets = (fields: SelectionFilterFacetFields) => {
  const decadeCounts = ref<Record<string, number>>({});
  const genreCounts = ref<Record<string, number>>({});
  const styleCounts = ref<Record<string, number>>({});
  const scopedTotal = ref(0);
  const collectionTotal = ref(0);
  const isFacetsOpen = ref(true);

  const loadFacetCounts = async (): Promise<void> => {
    const filter = buildBatchFilterFromFields(fields);
    const result = await fetchReleases({
      ...filter,
      limit: 1,
      offset: 0,
      facets: true,
    });
    decadeCounts.value = result.decadeCounts;
    genreCounts.value = result.genreCounts;
    styleCounts.value = result.styleCounts;
    scopedTotal.value = result.total;
    collectionTotal.value = result.collectionTotal;
  };

  const hasActiveFacet = computed(
    () =>
      fields.decadeFilter.value.length > 0 ||
      fields.genreFilter.value.length > 0 ||
      fields.styleFilter.value.length > 0 ||
      fields.letterFilter.value !== "all",
  );

  const visibleDecades = computed(() =>
    FACET_DECADE_OPTIONS.map((value) => ({
      value,
      label: value === "unknown" ? "No year" : String(value),
      count: decadeCounts.value[String(value)] ?? 0,
      active: fields.decadeFilter.value.includes(value),
    })).filter((option) => option.count > 0 || option.active),
  );

  const visibleGenres = computed(() => optionList(genreCounts.value, fields.genreFilter.value, GENRE_ROW_LIMIT));

  const visibleStyles = computed(() =>
    fields.genreFilter.value.length === 0 ? [] : optionList(styleCounts.value, fields.styleFilter.value, STYLE_ROW_LIMIT),
  );

  const filterSummary = computed(() => {
    const n = scopedTotal.value;
    if (!hasActiveFacet.value) return `${n.toLocaleString()} releases in scope`;
    const facetCount =
      fields.decadeFilter.value.length +
      fields.genreFilter.value.length +
      fields.styleFilter.value.length +
      (fields.letterFilter.value === "all" ? 0 : 1);
    return `${facetCount} filter${facetCount === 1 ? "" : "s"} · ${n.toLocaleString()} in scope`;
  });

  const toggleDecade = (decade: DecadeFilter): void => {
    fields.decadeFilter.value = fields.decadeFilter.value.includes(decade)
      ? fields.decadeFilter.value.filter((value) => value !== decade)
      : [...fields.decadeFilter.value, decade];
  };

  const toggleTag = (facet: "genre" | "style", value: string): void => {
    const target = facet === "genre" ? fields.genreFilter : fields.styleFilter;
    target.value = target.value.includes(value)
      ? target.value.filter((item) => item !== value)
      : [...target.value, value];
    if (facet === "genre") fields.styleFilter.value = [];
  };

  const pickLetter = (letter: string): void => {
    fields.letterFilter.value = letter;
  };

  const clearFacets = (): void => {
    fields.decadeFilter.value = [];
    fields.genreFilter.value = [];
    fields.styleFilter.value = [];
    fields.letterFilter.value = "all";
  };

  return {
    loadFacetCounts,
    hasActiveFacet,
    isFacetsOpen,
    scopedTotal,
    visibleDecades,
    visibleGenres,
    visibleStyles,
    filterSummary,
    toggleDecade,
    toggleTag,
    pickLetter,
    clearFacets,
  };
};
