import type {
  DiscogsClient,
  DiscogsCollectionPage,
  DiscogsRelease,
  DiscogsWantItem,
  DiscogsWantPage,
} from "../../src/discogs/client.ts";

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
  // The wantlist, one array per page. A page past the end answers empty, so a fake walk always terminates.
  wantlistPages?: readonly (readonly DiscogsWantItem[])[];
};

// Injected DiscogsClient for integration tests — no network, records fetchRelease calls.
export const createFakeDiscogsClient = (options: FakeDiscogsOptions = {}): DiscogsClient & { fetchReleaseCalls: number[] } => {
  const tracklists = options.tracklists ?? new Map<number, DiscogsTracklistEntry[]>();
  const wantlistPages = options.wantlistPages ?? [];
  const fetchReleaseCalls: number[] = [];
  const client: DiscogsClient & { fetchReleaseCalls: number[] } = {
    fetchReleaseCalls,
    fetchCollectionPage: async () => {
      throw new Error("fake discogs: fetchCollectionPage not configured");
    },
    fetchWantlistPage: async (input): Promise<DiscogsWantPage> => ({
      pagination: { page: input.page, pages: Math.max(wantlistPages.length, 1), per_page: 100, items: 0 },
      wants: [...(wantlistPages[input.page - 1] ?? [])],
    }),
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

// A wantlist item as the API sends it: basic_information plus the date the user wanted it.
export const wantItem = (releaseId: number, artist: string, title: string, dateAdded: string): DiscogsWantItem => ({
  instance_id: releaseId,
  date_added: dateAdded,
  rating: 0,
  folder_id: 0,
  basic_information: {
    id: releaseId,
    title,
    year: 2003,
    thumb: "",
    cover_image: "",
    genres: ["Electronic"],
    styles: ["Deep House"],
    artists: [{ name: artist }],
    labels: [{ name: "Label", catno: `CAT-${releaseId}` }],
    formats: [{ name: "Vinyl" }],
  },
});
