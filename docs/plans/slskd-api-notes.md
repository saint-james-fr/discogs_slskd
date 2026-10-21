# slskd API notes (Phase 0)

Date: 2026-10-20
slskd: `slskd/slskd:latest`, version 0.26.1.0 (Docker, run as uid 501, gid 20)
Soulseek account: `<slskd-username>` (separate from your SoulseekQt account)
Swagger: `http://127.0.0.1:5030/swagger/v0/swagger.json` (requires `X-API-Key`)

## Confirmed endpoints

| Purpose | Method and path |
| --- | --- |
| Start a search | `POST /api/v{version}/searches` (use `/api/v0/...`) |
| Search state | `GET /api/v{version}/searches/{id}` |
| Search responses | `GET /api/v{version}/searches/{id}/responses` |
| Delete search | `DELETE /api/v{version}/searches/{id}` |
| Queue downloads for a peer | `POST /api/v{version}/transfers/downloads/{username}` |
| List downloads for a peer | `GET /api/v{version}/transfers/downloads/{username}` |
| Batch queue | `POST /api/v{version}/transfers/downloads/batches` |
| Transfer state | `GET /api/v{version}/transfers/downloads/{username}/{id}` |
| Downloads folder listing | `GET /api/v{version}/files/downloads/directories` |

## Failover facts (checked 2026-10-21, live container, approved probes)

| Fact | Result |
| --- | --- |
| Offline peer, enqueue | `POST /api/v0/transfers/downloads/batches` returns HTTP 404, body `"User <name> appears to be offline"`. The app's `SlskdError` message includes that body text. |
| Offline probe leftovers | None. The probe batch id returned 404 on `GET /api/v0/transfers/downloads/batches/{id}`. |
| Link probe | `GET /api/v0/server` returns `isConnected`, `isLoggedIn`, `state` (for example `Connected, LoggedIn`). Use it on every poll tick. |
| Cancel after a start | **Verified live (2026-10-21, one 31.8 MB FLAC).** The transfer reached `InProgress` with 14.6 MB received. `DELETE /api/v0/transfers/downloads/{username}/{id}` returned 204. The transfer then read `Completed, Cancelled`. The partial file stayed in `incomplete/<user>/...` and was removed by hand. |
| Cancel of a finished transfer | Returns 204, not 404 (checked twice on a finished 2-byte file, 2026-10-21). Treat any 2xx as confirmed. A 404 means slskd no longer knows the transfer. |
| Earlier attempt | The first probe picked a 2-byte file that finished in 5 s, so it never showed `InProgress`. Its search and folder were removed. |
| Partial file location | Used by the hedge loser clean-up. The app removes a cancelled transfer's partial by file name under `SLSKD_INCOMPLETE_HOST_DIR/<username>/`, the host side of `/app/incomplete`. The layout above was seen after a cancel of an in-progress file. **Not yet confirmed:** the same layout for a hedge cancelled in the same way. Check after the first real cancel. |
| Cancel of a queued transfer | The hedge loser may be cancelled while still queued at its peer (no partial file). The app treats any 2xx as confirmed, the same as the finished case. **Not yet confirmed live.** |

The probe used a made-up username, so it never reached a real peer.

## Request and response fields

- `SearchRequest`: `id` (client GUID), `searchText`, `searchTimeout` (seconds, minimum 5, idle window reset by each response), `responseLimit`, `fileLimit`, `filterResponses`, `maximumPeerQueueLength`, `minimumPeerUploadSpeed`, `minimumResponseFileCount`.
- `QueueDownloadRequest`: `filename`, `size`. The batch endpoint takes `username` and `files`.
- `Soulseek.File`: `filename`, `size`, `extension`, `bitRate`, `bitDepth`, `sampleRate`, `length`, `isVariableBitRate`, `attributes`. Exactly the fields the scoring needs.
- `Users.Info`: `hasFreeUploadSlot`, `queueLength`.
- Search state includes `lockedFileCount` and `responseCount`.

**Not yet confirmed:** the shape of one search response item (`files`, `lockedFiles`, and peer `uploadSpeed`). The plan's `is_locked` column depends on this. It needs a search that returns results.

## Phase 0 test results

| Date (local) | Query | State | Responses |
| --- | --- | --- | --- |
| 20:34 | `Garage Saved By The Bell` | Completed | 0 |
| 20:35 | `Daft Punk` | Completed, TimedOut | 0 |

Logs show a successful server login. There was one post-login warning (`GetUserStatisticsInternalAsync` timed out), which did not affect searching. No shares are configured (`Found 0 shared directories`), and the distributed network logged no parent connection.

## Open issue

Searches complete with zero responses. Likely causes, to check:

1. No shared folders. Soulseek may not return results to accounts that share nothing.
2. The distributed network is not connected yet. Searches may be limited to the server.
3. Network-wide: the same search in SoulseekQt also returns nothing.

## SoulseekQt comparison

SoulseekQt returns results for `Daft Punk` on the same network. The difference is on the slskd side (no shares, no distributed parent).

## Phase 0 result: search works (2026-10-20, after port forward)

Search for `Daft Punk` (`filterResponses: false`, 45 s timeout):

- State: `Completed, ResponseLimitReached`
- 200 responses, 7,281 files, 517 locked files

Confirmed response item (one per peer):

- `username`, `token`, `files`, `lockedFiles`, `fileCount`, `lockedFileCount`
- `hasFreeUploadSlot`, `queueLength`, `uploadSpeed` (peer stats used for ranking)

Confirmed file record:

- `filename`, `size`, `extension`, `bitDepth`, `sampleRate`, `length`, `isLocked`
- `bitRate` was `null` for a FLAC file. Lossless detection must not rely on `bitRate`.
- `extension` was an empty string for a `.flac` file even though `filename` ends in `.flac`.

**Scoring implications:**

1. Derive the extension from `filename` when `extension` is empty.
2. Detect lossless from the extension plus `bitDepth` and `sampleRate`, not from `bitRate`.
3. Only MP3 needs `bitRate` for the 320 kbps tier.
4. Exclude `isLocked` files from queue candidates.

The external hairpin check (`nc` to `82.67.221.252:50300`) reported CLOSED from inside the network. Confirm with the external checker that port 50300 is OPEN.

## Update: shares ruled out (2026-10-20, 20:40)

- SoulseekQt has no shares either and still returns results for `Daft Punk`. So shares are not the cause.
- slskd network state at 20:39: server connected and logged in; distributed network has a parent (branch level 4). So the network connection is not the cause.
- A permissive search (`filterResponses: false`, 60 s timeout) finished as `Completed, Errored`. The Soulseek server closed the connection during the search, and slskd reconnected at 20:40:45. Earlier searches completed cleanly with 0 responses.
- Remaining suspects: the listening port (slskd listens on 50300, which is not forwarded or UPnP-mapped, while SoulseekQt maps its own port), or server-side limits on the new account.

## Decision: no shares (2026-10-20)

You chose to keep slskd private for now, with no shared folders. Consequences:

- Phase 0 cannot confirm the search response item shape (`files`, `lockedFiles`, peer `uploadSpeed`) until a search returns results. Those fields feed scoring and the `is_locked` column.
- Batch search may return `no_good_match` for most releases until sharing is enabled. That is a network result, not an app bug.

Options to revisit:

1. Share `Soulseek Downloads/complete` (read-only) to test whether shares unlock results.
2. Share `library/` once downloads land.
3. Keep private and build against recorded fixtures instead of live results.
