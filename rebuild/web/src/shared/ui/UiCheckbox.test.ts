import { render, screen } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import UiCheckbox from "./UiCheckbox.vue";
import UiSwitch from "./UiSwitch.vue";

it("is a labelled checkbox that reports toggles", async () => {
  const onUpdate = vi.fn();
  render(UiCheckbox, { props: { label: "A1 Track", modelValue: true, "onUpdate:modelValue": onUpdate } });

  const box = screen.getByRole("checkbox", { name: "A1 Track", checked: true });
  await userEvent.click(box);

  expect(onUpdate).toHaveBeenCalledWith(false);
});

it("keeps a hidden checkbox label for screen readers", () => {
  render(UiCheckbox, { props: { label: "A1 Track", hideLabel: true, modelValue: false } });

  expect(screen.getByRole("checkbox", { name: "A1 Track" })).toBeTruthy();
  expect(screen.getByText("A1 Track").dataset.hidden).toBe("true");
});

it("does not toggle when disabled", async () => {
  const onUpdate = vi.fn();
  render(UiCheckbox, {
    props: { label: "A1 Track", disabled: true, modelValue: false, "onUpdate:modelValue": onUpdate },
  });

  await userEvent.click(screen.getByRole("checkbox", { name: "A1 Track" }));

  expect(onUpdate).not.toHaveBeenCalled();
});

it("is a labelled switch with its state", async () => {
  const onUpdate = vi.fn();
  render(UiSwitch, {
    props: { label: "Hunt automatically", modelValue: false, "onUpdate:modelValue": onUpdate },
  });

  await userEvent.click(screen.getByRole("switch", { name: "Hunt automatically", checked: false }));

  expect(onUpdate).toHaveBeenCalledWith(true);
});
