---
title: fix volume offline paths gate
type: fix
status: v1-and-phase2-404-complete
date: 2026-11-10
brainstorm: docs/brainstorms/2026-11-10-library-volume-unmount-brainstorm.md
---

# fix: Volume offline — stop “not on disk” false failures

## Overview

When **downloads**, **incomplete**, or **library** roots are unreadable (NAS unmount, VPN drop), the download poll must not treat missing `existsSync` as deleted files. v1 adds a **paths-offline gate**, **pause** for new download work, **auto-heal on remount**, and a **global banner**. Phase 2 covers **slskd batch 404** debounce and optional guards (library tidy Apply, ops copy).

**Incident reference:** Bobbi Humphrey — Flute-In (`9911669`) — activity `downloaded file not found on disk` → auto-retry → peer churn (brainstorm + live DB on Electron `:3847`).

## Problem Statement / Motivation

| Symptom | Cause |
|---------|--------|
| “This track is no longer on disk” during active transfer | `coverCompletedRows` / `reconcileCompletedCopies` on every poll |
| Release **failed** / `library_move` with files still coming | `settleRelease` → `finalizeRelease` same `existsSync` |
| Unwanted re-downloads | False **failed** → `autoRetryFailedReleases` / failover |
| No warning | Disk guard: `freeBytes === null` = “unknown”, reconcile still runs |

**Principle (infra pause matrix):** Ask **“Is this dependency up?”** before **“Is the file missing?”** — same idea as Redis `pausedLastPoll`, not `existsSync` → **failed**.

## Proposed Solution

### v1 — paths offline (implemented in dev; verify + ship)

1. **`readVolumeReachability`** (`src/downloads/volume-reachability.ts`) — `statfs`-based roots; library OK if parent volume readable.
2. **`pollOnce`** — offline: log once, `pollDownloads({ pathsOffline: true })`, skip auto-retry; online after outage: `healVolumeOutage`.
3. **`pollDownloads`** — offline: still map slskd transfers; skip reconcile, settle, failover, hedges, superseded file removal.
4. **`requireReachableVolumes`** — queue / retry / mix (503).
5. **Auto-hunt** — `pathsBlocking` + `pausedReason` with volume message.
6. **`rowSourceReady`** — staging, `local_path`, **`library_files`** (`src/downloads/reconcile-completed.ts`).
7. **`heal-volume-outage.ts`** — restore phantom `Downloaded file not found on disk` rows; reconcile + settle.
8. **API/UI** — `pathsReachable`, `pathOutageMessage` on `GET /api/disk-space`; header banner (`web/src/App.vue`).

### Phase 2 — cousins (not in v1)

- **slskd batch 404:** debounce before `This transfer was lost` (`src/downloads/poll-downloads.ts` ~404 batch path).
- **Library tidy Apply:** guard with `readVolumeReachability` (`src/library/cleanup.ts`).
- **Help:** Electron data paths (`:3847`, `~/Library/Application Support/darksoulseek`).
- **Optional:** release status vs per-track error resync when rows fail under `downloading`.

## Technical Considerations

- **Emit after commit:** `restoreFalseDiskFailures` emits per `releaseId` (live-updates rule).
- **Library not created yet:** parent volume readable → library path **reachable** (first-album case).
- **Poll while offline:** slskd transfers continue; no new local judgments on disk.
- **Defence in depth (optional):** early-out in `finalizeRelease` if roots offline — poll gate is v1 minimum.
- **Electron:** fix in app bundle only after `yarn build`; interim ops = **Retry** + mount NAS.

## Acceptance Criteria

### v1 — functional

- [ ] With injected `freeSpace: () => null` on configured roots, poll does **not** flip completed rows to **failed**.
- [ ] Same condition: `POST /api/releases/:id/queue` returns **503** with volume message, not **507** disk full.
- [ ] Remount simulation (null → readable reader): phantom **failed** rows with “not found on disk” restore to **completed** when staging exists; `settleRelease` runs.
- [ ] `GET /api/disk-space` includes `pathsReachable: false` and non-null `pathOutageMessage` when unreachable.
- [ ] UI header shows outage message; auto-hunt shows **Folders offline** when `pathsBlocking`.
- [ ] `yarn test:critical`, `tests/volume-outage.test.ts`, `yarn typecheck` pass.

### v1 — regression

- [ ] Normal download path (critical-paths) still **202** queue and lands in library.
- [ ] Real missing staging while paths **readable** still fails reconcile (existing `reconcile-completed.test.ts` behavior).

### Phase 2

- [x] Batch 404 fails only after 3 consecutive poll misses (`src/downloads/batch-404-debounce.ts`).
- [x] `POST /api/library/cleanup` with `apply: true` refused when library root unreachable (v1).
- [ ] Optional: debounce missing transfer inside a known batch (not v1 scope).
- [ ] Optional: release status vs per-track error resync.

## Implementation Phases

### Phase 1: v1 verify and ship

| Task | Owner / files |
|------|----------------|
| Code review pass on volume modules | `volume-reachability.ts`, `heal-volume-outage.ts`, `download-service.ts`, `poll-downloads.ts` |
| Manual test: unmount `/Volumes/...` during transfer (or mock reader in dev) | — |
| Document infra rule in `AGENTS.md` (short bullet: volume gate pattern) | `AGENTS.md` |
| Help one-liner under “Moving library” | `web/src/components/HelpView.vue` (optional) |
| Release Electron build | user workflow |

**Status:** Implementation present on dev branch; **remaining = verification checklist + ship**.

### Phase 2: slskd 404 + tidy guard

- Design: per-batch miss counter in poll (memory or Redis — prefer in-process counter keyed by `slskd_batch_id` unless multi-instance).
- Tests: fake slskd 404 once, then success — row stays **downloading**.

## Success Metrics

- Zero activity lines `not found on disk` during documented NAS unmount tests (synthetic or real).
- No auto-retry storms immediately after mount blips (Flute-In class).
- User sees **one** banner, not per-track disk errors, while volume away.

## Dependencies & Risks

| Risk | Mitigation |
|------|------------|
| Flickering mount flaps banner | v1 logs once per outage (`pathsOfflineLogged`); optional debounce in phase 1.5 if noisy |
| Heal runs on unrelated **failed** rows | Match `PHANTOM_DISK_FAILURE` substring + `rowSourceReady` |
| Shipped app unchanged | Rebuild + communicate Retry workaround |

## Testing Plan

```bash
yarn test:critical
yarn vitest run tests/volume-outage.test.ts tests/reconcile-completed.test.ts
yarn typecheck
```

Add integration test (if not present): `pollDownloads` offline vs online file missing (`tests/volume-outage.test.ts`).

## References & Research

### Brainstorm

- [docs/brainstorms/2026-11-10-library-volume-unmount-brainstorm.md](../brainstorms/2026-11-10-library-volume-unmount-brainstorm.md)

### Internal (v1 touchpoints)

| Area | Path |
|------|------|
| Reachability | `src/downloads/volume-reachability.ts` |
| Poll gate | `src/downloads/poll-downloads.ts`, `src/downloads/download-service.ts` |
| Reconcile / heal | `src/downloads/reconcile-completed.ts`, `src/downloads/heal-volume-outage.ts` |
| Settle / finalize (still dangerous if called online with bad paths) | `src/downloads/settle-release.ts`, `src/library/finalize-release.ts` |
| Auto-hunt pause | `src/auto-hunt/orchestrator.ts` |
| API | `src/app.ts` `GET /api/disk-space` |
| UI | `web/src/App.vue`, `web/src/components/AutoHuntView.vue` |
| Good patterns | `src/downloads/poll-downloads.ts` (`pausedLastPoll`), slskd unreachable continue |

### Ops (no code)

- Live API: `http://127.0.0.1:3847` (bundled default port)
- DB: `~/Library/Application Support/darksoulseek/app.db`
- Recovery on old build: `POST /api/releases/:id/retry`

## Open Questions

1. Phase 2 in same release as v1 Electron or follow-up point release?
2. Prolonged offline: cancel in-flight slskd transfers or leave queued? **v1 leaves them running.**

---

## Next action

Run v1 **acceptance checklist**, then ship Electron. Phase 2 when Monitor shows batch-404 pain.

---

## Deepen: poll flow (v1)

```mermaid
flowchart TD
  A[pollOnce] --> B{readVolumeReachability}
  B -->|offline| C[log volumeOutageMessage once]
  C --> D[pollDownloads pathsOffline true]
  D --> E[Update slskd transfer rows only]
  E --> F[return - skip auto-retry]
  B -->|online after was offline| G[healVolumeOutage]
  G --> H[pollDownloads full]
  B -->|online steady| H
  H --> I[auto-retry if disk ok]
```

**Offline poll still runs:** `getBatch` / transfer mapping, `expireStaleTransfers`, telemetry write.  
**Offline poll skips:** `resolveHedgePairs`, `removeSupersededFiles`, `coverFailedRows`, `coverCompletedRows`, `settleRelease` loop, `failOverRelease`, `startHedges`.

## Deepen: reachability rules

| Path | Empty config | Unreadable (`statfs` null) | Library dir missing |
|------|--------------|----------------------------|---------------------|
| Downloads | OK (skipped) | **offline** | N/A |
| Incomplete | OK (skipped) | **offline** | N/A |
| Library | OK (skipped) | **offline** unless parent statfs OK | OK if parent OK |

Uses same `FreeSpaceReader` as disk guard so tests inject `() => null` without real unmounts.

## Deepen: heal algorithm

1. `SELECT` downloads `failed` + `error_message LIKE '%Downloaded file not found on disk%'`.
2. For each row, `rowSourceReady(deps, release_id, row)` → `UPDATE` to `completed`, `emitChange(release)`.
3. Union release IDs from (1), releases `failed` with phantom message or `library_move`, and in-flight `queued|downloading`.
4. Per ID: `reconcileCompletedCopies` + `settleRelease`.

**Does not heal:** `The transfer stopped partway`, slskd 404 messages, peer skips.

## Deepen: manual verification (NAS / mock)

**Mock (CI-friendly):**

```typescript
// In a one-off test or REPL with createDownloadService:
const offline: FreeSpaceReader = () => null;
const online: FreeSpaceReader = statfsFreeSpace;
// 1) completed row + staging file exists
// 2) pollOnce with offline reader injected → row stays completed
// 3) swap to online → heal if previously forced failed in DB
```

**Real NAS (optional):**

1. Start transfer on `/Volumes/storage/...`.
2. `diskutil unmount` volume (or disconnect VPN).
3. Watch Monitor: banner + no new `not found on disk` activity lines.
4. Remount: auto-heal without Retry (v1); confirm Transfers consistent.

## Deepen: phase 2 — slskd batch 404 design sketch

**Today** (`poll-downloads.ts` ~199–201): one 404 → immediate `This transfer was lost. Retry.`

**Proposed:**

- Module-level `Map<batchId, number>` miss count (ponytail; Redis only if we ever multi-process poll).
- On 404: increment; fail only when `misses >= 3` (≈15s at 5s poll — tune in impl).
- On successful `getBatch`: reset counter to 0.
- Message while pending: keep row state unchanged (like slskd unreachable), or optional `status_message` on release — **prefer unchanged row state**.

**Tests:** `tests/transfer-progress.test.ts` pattern + fake client returning 404 once then batch.

## Deepen: phase 2 — library tidy guard

Before `cleanupLibrary(..., { apply: true })` in `src/app.ts`:

```typescript
requireReachableVolumes({ downloadsDir, libraryDir, incompleteDir }, options.freeSpace);
```

Preview (`apply: false`) may still list **dangling** when offline — useful diagnostic.

## Deepen: AGENTS.md addition (draft)

```markdown
### Volume / folder offline

Before poll-time code marks a download **failed** because a file path is missing, `readVolumeReachability` must be OK. If any configured root is unreadable, do not run `coverCompletedRows`, `settleRelease`, or `failOverRelease` from poll; block new queues with `requireReachableVolumes`. On recovery, run `healVolumeOutage` once — same spirit as Redis `pausedLastPoll`.
```

## Deepen: Help copy (draft)

> If the app shows **Paused: … folder could not be read**, your library or download path is on a disk that macOS cannot see. Remount the volume or fix the path under Settings → Library files. Downloads resume on their own when the folder is readable again. On an older app version, use **Retry** on affected releases after the mount is back.

## Deepen: remaining v1 gaps (optional polish)

| Item | Priority |
|------|----------|
| `finalizeRelease` early-out when offline | Low — poll gate covers main path |
| Banner debounce on mount flicker | Low — only if user reports noise |
| Socket push for `pathsReachable` (avoid polling disk-space) | Low — refresh on live events is enough for v1 |
| Export `VolumeReachabilityReport` on `BuildAppOptions` tests | Done via `freeSpace` injection |
