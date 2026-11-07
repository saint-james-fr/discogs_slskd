import type { SearchQueueSummary } from "../../src/batches/batch-runner.ts";
import type { ActiveDownload } from "../../src/downloads/active-downloads.ts";
import type { ReleaseStatus } from "../../src/db/schema.ts";
import type { DecadeFilter, ListReleasesResult, SortKey } from "../../src/releases/list-releases.ts";
import type { MonitorSnapshot } from "../../src/monitor/monitor-snapshot.ts";
import type { ReleaseDetail } from "../../src/releases/release-detail.ts";
import type { Resolution } from "../../src/search/resolution.ts";
import type { SettingsResponse } from "../../src/app.ts";
import type { CancelResult } from "../../src/downloads/cancel-downloads.ts";
import type { BulkQueueResult, RetryResult } from "../../src/downloads/bulk-downloads.ts";
import type { RemoveFromSearchResult } from "../../src/search/remove-from-search.ts";
import type { MatchSettings } from "../../src/settings/match-settings.ts";
import type { AutoRetrySettings } from "../../src/settings/auto-retry-settings.ts";
import type { PageSize } from "../../src/settings/page-size.ts";

export type AppConfigResponse = {
  batchSize: number;
  searchConcurrency: number;
  pageSize: PageSize;
  // True when DISCOGS_USERNAME and DISCOGS_TOKEN are set, so a tracklist can be fetched on demand.
  discogsConfigured: boolean;
};

export type ReleasesQuery = {
  status?: ReleaseStatus;
  statuses?: ReleaseStatus[];
  q?: string;
  decades?: DecadeFilter[];
  genres?: string[];
  styles?: string[];
  letter?: string;
  sort?: SortKey;
  limit: number;
  offset: number;
};

const toQueryString = (query: ReleasesQuery): string => {
  const params = new URLSearchParams();
  if (query.status !== undefined) params.set("status", query.status);
  if (query.statuses !== undefined && query.statuses.length > 0) params.set("statuses", query.statuses.join(","));
  if (query.q !== undefined) params.set("q", query.q);
  if (query.decades !== undefined && query.decades.length > 0) {
    params.set("decades", query.decades.join(","));
  }
  if (query.genres !== undefined && query.genres.length > 0) {
    // Repeated params, so a genre whose name contains a comma survives.
    for (const genre of query.genres) params.append("genres", genre);
  }
  if (query.styles !== undefined && query.styles.length > 0) {
    for (const style of query.styles) params.append("styles", style);
  }
  if (query.letter !== undefined) params.set("letter", query.letter);
  if (query.sort !== undefined) params.set("sort", query.sort);
  params.set("limit", String(query.limit));
  params.set("offset", String(query.offset));
  return params.toString();
};

const getJson = async <T>(url: string): Promise<T> => {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Request to ${url} failed with ${response.status}`);
  }
  return (await response.json()) as T;
};

export type { SearchQueueSummary };

// The active transfer set, from GET /api/downloads.
export const fetchActiveDownloads = (): Promise<ActiveDownload[]> => getJson("/api/downloads");

export type StartBatchResponse = {
  batchId: string;
  accepted: number;
  skipped: { releaseId: number; reason: string }[];
  // Batches that run before this one. 0 means it starts right away.
  batchesAhead: number;
};

export const fetchConfig = (): Promise<AppConfigResponse> => getJson("/api/config");

const postStart = async (url: string, payload: unknown): Promise<StartBatchResponse> => {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = (await response.json()) as { error?: string } & Partial<StartBatchResponse>;
  if (!response.ok) {
    throw new Error(body.error ?? `Request failed with ${response.status}`);
  }
  return body as StartBatchResponse;
};

export const startBatch = (releaseIds: number[]): Promise<StartBatchResponse> =>
  postStart("/api/batches", { releaseIds });

// Queues every release matching the filter. The server resolves the ids, so the browser sends no list (R26).
export type BatchFilter = {
  status?: ReleaseStatus;
  statuses?: ReleaseStatus[];
  q?: string;
  letter?: string;
  decades?: DecadeFilter[];
  genres?: string[];
  styles?: string[];
};

export const startBatchByFilter = (filter: BatchFilter): Promise<StartBatchResponse> =>
  postStart("/api/batches", { filter });

// Searches one release with the terms the user typed.
export const startReleaseSearch = (releaseId: number, query: string): Promise<StartBatchResponse> =>
  postStart(`/api/releases/${releaseId}/search`, { query });

export const fetchSearchQueue = (): Promise<SearchQueueSummary> => getJson("/api/search-queue");

export const fetchMonitor = (): Promise<MonitorSnapshot> => getJson("/api/monitor");

export const fetchReleases = (query: ReleasesQuery): Promise<ListReleasesResult> =>
  getJson(`/api/releases?${toQueryString(query)}`);

export type QueueResponse = {
  queued: number;
  failed: number;
};

export type CancelBatchResponse = { removed: number };

export type QueueRequest = {
  candidateId: number;
  // Omit to queue the whole folder.
  fileIds?: number[];
};

const postJson = async <T>(url: string, body?: unknown): Promise<T> => {
  const response = await fetch(url, {
    method: "POST",
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await response.json()) as T & { error?: string };
  if (!response.ok) {
    throw new Error(data.error ?? `Request to ${url} failed with ${response.status}`);
  }
  return data;
};

export const fetchReleaseDetail = (releaseId: number): Promise<ReleaseDetail> =>
  getJson(`/api/releases/${releaseId}`);

// The candidates side by side with the release tracklist, for the resolution modal. Reads stored data only.
export const fetchResolution = (releaseId: number): Promise<Resolution> =>
  getJson(`/api/releases/${releaseId}/resolution`);

// Fetches the Discogs tracklist once, then answers with the same shape as fetchResolution.
export const fetchTracklist = (releaseId: number): Promise<Resolution> =>
  postJson(`/api/releases/${releaseId}/tracklist`);

export const queueDownload = (releaseId: number, request: QueueRequest): Promise<QueueResponse> =>
  postJson(`/api/releases/${releaseId}/queue`, request);

export const retryDownloads = (releaseId: number): Promise<QueueResponse> =>
  postJson(`/api/releases/${releaseId}/retry`);

export const cancelDownloads = (releaseId: number): Promise<CancelResult> =>
  postJson(`/api/releases/${releaseId}/cancel`);

export const cancelBatch = (batchId: string): Promise<CancelBatchResponse> =>
  postJson(`/api/batches/${batchId}/cancel`);

export const removeFromSearch = (releaseIds: number[]): Promise<RemoveFromSearchResult> =>
  postJson("/api/search/remove", { releaseIds });

export const fetchSettings = (): Promise<SettingsResponse> => getJson("/api/settings");

export const saveSettings = async (
  patch: Partial<MatchSettings> & { pageSize?: PageSize; autoRetry?: Partial<AutoRetrySettings> },
): Promise<SettingsResponse> => {  const response = await fetch("/api/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  const data = (await response.json()) as SettingsResponse & { error?: string };
  if (!response.ok) {
    throw new Error(data.error ?? `Request failed with ${response.status}`);
  }
  return data;
};

export const openLibraryFolder = (): Promise<{ ok: true }> => postJson("/api/library/open");

// Uploads a Discogs collection CSV. The server parses it and answers with the import summary.
export type ImportSummary = {
  importId: number;
  recordsTotal: number;
  duplicateRows: number;
  recordsNew: number;
  recordsUpdated: number;
};

export const uploadCollectionCsv = async (file: File): Promise<ImportSummary> => {
  const response = await fetch("/api/imports", {
    method: "POST",
    headers: { "Content-Type": "text/csv", "x-filename": file.name },
    body: await file.text(),
  });
  const data = (await response.json()) as ImportSummary & { error?: string };
  if (!response.ok) throw new Error(data.error ?? `Import failed with ${response.status}`);
  return data;
};

// Fills genres, styles and covers from Discogs on releases that already exist.
export type DiscogsEnrichSummary = { pages: number; updated: number; unchanged: number; notInDb: number };

export const enrichFromDiscogs = (): Promise<DiscogsEnrichSummary> => postJson("/api/discogs/enrich");

// Adds releases Discogs has and the database does not. Never removes one.
export type DiscogsSyncSummary = { requests: number; inserted: number; updated: number; unchanged: number };

export const syncFromDiscogs = (full = false): Promise<DiscogsSyncSummary> =>
  postJson("/api/discogs/sync", { full });

export const openReleaseFolder = (releaseId: number): Promise<{ ok: true }> =>
  postJson(`/api/releases/${releaseId}/open`);

// Sends the top-ranked candidate of the given releases, or of every release waiting with candidates when no ids are given.
// A release whose candidates disagree on quality and completeness is left in the list and reported in `contested`.
export const queueBestCandidates = (releaseIds?: number[]): Promise<BulkQueueResult> =>
  postJson("/api/downloads/best", releaseIds === undefined ? undefined : { releaseIds });

// Retries each release by its own error: a download error re-queues its failed files, a search error is searched again.
export const retryReleases = (releaseIds: number[]): Promise<RetryResult> => postJson("/api/retry", { releaseIds });
