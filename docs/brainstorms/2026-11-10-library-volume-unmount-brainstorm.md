---
date: 2026-11-10
topic: library-volume-unmount
status: v1-ready-to-ship
---

# Library / downloads volume unmount and false “no longer on disk”

## What We're Building

DarkSoulseek should treat an **unreadable library or downloads path** (unmounted network volume, asleep NAS, VPN drop) as a **temporary infrastructure outage**, not as missing files. Today the download poll runs `reconcileCompletedCopies` on every tick; that uses `existsSync` on staging paths and `local_path` only—not `library_files`. When any path is momentarily unreadable, completed rows can flip to **failed** with “Downloaded file not found on disk”, which the UI shows as **“This track is no longer on disk”**.

Users can end up in the worst state: the release still appears under **Hunt → Transfers** (queued/downloading), while individual tracks already show the disk error—without a global “library unreachable” alert. **Disk guard** in Settings shows **“unknown”** free space and the hint “This folder could not be read”, but does not pause reconciliation or surface a tray-level warning.

We want: clear **volume reachability** signals, **no destructive reconcile** while paths are offline, and a **safe heal path** when the mount returns—without unnecessary re-downloads.

**Live validation (Flute-In, `9911669`):** Activity log at 23:42 UTC shows the false-reconcile → auto-retry → rankstranger cascade; later failures were real slskd “transfer stopped partway”. Recovery on old app = `POST /api/releases/:id/retry` (no rebuild).

---

## Same family — one “paths offline” gate (v1)

Poll-time work that treats **transient “can’t see the disk”** as **permanent “file is gone”**. Fold into volume-offline work; do not fix reconcile in isolation.

| Path | What goes wrong | Relation to Flute-In |
|------|-----------------|---------------------|
| `coverCompletedRows` → `reconcileCompletedCopies` | `existsSync` on staging/`local_path` → row **failed**, “not found on disk” | Root cause of 23:42 “8 of 8 … not found on disk” |
| `settleRelease` → `finalizeRelease` | Same `existsSync` on staging → `library_move` / release **failed** | Often after reconcile or on last track during NAS blip |
| `coverCompletedRows` → auto-retry | False **failed** releases → auto-retry re-queues peers | Amplifier: rankstranger batch after false fail |
| `failOverRelease` / hedge while rows falsely **failed** | Switch-candidate treats failures as real, new batches | Naanbread / mixed sources — downstream noise |
| Disk guard `freeBytes === null` | Unreadable = “unknown”, queues still allowed, no app-wide alert | Same confusion as unmount until `pathsReachable` + banner |

### v1 scope (implemented in dev — not in shipped Electron until rebuild)

- **Volume gate** in `pollOnce` / `pollDownloads({ pathsOffline })`: skip reconcile, settle, failover, hedges while any configured root is unreadable; still poll slskd transfer state.
- **Offline pause:** `requireReachableVolumes` on queue/retry/mix; auto-hunt paused (`pathsBlocking`); auto-retry skipped for the whole `pollOnce` tick while offline.
- **Auto-heal on remount:** `restoreFalseDiskFailures` + `settleRelease` for affected releases.
- **Smarter ready check:** `rowSourceReady` includes `library_files` for the track.
- **Product:** `GET /api/disk-space` → `pathsReachable` / `pathOutageMessage`; header banner in web shell.
- **Plan note (defence in depth):** When offline, `settleRelease`/`finalizeRelease` must not run from poll (v1: gated). Optional later: early-out inside `finalizeRelease` if roots unreachable.

**v1 explicitly does not:** debounce slskd batch 404, guard library tidy **Apply**, incomplete-dir cleanup on dead mount, or full Transfers row/status resync logic (preventing false fails addresses most of the Flute-In UX).

---

## Cousins — phase 2 (one paragraph each)

### slskd batch 404 → “This transfer was lost” (`poll-downloads`)

If slskd restarts or briefly drops batch state, rows fail in one poll. Unreachable slskd is gentle; **404 is not** — same pattern: infrastructure hiccup → hard fail. **Lighter than volumes:** debounce 404 (N polls / confirm batch gone) before `setRowState(failed, …)`. Smaller diff, different failure mode than NAS unmount. **Not v1** unless we explicitly pull it in.

### Infrastructure pause matrix (principle)

| Dependency | Good pattern today | Target when “offline” |
|------------|-------------------|------------------------|
| Redis telemetry | `pausedLastPoll`, clocks don’t count outage as stall | Copy this semantics elsewhere |
| slskd unreachable | Rows unchanged, retry next poll | Already right |
| Volume paths | *Was:* `existsSync` → **failed** | *v1:* pause destructive poll work + block queues + heal on return |
| slskd batch 404 | Immediate fail | Phase 2: debounce |
| `removeSupersededFiles` | `existsSync` then unlink; catch and retry | Non-destructive to DB — keep |

Future features should ask: **“Is this dependency up?”** before **“Is the file missing?”** (Redis model, not existsSync → failed).

### Release status vs download row state

Transfers list uses **release** status; panel shows **per-track** errors — Flute-In “worst” UX. **v1:** stop creating the mismatch via false disk fails. **Optional later:** if rows fail while release is still `downloading`, resync release status or hide misleading track errors until settle runs.

---

## Lower priority (optional later)

- **Library tidy → Apply** with missing volume: real deletes/moves only when paths readable — same `readVolumeReachability` guard.
- **Cancel + incomplete dir** when incomplete path is on dead mount: orphan partials on disk, not DB corruption.
- **Packaged Electron ops:** health on `:3847`, DB in `~/Library/Application Support/darksoulseek` — Help/ops copy, not poll logic.

---

## Patterns to reuse (do not re-brainstorm)

- Redis telemetry `null` → stall expiry paused (`pausedLastPoll`).
- slskd unreachable on poll → rows unchanged.
- `removeSupersededFiles` → try unlink, catch, retry.

---

## Key Decisions (unchanged)

- Unreadable path ≠ missing file.
- Heal on remount: **automatic**, no click.
- **Any** required folder offline → pause new work; wait for mount or user fix.
- **Transfers consistency:** no “no longer on disk” on tracks while volume was offline (v1 via gate; fuller UX sync optional).
- Electron vs dev: volume fix ships with **next app build**; until then, **Retry** + ensure `/Volumes/...` is mounted.

---

## Open Questions

- **Phase 2 timing:** Ship slskd 404 debounce with next point release or separate?
- **In-flight transfers during volume pause:** v1 leaves slskd transfers running; cancel on prolonged offline — needed?

---

## Resolved Questions

- Flute-In: false disk at 23:42; later all “transfer stopped partway”; no staging files; **Retry** on live API cleared failed state.
- Offline scope: full pause (reconcile, auto-hunt, auto-retry, queue guard); slskd poll continues.
- Scope: downloads, incomplete, and library paths independently.

---

## Next Steps

- **Ship:** rebuild Electron from dev branch containing v1.
- **Plan (optional):** `/workflows:plan` with v1 checklist + phase 2 (404 debounce, tidy Apply guard, infra matrix doc in `AGENTS.md`).
- **Slack:** slskd 404 is **not** required for NAS unmount fix; add when 404 pain appears in Monitor.
