import { render, screen } from "@testing-library/vue";
import { expect, it } from "vitest";

import UiTrackBar from "./UiTrackBar.vue";

it("is one labelled image whose segments take the share of the album's tracks", () => {
  const { container } = render(UiTrackBar, {
    props: {
      segments: [
        { tone: "filed", value: 3 },
        { tone: "found", value: 2 },
        { tone: "downloading", value: 1 },
        { tone: "remaining", value: 4 },
        { tone: "found", value: 0 },
      ],
      total: 10,
      label: "Track progress",
      legend: [
        { tone: "filed", value: 3, label: "Filed" },
        { tone: "found", value: 2, label: "Found" },
        { tone: "downloading", value: 1, label: "Downloading" },
        { tone: "remaining", value: 4, label: "To find" },
      ],
    },
  });

  expect(screen.getByRole("img", { name: "Track progress" })).toBeTruthy();
  const segments = Array.from(container.querySelectorAll<HTMLElement>(".segment"));
  expect(segments.map((segment) => segment.dataset.tone)).toEqual([
    "filed",
    "found",
    "downloading",
    "remaining",
  ]);
  expect(segments.map((segment) => segment.style.width)).toEqual(["30%", "20%", "10%", "40%"]);
});

it("says each category as a swatch, a count and a short name in the hover legend", () => {
  const { container } = render(UiTrackBar, {
    props: {
      segments: [{ tone: "filed", value: 3 }],
      total: 6,
      label: "3 tracks filed, 3 tracks to find",
      legend: [
        { tone: "filed", value: 3, label: "Filed" },
        { tone: "remaining", value: 3, label: "To find" },
      ],
    },
  });

  expect(screen.getByRole("tooltip", { hidden: true })).toBeTruthy();
  const rows = Array.from(container.querySelectorAll<HTMLElement>(".legend-row"));
  expect(rows.map((row) => row.textContent)).toEqual(["3Filed", "3To find"]);
  expect(rows.map((row) => row.querySelector(".swatch")?.getAttribute("data-tone"))).toEqual([
    "filed",
    "remaining",
  ]);
});

it("keeps the quiet rail when there is no legend to show", () => {
  const { container } = render(UiTrackBar, {
    props: { segments: [], total: 3, label: "Never hunted", legend: [] },
  });

  expect(container.querySelectorAll(".segment")).toHaveLength(0);
  expect(container.querySelector(".track-bar")?.getAttribute("data-empty")).toBe("");
  expect(container.querySelector(".legend")).toBeNull();
  expect(screen.queryByRole("tooltip", { hidden: true })).toBeNull();
});
