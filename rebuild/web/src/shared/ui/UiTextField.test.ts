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
  expect(screen.getByText("Search library").classList.contains("visually-hidden")).toBe(true);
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

it("passes input attributes to the input and placement to the wrapper", () => {
  render(UiTextField, {
    props: {
      label: "Discogs token",
      type: "password",
      size: "sm",
      placeholder: "Paste it here",
      modelValue: "",
    },
    attrs: { autocomplete: "off", spellcheck: "false", class: "grow" },
  });

  const field = screen.getByLabelText("Discogs token");
  expect(field.getAttribute("type")).toBe("password");
  expect(field.getAttribute("placeholder")).toBe("Paste it here");
  expect(field.getAttribute("autocomplete")).toBe("off");
  expect(field.getAttribute("spellcheck")).toBe("false");
  expect(field.classList.contains("grow")).toBe(false);
  const wrapper = field.closest("[data-size]") as HTMLElement;
  expect(wrapper.dataset.size).toBe("sm");
  expect(wrapper.classList.contains("grow")).toBe(true);
});

it("draws a leading glyph that says what a text field is for", () => {
  render(UiTextField, {
    props: { label: "Artist", icon: "user", modelValue: "" },
  });

  const field = screen.getByLabelText("Artist");
  expect(field.getAttribute("data-leading")).toBe("true");
  expect(field.parentElement?.querySelector("svg")).not.toBeNull();
});
