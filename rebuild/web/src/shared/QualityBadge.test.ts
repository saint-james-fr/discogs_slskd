import { render, screen } from "@testing-library/vue";
import { expect, it } from "vitest";

import QualityBadge from "./QualityBadge.vue";

it("is green above the floor and does not repeat the floor in its name", () => {
  render(QualityBadge, { props: { tier: "flac", band: "above" } });
  const badge = screen.getByText("FLAC");
  expect(badge.getAttribute("data-band")).toBe("above");
  expect(badge.getAttribute("aria-label")).toBeNull();
});

it("is yellow at the floor", () => {
  render(QualityBadge, { props: { tier: "flac", band: "at" } });
  const badge = screen.getByText("FLAC");
  expect(badge.getAttribute("data-band")).toBe("at");
  expect(badge.getAttribute("aria-label")).toBe("FLAC, at your quality floor");
});

it("is orange below the floor and carries a mark", () => {
  render(QualityBadge, { props: { tier: "mp3_320", band: "below" } });
  const badge = screen.getByText("MP3 320");
  expect(badge.getAttribute("data-band")).toBe("below");
  expect(badge.getAttribute("aria-label")).toBe("MP3 320, below your quality floor");
  expect(badge.querySelector(".floor-icon")).not.toBeNull();
});

it("keeps a file's detail while using the band's color", () => {
  render(QualityBadge, { props: { tier: "wav", band: "above", label: "WAV 24/48" } });
  expect(screen.getByText("WAV 24/48").getAttribute("data-band")).toBe("above");
});
