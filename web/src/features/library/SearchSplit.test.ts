import { render, screen } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { defineComponent, h, ref } from "vue";

import SearchSplit from "./SearchSplit.vue";

const letterOptions = [
  { value: "", label: "Any letter" },
  { value: "B", label: "B" },
];

const renderBound = (letter: string, text: string) => {
  const boundLetter = ref(letter);
  const boundText = ref(text);
  const Host = defineComponent(
    () => () =>
      h(SearchSplit, {
        letterOptions,
        letterLabel: "First letter",
        letter: boundLetter.value,
        text: boundText.value,
        "onUpdate:letter": (next: string) => (boundLetter.value = next),
        "onUpdate:text": (next: string) => (boundText.value = next),
      }),
  );
  render(Host);
  return { letter: boundLetter, text: boundText };
};

/** The A–Z jump and the words are one control in one box, but two fields to a screen reader: each says its own name. */
it("is a search field with the letter jump in front of it, both named", () => {
  renderBound("B", "tender");

  expect(screen.getByRole("combobox", { name: "First letter" })).toBeTruthy();
  expect(screen.getByRole<HTMLInputElement>("searchbox", { name: "Search artists and titles" }).value).toBe(
    "tender",
  );
});

it("reports a letter or words the user picks", async () => {
  const bound = renderBound("", "");

  await userEvent.selectOptions(screen.getByRole("combobox", { name: "First letter" }), "B");
  await userEvent.type(screen.getByRole("searchbox", { name: "Search artists and titles" }), "ha");

  expect(bound.letter.value).toBe("B");
  expect(bound.text.value).toBe("ha");
});
