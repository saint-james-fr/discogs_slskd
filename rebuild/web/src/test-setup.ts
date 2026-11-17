import { cleanup } from "@testing-library/vue";
import { afterEach } from "vitest";

import { clearMocks } from "@/shared/ipc/testing";

afterEach(() => {
  cleanup();
  clearMocks();
});
