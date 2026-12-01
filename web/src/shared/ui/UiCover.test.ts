import { fireEvent, render } from "@testing-library/vue";
import { expect, it } from "vitest";

import UiCover from "./UiCover.vue";

/**
 * Three states, one box. The box is the point: a release with no art on Discogs, or art that 404s, must not shift the
 * header or shrink a row, and must not read as a broken image.
 */
it("draws the art when there is a URL", () => {
  const { container } = render(UiCover, { props: { url: "https://img.discogs.com/a.jpg", alt: "Cover" } });

  const image = container.querySelector("img");
  expect(image?.getAttribute("src")).toBe("https://img.discogs.com/a.jpg");
  expect(image?.getAttribute("alt")).toBe("Cover");
  expect(container.querySelector(".placeholder")).toBeNull();
});

it("shows a disc placeholder when the release has no art", () => {
  const { container } = render(UiCover, { props: { url: null, alt: "Cover of Tender Buttons" } });

  expect(container.querySelector("img")).toBeNull();
  const placeholder = container.querySelector(".placeholder");
  expect(placeholder).toBeTruthy();
  // The box keeps its footprint: that is what stops a release without art from resizing the page.
  expect(container.querySelector(".cover")).toBeTruthy();
});

it("falls back to the placeholder when the art 404s, and tries again for a new URL", async () => {
  const rendered = render(UiCover, { props: { url: "https://img.discogs.com/gone.jpg" } });
  const { container } = rendered;

  const image = container.querySelector("img");
  expect(image).toBeTruthy();
  if (!image) {
    return;
  }
  await fireEvent.error(image);

  expect(container.querySelector("img")).toBeNull();
  expect(container.querySelector(".placeholder")).toBeTruthy();

  // A recycled row showing another release must try the new URL, not remember the old failure.
  await rendered.rerender({ url: "https://img.discogs.com/found.jpg" });
  expect(container.querySelector("img")?.getAttribute("src")).toBe("https://img.discogs.com/found.jpg");
});
