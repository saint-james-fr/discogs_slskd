import { render, screen } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";

import UiFaqItem from "./UiFaqItem.vue";

it("renders a collapsible disclosure item and opens when clicked", async () => {
  render(UiFaqItem, {
    props: { question: "How does ranking work?", tag: "Quality" },
    slots: { default: "<p>Track coverage comes first, then format order.</p>" },
  });

  const summary = screen.getByText("How does ranking work?");
  const details = summary.closest("details");
  expect(details?.open).toBe(false);
  expect(screen.getByText("Quality")).toBeTruthy();

  await userEvent.click(summary);
  expect(details?.open).toBe(true);
});

it("can start open", () => {
  render(UiFaqItem, {
    props: { question: "What is Auto?", open: true },
    slots: { default: "<p>Runs search and download stages automatically.</p>" },
  });

  const details = screen.getByText("What is Auto?").closest("details");
  expect(details?.open).toBe(true);
});
