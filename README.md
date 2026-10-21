# Discogs → Soulseek tracker

A local tool. It imports a Discogs collection CSV, shows the collection in a browser, and drives a local [slskd](https://github.com/slskd/slskd) (Docker) through its API to search and download releases in batches. Progress is stored in a local SQLite file. Re-importing a CSV is idempotent.

Everything binds to `127.0.0.1`. The slskd API key never reaches the browser.

## Prerequisites

- **Node 26** (`engines` pins `>=26 <27`)
- **Yarn 1.22** (the project uses yarn, not npm)
- **Docker** (runs slskd)
- **A Soulseek account for slskd.** Use a new username, not your SoulseekQt one. slskd logs in as its own account, and the password you choose becomes that account's password.

## First-time setup

### 1. Install dependencies

```bash
yarn install
```

### 2. Create the download folders

The paths come from `.env` (step 3). The defaults are:

```bash
mkdir -p "$HOME/Soulseek Downloads/slskd/downloads" \
         "$HOME/Soulseek Downloads/slskd/incomplete" \
         "$HOME/Soulseek Downloads/library"
```

### 3. Create `.env`

```bash
cp .env.example .env
```

Fill in:

- `SLSKD_SLSK_USERNAME` and `SLSKD_SLSK_PASSWORD`: the slskd Soulseek account.
- `SLSKD_API_KEY`: generate one with:

  ```bash
  docker run --rm --entrypoint /bin/sh slskd/slskd:latest -c 'cd /slskd && ./slskd --generate-secret 32'
  ```

  Copy the 32-character line it prints.
- `SLSKD_DOWNLOADS_HOST_DIR`, `SLSKD_INCOMPLETE_HOST_DIR`, `LIBRARY_DIR`: adjust to your folders if they differ from the defaults.

Save `.env` with **LF** line endings. CRLF made the values unreadable during setup. `.env` holds secrets. Never commit it.

### 4. Start slskd and Redis (once, then after reboots)

Run this from the repo root, after step 3:

```bash
docker compose up -d
```

This starts slskd (from `docker-compose.yml`) and Redis. Both have `restart: unless-stopped`, so they come back after a reboot. slskd keeps its state in `data/slskd`, and its downloads go to the folders from `.env`.

Check that it logged in:

```bash
docker compose logs --tail 50 slskd
```

Look for a successful server login. Never paste logs publicly without checking them first, since they can contain your username.

### 5. Port forwarding (needed for search results)

Soulseek peers connect inbound to slskd's listening port, **TCP 50300**. Without it, searches returned 0 results during setup. After the steps below, the `Daft Punk` search returned 200 responses.

The steps below are for a Freebox. Other routers work the same way: reserve an IP for your Mac, then forward TCP 50300 to it.

1. **Keep the Mac's Wi-Fi address stable.** macOS → Wi-Fi → network **Details** → **Private Wi-Fi address** must be **Fixed**, not Rotating. A rotating address breaks the DHCP reservation.
2. **Reserve a LAN IP for the Mac.** On the Freebox, add a DHCP reservation from the Mac's Wi-Fi MAC address (`ifconfig en0 | awk '/ether/{print $2}'`) to a fixed IP (ours was `192.168.1.36`).
3. **Forward the port.** On the Freebox, add a rule:
   - Protocol: TCP
   - External port: `50300` (start and end)
   - Internal port: `50300`
   - Destination IP: the reserved IP from step 2
   - IP source: leave empty
   - Enabled: yes
4. **Verify from outside your network:**

   ```bash
   curl -4 -s https://ifconfig.co/port/50300
   ```

   Look for `"reachable": true`. Use `-4`. Over IPv6 the check tests the wrong address. Don't rely on `nc` from inside your network. It can report `CLOSED` even when the port is open.

Reachable only means the port is open. Confirm the real result with a search that returns results.

## Redis (live updates)

The browser gets change events from a Redis stream, so it does not poll. Start Redis before the app:

```bash
docker compose up -d redis
```

`REDIS_URL` in `.env` points the server at it (`redis://localhost:6380`). The port is 6380 so it does not clash with a Redis already on 6379. The stream is kept in the `redis-data` volume and survives restarts.

- The server refuses to start without `REDIS_URL`. It starts even if Redis is down. Writes made while Redis is down are logged as not published, and every open page refetches at once. The "Reconnecting" badge is about the browser's link to the server, not Redis, so it does not show during a Redis outage.
- A hard crash can lose about one second of events. The browser refetches what it shows when it reconnects, so the screen still catches up.
- `yarn test` needs Redis running. The socket and stream tests use database 15 (`REDIS_TEST_URL`), and the events test uses database 14 (`REDIS_TEST_EVENTS_URL`). Both default to `redis://localhost:6380`. The two files run in parallel, so they must not share a database.

## Running the app

```bash
yarn dev
```

This starts both processes with [concurrently](https://github.com/open-cli-tools/concurrently):

- **API server:** `http://127.0.0.1:3000`
- **Web UI (open this one in dev):** `http://127.0.0.1:5173`. Vite proxies `/api` to the server.

Press `Ctrl+C` once to stop both.

To run the server-only or web-only process, use `yarn dev:server` or `yarn dev:web`.

Production-style run, where the server serves the built UI:

```bash
yarn build:web
yarn start
```

Then open `http://127.0.0.1:3000`.

## Importing your collection

There is no import button yet. Send the CSV to the API:

```bash
curl -X POST http://127.0.0.1:3000/api/imports \
  -H 'Content-Type: text/csv' \
  -H 'X-Filename: parisgoodrecords-collection-20261020-2011.csv' \
  --data-binary @parisgoodrecords-collection-20261020-2011.csv
```

The response shows counts for new and updated releases. Importing the same file again changes nothing. Duplicate `release_id`s are collapsed, and the later row in the file wins for metadata.

## Using it

1. Select any number of releases in the list, and filter by status or decade.
2. **Search selected** runs a batch. Searches go out in waves of `BATCH_SIZE` (default 25), with `SEARCH_CONCURRENCY` (default 2) at a time across all batches. The **Waiting** page lists what is queued, being searched, or has candidates to pick from. Select releases there and **Remove from search** to put them back in the collection.
3. Open a release to review its candidates. They are ranked by quality (FLAC, WAV, ALAC, MP3 320, Low MP3, other), then match score, upload speed, free slot, and queue length. Nothing downloads without an explicit click.
4. Download a whole folder or chosen tracks. When all files finish, the release moves to `LIBRARY_DIR/Artist - Title/`.
5. A finished release can take another source from its candidates. The new files are added next to the earlier ones in the album folder, so an album can mix sources. Name clashes get a ` (2)` suffix.

## Checks

```bash
yarn test        # Vitest
yarn typecheck   # tsc + vue-tsc
```

## Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| `503 slskd is not configured` | `SLSKD_API_KEY` is empty in `.env`. |
| Searches return 0 results | Port 50300 isn't forwarded or reachable (see step 5). Confirm slskd is logged in with `docker logs slskd`. |
| Finished downloads not found or not moved | `SLSKD_DOWNLOADS_HOST_DIR` doesn't match the `-v` mount in step 4. Recreate the container after changing `.env`. |
| Port 3000 already in use | Set `APP_PORT` in `.env`. |
| Forwarding worked, then broke after a reboot | The Mac got a new LAN IP. Check the Private Wi-Fi address is **Fixed** and the DHCP reservation matches the Mac's MAC. |
| Search start returns HTTP 429 | slskd is rate-limiting. The client retries with backoff, so this is usually harmless. |

## Project docs

- `docs/brainstorms/2026-10-20-soulseek-collection-brainstorm.md`: decisions.
- `docs/plans/2026-10-20-feat-discogs-soulseek-collection-tracker-plan.md`: the plan and phases.
- `docs/plans/slskd-api-notes.md`: slskd endpoints and response shapes, as observed live.
