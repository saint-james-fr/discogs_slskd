import { render, screen } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { defineComponent, ref } from "vue";
import { expect, it } from "vitest";

import UiMultiSelect from "./UiMultiSelect.vue";

const Harness = defineComponent({
  components: { UiMultiSelect },
  setup() {
    const value = ref<string[]>([]);
    const options = [
      { value: "Electronic", label: "Electronic", detail: "4" },
      { value: "Jazz", label: "Jazz", detail: "2" },
    ];
    return { value, options };
  },
  template: "<UiMultiSelect v-model='value' label='Genre' :options='options' />",
});

it("filters, selects several, and removes one", async () => {
  render(Harness);

  const combo = screen.getByRole("combobox", { name: "Genre" });
  await userEvent.click(combo);
  await userEvent.type(combo, "jaz");
  expect(screen.queryByRole("option", { name: /Electronic/ })).toBeNull();
  await userEvent.click(screen.getByRole("option", { name: /Jazz/ }));

  await userEvent.clear(combo);
  await userEvent.type(combo, "elec");
  await userEvent.click(screen.getByRole("option", { name: /Electronic/ }));
  expect(screen.getByRole("option", { name: /Jazz/ }).getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("option", { name: /Electronic/ }).getAttribute("aria-selected")).toBe("true");

  await userEvent.click(screen.getByRole("button", { name: "Remove Jazz" }));
  expect(screen.queryByRole("button", { name: "Remove Jazz" })).toBeNull();
  expect(screen.getByRole("button", { name: "Remove Electronic" })).toBeTruthy();
});
