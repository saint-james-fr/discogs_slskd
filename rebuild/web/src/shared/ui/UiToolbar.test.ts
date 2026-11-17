import { render, screen } from "@testing-library/vue";
import { expect, it } from "vitest";

import UiToolbar from "./UiToolbar.vue";

it("groups its controls under a name, trailing ones last", () => {
  render(UiToolbar, {
    props: { label: "Library filters" },
    slots: { default: "<button>All</button>", end: "<button>Sort</button>" },
  });

  const toolbar = screen.getByRole("group", { name: "Library filters" });
  expect(toolbar.textContent).toBe("AllSort");
  expect(screen.getByRole("button", { name: "Sort" }).parentElement).not.toBe(toolbar);
});

it("has no trailing group without trailing controls", () => {
  render(UiToolbar, { props: { label: "Filters" }, slots: { default: "<button>All</button>" } });

  expect(screen.getByRole("group", { name: "Filters" }).children).toHaveLength(1);
});
