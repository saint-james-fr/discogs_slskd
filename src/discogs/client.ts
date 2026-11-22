// The part of the Discogs collection API this app reads. One response holds 100 releases.
// See https://www.discogs.com/developers#page:user-collection.

// One user-defined collection field on a copy. Discogs creates three for every account: 1 media condition,
// 2 sleeve condition, 3 notes.
export type DiscogsNote = { field_id: number; value: string };

export type DiscogsCollectionItem = {
  // The collection instance id. Changes if the record leaves and rejoins the collection, so it is not the release id.
  instance_id: number;
  date_added: string;
  // 0 when the copy has no rating.
  rating: number;
  // The folder the copy sits in. The name is only on the folders endpoint.
  folder_id: number;
  notes?: DiscogsNote[];
  basic_information: {
    id: number;
    title: string;
    year: number;
    thumb: string;
    cover_image: string;
    genres: string[];
    styles: string[];
    // "join" is the text Discogs writes between two artists: ",", "&", "Feat.".
    artists: { name: string; join?: string }[];
    labels: { name: string; catno: string }[];
    // qty is a string ("2" for a double LP) and is absent on a single.
    formats: { name: string; qty?: string; descriptions?: string[] }[];
  };
};

export type DiscogsCollectionPage = {
  pagination: {
    page: number;
    pages: number;
    per_page: number;
    items: number;
  };
  releases: DiscogsCollectionItem[];
};

// GET /users/{username}/wants. Same basic_information as a collection item. A want carries no folder, and its
// rating and notes come back as empty rather than absent, so the shared type keeps them but the mapper must never
// read them as if the user had set them.
export type DiscogsWantItem = DiscogsCollectionItem;

export type DiscogsWantPage = {
  pagination: DiscogsCollectionPage["pagination"];
  wants: DiscogsWantItem[];
};

export class DiscogsError extends Error {
  // The HTTP status, so a caller can tell a rate limit from a bad token.
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "DiscogsError";
  }
}

export type DiscogsClientOptions = {
  username: string;
  token: string;
  // Injected so tests do not sleep and do not reach the network.
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  // Politeness delay between page requests. Discogs allows 60 authenticated requests a minute.
  requestIntervalMs?: number;
};

export type CollectionSort = "added" | "artist" | "title" | "year";

export type FetchPageInput = {
  page: number;
  perPage?: number;
  sort?: CollectionSort;
  sortOrder?: "asc" | "desc";
};

// GET /releases/{id}. The tracklist is what the resolution modal needs; the rest names a release a manual search
// adds to the collection, so that row looks exactly like a synced one.
export type DiscogsArtistRef = { name: string; join?: string };
export type DiscogsLabelRef = { name: string; catno: string };
export type DiscogsFormatRef = { name: string; qty?: string; descriptions?: string[] };
// uri is the full image and uri150 its thumbnail.
export type DiscogsImage = { uri: string; uri150: string };

export type DiscogsRelease = {
  id: number;
  // Present on every real answer. Optional because a caller that only reads the tracklist need not carry it.
  title?: string;
  year?: number;
  artists?: DiscogsArtistRef[];
  labels?: DiscogsLabelRef[];
  formats?: DiscogsFormatRef[];
  genres?: string[];
  styles?: string[];
  images?: DiscogsImage[];
  tracklist: {
    // "track" for a track, "heading" for a section title, "index" for a grouped entry.
    type_: string;
    position: string;
    title: string;
    duration: string;
    // Present on an "index" entry that groups real tracks (a suite, a continuous mix).
    sub_tracks?: { position: string; title: string; duration?: string }[];
  }[];
  // The master most releases belong to: one record, every pressing of it. Absent on a release filed outside one.
  master_id?: number;
};

// A row of GET /database/search, reduced to what the manual search page reads. Its year is text, and its title
// arrives as "Artist - Title".
export type DiscogsSearchRaw = {
  id: number;
  type?: string;
  title?: string;
  year?: string;
  label?: string[];
  format?: string[];
  catno?: string;
  thumb?: string;
  cover_image?: string;
  uri?: string;
};

const API_BASE = "https://api.discogs.com";
// Retried once, then reported. A persistent 429 means the minute budget is gone.
const RATE_LIMIT_ATTEMPTS = 2;
const DEFAULT_RATE_LIMIT_WAIT_MS = 60_000;
const USER_AGENT = "darksoulseek/1.0";
// A popular record has hundreds of pressings and the first few share the tracklist; 25 is one page and enough.
const MASTER_VERSIONS_PER_PAGE = 25;

// A collection folder. Id 1 is "Uncategorized", 0 is the virtual "All" folder.
export type DiscogsFolder = { id: number; name: string };

// A user-defined collection field (media condition, sleeve condition, notes). Every copy can hold a value.
export type DiscogsCollectionField = { id: number; name: string };

export type DiscogsClient = {
  fetchCollectionPage: (input: FetchPageInput) => Promise<DiscogsCollectionPage>;
  // The user's wantlist. Same paging and sorting as the collection, one page of 100 at a time.
  fetchWantlistPage: (input: FetchPageInput) => Promise<DiscogsWantPage>;
  // One request, for the folder names: a collection item only carries its folder_id.
  fetchFolders: () => Promise<DiscogsFolder[]>;
  // One request, for which custom field holds conditions and which holds notes.
  fetchFields: () => Promise<DiscogsCollectionField[]>;
  // One release, for its tracklist. The collection endpoint does not carry tracklists, so this is one
  // request per release and only worth it when a candidate choice is genuinely open.
  fetchRelease: (releaseId: number) => Promise<DiscogsRelease>;
  // The other pressings of a master, each with its own tracklist, for a release whose stored titles say nothing.
  // Capped: a popular record has hundreds of pressings and the first handful hold the same tracks.
  fetchMasterVersions: (masterId: number, excludeReleaseId?: number) => Promise<DiscogsRelease[]>;
  // The public database, not the user's collection: how a manual search names a release they do not own.
  searchReleases: (query: string, limit?: number) => Promise<DiscogsSearchRaw[]>;
};

const rateLimitWaitMs = (response: Response): number => {
  const header = response.headers.get("retry-after");
  if (header === null) return DEFAULT_RATE_LIMIT_WAIT_MS;
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : DEFAULT_RATE_LIMIT_WAIT_MS;
};

export const createDiscogsClient = (options: DiscogsClientOptions): DiscogsClient => {
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const requestIntervalMs = options.requestIntervalMs ?? 1000;
  // The wait applies between requests, so the first page is not delayed.
  let hasRequested = false;

  // One request, shared by every JSON endpoint. Rate limited and retried on 429, like the collection pages.
  const requestJson = async <T>(url: string): Promise<T> => {
    if (hasRequested && requestIntervalMs > 0) await sleep(requestIntervalMs);
    hasRequested = true;

    for (let attempt = 1; ; attempt += 1) {
      const response = await fetchImpl(url, {
        headers: {
          Authorization: `Discogs token=${options.token}`,
          "User-Agent": USER_AGENT,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(30_000),
      });
      if (response.ok) return (await response.json()) as T;

      const detail = (await response.text().catch(() => "")).slice(0, 200).trim();
      const suffix = detail === "" ? "" : `: ${detail}`;
      if (response.status === 429 && attempt < RATE_LIMIT_ATTEMPTS) {
        await sleep(rateLimitWaitMs(response));
        continue;
      }
      throw new DiscogsError(`Discogs GET ${url} failed with HTTP ${response.status}${suffix}`, response.status);
    }
  };

  return {
    fetchCollectionPage: async (input) => {
      const perPage = input.perPage ?? 100;
      const params = new URLSearchParams({
        per_page: String(perPage),
        page: String(input.page),
        sort: input.sort ?? "added",
        sort_order: input.sortOrder ?? "desc",
      });
      const url = `${API_BASE}/users/${encodeURIComponent(options.username)}/collection/folders/0/releases?${params}`;
      return requestJson<DiscogsCollectionPage>(url);
    },
    fetchWantlistPage: async (input) => {
      const perPage = input.perPage ?? 100;
      const params = new URLSearchParams({
        per_page: String(perPage),
        page: String(input.page),
        sort: input.sort ?? "added",
        sort_order: input.sortOrder ?? "desc",
      });
      const url = `${API_BASE}/users/${encodeURIComponent(options.username)}/wants?${params}`;
      return requestJson<DiscogsWantPage>(url);
    },
    fetchRelease: (releaseId) => requestJson<DiscogsRelease>(`${API_BASE}/releases/${releaseId}`),
    // The master's pressings, one capped page in Discogs' own order. A version entry carries no tracklist, so each
    // one that could name the tracks is fetched on its own; the caller stops at the first that matches.
    fetchMasterVersions: async (masterId, excludeReleaseId) => {
      const listed = await requestJson<{ versions?: { id: number }[] }>(
        `${API_BASE}/masters/${masterId}/versions?per_page=${MASTER_VERSIONS_PER_PAGE}&page=1`,
      );
      const ids = (listed.versions ?? []).map((version) => version.id).filter((id) => id !== excludeReleaseId);
      const releases: DiscogsRelease[] = [];
      for (const id of ids) releases.push(await requestJson<DiscogsRelease>(`${API_BASE}/releases/${id}`));
      return releases;
    },
    searchReleases: async (query, limit = 10) => {
      const params = new URLSearchParams({ q: query, type: "release", per_page: String(limit) });
      const response = await requestJson<{ results?: DiscogsSearchRaw[] }>(`${API_BASE}/database/search?${params}`);
      return response.results ?? [];
    },
    fetchFolders: async () => {
      const url = `${API_BASE}/users/${encodeURIComponent(options.username)}/collection/folders`;
      const response = await requestJson<{ folders: DiscogsFolder[] }>(url);
      return response.folders;
    },
    fetchFields: async () => {
      const url = `${API_BASE}/users/${encodeURIComponent(options.username)}/collection/fields`;
      const response = await requestJson<{ fields: DiscogsCollectionField[] }>(url);
      return response.fields;
    },
  };
};
