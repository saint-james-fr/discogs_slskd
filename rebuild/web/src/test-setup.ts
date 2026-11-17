import { cleanup } from "@testing-library/vue";
import { afterEach } from "vitest";

import { stopNoticeBridges } from "@/app/notice-bridges";
import { clearMocks } from "@/shared/ipc/testing";

afterEach(() => {
  cleanup();
  stopNoticeBridges();
  clearMocks();
});
