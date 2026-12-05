import { expect, it } from "vitest";

import type { ReleaseView } from "@/shared/ipc";

import { primaryAction } from "./release-action";

it("returns the server-computed hero primary", () => {
  const primary = { kind: "download" as const, label: "Download 2" };
  const view = { primary } as Pick<ReleaseView, "primary">;
  expect(primaryAction(view)).toEqual(primary);
});
