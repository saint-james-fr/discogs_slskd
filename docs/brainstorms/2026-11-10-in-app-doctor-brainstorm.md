---
date: 2026-11-10
topic: in-app-doctor
status: decided
---

# An in-app Doctor that proves every layer works

## What We're Building

A **Diagnostics page inside the app** that runs one sweep across every layer and shows a pass/fail line per check,
with the raw evidence behind it. One button, no terminal, no interpretation required.

It answers the question we spent a whole session answering by hand: *"is the app actually working, or is something
quietly broken?"* Today that question costs a dozen ad-hoc queries against `app.db`, `docker`-less process probes,
`curl` against `:3847`, and a WebSocket test — all of which an agent had to improvise, and none of which a user can
run.

**Decided (2026-11-10):**
- **In-app page, not a CLI script.** The person who most needs this is the user, mid-outage.
- **Full depth**, including a check that actually triggers work end to end.
- **On demand only.** No timer, no release gate.

## Why This Approach

The manual diagnostic produced three *false alarms* in one session, each from a different cause:

| What I reported | What was true |
|---|---|
| "renderer DOWN" | Alive; my `pgrep` pattern was too specific |
| "socket delivered 0 messages" | Working; I probed during an idle window |
| "14 interrupted searches" | Zero; ISO `T` sorts after a space in my cutoff |

Three false alarms from one competent operator in ten minutes is the argument for this feature. **A diagnostic that
cannot itself be misread is worth more than the queries it replaces.** So every check must report its *evidence*, not
just a colour, and anything that can be idle must distinguish "idle" from "broken".

The second argument is asymmetry: the failures that cost the most time are the quiet ones. The silent volume outage
had no message, no error and no auto-heal because the shell never listened to the right event. A page that states
"volumes: reachable" with the actual `statfs` result would have shown it in one glance.

## Proposed Design

One route, `GET /api/doctor`, returning a list of checks. The page renders them; nothing polls.

```ts
type Check = {
  id: string;                       // stable, so docs and tests can name it
  label: string;                    // "Volumes", "slskd", "Funnel arithmetic"
  status: "ok" | "warn" | "fail" | "skipped" | "idle";
  detail: string;                   // one sentence the user can act on
  evidence: Record<string, unknown>; // the numbers behind the verdict
};
```

### The checks

**Reachability and shape**
| id | What it proves | Evidence |
|---|---|---|
| `db.integrity` | `PRAGMA integrity_check` | result string |
| `db.foreign_keys` | `PRAGMA foreign_key_check` | violation count |
| `db.journal` | WAL mode is on | mode |
| `volumes` | every configured root answers `statfs` | per-path free bytes |
| `database_path` | the app opened the file you think it did | absolute path |
| `server` | `/api/health` reached, store reported | health body |

**Processes**
| id | Proves | Evidence |
|---|---|---|
| `slskd.process` | a slskd is alive and it is ours | pid, binary path |
| `slskd.api` | it answers and is logged in | `state` string |
| `slskd.stale` | host mount is not a dead bind | write probe result |

**Behaviour, not just health**
| id | Proves | Evidence |
|---|---|---|
| `funnel.arithmetic` | the statuses sum to the collection total | sum vs total |
| `orphans.telemetry` | no telemetry without a download | row count |
| `orphans.library` | `downloaded` releases have `library_files` | the phantom rows |
| `events.flowing` | the journal recorded something recently | count in last N min, **plus an age** |
| `socket.delivery` | a real event reaches a real subscriber | the kind received, or "idle, last event 4 min ago" |
| `auto.scope` | Auto's counts agree with the saved filter | see the invariants below |

**The end-to-end check** (`trigger`)
Deliberately last and clearly labelled: it picks one release that already has candidates — there are **32** such
releases today — and runs a manual search through the normal path, reporting whether candidates came back and whether
a `batch`, `release` and `activity` event arrived. It is the only check with a side effect, so it is **opt-in by a
second click**, never part of the default sweep. It **never queues a download**: a search proves the same pipeline
without moving files.

### The rule that makes it trustworthy

**Every timing-sensitive check reports its window.** `events.flowing` says "9 events in the last minute" or "quiet:
last event 6 minutes ago (idle, not broken)". A check that cannot tell idle from broken must say `idle`, never
`fail`. This is the direct lesson from the three false alarms.

### Feasibility, verified against the live database

Every check was run by hand before writing this, so none of them is speculative:

| Check | Real result today |
|---|---|
| `events.flowing` | newest event **1.0 minute ago** — the age is computable, so "idle" is distinguishable |
| `orphans.library` | **2** phantom releases — the check has something to find |
| `funnel.arithmetic` | 2029 in collection, 2029 with a status — sums clean |
| `auto.scope` | `scopeTotal: 0`, `needDownload: 12` — **see the trap below** |

**The trap this exposed in my own draft.** `auto.scope` compared `needSearch` against `scopeTotal` and expected them
to agree. They do not: `scopeTotal` counts the *filter's* scope (0, because the saved filter is `not_searched` +
1980s and that slice is empty), while `needDownload` counts releases awaiting a download decision (12). A naive
"these should match" check would have reported a **false failure on a healthy system** — exactly the class of
mistake this page exists to prevent.

So `auto.scope` must state the relationships that are actually invariant:
- `needSearch ≤ scopeTotal`
- `phase === "paused"` ⟺ `pausedReason !== null`
- `phase === "done"` ⟹ `needSearch === 0 && searching === 0 && transferring === 0`

An inequality and a biconditional, not an equality between unrelated counts.


### Where it lives

The app already has a `diagnostics: boolean` in `preferredCanonicalPath` that redirects to `/monitor`. That becomes a
real view: `AppView` gains `"diagnostics"`, `VIEW_PATHS` gains `/diagnostics`, and `LEGACY_PATHS["/monitor"]` points
there instead of `settings`. Reachable from Settings (its existing `openDiagnostics` emit already exists and is
wired to nothing meaningful) and from Help.

Rendering: a table, one row per check, status colour from the existing `STATUS_TONES` vocabulary. `evidence` is a
collapsible `<details>` per row — the same pattern the SetupWizard already uses for walkthroughs. A "Copy report"
button puts the whole JSON on the clipboard, which is what you paste into a chat when asking for help.

## Gaps found on review

Four problems with the design above, found by re-reading it rather than by running it. The first is a genuine error.

### 1. `socket.delivery` cannot be a server-side check

I listed it under "Behaviour", but the server cannot test its own WebSocket delivery from inside an HTTP handler — it
would have to open a client to itself, which is the sort of cleverness that fails in production and not in dev.

**Correction:** it becomes a **browser-side check**. The Diagnostics page already has a live subscription (the shell
holds one); it records "events seen by this tab since the page opened" and shows that with the same idle/broken
distinction. The server contributes `events.flowing` (journal writes), the page contributes "did they reach me".
Those are genuinely different facts and both matter — a journal that writes but never delivers is the Redis-era
failure this whole page is descended from.

### 2. The trigger must be POST, and must not be a download

A `GET` that starts work is wrong on both counts (cached, retried, prefetched). And "proves the pipeline" does not
require downloading anything: a **search** is enough. It produces a batch, a search, candidates, and three event
kinds — everything except the library move, which the orphan check already covers without side effects.

**Correction:** `POST /api/doctor/trigger`, which runs one search on a release that already has candidates and is
idempotent enough that running it twice is harmless. It never queues a download.

### 3. What separates `warn` from `fail` is undefined

This is the largest hole. Without a rule, every check author invents one, and the page drifts into permanent yellow.

**Rule:**
- **`fail`** — something that stops the app doing its job *now*: unreadable volume, dead slskd, failed integrity
  check, the database being a different file than expected.
- **`warn`** — real but not blocking, and **actionable by the user**: 2 phantom `downloaded` releases (they inflate a
  count), telemetry rows whose download is gone.
- **`idle`** — nothing to observe, with the window stated.
- **`skipped`** — not applicable to this install (no slskd configured yet).

Which settles the phantom releases: **`warn`, never `fail`.** They are pre-existing and do not stop anything, so a
red page over them would be a false alarm — the exact failure mode this page exists to avoid.

### 4. No timeouts, and one slow check would hang the page

`node:sqlite` is synchronous, `integrity_check` is a full scan, and `slskd.api` goes over HTTP. A single `await` on a
dead slskd would leave the page spinning forever with no output.

**Correction:** every check runs with a deadline and resolves to a `fail` with the reason ("slskd did not answer
within 3 s") rather than throwing.

**A measured surprise, which is why this matters:** `PRAGMA integrity_check` on the real 25 MB database takes
**391 ms** — not the "milliseconds" I assumed while drafting. Because `node:sqlite` is synchronous, that is 391 ms
where the whole server cannot answer any other request, including the browser's own health poll. So
`db.integrity` is the one check that must be treated as expensive:

- it is **opt-in by a second click**, alongside the trigger, not part of the default sweep;
- its duration is always reported in `evidence`, so a database that has grown into a multi-second scan announces
  itself before it becomes a mystery;
- the default sweep stays cheap enough to run any time (every other check is a small `SELECT` or a `statfs`).

### Also worth stating

**The page cannot diagnose a dead server** — if the API is down the page will not load at all. That failure is already
covered one layer up: the Electron splash says "Couldn't start" and the tray tooltip says the same. Doctor covers
everything from the server being up downwards, and should say so in its own empty state rather than pretending
otherwise.


## Key Decisions

- **Server computes, browser renders.** The checks are SQL and `statfs`, both already server-side. Putting logic in
  Vue would duplicate the queries the app already runs. The one exception is `socket.delivery`, which can only be
  observed from the browser.
- **One route, one round trip.** No per-check endpoints: the page is a snapshot, and a dozen sequential requests
  would make it slower than the problem it diagnoses. The two expensive checks (integrity scan, trigger) are separate
  routes that the page calls only when asked.
- **`skipped` is a real status.** On a fresh install slskd may be legitimately absent; that is not a failure.
- **`warn` is for actionable-and-not-blocking.** `fail` is reserved for "the app cannot do its job now". This is what
  keeps a healthy install from showing red.
- **No history, no persistence.** On demand only, nothing stored. If the need for a timeline appears later, the
  journal is already there.
- **The trigger is opt-in, and never downloads.** A diagnostics page that silently starts downloads is a page people
  stop opening.

## Open Questions

*None — resolved below.*

## Resolved Questions

- **Who runs it:** in-app page (decided 2026-11-10).
- **How deep:** full, including a live end-to-end trigger (decided 2026-11-10).
- **When:** on demand only, not on a timer and not in `verify:release` (decided 2026-11-10).

## Explicitly not in scope

- Historical trends, alerting, or export to a file.
- Replacing the Monitor page: Monitor is *what is happening*, Doctor is *is the machinery sound*.
- Auto-fixing anything. It reports; the existing recovery paths (heal on remount, auto-retry) stay where they are.
