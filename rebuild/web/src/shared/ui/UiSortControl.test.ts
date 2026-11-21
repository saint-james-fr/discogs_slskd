import { render, screen } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { defineComponent, h, ref } from "vue";

import UiSortControl from "./UiSortControl.vue";

const options = [
  { value: "artist" as const, label: "Artist" },
  { value: "title" as const, label: "Title" },
];

type Sort = "artist" | "title";

const renderBound = (initial: Sort) => {
  const value = ref<Sort>(initial);
  const Host = defineComponent(
    () => () =>
      h(UiSortControl<Sort>, {
        options,
        label: "Sort by",
        modelValue: value.value,
        "onUpdate:modelValue": (next: Sort) => (value.value = next),
      }),
  );
  render(Host);
  return value;
};

it("names the order as a sort, with the order on its own control", () => {
  renderBound("artist");

  expect(screen.getByRole("group", { name: "Sort by and density" })).toBeTruthy();
  expect(screen.getByText("Sort by", { selector: ".label" })).toBeTruthy();
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Sort by" }).value).toBe("artist");
});

it("reports the order the user picks", async () => {
  const value = renderBound("artist");

  await userEvent.selectOptions(screen.getByRole("combobox", { name: "Sort by" }), "Title");

  expect(value.value).toBe("title");
});

it("says how many rows the order applies to when the page passes a count", () => {
  render(UiSortControl, {
    props: { options, label: "Sort by", modelValue: "artist", count: 42, countWord: "files" },
  });

  expect(screen.getByText("42")).toBeTruthy();
  expect(screen.getByText("files")).toBeTruthy();
});
