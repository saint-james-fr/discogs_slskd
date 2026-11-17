import { cleanup } from "@testing-library/vue";
import { afterEach } from "vitest";

import { lastLibraryQuery } from "@/app/last-library-query";
import { stopNoticeBridges } from "@/app/testing-bridges";
import { clearMocks } from "@/shared/ipc/testing";

afterEach(() => {
  cleanup();
  stopNoticeBridges();
  clearMocks();
  lastLibraryQuery.value = {};
});
