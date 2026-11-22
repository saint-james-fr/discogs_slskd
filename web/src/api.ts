import type { SearchQueueSummary } from "../../src/batches/batch-runner.ts";
import type { ActiveDownload } from "../../src/downloads/active-downloads.ts";
import type { ReleaseStatus } from "../../src/db/schema.ts";
import type { DecadeFilter, FacetSummaryResult, ListReleasesResult, SelectionFilter, SortKey } from "../../src/releases/list-releases.ts";
import type { InboxCounts, InboxLane, RetryableInboxLane } from "../../src/releases/inbox-lanes.ts";
import type { MonitorSnapshot } from "../../src/monitor/monitor-snapshot.ts";
import type { StatisticsSnapshot } from "../../src/statistics/build-statistics-snapshot.ts";
import type { ReleaseDetail } from "../../src/releases/release-detail.ts";
import type { Resolution } from "../../src/search/resolution.ts";
import type { SettingsResponse } from "../../src/app.ts";
import type { CancelResult } from "../../src/downloads/cancel-downloads.ts";
import type { BulkQueueResult, RetryResult } from "../../src/downloads/bulk-downloads.ts";
import type { RemoveFromSearchResult } from "../../src/search/remove-from-search.ts";
import type { MatchSettings } from "../../src/settings/match-settings.ts";
import type { AutoRetrySettings } from "../../src/settings/auto-retry-settings.ts";
import type { DiskSpaceSettings } from "../../src/settings/disk-space-settings.ts";
import type { DiskSpaceReport } from "../../src/downloads/disk-guard.ts";
import type { AutoHuntSettings } from "../../src/settings/auto-hunt-settings.ts";
import type { GapScoutSnapshot } from "../../src/gap-scout/snapshot.ts";
import type { AutoHuntPhase } from "../../src/auto-hunt/orchestrator.ts";
import type { PageSize } from "../../src/settings/page-size.ts";
import type { QualityTier } from "../../src/search/audio.ts";
import type { SearchMode } from "../../src/search/search-mode.ts";
import type { DiscogsReleaseDetail, DiscogsSuggestion, ManualTarget, RecentManualSearch } from "../../src/search/manual-target.ts";

export type AutoHuntCounts = {
  needSearch: number;
  searching: number;
  needDownload: number;
  transferring: number;
  diskBlocking: boolean;
  pathsBlocking: boolean;
};

export type AutoHuntSnapshot = AutoHuntSettings & {
  counts: AutoHuntCounts;
  scopeTotal: number;
  pausedReason: string | null;
  phase: AutoHuntPhase;
};

export type HealthResponse = {
  ok: boolean;
  startup?: { busy: boolean; message: string };
};

export const fetchHealth = (): Promise<HealthResponse> => getJson("/api/health");

export type AppConfigResponse = {
  batchSize: number;
  searchConcurrency: number;
  pageSize: PageSize;
  // True when DISCOGS_USERNAME and DISCOGS_TOKEN are set, so a tracklist can be fetched on demand.
  discogsConfigured: boolean;
  autoHunt: AutoHuntSnapshot | null;
};

export type ReleasesQuery = {
  status?: ReleaseStatus;
  statuses?: ReleaseStatus[];
  lane?: InboxLane;
  q?: string;
  decades?: DecadeFilter[];
  genres?: string[];
  styles?: string[];
  letter?: string;
  sort?: SortKey;
  limit: number;
  offset: number;
  facets?: boolean;
  huntQueue?: boolean;
  coverage?: "short";
  // Lists the Discogs wantlist instead of the collection. See src/releases/list-releases.ts (scopeClause).
  wantlist?: boolean;
  wantlistTotal?: number;
  // Status counts within the wantlist, for the scope's own tabs and summary.
  wantlistCounts?: Record<ReleaseStatus, number>;
  // Ask the server for the short-album count (a full coverage pass). Sent only when the tab's count can have
  // changed, not on every filter keystroke.
  shortCount?: boolean;
  // A read whose result the caller will throw away unless something changed: the shell's "has anything in this list
  // moved" poll. The server answers with its ETag (304, no body) when nothing has, so a tab sitting on a quiet page
  // costs one conditional request instead of a 100 KB list per few seconds.
  conditional?: boolean;
};

export type { InboxCounts };

export const fetchInboxCounts = (): Promise<InboxCounts> => getJson("/api/inbox/counts");

const toQueryString = (query: ReleasesQuery): string => {
  const params = new URLSearchParams();
  if (query.status !== undefined) params.set("status", query.status);
  if (query.statuses !== undefined && query.statuses.length > 0) params.set("statuses", query.statuses.join(","));
  if (query.lane !== undefined) params.set("lane", query.lane);
  if (query.coverage !== undefined) params.set("coverage", query.coverage);
  if (query.shortCount === true) params.set("shortCount", "1");
  if (query.wantlist === true) params.set("wantlist", "1");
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
  // Always written, true or false, so a read's URL is a complete description of what it asked for. The browser
  // remembers a list's ETag per URL, and a query that omitted its false flags produced the SAME URL as a different
  // read: switching facets off asked for the address that was cached while a narrowed list held it, got its 304,
  // and kept rows nothing had asked for. The server fingerprints its answer by content, so an explicit `0` is free.
  params.set("facets", query.facets === true ? "1" : "0");
  params.set("shortCount", query.shortCount === true ? "1" : "0");
  params.set("huntQueue", query.huntQueue === true ? "1" : "0");
  params.set("wantlist", query.wantlist === true ? "1" : "0");
  params.set("limit", String(query.limit));
  params.set("offset", String(query.offset));
  return params.toString();
};

const getJson = async <T>(url: string): Promise<T> => {
  const response = await fetch(url);
  if (!response.ok) {
    // The server writes these for people ("That release is not in your collection."). Reading the body here keeps
    // that answer instead of throwing "Request to /api/releases/9 failed with 404", which the UI can only flatten.
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `Request to ${url} failed with ${response.status}`);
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

// Searches one release with the terms the user typed. Track mode matches single files by name (per-track gap fill).
export const startReleaseSearch = (
  releaseId: number,
  query: string,
  mode?: SearchMode,
): Promise<StartBatchResponse> =>
  postStart(`/api/releases/${releaseId}/search`, mode === undefined ? { query } : { query, mode });

// What Discogs thinks a typed query names. Read-only: nothing is added until the search runs.
export const lookupDiscogs = (query: string): Promise<{ suggestions: DiscogsSuggestion[] }> =>
  getJson(`/api/manual-search/lookup?q=${encodeURIComponent(query)}`);

// The manual searches that are not in the collection. Nothing else in the app lists them.
export const fetchRecentManualSearches = (): Promise<{ searches: RecentManualSearch[] }> =>
  getJson("/api/manual-search/recent");

// One Discogs release, read only. The left column of the manual search page.
const fetchDiscogsRelease = (discogsReleaseId: number): Promise<DiscogsReleaseDetail> =>
  getJson(`/api/manual-search/discogs/${discogsReleaseId}`);

export type ManualSearchRequest = {
  // Typed words, resolved through Discogs. Empty when a release is picked instead.
  query?: string;
  // A release picked from the Discogs suggestions.
  discogsReleaseId?: number;
  // A release already in the collection.
  releaseId?: number;
  // Release (whole folders) or track (one file). Defaults to release.
  mode?: SearchMode;
};

export type ManualSearchResponse = {
  target: ManualTarget;
  searchText: string;
  mode: SearchMode;
  batchId: string;
  batchesAhead: number;
};

// Runs a manual search. Nothing is added to the collection: a release it does not hold is searched and tracked on a
// row of its own. A refusal carries the target too, so the page can still say which release it was about.
export const startManualSearch = async (
  request: ManualSearchRequest,
): Promise<ManualSearchResponse & { target: ManualTarget }> => {
  const response = await fetch("/api/manual-search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });
  const body = (await response.json()) as Partial<ManualSearchResponse> & { error?: string };
  if (!response.ok) {
    throw Object.assign(new Error(body.error ?? `Request failed with ${response.status}`), { target: body.target });
  }
  return body as ManualSearchResponse;
};

const fetchSearchQueue = (): Promise<SearchQueueSummary> => getJson("/api/search-queue");

export type EnqueueBulkResult = import("../../src/bulk/bulk-work-runner.ts").EnqueueBulkResult;
export type WorkQueueSnapshot = import("../../src/bulk/bulk-work-runner.ts").WorkQueueSnapshot;

export const fetchWorkQueue = (): Promise<WorkQueueSnapshot> => getJson("/api/work-queue");

export type CancelBulkJobResult = import("../../src/bulk/bulk-work-runner.ts").CancelBulkJobResult;

export const cancelBulkJob = (jobId?: string): Promise<CancelBulkJobResult> =>
  postJson("/api/bulk-jobs/cancel", jobId === undefined ? {} : { jobId });

export const fetchMonitor = (): Promise<MonitorSnapshot> => getJson("/api/monitor");

// One activity line, by id. The live event carries only the id, so this is how the shell learns what it said without
// pulling the whole Monitor snapshot.
export type ActivityEntry = {
  id: number;
  at: string;
  level: "info" | "warn" | "error";
  scope: string;
  releaseId: number | null;
  message: string;
  releaseLabel: string | null;
};

export const fetchActivityEntry = async (id: number): Promise<ActivityEntry | null> => {
  try {
    return await getJson(`/api/activity/${id}`);
  } catch {
    // A trimmed log entry is not an error worth showing: the toast is a nicety.
    return null;
  }
};

// --- diagnostics -----------------------------------------------------------------------------------------------

export type CheckStatus = "ok" | "warn" | "fail" | "skipped" | "idle";

export type DoctorCheck = {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
  evidence: Record<string, unknown>;
  durationMs: number;
};

export type DoctorReport = {
  generatedAt: string;
  appVersion: string;
  platform: string;
  nodeVersion: string;
  checks: DoctorCheck[];
  overall: CheckStatus;
};

export const fetchDoctor = (): Promise<DoctorReport> => getJson("/api/doctor");

// The full integrity scan: ~390 ms on a 25 MB database, which is why it is a separate click.
export const fetchDoctorIntegrity = (): Promise<DoctorCheck> => getJson("/api/doctor/integrity");

// The zip the user emails. Returned as a Blob so the browser can save it without a second round trip.
export const fetchDoctorBundle = async (note: string): Promise<{ filename: string; blob: Blob }> => {
  const response = await fetch("/api/doctor/bundle", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ note }),
  });
  if (!response.ok) throw new Error(`The report could not be built (HTTP ${response.status}).`);
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const match = /filename="([^"]+)"/.exec(disposition);
  return {
    filename: match?.[1] ?? "darksoulseek-diagnostics.zip",
    blob: await response.blob(),
  };
};

export type RecoverStuckSearchesResult = {
  interruptedSearches: number;
  resetSearching: number;
  markedFailed: number;
  affectedReleaseIds: number[];
};

export const recoverStuckSearches = (): Promise<RecoverStuckSearchesResult> =>
  postJson("/api/maintenance/recover-stuck-searches");

export type { PendingWorkSnapshot } from "../../src/maintenance/pending-work.ts";
export type { CancelAllDownloadsResult } from "../../src/downloads/cancel-all-downloads.ts";
export type { StopAutomationResult } from "../../src/maintenance/stop-automation.ts";

export const fetchPendingWork = () =>
  getJson<import("../../src/maintenance/pending-work.ts").PendingWorkSnapshot>("/api/maintenance/pending-work");

export const clearSearchQueue = () =>
  postJson<import("../../src/batches/batch-runner.ts").FlushSearchQueueResult>("/api/maintenance/clear-search-queue");

export const cancelAllDownloads = () =>
  postJson<import("../../src/downloads/cancel-all-downloads.ts").CancelAllDownloadsResult>(
    "/api/maintenance/cancel-all-downloads",
  );

export const stopAutomation = (body: { cancelDownloads?: boolean }) =>
  postJson<import("../../src/maintenance/stop-automation.ts").StopAutomationResult>(
    "/api/maintenance/stop-automation",
    body,
  );

export const fetchStatistics = (): Promise<StatisticsSnapshot> => getJson("/api/statistics");

export const fetchReleases = (query: ReleasesQuery): Promise<ListReleasesResult> =>
  getJson(`/api/releases?${toQueryString(query)}`);

// ETags already seen, per URL, so a conditional read can ask "has this changed since the copy I have?".
// Bounded: list URLs carry filters and pages, and a session only revisits a handful of them.
const etags = new Map<string, string>();
// The body that tag belongs to, per URL. A 304 says "the copy you have is still right", so a caller that has since
// dropped its copy (the list was emptied by a filter, then the filter was cleared) must be able to restore THIS one
// rather than be left with nothing: that is how a cleared search used to leave "0 matching" on a full collection.
const bodies = new Map<string, ListReleasesResult>();
const ETAG_LIMIT = 200;

const remember = (url: string, etag: string | null, value: ListReleasesResult): void => {
  if (etag !== null) {
    etags.delete(url);
    etags.set(url, etag);
    if (etags.size > ETAG_LIMIT) etags.delete(etags.keys().next().value as string);
  }
  bodies.delete(url);
  bodies.set(url, value);
  if (bodies.size > ETAG_LIMIT) bodies.delete(bodies.keys().next().value as string);
};

export type ConditionalResult<T> = { changed: true; value: T } | { changed: false };

// The same read, skipped when the server says the list has not changed. A 304 carries no body, so a tab idling on a
// quiet page costs a header exchange instead of the full payload; the caller keeps what it already shows.
export const fetchReleasesIfChanged = async (query: ReleasesQuery): Promise<ConditionalResult<ListReleasesResult>> => {
  const url = `/api/releases?${toQueryString(query)}`;
  const known = etags.get(url);
  if (known === undefined) return readFull(url);
  const response = await fetch(url, { headers: { "If-None-Match": known } });
  if (response.status === 304) {
    const remembered = bodies.get(url);
    // A tag with no body is a cache that cannot answer the read; ask for the full one instead of returning nothing.
    return remembered === undefined ? readFull(url) : { changed: true, value: remembered };
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `Request to ${url} failed with ${response.status}`);
  }
  const value = (await response.json()) as ListReleasesResult;
  remember(url, response.headers.get("ETag"), value);
  return { changed: true, value };
};

const readFull = async (url: string): Promise<ConditionalResult<ListReleasesResult>> => {
  const response = await fetch(url);
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `Request to ${url} failed with ${response.status}`);
  }
  const value = (await response.json()) as ListReleasesResult;
  remember(url, response.headers.get("ETag"), value);
  return { changed: true, value };
};

const toFacetSummaryQuery = (filter: SelectionFilter): string => {
  const params = new URLSearchParams();
  params.set("facetSummary", "1");
  if (filter.status !== undefined) params.set("status", filter.status);
  if (filter.statuses !== undefined && filter.statuses.length > 0) {
    params.set("statuses", filter.statuses.join(","));
  }
  if (filter.q !== undefined) params.set("q", filter.q);
  if (filter.decades !== undefined && filter.decades.length > 0) {
    params.set("decades", filter.decades.join(","));
  }
  if (filter.genres !== undefined && filter.genres.length > 0) {
    for (const genre of filter.genres) params.append("genres", genre);
  }
  if (filter.styles !== undefined && filter.styles.length > 0) {
    for (const style of filter.styles) params.append("styles", style);
  }
  if (filter.letter !== undefined) params.set("letter", filter.letter);
  if (filter.wantlist === true) params.set("wantlist", "1");
  return params.toString();
};

export const fetchFacetSummary = (filter: SelectionFilter): Promise<FacetSummaryResult> =>
  getJson(`/api/releases?${toFacetSummaryQuery(filter)}`);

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

const patchJson = async <T>(url: string, body: unknown): Promise<T> => {
  const response = await fetch(url, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await response.json()) as T & { error?: string };
  if (!response.ok) {
    throw new Error(data.error ?? `Request to ${url} failed with ${response.status}`);
  }
  return data;
};

const deleteJson = async <T>(url: string): Promise<T> => {
  const response = await fetch(url, { method: "DELETE" });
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

// One track from each of several candidates, as the resolution modal's plan proposes.
export const queueGapTracks = (
  releaseId: number,
  request?: { positions?: readonly string[]; picks?: readonly { position: string; fileId: number }[] },
): Promise<QueueResponse> => {
  if (request === undefined) return postJson(`/api/releases/${releaseId}/queue-gap`, {});
  const body: { positions?: string[]; picks?: { position: string; fileId: number }[] } = {};
  if (request.positions !== undefined && request.positions.length > 0) body.positions = [...request.positions];
  if (request.picks !== undefined && request.picks.length > 0) body.picks = request.picks.map((pick) => ({ ...pick }));
  if (Object.keys(body).length === 0) return postJson(`/api/releases/${releaseId}/queue-gap`, {});
  return postJson(`/api/releases/${releaseId}/queue-gap`, body);
};

export const queueMix = (
  releaseId: number,
  picks: { candidateId: number; fileId: number }[],
  options?: { partial?: boolean; wantedPositions?: string[] },
): Promise<QueueResponse> => postJson(`/api/releases/${releaseId}/mix`, { picks, ...options });

export const dismissIncompleteAlbum = (releaseId: number): Promise<{ ok: true }> =>
  postJson(`/api/releases/${releaseId}/dismiss-incomplete-album`, {});

export const optInIncompleteAlbum = (releaseId: number): Promise<{ ok: true }> =>
  postJson(`/api/releases/${releaseId}/opt-in-incomplete-album`, {});

const fetchIncompleteOptInCandidates = (): Promise<Pick<ListReleasesResult, "items" | "total">> =>
  getJson("/api/incomplete-album/opt-in-candidates");

export const queueDownload = (releaseId: number, request: QueueRequest): Promise<QueueResponse> =>
  postJson(`/api/releases/${releaseId}/queue`, request);

// Drops a record from the wantlist locally. The next Discogs sync restores it until it is removed on Discogs.
export const removeWantFromDiscogs = (releaseId: number): Promise<{ ok: true }> =>
  deleteJson(`/api/releases/${releaseId}/wantlist`);

export const retryDownloads = (releaseId: number): Promise<QueueResponse> =>
  postJson(`/api/releases/${releaseId}/retry`);

export const cancelDownloads = (releaseId: number): Promise<CancelResult> =>
  postJson(`/api/releases/${releaseId}/cancel`);

export const cancelBatch = (batchId: string): Promise<CancelBatchResponse> =>
  postJson(`/api/batches/${batchId}/cancel`);

export const removeFromSearch = (releaseIds: number[]): Promise<RemoveFromSearchResult> =>
  postJson("/api/search/remove", { releaseIds });

export const fetchSettings = (): Promise<SettingsResponse> => getJson("/api/settings");

// Fields the setup wizard collects. Only the important ones: the rest have defaults.
export type SetupRequest = {
  downloadsDir: string;
  incompleteDir: string;
  libraryDir: string;
  soulseekUsername: string;
  soulseekPassword: string;
  discogs: { username: string; token: string } | null;
  // Chosen in the last step. Optional: the server's defaults apply when a field is absent.
  preferences?: {
    floorTier?: QualityTier | null;
    // A one-shot: sync the collection at the first launch after setup. Not a standing policy.
    syncDiscogsNow?: boolean;
    // Gigabytes that must stay free before a download starts. The wizard prefills the shipped default.
    minFreeDiskGb?: number;
  };
  confirmReplace?: boolean;
};

export type SetupResponse = {
  ok: boolean;
  slskdReachable: boolean;
  message: string;
  envPath: string;
};

export type SetupState = {
  needsSetup: boolean;
  defaults: {
    downloadsDir: string;
    incompleteDir: string;
    libraryDir: string;
    puid: number;
    pgid: number;
  };
  platform: string;
};

export const fetchOnboarding = (): Promise<SetupState> => getJson("/api/onboarding");
export const runSetup = async (request: SetupRequest): Promise<SetupResponse> => {
  const response = await fetch("/api/onboarding", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });
  const data = (await response.json()) as SetupResponse & { error?: string };
  if (!response.ok) throw new Error(data.error ?? `Setup failed with ${response.status}`);
  return data;
};

export type SlskdStatusSeverity = "ok" | "pending" | "fail";

export type SlskdCheckStatus = {
  reachable: boolean;
  loggedIn: boolean;
  connecting: boolean;
  state: string;
  detail: string;
  severity: SlskdStatusSeverity;
};

export type SetupCheck = {
  platform: string;
  onboardingDone: boolean;
  folders: {
    downloads: string;
    incomplete: string;
    library: string;
    downloadsOk: boolean;
    incompleteOk: boolean;
    libraryOk: boolean;
  };
  slskd: SlskdCheckStatus;
  port: { reachable: boolean; detail: string };
  discogs: { configured: boolean; username: string | null };
};

export const checkSetup = (): Promise<SetupCheck> => postJson("/api/onboarding/check");

export type SlskdLogBody = {
  excerpt: string;
  path: string;
  found: boolean;
};

export const fetchSlskdLog = (lines = 80): Promise<SlskdLogBody> =>
  getJson(`/api/slskd/log?lines=${lines}`);

export type ServerLogBody = {
  excerpt: string;
  path: string;
  found: boolean;
};

export const fetchServerLog = (lines = 80): Promise<ServerLogBody> =>
  getJson(`/api/server/log?lines=${lines}`);

export type SlskdMaintenanceResult = {
  ok: boolean;
  link: {
    reachable: boolean;
    loggedIn: boolean;
    connecting: boolean;
    state: string;
  };
  message?: string;
  started?: boolean;
  reattached?: boolean;
};

export const slskdReconnectFromSettings = (): Promise<SlskdMaintenanceResult> =>
  postJson("/api/maintenance/slskd-reconnect");

export const slskdRestartEngineFromSettings = (): Promise<SlskdMaintenanceResult> =>
  postJson("/api/maintenance/slskd-restart-engine");

export type SoulseekSignInView = {
  username: string;
  passwordConfigured: boolean;
};

export const fetchSoulseekSignIn = (): Promise<SoulseekSignInView> => getJson("/api/soulseek/sign-in");

export const saveSoulseekSignIn = async (
  request: { username: string; password: string; confirmReplace?: boolean },
): Promise<{ ok: true }> => {
  const response = await fetch("/api/soulseek/sign-in", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });
  const data = (await response.json()) as { ok?: true; error?: string };
  if (!response.ok) throw new Error(data.error ?? `Save failed with ${response.status}`);
  return { ok: true };
};

// Opens the native folder dialog on the server's machine. Blocks until the user picks or cancels,
// so there is no timeout: the dialog is waiting for a human, not the other way round.
export type PickFolderResult =
  | { kind: "picked"; path: string }
  | { kind: "cancelled" }
  | { kind: "unavailable"; reason: string };

export const pickFolder = async (startDir: string): Promise<PickFolderResult> => {
  const response = await fetch("/api/onboarding/pick-folder", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ startDir }),
  });
  if (!response.ok) {
    throw new Error(`Could not open the folder dialog (HTTP ${response.status}).`);
  }
  return (await response.json()) as PickFolderResult;
};

// Runtime settings that live in the database, so the wizard and Settings write the same values.
export type RuntimeSettingsPatch = {
  batchSize?: number;
  searchTimeoutMs?: number;
  libraryDir?: string;
  downloadsDir?: string;
  incompleteDir?: string;
  discogs?: { username: string; token: string } | null;
};

// `deep` probes the folders for real (a readdir of each volume). The shell's banner read leaves it off: the download
// poll already reports an outage through its `paths` event, and a page load should not pay a filesystem probe.
export const fetchDiskSpace = (deep = false): Promise<DiskSpaceReport> =>
  getJson(deep ? "/api/disk-space?deep=1" : "/api/disk-space");

export const saveSettings = async (
  patch: Partial<MatchSettings> &
    RuntimeSettingsPatch & {
      pageSize?: PageSize;
      autoRetry?: Partial<AutoRetrySettings>;
      diskSpace?: Partial<DiskSpaceSettings>;
      transfers?: Partial<SettingsResponse["transfers"]>;
      searchTuning?: Partial<SettingsResponse["searchTuning"]>;
    },
): Promise<SettingsResponse> => {
  const response = await fetch("/api/settings", {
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

// Tidies folders and file names this app already wrote. A dry run unless apply is true.
export type TracklistRepair = {
  releaseId: number;
  artist: string;
  title: string;
  sourceReleaseId: number;
  tracks: { position: string; from: string; to: string }[];
};

export type TracklistRepairReport = {
  repaired: TracklistRepair[];
  unmatched: { releaseId: number; artist: string; title: string }[];
  failed: { releaseId: number; message: string }[];
  placeholderCount: number;
  dryRun: boolean;
};

export type LibraryCleanupReport = {
  merged: { releaseId: number; from: string; to: string; moved: number; removed: number }[];
  renamed: { releaseId: number; from: string; to: string }[];
  untracked: string[];
  dangling: { releaseId: number; path: string }[];
  // Tracklists that are only track numbers, and the titles another pressing of the same record gives them.
  tracklists: { placeholders: number; repair: TracklistRepairReport | null };
  dryRun: boolean;
};

export const cleanupLibrary = (apply: boolean): Promise<LibraryCleanupReport> =>
  postJson("/api/library/cleanup", { apply });

// Embeds the Discogs cover inside the audio of every downloaded release, then deletes stray image files there.
export type CoverSummary = { embedded: number; written: number; skipped: number; failed: number };
// The same numbers plus how far the pass has got, read back while it runs.
export type CoverProgress = CoverSummary & { running: boolean; done: number; total: number };

export const fillMissingCovers = (): Promise<CoverSummary> => postJson("/api/library/covers");

export const fetchCoverProgress = async (): Promise<CoverProgress> => {
  const response = await fetch("/api/library/covers");
  const data = (await response.json()) as CoverProgress & { error?: string };
  if (!response.ok) throw new Error(data.error ?? `Request failed with ${response.status}`);
  return data;
};

// Fills empty ID3 / Vorbis / RIFF INFO tags from the collection database (fill-empty only).
export type TagSummary = { tagged: number; skipped: number; failed: number };
export type TagProgress = TagSummary & { running: boolean; done: number; total: number };

export const fillMissingTags = (): Promise<TagSummary> => postJson("/api/library/tags");

export const fetchTagProgress = async (): Promise<TagProgress> => {
  const response = await fetch("/api/library/tags");
  const data = (await response.json()) as TagProgress & { error?: string };
  if (!response.ok) throw new Error(data.error ?? `Request failed with ${response.status}`);
  return data;
};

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

// Asks the server to fetch the tracklist of the next batch of releases that never had one. Started, not awaited:
// each arrival pushes its own release change, so the shelf fills in while the user stays where they are.
export type TracklistBackfillSummary = { started: number; remaining: number; alreadyRunning: boolean };

export const fetchMissingTracklists = (): Promise<TracklistBackfillSummary> => postJson("/api/discogs/tracklists");

// Adds releases Discogs has and the database does not, and refreshes the collection fields of the ones it does.
export type DiscogsSyncSummary = {
  requests: number;
  inserted: number;
  updated: number;
  unchanged: number;
  refreshed: number;
  // The wantlist half of the same sync run. Absent when the caller skipped it.
  wantlist?: {
    requests: number;
    added: number;
    removed: number;
    moved: number;
    unchanged: number;
    touchedIds: number[];
    withoutTracklist: number[];
  };
};

export const syncFromDiscogs = (full = false): Promise<DiscogsSyncSummary> =>
  postJson("/api/discogs/sync", { full });

export const openReleaseFolder = (releaseId: number): Promise<{ ok: true }> =>
  postJson(`/api/releases/${releaseId}/open`);

// Sends the top-ranked candidate of the given releases, or of every release waiting with candidates when no ids are given.
// A release whose best candidate needs a manual compare is left in the list and reported in `contested`.
export const queueBestCandidates = (
  releaseIds?: number[],
  allowBelowFloor = false,
): Promise<EnqueueBulkResult> =>
  postJson(
    "/api/downloads/best",
    releaseIds === undefined && !allowBelowFloor
      ? undefined
      : { ...(releaseIds === undefined ? {} : { releaseIds }), ...(allowBelowFloor ? { allowBelowFloor } : {}) },
  );

// Retries each release by its own error: a download error re-queues its failed files, a search error is searched again.
export const retryReleases = (releaseIds: number[]): Promise<EnqueueBulkResult> => postJson("/api/retry", { releaseIds });

export const retryInboxLane = (lane: RetryableInboxLane): Promise<EnqueueBulkResult> =>
  postJson("/api/retry/lane", { lane });

export const fetchAutoHunt = (): Promise<AutoHuntSnapshot> => getJson("/api/auto-hunt");

export const patchAutoHunt = (patch: {
  enabled?: boolean;
  filter?: SelectionFilter;
  includeWantlist?: boolean;
}): Promise<AutoHuntSnapshot> => patchJson("/api/auto-hunt", patch);

export type { GapScoutSnapshot };

export const fetchGapScout = (): Promise<GapScoutSnapshot> => getJson("/api/gap-scout");

export const patchGapScout = (patch: {
  scoutEnabled?: boolean;
  autoQueueWhenReady?: boolean;
  albumPass?: boolean;
  trackPass?: boolean;
}): Promise<GapScoutSnapshot> => patchJson("/api/gap-scout", patch);
