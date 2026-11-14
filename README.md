# Discogs → Soulseek tracker

A local tool. It reads your Discogs collection (straight from the API, or from an exported CSV), shows it in a browser, and drives a local [slskd](https://github.com/slskd/slskd) (Docker) through its API to search and download releases in batches. Progress is stored in a local SQLite file. Syncing or re-importing is idempotent.

Everything binds to `127.0.0.1`. The slskd API key never reaches the browser.

## Prerequisites

- **Node 26** (`engines` pins `>=26 <27`, and `.nvmrc` says `26`). Run `nvm use` in the repo root to pick it up. Yarn 1 refuses to install or run anything on another major, so this is not a soft recommendation.
- **Yarn 1.22** (the project uses yarn, not npm)
- **Docker** (runs slskd)
- **A Soulseek account for slskd.** Use a new username, not your SoulseekQt one. slskd logs in as its own account, and the password you choose becomes that account's password.

## First-time setup

Two commands. A wizard in the browser does the rest.

```bash
yarn install
yarn dev
```

Open <http://127.0.0.1:5173>. On a fresh install the app opens **First-time setup** by itself, at `/setup`. There is no `.env` to write and no `mkdir` to run: the wizard does all of it.

If `yarn install` stops with `The engine "node" is incompatible`, you are on the wrong Node. Run `nvm use` (or `nvm install 26`) first: `.nvmrc` pins it, and Yarn 1 enforces `engines`.

| Step | What it asks for | What it does |
| --- | --- | --- |
| 1. Prerequisites | Nothing | Checks Docker, the Docker engine, and the slskd image, each with an install link when it is missing. Docker is what runs slskd, so this is checked before anything is typed. A missing image starts downloading in the background, and the step shows its progress |
| 2. Folders | Downloads, incomplete, library | Creates them (Docker would otherwise create a missing mount as `root`) and prefills `PUID`/`PGID` from your own user id. **Browse…** opens the native folder dialog |
| 3. Soulseek | The slskd account | Generates the slskd API key, writes `.env`, runs `docker compose up -d`, and waits for slskd to answer |
| 4. Discogs | Optional username and token | Skippable. It enables genres, styles and covers |
| 5. Preferences | Quality floor, whether to sync now | Writes both to the database. The sync is a one-shot at the next launch, not a standing policy |

At the end the wizard offers **Restart and open the app**. The restart is not cosmetic: the server reads `.env` at boot, so the slskd key the wizard just wrote is invisible to the process that wrote it.

Then forwards one port, because no program can change your router. The wizard shows a **Check again** button for it and says whether the port is reachable from the internet; searches return nothing until it is (see [Port forwarding](#port-forwarding)).

### What the wizard puts where

It writes only what Docker needs **before this app starts**, and keeps the rest in the database:

| Where | Keys | Why there |
| --- | --- | --- |
| `.env` | `SLSKD_SLSK_USERNAME`, `SLSKD_SLSK_PASSWORD`, `SLSKD_API_KEY`, `SLSKD_DOWNLOADS_HOST_DIR`, `SLSKD_INCOMPLETE_HOST_DIR`, `PUID`, `PGID` | Docker Compose reads them at container start |
| `.env` | `APP_HOST`, `APP_PORT`, `DB_PATH` | Read before the database can be opened. Left as written here; the wizard does not touch them. `REDIS_URL` is optional and falls back to the port Compose publishes |
| `settings` table | Library folder, batch size, search concurrency, search timeout, Discogs username and token | No boot dependency, so they are editable in Settings |

The database wins over `.env` for the second group: `.env` seeds it once, and a value changed in Settings is never undone by a stale file. Those fields apply on the next restart, since the services reading them are built at boot.

Re-running the wizard is safe: it keeps the existing API key and refuses to swap in a different Soulseek account unless you confirm, because that would stop the running slskd and log in as someone else.

### Without the wizard

Prefer the file? `cp .env.example .env`, fill it in, then `docker compose up -d`. The app still reads every value from `.env` exactly as it always did; the database is only a second source on top. Generate the key with:

```bash
docker run --rm --entrypoint /bin/sh slskd/slskd:latest -c 'cd /slskd && ./slskd --generate-secret 32'
```

Save `.env` with **LF** line endings. CRLF made the values unreadable during setup. `.env` holds secrets. Never commit it.

This starts slskd (from `docker-compose.yml`) and Redis. Both have `restart: unless-stopped`, so they come back after a reboot. slskd keeps its state in `data/slskd`, and its downloads go to the folders from `.env`.

Check that it logged in:

```bash
docker compose logs --tail 50 slskd
```

Look for a successful server login. Never paste logs publicly without checking them first, since they can contain your username.

### Port forwarding (needed for search results)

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

- The server starts without `REDIS_URL`; it falls back to the port `docker-compose.yml` publishes (`redis://localhost:6380`). It starts even if Redis is down. Writes made while Redis is down are logged as not published, and every open page refetches at once. The "Reconnecting" badge is about the browser's link to the server, not Redis, so it does not show during a Redis outage.
- A hard crash can lose about one second of events. The browser refetches what it shows when it reconnects, so the screen still catches up.
- `yarn test` needs Redis running (`docker compose up -d redis`). Five integration files each use their own logical database on `redis://localhost:6380` (10 telemetry, 12 clock, 13 stream, 14 events, 15 socket). Override with `REDIS_TEST_*` env vars per file. Vitest runs those five **serially** in the `redis` project; everything else runs in parallel. Use `connectTestRedis` from `tests/helpers/redis-test.ts` when adding another Redis suite.

Redis also holds the state the download failover needs, and it is not in the database:

- **Offline skips and their clocks** (which peers are skipped and for how long).
- **Download telemetry** (bytes, speed, slskd state, and the queue and stall clocks). Each download's entry expires after 7 days.

While Redis is down, downloads still update their state from slskd, but their progress is blank, and stall and queue expiry pause until Redis is back. A file is not given up for stalling or waiting during the outage. A hedge that has already started can still settle, since that needs no Redis data.

Back up the `redis-data` volume with your other state, or accept that skips and clocks restart empty after a restore. Compose names it `<project>_redis-data`, for example `discogs_slskd_redis-data`:

```bash
docker run --rm -v discogs_slskd_redis-data:/data -v "$PWD/backup:/backup" alpine \
  tar czf /backup/redis-data.tgz -C /data .
```

`docker compose down -v` deletes that volume, and with it every skip, clock and telemetry sample. The collection and the library are not affected, since they are in SQLite and in your folders.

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

## Packaging as a desktop app

`yarn build` produces three things in `dist/`: the bundled server (`dist/server`), the built UI (`dist/web`), and
the shell's two CommonJS files (`dist/electron`). `yarn dist:mac` then wraps them in an unsigned `.app` and a zip
under `release/`.

```bash
yarn dist:mac    # release/mac-arm64/darksoulseek.app + a zip, unsigned
yarn electron:dev  # build, then run the shell against that bundle
```

### Installing on macOS (unsigned build)

The zip is not code-signed. macOS blocks the first launch until you clear the quarantine flag or use **Open** once.
Each zip also contains **README.txt** (same folder as `darksoulseek.app`) with only those first-launch steps.

1. Unzip `release/darksoulseek-*-arm64-mac.zip` (double-click, or expand it in Finder).
2. Drag **darksoulseek.app** into the **Applications** folder in Finder (open **Applications** from the sidebar, or choose **Go → Applications**).

**Option A — Terminal (copy and paste)**

1. Open **Terminal**: press **⌘Space**, type `Terminal`, press **Return**. Or open **Applications → Utilities → Terminal**.
2. Copy this line, paste it into Terminal, press **Return**:

   ```bash
   xattr -cr /Applications/darksoulseek.app
   ```

3. Open **darksoulseek** from **Applications** like any other app (Spotlight, Launchpad, or double-click in Finder).

**Option B — no Terminal**

Right-click **darksoulseek** in **Applications** → **Open** → **Open** in the dialog. You only need to do this once; later launches work with a normal double-click.

To update, replace **darksoulseek.app** in **Applications** with the new copy from the zip. Your data under `~/Library/Application Support/darksoulseek` is unchanged.

The bundle also carries the media binaries it shells out to. **Cover art uses a bundled `ffmpeg`**, not one on the
system: `build-electron` copies `node_modules/ffmpeg-static/<binary>` to `dist/ffmpeg/`, and `electron-builder`
packs that directory as a resource. `src/library/cover-art.ts` looks for it at `<resources>/ffmpeg/` first, then
`node_modules/ffmpeg-static/` for a dev checkout, then a bare `ffmpeg` on `PATH`. Nothing asks the user to install
it, and `ffprobe` is not needed: the picture check runs `ffmpeg -map 0:v -f null -`, whose exit status is the answer.

### Windows and Linux

The ffmpeg side is already portable. `ffmpeg-static` downloads the build for whichever platform `yarn install` ran
on, and names it `ffmpeg.exe` on Windows, so both the copy in `build-electron.ts` and the lookup in
`cover-art.ts` pick the name per platform. Tests take the same binary from `node_modules`, so they need no system
install either. On Linux, `ffmpeg-static` ships a glibc build; an Alpine or musl-based dev container is the one
case that will not start it.

### Windows

`build:all` builds both platforms and copies both zips to Google Drive. `yarn dist:win` builds only the Windows
one. Nothing is installed on this machine: the Windows artifact is a portable zip, so you unzip it and run
`darksoulseek.exe`.

```bash
yarn build:all      # verify:release, mac zip + boot check, Windows zip + boot check, both to Drive
yarn dist:win       # Windows payload only; still copies to Drive
yarn install:mac    # separately, installs release/mac-arm64 into /Applications
```

The Windows build is cross-built from macOS. That is safe because the server and the Electron shell are plain
JavaScript; only the two binaries differ, and each is fetched per target:

| Piece | macOS | Windows |
| --- | --- | --- |
| slskd | `slskd-0.26.2-osx-arm64.zip` → `dist/slskd-darwin-arm64/` | `slskd-0.26.2-win-x64.zip` → `dist/slskd-win32-x64/` |
| ffmpeg | `node_modules/ffmpeg-static/ffmpeg` | `ffmpeg-static` `b6.1.1` win32-x64 → `dist/ffmpeg-win32-x64/` |

Both are checksum-pinned (`scripts/fetch-slskd.ts`, `scripts/fetch-ffmpeg-win.ts`). Each target gets its own
folder, so building one platform never overwrites the other's payload — a shared `dist/ffmpeg` used to be exactly
how a Mach-O binary ends up inside a Windows zip, where it builds fine and fails on the user's machine.

`scripts/verify-release-target.ts` is the gate that catches that: it checks each binary's magic number against the
target, so a mac binary in the Windows payload fails the build with a message naming the file.

What a Windows install uses at runtime:

- **Data directory.** `%APPDATA%\darksoulseek`, via `app.getPath("userData")` in the shell and `defaultDataDir()`
  for the non-Electron entry point.
- **Folder defaults.** `%HOMEPATH%\Music\slskd`, and drive-letter paths (`C:\…`) are accepted by the wizard.
- **Engine lifecycle.** `slskd.exe` is spawned with `windowsHide`, so no console window appears; the tray menu's
  Quit and Start/Stop entries are the only window-less controls.
- **`.env` values** are written bare, never quoted: `process.loadEnvFile` does not strip quotes, and every Windows
  path contains a backslash, so a quoted path would arrive with literal `"` characters and fail every `fs` call.

Linux is not built: slskd and ffmpeg both publish Linux builds, so it would follow the same two-binary pattern,
but nobody has asked for it and there is no verification path here.

The server itself was already portable: every OS-specific call branches (`open` / `explorer` / `xdg-open` for
folders, PowerShell / `zenity` / `osascript` for the folder dialog). A Linux user can still run it with
`yarn dev` or `yarn build:web && yarn start`, and gets cover art from the bundled binary.

## Importing your collection

**Settings → Discogs → Sync collection** reads your whole collection straight from the Discogs API. No CSV, no
file to download: artist, title, label, format, year, folder, rating, media and sleeve condition, notes, genres,
styles and covers all come from one walk of the collection endpoint.

```bash
curl -X POST http://127.0.0.1:3000/api/discogs/sync -H 'Content-Type: application/json' -d '{"full":true}'
```

This is the whole import on a fresh database. It needs a Discogs username and token (see
[Discogs metadata](#discogs-metadata)); without them the app runs normally and only the CSV works.

A collection CSV exported from Discogs works too, for a one-off or offline import. Pick it in **Settings**, or
send it to the API:

```bash
curl -X POST http://127.0.0.1:3000/api/imports \
  -H 'Content-Type: text/csv' \
  -H 'X-Filename: parisgoodrecords-collection-20261020-2011.csv' \
  --data-binary @parisgoodrecords-collection-20261020-2011.csv
```

The response shows counts for new and updated releases. Importing the same file again changes nothing. Duplicate
`release_id`s are collapsed, and the later row in the file wins for metadata.

Both paths write the same columns through one function (`src/discogs/write-fields.ts`), so a record looks the same
whichever way it arrived. Two differences are worth knowing:

- **Format.** The CSV export uses a compact code list (`2x12", Album`); the API sends the full description list
  (`2xVinyl, 12", 33 ⅓ RPM, Album`). A synced row is more verbose, not wrong.
- **Artist.** The API sends artists as separate entries with the join text between them, rendered back into one
  string (`Domu` + `Feat.` + `Face` → `Domu Feat. Face`). Discogs applies its own case rules to the export, so
  `Mark de Clive-Lowe` from the API can read `Mark De Clive-Lowe` in a CSV.

## Discogs metadata

Both optional endpoints need a Discogs personal access token and your username:

```bash
DISCOGS_USERNAME=your-discogs-username
DISCOGS_TOKEN=your-personal-access-token
```

With those set, **Settings → Discogs** has three buttons, and the same calls are available directly:

```bash
# Read every page: insert what is missing, refresh the collection fields of what is stored.
curl -X POST http://127.0.0.1:3000/api/discogs/sync -H 'Content-Type: application/json' -d '{"full":true}'

# Only the newest pages. Stops at the first page it already knows.
curl -X POST http://127.0.0.1:3000/api/discogs/sync

# Only genres, styles and covers. Writes nothing else.
curl -X POST http://127.0.0.1:3000/api/discogs/enrich

# Embeds the Discogs cover into the audio files of every downloaded release, with cover.jpg as the fallback.
curl -X POST http://127.0.0.1:3000/api/library/covers
```

- `sync` owns the fields a CSV row carries: catalog number, artist, title, label, format, year, rating, collection
  folder, date added, media and sleeve condition, notes. It also fills genres, styles and covers in the same pass,
  so on a fresh database one `full` run is all you need. It never touches status, library path, candidates or
  downloads.
- `sync` is additive and never removes a release. It pages newest-first and stops at the first page it already
  knows, so a routine run is three requests: folder names, custom field ids, one page. A record deleted from
  Discogs keeps its row here. Send `{"full":true}` (Settings → **Sync collection**) to walk every page instead,
  which is the only way to find a record added long ago: a page read costs one request per 100 records.
- `enrich` writes only `genres`, `styles`, `cover_url` and `thumb_url`, and never inserts. Use it to refresh
  metadata without re-reading the collection fields.
- Cover art travels with the music: when a release settles into the library, `pollDownloads` embeds the Discogs
  cover (`cover_url`, falling back to `thumb_url`) into every FLAC, MP3 and M4A of the folder with `ffmpeg` stream
  copy, so a track copied on its own still shows its album. A folder whose format cannot carry a picture (WAV,
  AIFF, AAC, Ogg) gets a `cover.jpg` beside the audio instead, and a folder that already has an image keeps it.
  The binary ships with the app (`ffmpeg-static`, copied to `dist/ffmpeg` by `build-electron`), so nothing is
  installed by hand; a dev checkout resolves the same package under `node_modules`.
  **Settings → Cover art → Fill missing covers** runs the same pass over everything already downloaded.
- Metadata tags: when a release settles, empty **artist / album / genre / year / label** fields are filled from the
  database (existing tags are never overwritten). WAV uses RIFF INFO for Rekordbox; MP3, FLAC and AIFF use their
  normal tag containers. **Settings → Metadata tags → Write metadata tags** runs the bulk pass (and can fetch
  tracklists from Discogs when configured). `POST /api/library/tags` is the same operation.
- Without a token the app runs normally: the buttons are disabled and the endpoints answer 503.
- Country is not read. It exists only on the per-release endpoint, so getting it would cost one request per record.

## Using it

The app has seven pages, each with its own URL:

| Page | URL | What it owns |
| --- | --- | --- |
| Collection | `/` | The library, with genre, decade, letter and status filters and four sort orders |
| Waiting | `/waiting` | Releases queued for search, searching, or waiting for you to pick a candidate |
| Downloads | `/downloads` | Transfers in flight, with the reason each one is where it is |
| Failed | `/failed` | Failures grouped by cause, with the retry that fits each |
| Manual search | `/manual` | Search Soulseek for any words, whether or not the release is in your collection |
| Monitor | `/monitor` | Searches, queue position, and the activity log |
| Settings | `/settings` | Import, page size, matching rules, quality order, auto-retry, Discogs |

Filters live in the URL, so a filtered view is a link and reload keeps it: `/?genres=House&decades=1990&sort=added&page=2`. Typing in the search box replaces the current history entry rather than adding one, so Back still leaves the page.

1. In the Collection, filter to what you want and pick a status tab (**Not searched**, **All**, **Downloaded**) or a sort order (Artist, Title, Year, **Recently added** = last filed to your library, **Added to Discogs** = collection import date).
2. **Search all N** queues everything the current filter matches, not only the visible page. The limit is 2,000 releases per run, and the button says so when the filter is wider. Tick individual rows to search a subset instead. Searches go out in waves of `BATCH_SIZE` (default 25), with `SEARCH_CONCURRENCY` (default 2) at a time across all batches.
3. **Waiting** lists what is queued, being searched, or has candidates to pick from. Select releases there and **Remove from search** to put them back in the collection.
4. Open a release to review its candidates. They are ranked by quality (FLAC, WAV, ALAC, MP3 320, Low MP3, other), then size check, then completeness within a tier (a single track ranks below a full folder of the same release), then match score, upload speed, free slot, and queue length. Nothing downloads without an explicit click. The panel also shows the cover, genres, styles, condition and any collection note.
5. Download a whole folder or chosen tracks. **Downloads** shows the transfer set with file counts, speed, peer queue depth, the reason it is waiting, and Retry / Choose / Cancel per row. When all files finish, the release moves to `LIBRARY_DIR/Artist - Title/` and leaves this page; it is then findable under the Collection's **Downloaded** tab.
6. A finished release can take another source from its candidates. The new files are added next to the earlier ones in the album folder, so an album can mix sources. Name clashes get a ` (2)` suffix.

### Manual search

`/manual` searches Soulseek for anything, not only what is already in your collection. One box, one result, and a
**Release / Track** switch that changes what the search is actually looking for.

- **Release** (the default): whole folders. An album or a single, matched on the folder name, with one candidate per
  peer — so a peer's other albums do not fill the list.
- **Track**: one file. Matched on the file name *and* the folder, because a peer often puts only the track title in
  the file (`02 Radioactivity.flac`) and leaves the artist to the folder. Every file is its own candidate, so the same
  peer can hold several songs.
- The mode you pick is remembered in `localStorage` (`discogs_slskd.manual_search_mode`), so it survives a reload and
  a browser restart.
- Type anything you would type into Soulseek — an album, one track, half a name — and press **Search**. Discogs names
  the release so answers can be judged. If it has no answer the typed words are searched as they are, which is fine.
- The result card shows what Discogs calls it (year, label, catalog number), the status, and the top three candidates
  in the usual order. A single-file candidate is named by its file, not its folder. **Pick a candidate** opens the
  full panel; nothing downloads without an explicit click.
- **Not the release you meant?** opens the other Discogs matches. Picking one re-runs the search against it, keeping
  the words you typed as the query.
- Nothing here is added to your collection. A release you do not own is searched on a tracking row
  (`in_collection = 0`), so it is never listed, counted, filtered, bulk-searched or re-searched. If the record later
  really enters your collection, that same row becomes a library row and fills in its catalog number, folder and
  condition — a sync never inserts a duplicate.
- **Earlier manual searches** lists those rows, because no other page does. Opening one brings its candidates back.
- Discogs is a catalogue, not a store for files: its API has no download endpoint, so the audio always comes from
  Soulseek. The Discogs release page opens in a new tab if you want to buy the record.

## Source failover

A download that its peer refuses, stalls on, or leaves queued too long moves to the next source for the same track, so one slow or offline peer does not fail a whole release. A release only shows as failed when no other source is left.

- **Offline peers.** When slskd says a peer is offline, that peer is skipped for `offline_skip_minutes` (default 60) across all releases. The skip only counts while the app runs, and a link outage to slskd clears every skip once the link is back. If Redis is down, no skip is applied, so the peer is tried.
- **Queue limit.** A file still queued at its peer after 5 minutes is given up and moves to another source. A file that stops moving bytes for 2 minutes is given up the same way.
- **Hedge (off by default).** With `hedge_enabled` on, a file with no start after 45 seconds is also sent to the second-best source for that track, if that peer has a free upload slot. The first copy to start wins: the other is cancelled in slskd and its partial file is removed. A track is hedged at most once. The hedge never changes which candidate is marked as chosen.
- **Countdown.** A queued file shows when it moves on: "tries another peer" (a hedge is possible) or "gives up" (the queue limit). It counts down in the browser, and reads "Checking for another peer…" at zero until the next update.
- **Peer memory.** A peer whose queued files gave up twice in the last 7 days ranks below the other peers in the candidate list.
- **Auto-retry (off by default).** Settings → **Auto-retry** retries failed downloads on a timer. Each attempt runs the same retry as the button: other sources first, then the same peer again, so a peer whose queue was too long gets another chance. The wait starts at the setting (default 30 min) and doubles per attempt, capped at a day; after 5 attempts it stops and logs it, and pressing Retry by hand starts the count over. A release waits a full delay after its last failure, and again after an attempt that could not send anything. Only download errors are retried; a failed search still needs a new search.

The offline skip and hedge are rows in the `settings` table of the database. There is no screen for them yet. `offline_skip_minutes` takes effect at the next skip. To turn the hedge on, write `hedge_enabled` as `1`; to turn it off, write `0` or delete the row.

## Checks

```bash
yarn test:critical   # critical-path integration (no Redis). Pre-commit hook runs this.
yarn test            # Redis preflight, then full Vitest (docker compose up -d redis)
yarn typecheck       # tsc + vue-tsc
yarn hooks:install   # optional: enforce test:critical + typecheck on git commit
```

The suite reads `tests/fixtures/collection.csv`, a trimmed Discogs export, so it runs on a fresh clone with nothing downloaded.

## Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| `503 slskd is not configured` | `SLSKD_API_KEY` is empty in `.env`. Re-run setup at `/setup`. |
| Searches return 0 results | Port 50300 isn't forwarded or reachable. Settings → **Check connections** says which of the two it is. Confirm slskd is logged in with `docker compose logs slskd`. |
| Finished downloads not found or not moved | `SLSKD_DOWNLOADS_HOST_DIR` doesn't match the bind mount in `docker-compose.yml`. Recreate the container after changing `.env`. |
| Port 3000 already in use | Set `APP_PORT` in `.env`. It is boot-only, so the file is the only place. |
| A setting changed in Settings did nothing | Folders and limits apply on the next restart: the services reading them are built once at boot. |
| Forwarding worked, then broke after a reboot | The Mac got a new LAN IP. Check the Private Wi-Fi address is **Fixed** and the DHCP reservation matches the Mac's MAC. |
| Search start returns HTTP 429 | slskd is rate-limiting. The client retries with backoff, so this is usually harmless. |
| Downloads show "Paused while Redis is down" | Redis is not reachable. Start it with `docker compose up -d redis`. Nothing is lost; the clocks resume where they stopped. |
| A cancelled download's partial file is still in the incomplete folder | `SLSKD_INCOMPLETE_HOST_DIR` does not match the bind mount of `/app/incomplete`. The app looks for the partial in `<that folder>/<username>/`. |
| The wizard never appears | A previous run marked setup done. Delete the `onboarding_done` row from the `settings` table, or just use Settings. |

## Configuration

Everything the app reads, and where each value belongs. A value in the `settings` table wins over `.env`.

| Setting | `.env` | Settings screen | Applies |
| --- | --- | --- | --- |
| Host, port, database path | required (boot) | no | restart |
| Redis URL | required (boot) | no | restart |
| Soulseek account, slskd API key, slskd folders, `PUID`/`PGID` | required (Docker) | wizard only | container recreate |
| Library folder | fallback | yes | restart |
| Batch size, search concurrency, search timeout | fallback | yes | restart |
| Discogs username and token | fallback | wizard and API | restart |
| Match mode, quality order, page size, auto-retry, hedge, offline skip | no | yes | immediate |

## Project docs

- `docs/brainstorms/2026-10-20-soulseek-collection-brainstorm.md`: decisions.
- `docs/plans/2026-10-20-feat-discogs-soulseek-collection-tracker-plan.md`: the plan and phases.
- `docs/plans/slskd-api-notes.md`: slskd endpoints and response shapes, as observed live.
- `AGENTS.md`: what an agent needs that the README does not say, including the live-update emit rule.
