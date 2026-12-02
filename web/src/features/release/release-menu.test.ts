import { expect, it } from "vitest";

import { menuActionKeys, type MenuContext } from "./release-menu";

const ctx = (overrides: Partial<MenuContext>): MenuContext => ({
  skipped: false,
  hasFiled: false,
  hasDiscogsCover: false,
  scope: "collection",
  activeTransferCount: 0,
  belowFloorCount: 0,
  primaryKind: "none",
  ...overrides,
});

it("offers skip unless the release is skipped", () => {
  expect(menuActionKeys(ctx({}))).toContain("skip");
  expect(menuActionKeys(ctx({ skipped: true }))).not.toContain("skip");
});

it("puts cancel in the menu only when it is not already primary", () => {
  expect(menuActionKeys(ctx({ activeTransferCount: 1 }))).toEqual(["skip", "cancel", "remove"]);
  expect(menuActionKeys(ctx({ activeTransferCount: 1, primaryKind: "cancel" }))).toEqual(["skip", "remove"]);
});

it("puts take anyway in the menu when below floor and primary is not take-away", () => {
  expect(menuActionKeys(ctx({ belowFloorCount: 2 }))).toContain("anyway");
  expect(menuActionKeys(ctx({ belowFloorCount: 2, primaryKind: "take-anyway" }))).not.toContain("anyway");
});

it("adds check files when something is filed and repick only for other scope", () => {
  expect(menuActionKeys(ctx({ hasFiled: true }))).toContain("check");
  expect(menuActionKeys(ctx({ scope: "other" }))).toContain("repick");
  expect(menuActionKeys(ctx({ scope: "collection" }))).not.toContain("repick");
});

it("offers Discogs artwork when filed and the catalog has cover art", () => {
  expect(menuActionKeys(ctx({ hasFiled: true, hasDiscogsCover: true }))).toContain("discogs-cover");
  expect(menuActionKeys(ctx({ hasFiled: false, hasDiscogsCover: true }))).not.toContain("discogs-cover");
  expect(menuActionKeys(ctx({ hasFiled: true, hasDiscogsCover: false }))).not.toContain("discogs-cover");
});

it("always ends with remove", () => {
  expect(menuActionKeys(ctx({ skipped: true })).at(-1)).toBe("remove");
});
