/**
 * Dev-only fixtures for the audit harness that would otherwise keep growing `audit.ts`: the cover-art compare lanes
 * and the Discogs link popover. Kept out of the page fixtures so the harness entry stays under the file-size gate.
 */
import type { MatchDto } from "@/shared/ipc";

/** Two on-disk covers, so the artwork compare lanes have something to judge (and to tap through). */
const artSvg = (fill: string, letter: string) =>
  btoa(
    `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><rect width="400" height="400" fill="${fill}"/><text x="200" y="250" font-size="180" text-anchor="middle" fill="#fff" font-family="sans-serif">${letter}</text></svg>`,
  );

export const extraFixtures = {
  scanReleaseArtwork: () => ({
    variants: [
      {
        fingerprint: "cover-cover-jpg",
        thumbBase64: artSvg("#3b6ea5", "A"),
        previewBase64: artSvg("#3b6ea5", "A"),
        mime: "image/svg+xml",
        width: 1200,
        height: 1200,
        sources: ["cover_jpg" as const],
        positions: ["A1", "A2"],
      },
      {
        fingerprint: "cover-embedded",
        thumbBase64: artSvg("#a5643b", "B"),
        previewBase64: artSvg("#a5643b", "B"),
        mime: "image/svg+xml",
        width: 600,
        height: 600,
        sources: ["embedded" as const],
        positions: ["A3"],
      },
    ],
    scannedTracks: 19,
    totalTracks: 19,
    catalogCoverUrl: null,
    settled: false,
  }),
  applyDiscogsCoverArt: () => ({ embedded: 0, written: 19, skipped: 0, failed: 0 }),
  applyOnDiskArtworkVariant: () => ({ embedded: 19, written: 1, skipped: 0, failed: 0 }),
  // One Discogs match, so the title field's link popover can be judged at phone width.
  searchDiscogs: (): MatchDto[] => [
    {
      discogs: 7,
      artist: "Broadcast",
      title: "Tender Buttons",
      year: 2005,
      label: "Warp Records",
      format: 'Vinyl, 12", EP',
      catalogNumber: "WARP123",
      thumbUrl: null,
    },
  ],
};
