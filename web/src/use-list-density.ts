import { computed, ref } from "vue";

const DENSITY_KEY = "discogs_slskd.library_density";

export const LIST_ROW_HEIGHT_COMFORTABLE = 52;
export const LIST_ROW_HEIGHT_COMPACT = 36;

const listCompact = ref(
  typeof localStorage !== "undefined" && localStorage.getItem(DENSITY_KEY) === "compact",
);

const setListDensity = (compact: boolean): void => {
  listCompact.value = compact;
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(DENSITY_KEY, compact ? "compact" : "comfortable");
  }
};

const listRowHeight = computed(() =>
  listCompact.value ? LIST_ROW_HEIGHT_COMPACT : LIST_ROW_HEIGHT_COMFORTABLE,
);

export const useListDensity = () => ({
  listCompact,
  listRowHeight,
  setListDensity,
});
