# Running Dark Soulseek as a daemon

This folder holds everything for the **headless container**: `Dockerfile`, `compose.yml`, `smoke-image.sh`,
`test-contract.sh`, `.env.example`. Image build context is the **repo root** (`docker build -f deploy/Dockerfile .`;
`just smoke-image` does that). `.dockerignore` at the repo root applies to that context.

One process owns the store, runs the same loops as the desktop app and answers HTTP. It is the *server* posture: a
machine that stays on, reached from a browser. The Tauri app is the *desktop* posture, and the two never connect —
the desktop always owns its own data folder and talks to its own process. Running both on one machine is not
supported: two data folders are two libraries.

Each posture locks its data folder while it runs (`posture.lock`) and writes a `posture` marker naming itself. The
other refuses a folder that is **in use** right now and takes it over once it is free, so quitting one app is enough
to let the other use the same store; the marker only says which app ran last.

```
./config      →  /data        app.db, secrets.json, daemon.json, password, logs, backups   (local disk only)
./library     →  /library     the tagged library
./downloads   →  /downloads   finished downloads, shared with slskd
./incomplete  →  /incomplete  slskd's partial files, shared with slskd
./slskd       →  /app         slskd's own state
```

**The rule that cannot be checked from inside:** the daemon and slskd must see the same host folder at the same
container path. slskd writes `/downloads/…`; the daemon looks there and moves the file into `/library/…`. A different
path on either side breaks filing silently.

## First run

1. Copy `compose.yml` and `.env.example` (rename to `.env`) to the host, next to the folders above:
   ```sh
   mkdir -p config library downloads incomplete slskd
   # the uid:gid the containers run as must own all five
   chown -R 1000:1000 config library downloads incomplete slskd
   printf 'SLSKD_USER=...\nSLSKD_PASS=...\nSLSKD_API_KEY=%s\n' "$(openssl rand -hex 24)" > .env
   ```
2. Point the image at your registry (or build locally): edit `image:` in `compose.yml`, or
   `docker compose build`.
3. **Create the account before the port is ever published.** The first account is the only one: after it exists the
   login page only signs in, so create it while the box is still yours:
   ```sh
   docker compose run --rm darksoulseek passwd --data-dir /data   # username admin unless --username says otherwise
   ```
   On a fresh box you trust, the browser can create it instead — the login page offers **Create account** until one
   exists. Do not expose the port before that: the first account can be claimed by whoever reaches it first.
4. `docker compose up -d`; both services start. `/healthz` is green when the daemon is ready.
5. Open `http://127.0.0.1:6767`, log in, and finish onboarding **with the container paths**:
   folders `/library`, `/downloads`, `/incomplete`; the Discogs token; the slskd URL `http://slskd:5030` and the
   `SLSKD_API_KEY` from `.env`.
6. Forward TCP 50300 on the router to this host. Until that is open, searches return nothing.

## TLS and the network

The daemon has no TLS of its own: a password over cleartext HTTP is a compromised password. The published port is
loopback-only, so a deployment on the LAN needs a proxy (Traefik, Caddy, nginx) terminating TLS in front of it.

- Bind the daemon to `127.0.0.1` and let the proxy reach it, or keep `--insecure` (the container's default, needed for
  the compose network) and publish only to loopback.
- When the proxy is on the compose network, give the daemon its subnet so the session cookie is marked `Secure`:
  ```yaml
  - --trust-proxy-cidr
  - 172.16.0.0/12
  ```
  Without a trusted network the `X-Forwarded-Proto` header is ignored, whoever sends it.

## Backups

The backup set is `./config`. A snapshot is one folder holding the database plus the two files a restore needs:

```sh
docker exec darksoulseek darksoulseekd backup --data-dir /data
# → /data/backups/backup-<seconds>/{app.db,secrets.json,daemon.json}
```

`SQLite`'s own `VACUUM INTO` reads a consistent copy while the daemon writes, so a timer needs no downtime. The
daemon also takes one automatically when the store's schema is older than the binary — the one upgrade step pulling
an older image cannot undo.

**Restore:** stop the container, replace `config/app.db` (and `secrets.json`) from the snapshot, start it. A newer
schema refuses to open under an older binary rather than corrupting it.

## Upgrades and rollback

```sh
docker compose pull && docker compose up -d
```

Migrations run at open, after the automatic pre-migration backup. Rollback is the previous tag plus the snapshot.

## Logs

`docker logs darksoulseek` is the live stream; the daemon also keeps `/data/darksoulseek.2026-12-01.log` (daily
rotation, seven kept) for `docker cp darksoulseek:/data/ ./`. Both are bounded: the compose file sets the engine's
`json-file` rotation, the file rotates itself from the data folder.

## CLI, from the host

```sh
docker exec darksoulseek darksoulseekd status --data-dir /data    # counts, read-only
docker exec darksoulseek darksoulseekd doctor --data-dir /data    # integrity checks, non-zero on failure
docker exec darksoulseek darksoulseekd health --data-dir /data    # is it answering; the healthcheck's own command
docker exec darksoulseek darksoulseekd backup --data-dir /data    # a snapshot now
```

## When it does not work

- **`EACCES` on the first write** — the uid the container runs as does not own the mounted folder. `chown` it (see
  first run), or set `user:` in `compose.yml` to the owner.
- **Login loops back** — the cookie is `HttpOnly` and `SameSite=Strict`; behind a proxy, the browser must reach the
  daemon on the same origin it logs in to.
- **Engine never turns ready** — the slskd URL is `http://slskd:5030` on the compose network and the API key must
  match `SLSKD_API_KEY`.
- **Searches return nothing** — TCP 50300 is not forwarded.
