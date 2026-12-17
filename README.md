<p align="center">
  <img src="web/public/logo.png" width="132" alt="darksoulseek: a sword rising out of blue flames">
</p>

<h1 align="center">darksoulseek</h1>

<p align="center"><strong>Your Discogs collection, hunted on Soulseek and filed into a library that stays yours.</strong></p>

<p align="center">
  <a href="https://github.com/saint-james-fr/discogs_slskd/actions/workflows/check.yml"><img src="https://github.com/saint-james-fr/discogs_slskd/actions/workflows/check.yml/badge.svg?branch=develop" alt="Check"></a>
  <a href="https://github.com/saint-james-fr/discogs_slskd/releases/latest"><img src="https://img.shields.io/github/v/release/saint-james-fr/discogs_slskd?sort=semver" alt="Latest release"></a>
  <img src="https://img.shields.io/badge/desktop-macOS%20%7C%20Windows-2ea44f" alt="Desktop: macOS and Windows">
  <img src="https://img.shields.io/badge/server-linux%2Famd64-2496ED" alt="Server: linux/amd64">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="License: MIT"></a>
</p>

darksoulseek is a local-first **Discogs → Soulseek → library** application. It mirrors the records you track on
Discogs, hunts the missing ones on Soulseek through [slskd](https://github.com/slskd/slskd), ranks what it finds
against each release's tracklist, and files finished albums into your library with Discogs tags and cover art.

It ships as a desktop app for macOS and Windows and as a headless server with the same browser UI. Both run the same
Rust core over one SQLite store per installation; nothing leaves your machine except the Discogs and Soulseek traffic
the app makes itself.

## What it does

1. **Sync** your Discogs Collection, Wantlist and Other records, together with release tracklists, covers, genres
   and styles. The connection is read-only: darksoulseek never writes back to Discogs.
2. **Hunt** a release, a filtered slice of the collection, or a single track. Searches run in the background and rank
   folders by how much of the Discogs tracklist they cover, then by your format order.
3. **Download** the best source at or above your quality floor, then monitor the transfer, wait out peer queues, and
   retry or move on when a source stalls.
4. **File** the finished album as `Artist - Album`, tagged from Discogs, with artwork embedded where the container
   supports it (and a folder `cover.jpg` where it doesn't). Unsafe paths and duplicate copies are caught before they
   become library problems.
5. **Maintain** the library afterwards: one scan finds wrong names and tags, broken catalog paths, missing files,
   untracked files, orphan folders, extra copies and duplicates, and lets you fix them in bulk.

## Highlights

- **Album-aware hunting.** A folder that matches 8 of 8 tracks in MP3 320 beats a folder that matches 1 track in FLAC.
  Missing tracks are searched individually on a growing backoff (15 min → 1 h → 3 h → 12 h → 24 h → weekly), and
  **Search now** skips the wait.
- **A quality floor with an escape hatch.** Auto only queues copies at or above your format order. When every copy is
  below it, the release waits in **Needs you → Under your floor** instead of being downloaded; **Take anyway** is the
  explicit override.
- **Refusals you can overrule.** A manual search download that the matcher refuses (a file whose length is more than
  5 s off the Discogs duration, or whose name does not match the title) shows the reason and a **Download anyway**
  button. It skips that check only; the floor still holds and automation never uses it.
- **A human inbox, not a silent queue.** **Needs you** collects the releases that actually need a decision: errored
  writes, sources that disagree, incomplete tracklists, exhausted retries, stopped searches, fuzzy matches,
  below-floor copies and releases with no source yet.
- **Automation in two switches.** Auto hunt and Auto download run independently, scoped by genre, style, decade,
  status, letter or search text. The wantlist is opt-in.
- **Manual search when the matcher misses.** Type your own Soulseek query — an alternate spelling, a catalog number,
  a compilation — browse the peers, and link the find to a release so it still files correctly.
- **Durable by default.** Hunts, transfers, filings and library scans are jobs in the same store. They survive a
  restart and resume where they stopped; nothing depends on a page staying open.
- **Local-first.** The desktop binds loopback only, the daemon refuses a public bind unless you ask for one, and
  there is no telemetry, no cloud account and no server in the middle.
- **Two postures, one app.** The same Vue UI runs in the Tauri window and in a browser against the headless daemon,
  including as an installable PWA.

## Install

### Desktop

Download the latest build from [Releases](https://github.com/saint-james-fr/discogs_slskd/releases/latest).

| Platform                  | Asset                                          |
| ------------------------- | ---------------------------------------------- |
| macOS 11+ — Apple silicon | `.dmg` (`aarch64`)                             |
| macOS 11+ — Intel         | `.dmg` (`x64`)                                 |
| Windows 10/11 — x64       | NSIS `.exe` (per user) or `.msi` (per machine) |

The desktop bundles **slskd 0.26.2** and **FFmpeg 9.1**, so there is no separate Soulseek engine or media tool to
install. The server image includes FFmpeg too. You can also point the app at an existing slskd in
**Settings → Soulseek**.

Before the first launch:

- The builds are **unsigned**. On macOS, right-click the app → **Open** the first time (or
  `xattr -dr com.apple.quarantine /Applications/darksoulseek.app`). On Windows, SmartScreen may ask you to confirm:
  **More info → Run anyway**.
- There is **no auto-updater** yet: download the next DMG or installer and replace the app.

### Server

`darksoulseekd` runs the same core without a window, serves the browser UI over HTTP, and is meant for a machine that
stays on.

- Container: `ghcr.io/saint-james-fr/darksoulseek` (linux/amd64), tagged with the release version (for example
  `2.1.0`) or `:latest`.
- Tarballs: `darksoulseekd-linux-x64.tar.gz`, `darksoulseekd-macos-arm64.tar.gz`, `darksoulseekd-macos-x64.tar.gz`,
  `darksoulseekd-windows-x64.tar.gz`.

The full guide — compose file, first-run account, folder layout, TLS, PWA install, backups, upgrades and rollback —
lives in [`deploy/README.md`](deploy/README.md). Two things are worth knowing up front:

- The container starts with `--bootstrap-admin`, which creates `admin`/`admin` on an empty store. The app immediately
  asks you to replace that account; do it before exposing the port.
- The daemon has no TLS of its own. A password over cleartext HTTP is a compromised password: terminate TLS in front
  of it, and keep the published port on loopback.

### First run

The onboarding screen asks for your folders, your Discogs token and a Soulseek account, then starts a full Discogs
sync.

1. **Folders** — downloads, incomplete downloads, and the library root. The library is organized as
   `Artist - Album` inside that root.
2. **Discogs** — a personal access token, generated in Discogs under **Settings → Developers**. It stays in the
   system keychain (desktop) or the data folder's `secrets.json` at `0600` (daemon).
3. **Soulseek** — a Soulseek username and password for the bundled engine. Give the app its own account: signing into
   the same account elsewhere disconnects one of the two clients.

Then forward **TCP 50300** on your router to the machine running slskd. Without it, peers cannot reach you, searches
return fewer results, and some transfers never start. **Settings → Connections** checks the port from outside.

App data lives in the platform app-data folder for `com.darksoulseek.rebuild` — on macOS,
`~/Library/Application Support/com.darksoulseek.rebuild/`. That folder holds `app.db`, logs and, for daemon and debug
builds, `secrets.json`; it is what to back up, and copying it while the app is closed is enough. The release desktop
keeps its credentials in the OS keychain instead, so a restored folder may ask for the accounts again. The desktop
and the server never share a live store: quit one before the other takes the folder over.

## How it works

```mermaid
flowchart LR
  D[Discogs] -->|read-only sync| S[(SQLite store)]
  S --> H[Hunt and rank]
  H <-->|HTTP| K[slskd]
  K <--> P((Soulseek peers))
  H --> T[Transfers]
  T --> F[File and tag]
  F --> L[(Library)]
```

Each step is driven by durable jobs in the store rather than an in-memory callback. That is what lets a hunt, a
transfer or a library scan survive a restart and continue from the last decision it committed.

### Modules

| Path             | Package        | Responsibility                                                                                 |
| ---------------- | -------------- | ---------------------------------------------------------------------------------------------- |
| `crates/domain`  | `domain`       | The release aggregate and the pure `decide` function: rules, ranking, plans. No I/O, no clock. |
| `crates/core`    | `dss-core`     | Store, `handle`, job runner, and the adapters to slskd, Discogs, the filesystem and ffmpeg.    |
| `crates/api`     | `dss-api`      | The command surface without a transport, shared by Tauri IPC and the daemon's HTTP routes.     |
| `crates/runtime` | `dss-runtime`  | Paths, posture, secrets and the long-running loops both shells run.                            |
| `crates/daemon`  | `dss-daemon`   | `darksoulseekd`: HTTP server, auth, SSE, backups and the admin CLI.                            |
| `crates/testkit` | `dss-testkit`  | A scenario world that runs the real core with every out-of-process system faked.               |
| `src-tauri`      | `darksoulseek` | The desktop shell: window, keychain, folder pickers, bundled slskd.                            |
| `web`            | —              | The Vue 3 + Tailwind 4 UI used by both the desktop app and the browser.                        |

Design rules worth knowing before changing anything:

- **Functional core, imperative shell.** `decide` is pure; `release::handle` is the only writer of release state. It
  loads, decides and saves in one transaction, and enqueues follow-up jobs in that same transaction.
- **States are enums with data per variant**, never flags plus optional fields. The SQLite schema mirrors them with
  `CHECK` constraints, so an impossible combination cannot be stored.
- **No real I/O by default.** Real adapters are constructed only by the shells; tests and the scenario harness use
  fakes. A rule lives in `decide` with a table test, not in a job.
- **One release aggregate.** A release is loaded and saved whole (~10 tracks), so acquisition state cannot be half
  updated.

The 2.x line is a ground-up Rust + Tauri + Vue rewrite. The legacy Electron/Node app is kept on the `electronjs`
branch; it is not part of this codebase.

## Develop

### Prerequisites

- **Rust 1.95** — pinned by `rust-toolchain.toml`; `rustup` picks it up automatically.
- **Node 26** (`.nvmrc`) and **Yarn 1.22**.
- **just** — the task runner every command below uses.
- **ffmpeg** on `PATH` for artwork work.
- **Docker** — only for `just dev-web`, which runs slskd in a container.

```bash
git clone https://github.com/saint-james-fr/discogs_slskd.git
cd discogs_slskd
yarn --cwd web install --frozen-lockfile
just dev-desktop
```

`just dev-web` gives you the browser UI instead: Vite on 5180, the daemon on 6767, and a Docker slskd on 5030.
Both dev modes use an isolated store under `.dev/` and never touch your real library or the app you actually use.
Add `--scratch-db --scratch-library` for a throwaway run.

| Command               | What it does                                                                                 |
| --------------------- | -------------------------------------------------------------------------------------------- |
| `just dev-desktop`    | Tauri app on an isolated dev store and library.                                              |
| `just dev-web`        | Browser UI + local daemon + Docker slskd (`--scratch-db --scratch-library` for a clean run). |
| `just check-changed`  | Fast gate for the diff: fmt, clippy, types, lint and the touched tests.                      |
| `just check`          | Full gate before a push or a release.                                                        |
| `just test <filter>`  | One test or a group, across Rust and web.                                                    |
| `just fix`            | rustfmt, clippy `--fix`, ESLint, Prettier and Stylelint.                                     |
| `just bindings`       | Regenerate `web/src/shared/ipc/bindings.ts` after an IPC change.                             |
| `just sidecar`        | Stage the pinned slskd binary and `wwwroot` for the desktop bundle.                          |
| `just ffmpeg`         | Stage the pinned FFmpeg 9.1 executable for the desktop bundle.                               |
| `just verify-release` | The release gate: check, corpus, release benches, container contract, advisories.            |
| `just sync-version`   | Propagate `VERSION` into Cargo, Tauri and `web/package.json`.                                |

Concurrent work happens in worktrees, one branch and one `target/` per agent:
`just worktree add feat/my-thing`. See [`docs/agents/concurrent-sessions.md`](docs/agents/concurrent-sessions.md).

### Tests

The suite is layered, and each layer exists for a different bug:

- **Domain table tests** in `crates/domain` cover the rules, input by input.
- **User journeys** in `crates/core/tests/scenarios` run the real core (`handle`, jobs, SQLite) with fakes for slskd,
  Discogs, the filesystem, ffmpeg and the clock.
- **A corpus of curated offers** and download cases (`crates/core/tests/fixtures/corpus`) keeps ranking honest against
  real-world file names; `scripts/check-corpus.sh` is a ratchet.
- **A Docker contract suite** exercises a real slskd (`just test-contract`, needs `DSS_ALLOW_NETWORK_TESTS=1`).

```bash
just test                          # Rust + web
just test rank                     # one filter across both
just check-changed                 # while iterating
just check                         # before pushing to develop
```

## Documentation

- [`AGENTS.md`](AGENTS.md) — invariants, commands, layout and what not to touch. Written for AI agents and useful to
  anyone changing the core.
- [`GLOSSARY.md`](GLOSSARY.md) — the product language: release, track, hunt, source, pick, transfer, filing, surfaces.
- [`docs/design-system.md`](docs/design-system.md) — tokens, primitives and the rules the UI is held to.
- [`deploy/README.md`](deploy/README.md) — running the daemon, Docker, TLS, backups and upgrades.
- [`docs/agents/check-pipeline.md`](docs/agents/check-pipeline.md) — what each gate runs and when.
- [`docs/adr/`](docs/adr) — architecture decision records.

## Data, privacy and backups

darksoulseek is designed to keep your collection, your files and your credentials on your machine.

- The desktop binds nothing beyond `127.0.0.1`. The daemon serves a browser UI, but refuses a non-loopback bind
  unless `--insecure` names the risk, and the shipped container publishes only to loopback.
- Discogs tokens and Soulseek passwords live in the OS keychain on the desktop, or in `secrets.json` at `0600` in a
  daemon data folder. They are never sent to the browser.
- Outbound traffic is Discogs and Soulseek (through slskd). There is no analytics service, no crash reporter and no
  backend account for the app itself.
- To back up a desktop install, copy its data folder while the app is closed. For the daemon, run
  `darksoulseekd backup --data-dir /data`; the snapshot is one folder with `app.db`, `secrets.json` and
  `daemon.json`, taken consistently while the daemon writes.
- Dev runs are sandboxed under `.dev/` and are seeded from the production store once, read-only. There is no flag
  that points a dev build at your live library.

## Contributing

Issues and pull requests are welcome. A few house rules keep the core reviewable:

- Open an issue first for anything larger than a bug fix or a docs change, so the shape can be agreed before the code.
- Use conventional commits (`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`), one commit per finished unit.
- Run `just check` before pushing; CI adds the corpus and contract suites on `develop`.
- Never commit `.env`, `data/`, CSV files or anything from a real library. Use a worktree per concurrent branch.

## License

MIT — see [`LICENSE`](LICENSE).

Third-party components keep their own licenses. The desktop bundles slskd 0.26.2 and FFmpeg 9.1 as separate
executables; neither is linked into darksoulseek. FFmpeg is GPLv3, and its licence and source notice ship inside the
bundle, with the corresponding source tarball attached to each release.

## Acknowledgements

- [slskd](https://github.com/slskd/slskd) — the Soulseek engine the app drives.
- [Discogs](https://www.discogs.com/) — the collection, wantlist and release metadata.
- [Tauri](https://tauri.app/), [Rust](https://www.rust-lang.org/), [Vue](https://vuejs.org/) and
  [Tailwind CSS](https://tailwindcss.com/) — the stack this rewrite is built on.
- The Soulseek network and everyone who still shares their music.
