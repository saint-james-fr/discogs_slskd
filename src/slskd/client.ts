import type {
  EnqueueBatchRequest,
  EnqueueBatchResponse,
  SlskdBatch,
  SlskdSearchResponse,
  SlskdSearchState,
  SlskdServer,
} from "./types.ts";

export class SlskdError extends Error {
  status: number | null;

  constructor(message: string, status: number | null) {
    super(message);
    this.status = status;
  }
}

export type StartSearchInput = {
  id: string;
  searchText: string;
  searchTimeoutMs: number;
  responseLimit: number;
  fileLimit: number;
};

export type SlskdClient = {
  startSearch: (input: StartSearchInput) => Promise<void>;
  getSearch: (id: string) => Promise<SlskdSearchState>;
  getResponses: (id: string) => Promise<SlskdSearchResponse[]>;
  // Stops a search that is still running. slskd returns no responses for a search that has not stopped yet.
  stopSearch: (id: string) => Promise<void>;
  deleteSearch: (id: string) => Promise<void>;
  enqueueBatch: (request: EnqueueBatchRequest) => Promise<EnqueueBatchResponse>;
  getBatch: (id: string) => Promise<SlskdBatch>;
  cancelTransfer: (username: string, transferId: string) => Promise<void>;
  // The link check. Throws when slskd is unreachable or answers an error.
  getServer: () => Promise<SlskdServer>;
};

export type SlskdClientOptions = {
  baseUrl: string;
  apiKey: string;
  requestTimeoutMs?: number;
  rateLimitBackoffMs?: number;
};

const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
// slskd answers 429 when it is busy with searches. Starting a search is retried a few times.
const START_SEARCH_ATTEMPTS = 4;
const DEFAULT_RATE_LIMIT_BACKOFF_MS = 2_000;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export const createSlskdClient = (options: SlskdClientOptions): SlskdClient => {
  const apiBase = `${options.baseUrl.replace(/\/$/, "")}/api/v0`;
  const timeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const rateLimitBackoffMs = options.rateLimitBackoffMs ?? DEFAULT_RATE_LIMIT_BACKOFF_MS;

  const send = async (method: string, path: string, body?: unknown): Promise<Response> => {
    const response = await fetch(`${apiBase}${path}`, {
      method,
      headers: {
        "X-API-Key": options.apiKey,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      const detail = (await response.text().catch(() => "")).slice(0, 200).trim();
      const suffix = detail === "" ? "" : `: ${detail}`;
      throw new SlskdError(
        `slskd ${method} ${path} failed with HTTP ${response.status}${suffix}`,
        response.status,
      );
    }
    return response;
  };

  return {
    startSearch: async (input) => {
      const body = {
        id: input.id,
        searchText: input.searchText,
        // slskd 0.26.1 reads searchTimeout as milliseconds, although its docs say seconds (slskd/slskd#1820).
        // Seconds ended every search in about 15 ms, before any peer answered. The app's own deadline still bounds each search.
        searchTimeout: input.searchTimeoutMs,
        responseLimit: input.responseLimit,
        fileLimit: input.fileLimit,
        filterResponses: false,
      };
      for (let attempt = 1; ; attempt += 1) {
        try {
          await send("POST", "/searches", body);
          return;
        } catch (error) {
          const isRateLimited = error instanceof SlskdError && error.status === 429;
          if (!isRateLimited || attempt >= START_SEARCH_ATTEMPTS) throw error;
          await sleep(rateLimitBackoffMs * attempt);
        }
      }
    },
    getSearch: async (id) => (await send("GET", `/searches/${id}`)).json() as Promise<SlskdSearchState>,
    getResponses: async (id) =>
      (await send("GET", `/searches/${id}/responses`)).json() as Promise<SlskdSearchResponse[]>,
    stopSearch: async (id) => {
      await send("PUT", `/searches/${id}`);
    },
    deleteSearch: async (id) => {
      await send("DELETE", `/searches/${id}`);
    },
    enqueueBatch: async (request) =>
      (await send("POST", "/transfers/downloads/batches", request)).json() as Promise<EnqueueBatchResponse>,
    getBatch: async (id) =>
      (await send("GET", `/transfers/downloads/batches/${id}`)).json() as Promise<SlskdBatch>,
    cancelTransfer: async (username, transferId) => {
      await send("DELETE", `/transfers/downloads/${encodeURIComponent(username)}/${encodeURIComponent(transferId)}`);
    },
    getServer: async () => (await send("GET", "/server")).json() as Promise<SlskdServer>,
  };
};
