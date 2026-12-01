import { render, screen } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { defineComponent, h, ref } from "vue";

import UiSegmentedControl, { type Segment } from "./UiSegmentedControl.vue";

type Filter = "all" | "hunting" | "done";

const options: Segment<Filter>[] = [
  { value: "all", label: "All", count: 12 },
  { value: "hunting", label: "Hunting", icon: "search" },
  { value: "done", label: "Done" },
];

/** Renders the control bound to a ref, the way a page uses it with v-model. */
const renderBound = (initial: Filter) => {
  const value = ref<Filter>(initial);
  const Host = defineComponent(
    () => () =>
      h(UiSegmentedControl<Filter>, {
        options,
        label: "Status filter",
        modelValue: value.value,
        "onUpdate:modelValue": (next: Filter) => (value.value = next),
      }),
  );
  render(Host);
  return value;
};

const radio = (name: RegExp) => screen.getByRole("radio", { name });

it("is a named radio group with the selected segment checked", () => {
  renderBound("hunting");

  expect(screen.getByRole("radiogroup", { name: "Status filter" })).toBeTruthy();
  expect(radio(/Hunting/).getAttribute("aria-checked")).toBe("true");
  expect(radio(/All/).getAttribute("aria-checked")).toBe("false");
  expect(radio(/All/).textContent).toContain("12");
});

it("lets Tab land only on the selected segment", () => {
  renderBound("hunting");

  expect(radio(/Hunting/).tabIndex).toBe(0);
  expect(radio(/All/).tabIndex).toBe(-1);
  expect(radio(/Done/).tabIndex).toBe(-1);
});

it("selects on click", async () => {
  const value = renderBound("all");

  await userEvent.click(radio(/Done/));

  expect(value.value).toBe("done");
  expect(radio(/Done/).getAttribute("aria-checked")).toBe("true");
});

it("moves the selection and focus with arrow keys, wrapping at the ends", async () => {
  const value = renderBound("all");
  radio(/All/).focus();

  await userEvent.keyboard("{ArrowRight}");
  expect(value.value).toBe("hunting");
  expect(document.activeElement).toBe(radio(/Hunting/));

  await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
  expect(value.value).toBe("done");

  await userEvent.keyboard("{Home}");
  expect(value.value).toBe("all");

  await userEvent.keyboard("{End}");
  expect(value.value).toBe("done");
});
