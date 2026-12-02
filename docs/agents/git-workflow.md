# Git workflow (linear history)

## Policy

- **Default branch:** `develop`
- **Integrate PRs:** **Rebase and merge** only (`allow_merge_commit` / squash off on GitHub).
- **Stay current:** `git fetch origin && git rebase origin/develop` on feature branches; **`git push --force-with-lease`** after rebase.
- **No** `git merge origin/develop` on feature branches (merge commits on PR heads).

Agents cannot force-push from Cursor (hook). Humans run rebase + `--force-with-lease` locally.

## After `develop` moves (e.g. CI policy merge)

```bash
git fetch origin develop

# branch directly on develop (#3, #7, #9, …)
git checkout <branch>
git rebase origin/develop
git push --force-with-lease

# arch stack (oldest first)
for b in arch/01-library-health-scan arch/02-hero-primary-action \
  arch/03-release-dto-mappers arch/04-remove-release-note \
  arch/05-plan-track-availability arch/06-job-runner-note; do
  git checkout "$b"
  git rebase origin/develop   # only arch/01; see below
done
```

`arch/01` rebases onto `origin/develop`. Each `arch/0N` (N>1) rebases onto **`origin/arch/0(N-1)-…`** (previous stack PR branch).

## Drop a stray merge commit on `develop`

If `develop` has `Merge pull request #…` but the PR was one commit, reset to the tip commit (verify with `git log develop` first):

```bash
git fetch origin develop
git push --force-with-lease origin <linear-tip-sha>:develop
```

Example after a wrongly merge-committed CI PR: tip may be `2414dca` with parent `722eefd`, not the merge commit.