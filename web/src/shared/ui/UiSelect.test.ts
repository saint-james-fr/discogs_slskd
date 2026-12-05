import { render, screen } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import UiSelect from "./UiSelect.vue";

const options = [
  { value: "", label: "Any genre" },
  { value: "Jazz", label: "Jazz (12)" },
];

it("is labelled, shows the current value and reports a new one", async () => {
  const onUpdate = vi.fn();
  render(UiSelect, {
    props: { label: "Genre", options, modelValue: "", "onUpdate:modelValue": onUpdate },
  });

  const select = screen.getByRole("combobox", { name: "Genre" });
  expect((select as HTMLSelectElement).value).toBe("");
  await userEvent.selectOptions(select, "Jazz (12)");

  expect(onUpdate).toHaveBeenLastCalledWith("Jazz");
});

it("keeps a hidden label for screen readers", () => {
  render(UiSelect, { props: { label: "Genre", hideLabel: true, options, modelValue: "Jazz" } });

  expect(screen.getByRole("combobox", { name: "Genre" })).toBeTruthy();
});

it("marks a filter that is set apart from one still at its default", () => {
  render(UiSelect, {
    props: { label: "Genre", options, modelValue: "Jazz", active: true },
  });

  const field = screen.getByRole("combobox", { name: "Genre" }).closest("[data-active]");
  expect(field?.getAttribute("data-active")).toBe("true");
});

it("passes attributes to the select and placement to the wrapper", () => {
  render(UiSelect, {
    props: { label: "Sort", size: "sm", options, modelValue: "" },
    attrs: { name: "sort", class: "grow" },
  });

  const select = screen.getByRole("combobox", { name: "Sort" });
  expect(select.getAttribute("name")).toBe("sort");
  const wrapper = select.closest("[data-size]") as HTMLElement;
  expect(wrapper.dataset.size).toBe("sm");
  expect(wrapper.classList.contains("grow")).toBe(true);
});
