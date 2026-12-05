# First release pipeline — v2.0.0 on GitHub

**Status:** released 2026-12-05 (v2.0.0)  
**Related:** [versioning-and-release-plan](2026-12-02-versioning-and-release-plan.md),
[release-ci brainstorm](../brainstorms/2026-12-02-release-ci-brainstorm.md)

## Goal

One tag (`v2.0.0`) produces the first public GitHub Release with cross-platform desktop builds, daemon binaries, a
server image, checksums and notes — and `develop` is merged into `main` by the same change.

## Platform decision

| Platform | Ships | Why |
|----------|-------|-----|
| macOS arm64 + x64 | DMG | Tauri desktop; bundled slskd; sidecar works through the POSIX watchdog. |
| Windows x64 | NSIS + MSI | Tauri desktop; the sidecar needed a real Windows implementation (below). |
| Linux x64 | `darksoulseekd` + container | The Linux product is the server posture (`deploy/README.md`); the desktop stays macOS/Windows. |
| macOS arm64/x64 + Windows x64 | `darksoulseekd` | Same daemon, for a machine you do not want to containerise. |

## Windows sidecar (the release blocker)

The old supervisor was a POSIX shell (`/bin/sh`, `/bin/ps`, `/bin/kill`) with process groups. Windows has none of
those; a Windows build would have installed but never started its bundled engine.

- **macOS/Linux:** unchanged — shell watchdog + process group + pid file reaping.
- **Windows:** `tokio::process::Command` starts `slskd.exe` directly with `CREATE_NO_WINDOW`, then assigns it to a
  **kill-on-close job object** (`win32job`, no `unsafe` in our crate). Closing the job — on stop, on app exit, on
  crash — is the kernel's guarantee that slskd dies with the app. Windows has no `SIGTERM` for a console process, so
  stop is a job close; SQLite's WAL makes the abrupt stop safe.
- The sidecar path is `slskd[.exe]` under the resource dir, and a Windows-only ignored integration test starts the
  real `slskd.exe` in the release workflow.

## Bundle assembly

`scripts/fetch-slskd.sh` now verifies with `openssl` and extracts with `unzip` **or** bsdtar (`tar -xf`), so it runs
in Git Bash. `scripts/stage-sidecar.sh <triple>` puts the pinned slskd distribution — `slskd[.exe]`, `wwwroot/`, `config/`,
`etc/` — at `dist/sidecar/`, the single path `src-tauri/tauri.conf.json` bundles. Shipping only the executable is
not enough: slskd resolves `wwwroot` next to its binary and refuses to start without it. `src-tauri/tauri.windows.conf.json` overrides the bundle targets to `nsis` + `msi`
(the base config's `app`/`dmg` targets are macOS-only).

## Workflow shape (`release.yml`)

1. **prepare** — one SHA for every job; the tag must equal `v<VERSION>`.
2. **verify** — `just verify-release` (full check, corpus, release benches, contract, symbols, advisories).
3. **desktop** — macOS arm64 (`macos-15`), macOS x64 (`macos-15-intel`), Windows x64 (`windows-2022`); smoke tests
   the packaged app on macOS and the real sidecar on Windows.
4. **daemon** — Linux/macOS/Windows `darksoulseekd` tarballs.
5. **server image** — linux/amd64 build; pushes to GHCR when publishing.
6. **publish** — `SHA256SUMS.txt` + notes from `.github/release-notes/<tag>.md`.

Triggers: tag push publishes; `workflow_dispatch` rehearses (`publish=false` by default) and can publish after the
tag exists. Unsigned in v1; release notes say how to open the macOS/Windows build.

## Release sequence (used for v2.0.0)

1. `just verify-release` locally.
2. Merge `develop` → `main` PR after green Check.
3. Tag `v2.0.0` on `main` and push it. Versio dry-run computes only `1.1.0` from the commits since
   `rebuild-v0.5.2`, while `VERSION` deliberately says `2.0.0`; it therefore reports "no change" and does not tag.
   The first major release is a manual tag; after `v2.0.0` exists, Versio owns 2.0.1+ from that `prev_tag`.
4. Watch **Release**; confirm all assets and `SHA256SUMS.txt`.
5. Move `.versio.yaml` `prev_tag` to `v2.0.0`, merge `main` back into `develop`.

## Out of scope

Auto-updater, code signing/notarization, macOS universal DMG (two arch DMGs instead), aarch64 Windows, Linux desktop.
