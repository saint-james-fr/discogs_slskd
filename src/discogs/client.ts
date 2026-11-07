// The part of the Discogs collection API this app reads. One response holds 100 releases.
// See https://www.discogs.com/developers#page:user-collection.

export type DiscogsCollectionItem = {
  // The collection instance id. Changes if the record leaves and rejoins the collection, so it is not the release id.
  instance_id: number;
  date_added: string;
  basic_information: {
    id: number;
    title: string;
    year: number;
    thumb: string;
    cover_image: string;
    genres: string[];
    styles: string[];
    artists: { name: string }[];
    labels: { name: string; catno: string }[];
    formats: { name: string; descriptions?: string[] }[];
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

const API_BASE = "https://api.discogs.com";
// Retried once, then reported. A persistent 429 means the minute budget is gone.
const RATE_LIMIT_ATTEMPTS = 2;
const DEFAULT_RATE_LIMIT_WAIT_MS = 60_000;
const USER_AGENT = "discogs-slskd/1.0 +https://github.com/discogs/discogs-slskd";

export type DiscogsClient = {
  fetchCollectionPage: (input: FetchPageInput) => Promise<DiscogsCollectionPage>;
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

  const requestPage = async (url: string): Promise<DiscogsCollectionPage> => {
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
      if (response.ok) return (await response.json()) as DiscogsCollectionPage;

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
      return requestPage(url);
    },
  };
};
