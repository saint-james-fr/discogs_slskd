---
date: 2026-12-02
topic: versioning-and-release
---

# Versioning & release workflow (Rust / Tauri era)

## What We're Building

A single, repo-wide **application version** that drives the shipped **Tauri desktop** build (Help page, diagnostics, release tags), replaces the removed Electron + root `package.json` + `.versio.yaml` flow, and marks the first public Rust release as **2.0.0** — a deliberate breaking line after Electron **1.0.66** and internal **0.5.x** rebuild tags.

## Historical baseline (verified)

| Era | Last tag / version | Where it lived |
|-----|-------------------|----------------|
| Electron (`electronjs`) | **1.0.66** (`1.0.46`–`1.0.66`) | Root `package.json`, `.versio.yaml`, `scripts/versio-local-release.ts` |
| Rust rebuild (pre-GA) | **0.5.3** (`rebuild-v0.5.2` … `rebuild-v0.1.0`) | `src-tauri/Cargo.toml`, `tauri.conf.json`, `web/package.json`, `crates/*` |
| Versio config | Removed from `main`; last snapshot on git tag **`versio-prev`** (`.versio.yaml` → `package.json`) | — |

**In-app today:** `get_app_info` → Tauri `package_info().version` (desktop crate / `tauri.conf.json` alignment). Help page and dev tooling consume that string.

## Why This Approach

Three sensible release models were on the table:

### Approach A: Continue 1.0.x from Electron (`1.1.0`)

**Pros:** Familiar line for anyone who tracked `1.0.66`.  
**Cons:** Understates the stack swap; blurs “rebuild beta” vs GA.  
**Best when:** Treating Rust as a drop-in upgrade with no messaging change.

### Approach B: Product-line reset at `1.0.0`

**Pros:** Clean “GA” story after `0.5.x`.  
**Cons:** Semver goes *backward* relative to `1.0.66`; support and release notes get confusing.  
**Best when:** Willing to abandon the old number line entirely in docs only.

### Approach C: **2.0.0 — new era (chosen)**

**Pros:** Honest semver break after Electron; room for migration guides; internal `0.5.x` stays clearly pre-release.  
**Cons:** Users must understand 2.0 ≠ “patch after 1.0.66”.  
**Best when:** Rust + Tauri + data/layout differences are real breaking changes (this project).

**Git history:** ~109 non-conventional subjects on `main` vs ~433 conventional — mostly legacy noise. **Forward-only** conventional commits + a correct `prev_tag` avoids `filter-repo` cost.

**Version SSOT:** A root **`VERSION`** file (language-agnostic) fits the split layout (`web/`, `crates/`, `src-tauri/`) better than reviving root `package.json` or trusting five manual bumps.

## Key Decisions

- **First shipped Tauri version:** **2.0.0** (breaking major after Electron **1.0.66**).
- **History rewrite:** **No** — adopt tooling from current `main`; changelog quality improves going forward.
- **Single source of truth:** Root **`VERSION`** (or `version.toml`); release step syncs into Cargo workspace members, `src-tauri/tauri.conf.json`, and `web/package.json` so Help/diagnostics stay correct.
- **Bundle identifier:** Keep **`com.darksoulseek.rebuild`** for the 2.0.0 release; revisit canonical `com.darksoulseek` in a later release if needed.
- **Versio:** Restore **`.versio.yaml`** configured for the new file layout and `prev_tag` strategy (see open questions).
- **Tags:** Retain historical tags (`1.0.66`, `rebuild-v*`) for archaeology; new line uses **`v2.0.0`** (or existing tag convention — align in plan).

## Resolved Questions

- **Electron last version:** `1.0.66` on `electronjs`, not lost — still in git tags.
- **Current dev version:** `0.5.3` everywhere user-visible until we bump to `2.0.0` for release branch.
- **`version.yaml`:** User removed it; no blocker — greenfield **`.versio.yaml` + `VERSION`**.

## Open Questions

- **`prev_tag` for first 2.0.0 changelog:** `rebuild-v0.5.2`, a new `versio-prev` at pre-bump HEAD, or `1.0.66` (cross-era notes only)?
- **`darksoulseekd`:** Same **2.0.0** as desktop, or independent daemon semver under `deploy/`?
- **Release automation:** Versio-only vs `just release` wrapper (bump `VERSION`, sync, `verify-release`, Tauri bundle tag)?
- **Display string:** Show `2.0.0` only, or `2.0.0 (rebuild)` while bundle ID still says `.rebuild`?

## Next Steps

→ `/workflows:plan` — implement `VERSION`, sync script, `.versio.yaml`, initial bump to **2.0.0**, document user-facing “new era” release notes vs Electron **1.0.66**.