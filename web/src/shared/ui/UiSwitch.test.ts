import { render, screen } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import UiSwitch from "./UiSwitch.vue";

it("is a labelled switch that reports changes", async () => {
  const onUpdate = vi.fn();
  render(UiSwitch, {
    props: { label: "Hunt automatically", modelValue: false, "onUpdate:modelValue": onUpdate },
  });

  await userEvent.click(screen.getByRole("switch", { name: "Hunt automatically", checked: false }));

  expect(onUpdate).toHaveBeenCalledWith(true);
});

it("shows its state", () => {
  render(UiSwitch, { props: { label: "Hunt automatically", modelValue: true } });

  expect(screen.getByRole("switch", { name: "Hunt automatically", checked: true })).toBeTruthy();
});

it("does not change when disabled", async () => {
  const onUpdate = vi.fn();
  render(UiSwitch, {
    props: {
      label: "Hunt automatically",
      disabled: true,
      modelValue: false,
      "onUpdate:modelValue": onUpdate,
    },
  });

  await userEvent.click(screen.getByRole("switch", { name: "Hunt automatically" }));

  expect(onUpdate).not.toHaveBeenCalled();
});
