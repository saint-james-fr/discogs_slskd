import { shallowRef } from "vue";
import type { LocationQuery } from "vue-router";

/** The library's address when it was last shown, so the release page leads back to the same filters and page. */
export const lastLibraryQuery = shallowRef<LocationQuery>({});
