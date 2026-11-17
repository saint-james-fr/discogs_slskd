import { render } from "@testing-library/vue";
import { expect, it } from "vitest";

import UiSkeleton from "./UiSkeleton.vue";

const skeleton = (container: Element) => container.firstElementChild as HTMLElement;

it("draws three hidden text lines by default", () => {
  const { container } = render(UiSkeleton);

  expect(skeleton(container).getAttribute("aria-hidden")).toBe("true");
  expect(skeleton(container).dataset.shape).toBe("text");
  expect(skeleton(container).children).toHaveLength(3);
});

it("draws the given number of rows", () => {
  const { container } = render(UiSkeleton, { props: { lines: 4, shape: "row" } });

  expect(skeleton(container).dataset.shape).toBe("row");
  expect(skeleton(container).children).toHaveLength(4);
});
