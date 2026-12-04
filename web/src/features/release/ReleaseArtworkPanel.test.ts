import { VueQueryPlugin } from "@tanstack/vue-query";
import { cleanup, render, screen } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { createQueryClient } from "@/app/queries";
import { mockCommands } from "@/shared/ipc/testing";
import type { ScanReleaseArtworkDto } from "@/shared/ipc";

import ReleaseArtworkPanel from "./ReleaseArtworkPanel.vue";

const scan: ScanReleaseArtworkDto = {
  variants: [
    {
      fingerprint: "a",
      thumbBase64: "YQ==",
      previewBase64: "YQ==",
      mime: "image/jpeg",
      width: 480,
      height: 480,
      sources: ["embedded"],
      positions: ["A1", "A2"],
    },
    {
      fingerprint: "b",
      thumbBase64: "Yg==",
      previewBase64: "Yg==",
      mime: "image/jpeg",
      width: 480,
      height: 480,
      sources: ["cover_jpg"],
      positions: [],
    },
  ],
  scannedTracks: 2,
  totalTracks: 2,
  catalogCoverUrl: "https://i.discogs.com/example.jpg",
  settled: false,
};

afterEach(() => {
  cleanup();
});

const renderPanel = (overrides?: { scan?: ScanReleaseArtworkDto | undefined; loading?: boolean }) => {
  const queryClient = createQueryClient();
  mockCommands({
    applyDiscogsCoverArt: vi.fn(() => ({ embedded: 2, written: 0, skipped: 0, failed: 0 })),
    applyOnDiskArtworkVariant: vi.fn(() => ({ embedded: 2, written: 0, skipped: 0, failed: 0 })),
  });
  const loading = overrides?.loading ?? false;
  const scanValue = overrides !== undefined && "scan" in overrides ? overrides.scan : scan;
  return render(ReleaseArtworkPanel, {
    props: { releaseId: 7, scan: scanValue, loading },
    global: { plugins: [[VueQueryPlugin, { queryClient }]] },
  });
};

it("shows loading status and skeleton while the scan runs", () => {
  renderPanel({ loading: true, scan: undefined });
  expect(screen.getByText("Reading cover art from filed tracks…")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Cover art" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Discogs" })).toBeNull();
});

it("shows an aligned summary when the scan is settled", () => {
  renderPanel({
    scan: { ...scan, variants: scan.variants.slice(0, 1), settled: true },
  });
  expect(screen.getByText(/Filed tracks match the Discogs cover/)).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Discogs" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Use Discogs cover" })).toBeNull();
});

it("shows an empty message when scan finds nothing on either side", () => {
  renderPanel({
    scan: { variants: [], scannedTracks: 1, totalTracks: 1, catalogCoverUrl: null, settled: false },
  });
  expect(screen.getByText(/Nothing to compare yet/)).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Discogs" })).toBeNull();
});

it("shows balanced lanes, hover hint, and thumb selection", async () => {
  const user = userEvent.setup();
  renderPanel();

  expect(screen.getByRole("heading", { name: "Discogs" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: /On your files/ })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Use Discogs cover" })).toBeTruthy();
  expect(screen.getByText("In file tags")).toBeTruthy();
  expect(screen.getByText("cover.jpg")).toBeTruthy();

  const useSelected = screen.getByRole("button", { name: "Use selected cover" });
  expect(useSelected.hasAttribute("disabled")).toBe(true);

  expect(screen.getByText("Tap or hover a thumb to preview.")).toBeTruthy();

  const thumbs = screen.getAllByRole("button", { name: / select for apply$/ });
  const first = thumbs.at(0);
  expect(first).toBeDefined();
  if (!first) {
    return;
  }
  await user.click(first);
  expect(first.getAttribute("aria-pressed")).toBe("true");
  expect(useSelected.hasAttribute("disabled")).toBe(false);
});
