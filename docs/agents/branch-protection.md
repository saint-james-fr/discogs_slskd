# Branch protection and repo safety

Repo: **saint-james-fr/discogs_slskd** (private, personal account). Default branch: **`develop`** (integration trunk; `main` reserved for releases).

## Branch protection on `main` (required — blocked today)

`gh api …/branches/main/protection` returns **403**:

> Upgrade to GitHub Pro or make this repository public to enable this feature.

**Protected branches are not available** on a **private** repo owned by a **free** personal account. Until one of the options below applies, **anyone with `write` can push directly to `main`** (bypassing PR + Check).

| Unlock protection | Notes |
|-------------------|--------|
| **GitHub Pro** on `saint-james-fr` | Keeps repo private; enable rules in UI |
| **Public** repo | Free tier gets protection (trade-off: visibility) |
| **Organization** with Team | Transfer repo to an org plan that includes protected branches |

### When protection is available — set for `main` (and later `develop`)

In **Settings → Branches** (or **Rules → Rulesets**):

1. Require a pull request before merging (no direct push).
2. Require status checks: **`gate`** and **`slskd contract`** (exact names from [ci.md](ci.md)).
3. Require branches to be up to date before merge.
4. Do not allow bypassing for admins (or document who may bypass).
5. Restrict force-push and branch deletion.

Apply the same rules to **`develop`** first (default branch). Mirror on `main` when release promotion is wired up ([release-ci brainstorm](../brainstorms/2026-12-02-release-ci-brainstorm.md)).

## Already applied via API (2026-12-03)

| Setting | Value |
|---------|--------|
| Merge methods | **Create a merge commit** only (rebase + squash off) |
| Delete head branch on merge | **On** |

### How we merge PRs

| GitHub button | Branch commits on `main` | Extra merge commit? |
|---------------|--------------------------|---------------------|
| **Create a merge commit** (`gh pr merge -m`) | **Same SHAs** as on the PR branch | Yes — one merge commit ties the branch in |
| Rebase and merge | **Rewritten** (new SHAs) | No |
| Squash and merge | **Squashed** into one new commit | No |

Default: **merge commit** so PR commits are ported unchanged. For a **linear `main` with no merge commit** and the same SHAs, merge locally only when fast-forward is possible:

```bash
git fetch origin main && git checkout main && git merge --ff-only origin/<branch> && git push
```

(GitHub’s PR UI does not offer fast-forward-only.)
| Check workflow `permissions` | `contents: read` on both jobs |
| Default `GITHUB_TOKEN` workflow permissions | **Read**; cannot approve PRs |
| Dependabot vulnerability alerts | **Enabled** (PUT) |
| Deploy keys / webhooks | **0** |

## Actions hardening (review in UI)

**Settings → Actions → General**

- **Fork pull request workflows:** require approval for first-time contributors (recommended).
- **Workflow permissions:** keep **read** repository contents (already set).
- **Allow actions:** consider **Allow *saint-james-fr* and select actions** instead of **all**, once you maintain an allowlist (checkout, rust-toolchain, etc.).

Workflows do not use `pull_request_target` or elevated tokens — fork PRs run with limited secrets by default.

## Secret scanning

On private free accounts, GitHub **secret scanning** and **push protection** stay disabled unless you add Advanced Security or go public. Rely on **GitGuardian** (already on PRs) and local hooks; never commit `.env` / Soulseek or Discogs secrets.

## Collaborators

| User | Role | Risk if no branch protection |
|------|------|--------------------------------|
| `saint-james-fr` | admin | Can push to `main` |
| `turkenberg` | **write** | Can push to `main` without PR |

Until protection exists: agree as a team to **PR-only** to `main`, or downgrade collaborators to **triage** / **read** if they should not land code.

## Agent checklist before merge

1. `gh pr checks` — **gate** + **slskd contract** green.
2. Do not merge if branch protection is off unless you accept direct-push risk consciously.
3. Close linked issue after merge with regression test named in the comment.