import { render, screen } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import UiTextField from "./UiTextField.vue";

it("is labelled and reports what is typed", async () => {
  const onUpdate = vi.fn();
  render(UiTextField, {
    props: { label: "Discogs token", modelValue: "", "onUpdate:modelValue": onUpdate },
  });

  await userEvent.type(screen.getByLabelText("Discogs token"), "a");

  expect(onUpdate).toHaveBeenLastCalledWith("a");
});

it("keeps a hidden label for screen readers on a search field", () => {
  render(UiTextField, {
    props: { label: "Search library", hideLabel: true, type: "search", modelValue: "" },
  });

  const field = screen.getByRole("searchbox", { name: "Search library" });
  expect(field.getAttribute("type")).toBe("search");
  expect(screen.getByText("Search library").dataset.hidden).toBe("true");
});

it("describes an error and marks the field invalid", () => {
  render(UiTextField, {
    props: { label: "Discogs token", modelValue: "x", error: "That token was refused." },
  });

  const field = screen.getByLabelText("Discogs token");
  expect(field.getAttribute("aria-invalid")).toBe("true");
  const description = document.getElementById(field.getAttribute("aria-describedby") ?? "");
  expect(description?.textContent).toBe("That token was refused.");
});

it("has no error state when there is no error", () => {
  render(UiTextField, { props: { label: "Folder", modelValue: "" } });

  const field = screen.getByLabelText("Folder");
  expect(field.hasAttribute("aria-invalid")).toBe(false);
  expect(field.hasAttribute("aria-describedby")).toBe(false);
});
