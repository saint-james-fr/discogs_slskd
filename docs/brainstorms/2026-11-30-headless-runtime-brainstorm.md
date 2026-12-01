# Headless runtime, HTTP API and CLI — brainstorm

Date: 2026-11-30 · Scope: `rebuild/` · Goal: let the same core run as the desktop app, as a daemon that serves the
frontend over HTTP, and as a CLI — single user — without forking the app or the command surface.

Decisions taken before this doc: single user, a daemon mode is wanted, **Tauri stays**, and the run modes evolve
together rather than one replacing another. **The desktop app never connects to a daemon** — not a local one, not a
remote one. It is a self-contained app with its own data dir, or it is not the posture you are in.

The question is what "evolve together" costs, where the shared seams are, and what the daemon needs that does not
exist yet.

## Target shape

```
                    dss-core — App, Executor, jobs, engine
                                   │
                        one command table (67)
                                   │
        ┌──────────────────────────┼──────────────────────────┐
        │                          │                          │
   Tauri IPC                 HTTP + SSE                      CLI
   desktop window            browser                    serve · sync · status
   own data dir              own data dir               hunt · doctor · watch
   no listener               login, external slskd      one-shot or API client
```

One data dir per instance. **One runtime per data dir** — policy, not a kernel guarantee (see below). Any number of
clients of a running daemon.

## Two postures, one binary

| | **Local** | **Self-hosted** |
|---|---|---|
| Runs on | your machine, on when you are | a box that stays on |
| Client | the desktop window | a browser, possibly on another machine |
| Lifetime | dies with the machine | a container under compose, or a systemd unit |
| Files | local disk | server disk |
| Engine | the bundled slskd (macOS sidecar today) | **an external slskd, Docker or system** — there is no Linux sidecar in the repo |
| Auth | none — there is no listener | password login + session cookie (the CLI has no credential) |
| Automation | only while awake | the reason to self-host: overnight hunts |

Same core, same command table, same SPA. What changes is the bind, the lifecycle, where the files live, and whether
a listener exists at all.

- **Scheduled and auto work only really pays off self-hosted.** The local app resumes its queue on start — leases
  requeue — but nothing hunts while the machine sleeps.
- **No posture ever runs an unauthenticated listener.** The desktop does not listen; the daemon always
  authenticates. Auth is not a build setting that can be switched off.
- The excluded case is "local app, peeked at from elsewhere while my machine is on". That is not a flag: adding a
  listener to the desktop means the whole login/CSRF/session stack on the desktop too, so it is a posture, not an
  option.

## Several clients, one store

### One instance per data dir: policy, not a primitive

There is no lock. The realistic runaway configurations are refused, but by convention and by ordinary OS behaviour,
not by an invariant the code can prove:

| Runaway configuration | Mechanism | Cost |
|---|---|---|
| Desktop and daemon on one data dir | a lock on the data folder, held while the app runs, plus a `posture` marker for the message and for people; the other posture refuses while it is held and takes over once it is free | ~70 lines + tests |
| A second daemon on the same port | the listener bind is atomic; the second exits | free once a port exists (P1) |
| A second desktop | Tauri's single-instance plugin — **new dependency**, must be scoped to a data dir or skipped when `DSS_DATA_DIR` is set, or the packaged-boot smoke (which launches a second instance on purpose) breaks | 1–2 d including the bypass |
| Two postures, **different data dirs**, one machine | nothing: the marker cannot see it, and both bundled engines collide on slskd 5230/5231 and Soulseek 50300 | documented rule: **one machine, one engine** |
| The CLI | one-shot: open, one transaction, exit | free |

The marker is a file, so deleting it is the deliberate override (there is no `--adopt` flag). That is the point — it
closes the mistake people actually make without building a lock subsystem. **What it does not guarantee:** two runtimes cannot
end up on one data dir (a deleted marker, a second daemon on another port). Those surface as doubled work — two
hunts, two transfer polls, two engine supervisors — not as a corrupt store, because SQLite's writes stay
transactional.

### Fan-out

Browser tabs never touch any of it. They need the notice fan-out, and the pieces exist:

- `dss_core::Notice` has four variants (`ReleaseChanged`, `JobsChanged`, `EngineChanged`, `RankingChanged`). The
  IPC layer adds `ShowPage` (menu) and `InvalidateAll` — the latter is a *bridge* concept for a lagging listener,
  not a core event.
- The desktop bridge forwards notices to one webview; the API turns the same broadcast into one SSE stream per
  connection.
- Slow or backgrounded tab: `RecvError::Lagged` → `InvalidateAll` (already what the bridge does); `Closed` → drop
  the subscriber.
- On **connect and reconnect** the server sends `InvalidateAll`. No replay buffer, no `Last-Event-ID`.
- Heartbeat comment lines every 15–30 s so an idle stream survives a proxy.

### Concurrent writes are already safe

One writer thread, and `handle` loads the aggregate **inside** the write transaction before deciding. Two tabs
clicking at once serialize there; the second sees the first's committed state and re-decides. Identical work
dedupes on `dedupe_key`. No optimistic-concurrency machinery in the transport.

The remaining races are UI-level: two tabs editing the same schedule, last write wins. Accepted.

### The real gap: notices are incomplete

The web client is `staleTime: Infinity`, `refetchOnWindowFocus: false` — deliberately, because there is no polling.
That is only correct **if every mutation produces a notice**. Today some don't:

| Mutation | What the acting tab does | Other clients |
|---|---|---|
| Release actions (`handle`) | invalidates from `ReleaseChanged` | correct |
| Floor / tier order | `RankingChanged` | correct |
| Engine start/stop | `EngineChanged` | correct |
| **Settings, folders, schedule, auto scope, Discogs connect, Soulseek account** | local invalidation | **stale forever** |
| Manual search results, lookup progress | in-memory in `App` | shared by tabs, **lost on daemon restart** — an open page's `search_id` strands |

There are 20 `invalidateQueries` calls in production code; 18 are local to a component (two are the notice bridge
itself). **There is no chokepoint**: `settings-mutation.ts` only invalidates on error and `setQueryData`s on
success, and `AutoPage.vue`/`AutoScopePanel.vue` call raw `useMutation` for their saves. So the notice work is a
hunt: **2–3 d** plus a scenario test, and it belongs in P2, not P3 — P2's exit criterion is two tabs in sync.

### Auth: a login for the server, nothing for the desktop

The remote posture is a login, because that is what "I access it over http" means: a password set once on the
server, a session after it. The desktop has no login because it has no listener. (The desktop still holds the
Discogs token and the slskd key; the *login* is the daemon-only credential.)

| Mode | Listener | Transport | Credential | Human step |
|---|---|---|---|---|
| Desktop | **none** | Tauri IPC | — | none |
| Daemon | `127.0.0.1` or LAN | HTTP(S) + SSE | session cookie | log in once per browser |
| CLI on the server | — | the store directly (read-only) | — | none |

- **The login is a page, not a route.** `web/src/app/LoginView.vue` is mounted by `main.ts` when `signedIn()` says
  the daemon has no session, before any page query runs; the desktop never sees it. It draws **Create account** while
  no account exists and **Sign in** after; sessions are in memory (12 h TTL), so a restart logs every browser out.
- **One account, named.** The login takes a username and a password (`admin` by default); the file is
  `<data>/password`, JSON `{username, hash}`, argon2, 0600. `darksoulseekd passwd --data-dir <PATH>` creates it from
  the CLI — the recommended order, before the port is published — and `POST /register` does the same from the browser
  only while no account exists. `POST /login` is limited to five attempts per five minutes.
- **Sessions** are an `HttpOnly`, `SameSite=Strict` cookie with a TTL; logout clears it; `Secure` only where TLS is
  real. `Origin`/`Sec-Fetch-Site` is checked on every mutating request, or the cookie is a free CSRF target.
- **SSE rides the session cookie on the same origin**, so plain `EventSource` is enough.
- **TLS is a prerequisite for the LAN, not an option.** "TLS terminates at the proxy" and "plain HTTP on the LAN
  interface" cannot both be true: a password over cleartext HTTP is a compromised password. The binary binds
  `127.0.0.1` by default and refuses a non-loopback bind without TLS or an explicit `--insecure` flag that names
  the risk.
- **The CLI never prompts, and never writes.** `status`, `doctor` and `backup` open the store or its files directly;
  `health` asks the running daemon's `/healthz`; `passwd` writes the hash. There is no machine token and no CLI write
  path — anything that changes data goes through `/api` (or the page), so notices fire.

## Postures do not connect

No client mode. The Tauri app is never a thin client for a daemon, local or remote; it always owns its data dir and
talks to its own process. The daemon never serves the desktop.

- `daemon.json` (pid, bind, version) is what `darksoulseekd health` reads to find the process — never a rendezvous
  file for the desktop.
- No "attach to a running instance", so no version-skew negotiation between a window and a server and no Tauri
  capability for a remote origin.
- Two data dirs are two libraries. Running both postures on one machine is not supported, and the engine collision
  above is why.
- The only thing shared is code: the core, the command table, the SPA.

## What the daemon needed that did not exist

This was the part the earlier draft under-weighted. Every row below shipped in P1–P3; the table records what the
self-hosted posture required, with where each answer lives.

| Gap | Evidence |
|---|---|
| **Linux packaging** | `adapters.rs` resolves `dist/slskd-darwin-*` or `resource_dir()/slskd/slskd`; `dist/` holds only `slskd-darwin-arm64`; bundle targets are `app`/`dmg`. A self-hosted daemon needs an external slskd, an image + compose file and a CI job (see the deployment section) |
| **Secrets** | shipped: `dss-runtime::secrets::FileSecrets` (0600, data dir) is the daemon's only store and the debug desktop's stand-in; the keychain stays release-desktop-only |
| **Login** | shipped: `LoginView.vue` + `/login` + in-memory sessions (12 h) + `/api/logout`, five attempts per five minutes |
| **`/healthz`** | shipped: a liveness route, plus `darksoulseekd health` for the container healthcheck |
| **Static serving security** | shipped: CSP, `nosniff`, referrer policy, immutable hashed assets, no-cache shell, SPA fallback, traversal guard |
| **Log rotation** | shipped: `darksoulseek.<date>.log`, daily, seven kept; the container's `json-file` log is bounded in compose |
| **Backups** | shipped: `store::snapshot` (`VACUUM INTO`) + `darksoulseekd backup`, and an automatic pre-migration snapshot |
| **First-run on a headless box** | shipped: `passwd` → `serve` refuses without it → log in → onboarding with container paths; `deploy/README.md` is the order |
| **Legacy import** | decided: desktop-only. `Paths::daemon` has no legacy path, so the daemon's legacy routes answer "no old app" instead of pretending |
| **Mount ownership** | documented in `deploy/README.md`: the uid the image runs as must own `/data`, `/library`, `/downloads` and `/incomplete` |

## Self-hosted deployment (container-first)

The daemon posture ships as a container plus a compose file, the way Navidrome and the `*arr` apps ship. The desktop
posture is unchanged, and the two never talk; everything below is about making the self-hosted side real.

### The compose file is the product

Two services, one shared volume layout. This is the unit people deploy on a Synology, an Unraid box, a VPS or a
homelab host — not a systemd unit per distro.

```yaml
services:
  darksoulseek:
    image: ghcr.io/<owner>/darksoulseek:<tag>
    user: "1000:1000"
    volumes:
      - ./config:/data            # app.db, secrets.json, daemon.json, log
      - ./library:/library
      - ./downloads:/downloads
      - ./incomplete:/incomplete
    ports: ["127.0.0.1:6767:6767"]
    restart: unless-stopped

  slskd:
    image: slskd/slskd:latest
    environment:                  # the image's documented SLSKD_* names
      - SLSKD_SLSK_USERNAME=${SLSKD_USER}
      - SLSKD_SLSK_PASSWORD=${SLSKD_PASS}
      - SLSKD_API_KEY=${SLSKD_API_KEY}
      - SLSKD_DOWNLOADS_DIR=/downloads
      - SLSKD_INCOMPLETE_DIR=/incomplete
    volumes:
      - ./slskd:/app              # slskd's own config and database
      - ./downloads:/downloads
      - ./incomplete:/incomplete
    ports: ["50300:50300"]        # Soulseek peers, forwarded on the router
```

The example is abbreviated to what matters here: the `SLSKD_*` names are the image's own, and `.env.example` in the
legacy app already documents `SLSKD_URL=http://127.0.0.1:5030` and the two folder variables.

Rules that decide whether it works, and that no amount of code can paper over:

- **Identical paths in both containers.** Filing is local-path work: slskd writes `/downloads/…`, the daemon looks
  there, moves the file into `/library/…`. If either side mounts the same host directory at a different container
  path, filing breaks silently. Same host dir → same container path, always.
- `/data` is a bind mount on **local disk** (never NFS/SMB — WAL); `/library` may be a network mount.
- `user:` / PUID-PGID must own the three mounted directories, or the first write fails with EACCES.
- The daemon binds `0.0.0.0:6767` inside the compose network, published to loopback. TLS comes from a proxy in
  front (Traefik/Caddy, possibly in the same compose); the daemon trusts the proxy's network, and only that network
  (`--trust-proxy-cidr`), never "any peer".
- **The CLI on the server is `docker exec`.** `docker exec darksoulseek darksoulseekd status --data-dir /data` — same
  user, same data dir, no extra credential to pass around (compose names the container).
- Healthcheck without curl in the image: `darksoulseekd health` exits non-zero when `/healthz` is not green.
- Multi-arch image (`linux/amd64`, `linux/arm64`) built with buildx.

Why container-first and not a unit: updates are `docker compose pull && up -d`, rollback is pinning the previous
tag, the engine is already a container, and the boot smoke runs the exact artifact people deploy. The tarball + unit
stays as a fallback for hosts without Docker, but it is no longer the critical path.

### Engine: external slskd, always

No Linux sidecar exists, and none is planned. The daemon runs in External mode (`EngineMode::External { url }` plus
the `ExternalSlskdKey` secret), which the core already supports: the supervisor connects and watches, it never
spawns. slskd stays a Docker container or a system service owned by the box; it listens on 50300 (the port forwarded
on the router) and the daemon reaches its HTTP API on the Docker network (`http://slskd:5030`) or loopback.

Consequences: the daemon never writes `BundledSlskdKey` and never supervises a sidecar; `run_engine` is a watcher on
Linux, and the sidecar code stays for the desktop. The Soulseek account belongs to slskd, not to this app.

### Secrets: one file, mode 0600

Promote `file_secrets.rs` out of `cfg!(debug_assertions)` into a real store: `<data dir>/secrets.json`, a JSON map,
`0600`, read-modify-write under a mutex (the dev file already does all of that). On the daemon only two keys are
ever written — `DiscogsToken` and `ExternalSlskdKey`; `SoulseekPassword` and `BundledSlskdKey` are desktop-only.

- Include the file in backups, or every restore re-enters tokens.
- Say plainly what protects it: root or the service user can read it; full-disk encryption is the at-rest answer.
  There is no app-level key to protect a file the app itself must read at boot.

### Data dir and volumes

Inside the container everything lives under `/data`, which compose mounts from `./config` on the host:

```
/data/                   0700, the uid the container runs as
  app.db (+ -wal)
  daemon.json            pid, bind, version                   0600
  secrets.json           Discogs token, external slskd key   0600
  darksoulseek.<date>.log  daily, seven kept
/library                 the library        (host ./library)
/downloads               slskd's downloads  (host ./downloads)
/incomplete              slskd's incomplete (host ./incomplete)
```

- **The database stays on local disk.** WAL over NFS/SMB is how SQLite gets corrupted. A network mount is fine for
  the library, never for `/data`.
- Downloads, incomplete and library on **one filesystem** where possible: filing renames inside the volume and only
  falls back to a copy across devices (`StdLibraryFs::rename`), so a split costs time and double space.
- The uid the container runs as must own all four; the disk guard reads free space from the library path.
- The tarball install (P4) uses the same layout under `/var/lib/darksoulseek` and `/srv/…`; only the paths differ.

### Behind TLS

A proxy service (Traefik, Caddy, nginx) terminates TLS and forwards to `darksoulseek:6767` on the compose network. The
daemon trusts `X-Forwarded-Proto` only from that network (`--trust-proxy-cidr`), so the session cookie is `Secure` and
redirects use `https`. The container binds `0.0.0.0` inside the network and the published port is loopback-only
unless the operator publishes it more widely — which is the one place a plaintext password could leak, and the reason
`--insecure` exists as an explicit flag rather than a default.

### First run, in order

1. Copy the compose file; create `config/`, `library/`, `downloads/`, `incomplete/`, `slskd/` and give them to the
   uid:gid the containers run as.
2. `docker compose run --rm darksoulseek passwd --data-dir /data` — before the port is ever published.
3. `docker compose up -d`; both services start.
4. Open the proxy URL, log in, finish onboarding: folders (the **container** paths: `/library`, `/downloads`,
   `/incomplete`), Discogs token, slskd URL (`http://slskd:5030`) and key.
5. `/healthz` green; the engine status turns ready.
6. Forward TCP 50300 — the existing Soulseek story; until then searches return nothing.

### Backups, upgrades, rollback

- **The backup set is `./config`.** `docker exec darksoulseek darksoulseekd backup --data-dir /data` writes
  `/data/backups/backup-<seconds>/{app.db,secrets.json,daemon.json}`; a timer runs the same command, and the host
  archives the folder. `VACUUM INTO` is safe while the daemon writes.
- **Upgrade:** `docker compose pull && docker compose up -d`. Migrations run at open — take a backup first and keep
  the old image tag. **Rollback:** `up -d` with the pinned tag plus the restored backup; `NewerSchema` refuses an
  accidental downgrade.
- There is no one-shot CLI write: `status`/`doctor` read the store read-only, `backup` snapshots files, and anything
  that mutates goes through `/api`. That is why no machine token exists.

### Without Docker (P4): the unit

For hosts that will not run a container: the same binary as a `systemd` unit — `User=darksoulseek`,
`StateDirectory=darksoulseek`, `ExecStart=/usr/local/bin/darksoulseekd --data-dir /var/lib/darksoulseek --bind
127.0.0.1:6767`, `Restart=on-failure`, `ProtectSystem=strict`, `ReadWritePaths` for the data dir and the folders,
`ProtectHome`, `PrivateTmp`, `NoNewPrivileges`. Optional, and the last thing to build.

### Artifact and CI

- **Primary artifact: an OCI image.** Multi-stage build — `x86_64-unknown-linux-musl` (or `aarch64`) static binary
  with the SPA embedded, copied into a minimal runtime image. No shell needed in the final layer because `health`
  and `status` are subcommands.
- Published as `ghcr.io/<owner>/darksoulseek:<version>` plus `:latest`, multi-arch via buildx, on every tag.
- CI runs the **boot smoke against the image itself**: build, `passwd`, log in, open SSE, restart the container, check
  the secret survives (`rebuild/scripts/smoke-image.sh`). That is the test that catches the file-secret and
  missing-engine class.
- Secondary artifact: a tarball with the binary and a systemd unit, for hosts without Docker. Built from the same
  binary; not the critical path.
- The image does **not** ship slskd: the engine is the second compose service, which is also how the port forward
  and the Soulseek account stay with slskd.

P2 status: the daemon serves the whole command surface. `passwd` hashes a password with argon2 and `serve` refuses to
start without one; `/login` mints an in-memory session in an `HttpOnly; SameSite=Strict` cookie; `/healthz` is open,
and every `/api` route needs a session plus a matching origin. The 72 command routes are generated from one macro list
(`"get_release" => dss_api::release::get_release, (release_id: u32)`) over the same `dss-api` functions the Tauri
wrappers call, with three hand-written ones (`get_app_info`, `lookup_soulseek`, `logout`).

`/events` streams notices as SSE, in the shape `web/src/app/notices.ts` already maps. Verified on a copy of the live
store: connect gets `invalidate_all`, then `repair_rollups` returned `{releases: 133, statuses: 112}` and pushed 133
`release_changed` events.

`SettingsChanged` now exists: `write_settings` is the one place settings are stored, so it announces from there, and
the variant reaches IPC, SSE and the web mapper (`settingsQuery` + `autoQuery`). The testkit's onboarding forgets its
own setup notices so a journey test still asserts only what its steps caused.

The SPA runs from the daemon: `--assets <dir>` serves the built bundle (hashed assets immutable, the shell
no-cache, a client-side route falls back to the shell, an unknown `/api` path is a JSON 404, and nothing outside the
folder is reachable). `transport.ts` decides per call: inside Tauri it uses IPC, in a browser it POSTs to `/api/<name>`
and listens to `/events` with `EventSource`; a browser without a session gets the login page before any query runs.
Verified: `GET /` 200, a wrong password 401, the right one 204 with a cookie, then `get_app_info` 200.

P3 status: the daemon ships as `rebuild/Dockerfile` (web bundle, release binary, `debian:bookworm-slim`, uid 1000,
`VOLUME /data`, healthcheck) with `rebuild/deploy/compose.yml` (daemon + slskd, identical mount paths, loopback
published port). `scripts/smoke-image.sh` is the proof, and it passes locally: the password is set through the image's
own CLI, the SPA is served, a command without a session is 401, the wrong password is 401, the right one is 204, the
notice stream opens with `invalidate_all`, and after `docker restart` the session is gone while the password and the
commands still work. `bind-safety` is in: a non-loopback bind is refused with the reason until `--insecure`.

`backup` writes `<data>/backups/backup-<seconds>/{app.db,secrets.json,daemon.json}` (secrets 0600) via `VACUUM INTO`,
safe while the daemon writes, and `serve` takes one automatically when the file's schema is older than the binary.
P3 is complete. Logs go to stderr *and* `/data/darksoulseek.<date>.log` (daily, seven kept, data folder 0700); the
engine's own `json-file` log is bounded in compose. `X-Forwarded-Proto` is believed only from a `--trust-proxy-cidr`
network — verified: a forged header adds no `Secure` without the flag and does with it. `deploy/README.md` covers the
first run, the identical-paths rule, TLS, backups, upgrades, logs and the four failures support hears about.

One deliberate deviation: there is no `import` subcommand, and the daemon cannot import either — `Paths::daemon` has
no legacy path, so migration from the old desktop app stays a desktop action (the page's own button), as with any
other data-changing action.

## Shared seams (what to extract)

| # | Extraction | Where | Size |
|---|---|---|---|
| 1 | `Runtime::start(paths, adapters) -> { app, cancel, tasks }`: writer, readers, executor, job runner, transfer monitor, auto loop | out of `src-tauri/src/lib.rs` | 4–5 d |
| 2 | `Paths` instead of `AppHandle`: done for the 8 path handlers; `get_app_info` reads the bundle version and `lookup_soulseek` emits progress, so both keep the handle | `src-tauri/src/ipc/*` | 1–2 d |
| 3 | Command bodies split from transport: `fn(&App, …, &Paths) -> Result<Dto, CommandError>`; Tauri and axum handlers become wrappers; parity test between the Tauri list and the router | `ipc/*` | 1–1.5 wk |
| 4 | Notice sinks: webview emit (exists), SSE hub, CLI printer | `ipc/mod.rs`, `core::app` | 2–3 d |
| 5 | **Transport seam**: `invoke`/`listen`/`mockCommands` behind one module, and the bindings generator changed to emit it | `web/src/shared/ipc`, `src-tauri/src/bin/export_bindings.rs` | 4–6 d |

Seam 5 is the one that decides whether the rest is cheap. `bindings.ts` is 1,176 lines of generated Tauri calls,
events and mocks; `scripts/check.sh` diffs it against a fresh export. Move the mocks out of the generated file and
the transport behind an importable module **before** touching the API, or `just check` fails forever and 184
`mockApp(` call sites across 21 files have to change in the same commit.

## Phases

| Phase | Work | Exit criteria | Size |
|---|---|---|---|
| P0 | Runtime, paths, notice sinks, transport seam + generator, posture marker, single-instance (with the `DSS_DATA_DIR` bypass) | Desktop unchanged; web suite green through the new transport; second launch focused | 3 wk |
| P1 | Command split + parity test; daemon skeleton (bind, posture, `daemon.json`, `/healthz`); CLI foundation + admin commands (status, doctor, backup, health, passwd); real file secret store | `darksoulseekd` boots and answers health; the CLI reads the store; no login yet | 3 wk |
| P2 | axum routes, login page + sessions + rate limit, SSE (notices + lookup progress), `SettingsChanged`, SPA transport swap | Two tabs in sync, including settings; login works; desktop unchanged | 3.5 wk |
| P3 | Container-first release: image + compose (app + slskd), `health`/`status` subcommands, buildx CI + image boot smoke, static-serving security, log rotation, backup before migration, docs | `docker compose up` deploys it; the smoke proves login + SSE + restart survival on the image | 3 wk |
| P4 (optional) | Folder browser, tarball + systemd unit for hosts without Docker, `aarch64` target, CLI action commands, polish | Servable without Docker, or from a Pi; cutting this delays nothing | 2 wk |

**≈12.5 weeks focused through P3, ~14.5 with P4, 16 with contingency.** The earlier 5–6 was arithmetic on a much
smaller plan: it omitted Linux, the login UI, the secrets gap and the generator change. With the cut list below it
comes back to ~10.

A daemon boot smoke belongs next to `verify-packaged-boot.ts`: CI runs the **image itself**, sets a password, logs
in, opens SSE, restarts the container, and checks the secret survives. It is the only test that catches the
file-secret and external-engine class on day one.

## Risks

- **The generated bindings are a build gate.** Any transport change must change `export-bindings` in the same
  commit; the diff check in `check.sh` is unforgiving.
- **The test seam.** ~320 web tests; 184 `mockApp(` call sites across 21 files. Break it in one commit and the suite
  goes with it.
- **The container is a support surface.** Identical mount paths, PUID/PGID ownership, and which peer may be trusted
  for `X-Forwarded-Proto` are the three questions every issue will be about. The compose file and the docs have to
  get them right once, because the code cannot detect a wrong mount.
- **The posture marker is policy.** Deleting it or using two data dirs on one machine is not caught; the engine
  ports are the thing that bites first.
- **The CLI is a third transport.** It ships `serve`, `status`, `doctor`, `health`, `backup` and `passwd`, and
  `curl` does the rest; every subcommand is a wrapper that must not grow logic of its own.
- **Login was new UI.** Page, guard, TTL, logout, rate limit and first-run state — it was budgeted as a feature, and
  the session-expiry path now exists too.

## Open decisions

1. **Auth model — decided (2026-11-30).** Desktop = no listener, no auth. Daemon = password login + session cookie;
   CLI = no credential and no write path.
2. **Posture boundary — decided (2026-11-30).** No client mode; the desktop never connects to a daemon.
3. **TLS and the LAN.** Recommendation: `127.0.0.1` by default; a non-loopback bind requires TLS or an explicit
   `--insecure` acknowledgement. Never a password over cleartext.
4. **CLI scope.** Decided: the six commands above. Admin commands work without a daemon; actions need one.
   Cut it further if P1 slips — it is the least value per week and `curl` covers the API.
5. **Image distribution.** Recommendation: GHCR, `linux/amd64` first, `arm64` as a buildx matrix entry the moment
   the actual box is ARM — it is a CI change, not a code change.
6. **Cut list.** P4 is the cut list: folder browser (ship a path field), tarball/unit, `arm64`, CLI action commands,
   polish. Keep the image, the login, the SSE and the smoke — those four are the difference between a demo and a
   deployable daemon.

## What this changes for every future feature

- A new command is written once, registered in one table, and appears in all transports. The cost is mechanical
  wrappers, not three implementations.
- A new notice needs a sink in the SSE hub as well as the webview.
- Any mutation another client must see has to emit a notice. "Invalidate locally" is only correct for per-client
  state, never for stored state.
- The parity test, the transport seam and the daemon smoke are load-bearing: they are what keep one core honest
  across three faces.

## Progress

Tracked in `feat/headless` (worktree `apps/discogs_slskd-headless`). One commit per unit, each through `just check`.

| Unit | Commit | State |
|---|---|---|
| Path seam: 8 handlers off `AppHandle`, onto a managed `Paths` | `bc10bbf` | done |
| Runtime loops + notice bridge in `dss-runtime` | `a597b85` | done |
| Posture marker (`posture` file, refusal names the owner) | `857c3d6` | done |
| Single-instance guard (skipped in debug and when `DSS_DATA_DIR` is set) | `508c222` | done |
| Transport seam: generated bindings import `./transport` | `361a4b4` | done |
| One file secret store, in the runtime crate (desktop + scratch use it) | `1b03af8` | done |
| `darksoulseekd`: args, posture, `daemon.json`, `/healthz`, graceful SIGTERM | `3de0476` | done |
| CLI admin commands: `status`, `doctor` (exit 1 when a check fails) | `0368fb8` | done |
| `dss-api` crate: `Api<D, S, C>`, `CommandError`, error mappings; `auto` moved | `553d82f` | done |
| More modules onto the Api: library, palette, needs-you | `bb38f5a` | done |
| More modules onto the Api: diagnostics, legacy, report | `c53b6dc` | done |
| More modules onto the Api: settings, engine, maintenance (+ `Ports` trait) | `e60db32` | done |
| `release` onto the Api (16 commands) | `833fb45` | done |
| `tools` onto the Api (12 commands; the Discogs client now comes from the Api) | `92738b8` | done |
| `manual` onto the Api, with a progress sink instead of an `AppHandle` | `8d5c8ce` | done |
| Daemon HTTP: `passwd`, login/sessions, Origin check, dispatch macro, first routes | `a53cf3f` | done |
| Every command over HTTP (67 generated routes + 3 hand-written) | `bcbde20` | done |
| SSE notice stream (`/events`) | `49534b2` | done |
| `SettingsChanged` notice, from the settings chokepoint to the web mapper | `436865e` | done |
| SPA served by the daemon; the bundle speaks HTTP when no shell is present | `8536d97` | done |
| The login page the browser build needs | `40f7230` | done |
| Lookup progress over SSE (`lookup-progress` events) | `e725816` | done |
| Bind safety (cleartext LAN refused) + security headers | `5611261` | done |
| `health` subcommand for the container healthcheck | `cdc96af` | done |
| Image, compose file, container smoke and image CI | `bd1b499` | done |
| `backup` subcommand and a snapshot before migrating | `f2bdf5e` | done |
| Rotated log file beside the store (`/data/darksoulseek.log`) | `6bcdce3` | done |
| `--trust-proxy-cidr`: `Secure` only from a proxy the deployment names | `7a3133b` | done |
| Deployment guide (`deploy/README.md`) | `3dac04a` | done |
| Base update merged (`migrate_to_rust` @ `77a38b1`): release plan/source picks, reports folder, cleanup stop | `8f779ec` | done |

P0 is complete: the desktop behaves exactly as before, 476 web tests and the Rust suite are green, and the pieces
the daemon needs (paths, loops, notices, posture) no longer know about Tauri.

P1 is complete: the daemon skeleton, the file secret store and the command split are done. Verified by running the binary against a copy of
the live store — `status` prints 2,819 releases / 1,319 in library / 6,285 filed, and `doctor` reports the known 133
rollup disagreements and exits 1.

The command split is complete: all thirteen modules live in `dss-api` with three-line Tauri wrappers, `Api` carries
the app, paths, Discogs client, engine, connect and port probe, and every migration left `bindings.ts`
byte-identical. `manual::lookup_soulseek` takes a progress callback now, so the desktop emits its event and the
daemon will stream SSE from the same function. The Tauri crate no longer depends on `tokio`, `serde_json` or
`domain` at all — it is a shell over `dss-api`.
