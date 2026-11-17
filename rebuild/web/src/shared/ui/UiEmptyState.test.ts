import { render, screen } from "@testing-library/vue";
import { expect, it } from "vitest";

import UiEmptyState from "./UiEmptyState.vue";

it("explains an empty page and offers one action", () => {
  const { container } = render(UiEmptyState, {
    props: { title: "No releases yet", body: "Connect Discogs to import your collection.", icon: "album" },
    slots: { default: "<button>Connect Discogs</button>" },
  });

  expect(screen.getByRole("heading", { name: "No releases yet" })).toBeTruthy();
  expect(screen.getByText("Connect Discogs to import your collection.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Connect Discogs" })).toBeTruthy();
  expect(container.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
});

it("can be just a title, and passes a role through", () => {
  const { container } = render(UiEmptyState, {
    props: { title: "Could not load" },
    attrs: { role: "alert" },
  });

  expect(screen.getByRole("alert").textContent).toBe("Could not load");
  expect(container.querySelector("svg")).toBeNull();
  expect(container.querySelector("p")).toBeNull();
});
