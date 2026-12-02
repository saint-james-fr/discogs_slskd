---
date: 2026-12-02
topic: release-ci
related:
  - 2026-12-02-versioning-and-release-brainstorm.md
  - docs/plans/2026-12-02-versioning-and-release-plan.md
  - docs/agents/ci.md
---

# Release CI — automate ship after green trunk

## What we're building

**GitHub Actions** for: version bump (manual), **full-matrix desktop build** (manual), artifact upload — plus existing **PR Check** on trunk.

**Already in repo (push to GitHub to activate):**

- `.github/workflows/check.yml` → `just check`
- `triage-label.yml`, `needs-info.yml`, `contract.yml`
- `docs/agents/ci.md`

**Branch protection:** API returned **403** (private repo) — set in **Settings → Branches** for `develop` and `main`: require job **just check**.

## Trunk + release flow (locked)

| Branch | Role |
|--------|------|
| **`develop`** | Trunk — PRs merge here; default branch moves here |
| **`main`** | Release line — carries shipped version after sync |

**Sequence:**

1. PR → **`develop`** → green **Check** → merge.
2. **Manual version bump** workflow (or script): bump `VERSION`, `just sync-version`, commit on `develop`, sync **`main`** (and branches) to same version.
3. Tag `v*` locally (Versio optional).
4. **Manual Build release** (`workflow_dispatch`): checkout **`main` @ latest**, `just verify-release`, matrix **macOS + Windows + Linux**, upload to GitHub Release.

Versio stays **off CI** in v1 — humans tag/changelog; CI builds only.

## Why separate Check vs release

PR **Check** stays minutes. Release pays **verify-release** (bench, contract, advisories) + three platform builds once per ship.

## Approaches (release workflow shape)

**Chosen:** **manual dispatch on `main`** + **full matrix** (was Approach C; trigger is dispatch not tag-only).

Alternatives rejected for v1: tag-only macOS (too narrow); CI-run Versio bump (two SSOT risks).

## Key decisions

| # | Decision |
|---|----------|
| R1 | PR CI on **`develop`** (and `main` if needed) |
| R2 | Release = **manual** workflows only, not on every PR |
| R3 | Build workflow checks out **`main`** after version sync |
| R4 | **`VERSION`** SSOT; bump workflow runs `just sync-version` |
| R5 | Full desktop matrix v1 (mac + win + linux) |
| R6 | Artifacts → GitHub Releases |
| R7 | Matt Pocock triage unchanged; issues ≠ release |

## Open questions

1. **Signing:** unsigned build artifacts in CI until Apple/Windows secrets exist?
2. **Daemon image:** same release workflow or stay manual `deploy/`?
3. **Bump workflow:** patch/minor/major input vs freeform `VERSION` string?

## Resolved (session)

- PR CI files written locally; protection via GitHub UI.
- Build ref = **`main`**.
- Trunk = **`develop`**; bump after successful merge; then manual build.

## Next

→ `/workflows:plan` — `develop` branch creation, `check.yml` triggers, `bump-version.yml`, `release-build.yml`, `ci.md` + branch protection checklist.