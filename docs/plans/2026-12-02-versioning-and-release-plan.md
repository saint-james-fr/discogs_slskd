# Versioning & release — Rust 2.x era

**Status:** implemented (2026-12-02)  
**Brainstorm:** [2026-12-02-versioning-and-release-brainstorm.md](../brainstorms/2026-12-02-versioning-and-release-brainstorm.md)

## Goal

One **`VERSION`** at repo root drives desktop Help/diagnostics (`get_app_info` → Tauri `package_info`), daemon `CARGO_PKG_VERSION`, release tags, and Versio changelogs. First GA line: **2.0.0** after Electron **1.0.66** and internal **rebuild-v0.5.*** tags.

## Decisions (locked)

| # | Decision |
|---|----------|
| D1 | Public semver **2.0.0+** (not continuation of 1.0.66 patch line) |
| D2 | SSOT: root **`VERSION`**; propagate via **`just sync-version`** |
| D3 | Shipped crates inherit **`[workspace.package].version`** (`core`, `api`, `runtime`, `daemon`, `src-tauri`) |
| D4 | `domain` / `testkit` stay **0.1.0** (libraries, not user-facing build) |
| D5 | **`.versio.yaml`** restored; `prev_tag: rebuild-v0.5.2` until **v2.0.0** ships |
| D6 | Bundle ID stays **`com.darksoulseek.rebuild`** for 2.0.0 |
| D7 | Display **2.0.0** only in UI (no “(rebuild)” suffix) |
| D8 | Daemon shares app version (same workspace version as desktop) |
| D9 | No git history rewrite; conventional commits forward-only |

## Artifact map

| File | Role |
|------|------|
| `VERSION` | Edit this to bump |
| `Cargo.toml` `[workspace.package].version` | Rust crates + lockfile |
| `src-tauri/tauri.conf.json` | Tauri bundle / `package_info` |
| `web/package.json` | Web tooling only |
| `.versio.yaml` | Release changelog + `v*` tags |
| `scripts/sync-version.sh` | Propagate `VERSION` |
| `scripts/check-version-sync.sh` | `just check` gate |

## Day-to-day

1. Bump **`VERSION`** (semver).
2. Run **`just sync-version`** (or rely on release script to call it).
3. Commit `VERSION` + synced files + `Cargo.lock` when crate versions change.

## Shipping v2.0.0

Release CI is `/.github/workflows/release.yml` (tag `v*` publishes; dispatch rehearses). See
[first-release-pipeline-plan](2026-12-04-first-release-pipeline-plan.md).

1. **`just verify-release`**
2. Merge **`develop` → `main`**.
3. Tag **`v2.0.0`** on `main` and push it. Versio's computed next version is only `1.1.0` from
   `rebuild-v0.5.2`, while `VERSION` is deliberately `2.0.0`, so `versio release` reports "no change" and does not
   tag. The first major tag is manual; 2.0.1+ is Versio's once `prev_tag` names `v2.0.0`.
4. **Release** workflow builds macOS arm64/x64, Windows x64, the daemon and the server image, then publishes.
5. Set **`.versio.yaml` `prev_tag`** to **`v2.0.0`** after the tag exists (for 2.0.1+), and merge `main` back into `develop`.
6. Release notes live in **`.github/release-notes/v2.0.0.md`**.

## Verification

| Check | Command |
|-------|---------|
| Versions aligned | `scripts/check-version-sync.sh` (in `just check`) |
| In-app string | Dev desktop → Help → About shows **2.0.0** |
| Daemon | `darksoulseekd` health JSON `version` field **2.0.0** |

## Out of scope (later)

- **`com.darksoulseek`** bundle ID migration
- Root `package.json` revival
- `just release` one-shot wrapper (Versio + verify + tauri build)