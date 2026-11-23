import { cleanup } from "@testing-library/vue";
import { afterEach } from "vitest";

import { resetListMemory } from "@/app/list-memory";
import { stopNoticeBridges } from "@/app/testing-bridges";
import { clearMocks } from "@/shared/ipc/testing";

afterEach(() => {
  cleanup();
  stopNoticeBridges();
  clearMocks();
  resetListMemory();
});
