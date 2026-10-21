---
date: 2026-10-21
topic: live-updates-websocket
---

# Live Updates: One WebSocket Instead of Browser Polling

## What We're Building

The browser stops polling. One WebSocket carries every change from the server to the browser: the batch queue, the live release lists, the Monitor view, the open release panel, and the countdowns for queued files. Actions stay as the existing HTTP POST requests.

Today the browser polls four endpoints: the queue every 1 s, the live lists every 2 s, the Monitor every 2 s, and the release panel every 2 s. The server's own 3 s poll of slskd stays as it is, because slskd does not push to us here.

## Decisions

- **Scope:** replace all four browser polls with the socket.
- **Transport:** WebSocket, not SSE. The user chose it. Fastify needs a plugin for it, which is a new dependency.
- **Change detection:** each module emits an explicit change event after its write commits. Enforced by the project rule `.cursor/rules/live-updates-events.mdc`.
- **Countdowns:** the server sends the deadline as a timestamp, and the browser counts down locally. No per-second messages.
- **Order:** this plan comes first. The failover plan follows and uses its countdown.

- **Reconnect:** the server replays missed events by sequence number, from a Redis Stream (`XADD` gives each event an id, and the browser asks for everything after its last id).
- **Redis:** adopted for the event stream, running as a container next to slskd. SQLite stays the source of truth for all state. Redis holds only the event stream, so no state moves out of SQLite.
- **Trade-off accepted:** the event is written to Redis after the SQLite commit, not inside the same transaction. A crash between the two can lose one event. The reconnect refetch covers that gap.
- **Retention:** the stream is trimmed to a bounded length or a time window.

- **Event payload:** only the ids that changed. The browser refetches those rows. Keeps events small and the rows always current.
- **Persistence:** Redis uses an append-only file on a Docker named volume, so events survive a Redis restart.
- **Retention:** keep the last 10,000 events, and never more than 24 hours. Trim on every write.
- **Redis scope:** the event stream and the offline clock state (peer skip deadlines and clock totals). The user chose this over keeping the clock in SQLite. Redis runs with `appendonly yes` and `appendfsync everysec` on the named volume, so state survives restarts. Accepted costs:
  - A hard crash can lose about 1 second of writes.
  - Deleting the volume (for example `docker compose down -v`) erases the clock. Backups must cover the Redis volume as well as `data/app.db`.
  - A skip decision touches both Redis (the clock) and SQLite (`candidates.rejected_at`). A crash between the two writes can leave them disagreeing. The failover plan must order these writes so a crash is safe to recover from.
  - Caching slskd responses is still out. It adds invalidation work for little gain, since slskd is local and the server already polls it every 3 s.
- **Fallback when the socket is down:** no polling. Reconnect with backoff and show a status badge. On reconnect, the browser replays from its last event id and refetches what is open.
- **Library:** `@fastify/websocket`, the Fastify plugin.
- **Redis client:** `ioredis`.
- **Docker:** a `docker-compose.yml` that runs slskd and Redis together, with a named volume for Redis data.
- **Monitor:** the activity log is part of the same event stream, so the Monitor view also moves to the socket.

## Where State Lives

Rule: timers and telemetry that slskd can re-supply go to Redis. Records the app owns, and history, stay in SQLite.

| State | Store | Why |
|---|---|---|
| Live event stream (`XADD`, trimmed to 10,000 entries and 24 h) | Redis | Feed for the socket and reconnect replay |
| Offline clock and peer skip deadlines (new) | Redis | Timer that must survive restarts; user decision |
| Queue-wait and stall clocks (`progress_changed_at` and its timeout) | Redis | Same kind of timer as the offline clock |
| Transfer progress telemetry (`bytes_transferred`, `percent_complete`, `speed_bps`, `progress_sampled_at`, `slskd_state`) | Redis | Refreshed every 3 s from slskd and re-derivable. Keeps write churn off SQLite |
| Releases, library files, imports, settings | SQLite | Owned records and relations |
| Searches, candidates, candidate files, `candidates.rejected_at` | SQLite | Owned results. `rejected_at` must match the skip state, see the write-order note in the failover plan |
| Downloads identity and state (`state`, `local_path`, `error_message`, `transfer_id`) | SQLite | Source of truth for what is downloading, failed, or done |
| Batches and batch releases | SQLite | Restart resumes from these rows |
| Activity log | SQLite | History the Monitor reads. Live entries also go out on the stream |

Consequence for the write path: a download's state change goes to SQLite first, then its clock or telemetry key in Redis is updated or removed. A leftover Redis key after a crash is harmless, because the state in SQLite decides.
