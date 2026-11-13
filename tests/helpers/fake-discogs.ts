import type { DiscogsClient, DiscogsCollectionPage, DiscogsRelease } from "../../src/discogs/client.ts";

export type DiscogsTracklistEntry = DiscogsRelease["tracklist"][number];

const defaultAlbumTracklist = (): DiscogsTracklistEntry[] =>
  ["One", "Two", "Three"].map((title, index) => ({
    type_: "track",
    position: String(index + 1),
    title,
    duration: "4:00",
  }));

export type FakeDiscogsOptions = {
  tracklists?: ReadonlyMap<number, DiscogsTracklistEntry[]>;
};

// Injected DiscogsClient for integration tests — no network, records fetchRelease calls.
export const createFakeDiscogsClient = (options: FakeDiscogsOptions = {}): DiscogsClient & { fetchReleaseCalls: number[] } => {
  const tracklists = options.tracklists ?? new Map<number, DiscogsTracklistEntry[]>();
  const fetchReleaseCalls: number[] = [];
  const client: DiscogsClient & { fetchReleaseCalls: number[] } = {
    fetchReleaseCalls,
    fetchCollectionPage: async () => {
      throw new Error("fake discogs: fetchCollectionPage not configured");
    },
    fetchFolders: async () => [],
    fetchFields: async () => [],
    fetchRelease: async (releaseId) => {
      fetchReleaseCalls.push(releaseId);
      return {
        id: releaseId,
        tracklist: tracklists.get(releaseId) ?? defaultAlbumTracklist(),
      };
    },
    searchReleases: async () => [],
  };
  return client;
};

export const emptyCollectionPage = (): DiscogsCollectionPage => ({
  pagination: { page: 1, pages: 1, per_page: 100, items: 0 },
  releases: [],
});
