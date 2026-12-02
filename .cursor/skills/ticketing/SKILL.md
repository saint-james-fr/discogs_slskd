---
name: ticketing
description: End-to-end Matt Pocock triage for bugs and small fixes — GitHub issue, fix, tests, PR, green check, close. Use when the user says /ticketing, "ticket this", "handle end-to-end", or wants issue + fix + ship in one pass.
---

# `/ticketing`

Run the full loop for a reported bug or a fix already in progress. Issues track truth; **PR + green Check** is what ships ([`docs/agents/ci.md`](../../docs/agents/ci.md)). Labels follow [`docs/agents/triage-labels.md`](../../docs/agents/triage-labels.md); `gh` ops in [`docs/agents/issue-tracker.md`](../../docs/agents/issue-tracker.md).

## When to run

- User says **`/ticketing`**, “ticket this end-to-end”, “create the issue and ship the fix”, or similar.
- A chat session already has a **repro + root cause + code change** and the user wants tracker hygiene, not more exploration.

Do **not** skip fixing work to file paperwork first unless the user asked for **issue-only**.

## Preconditions

1. `gh repo view --json nameWithOwner` → must be **`saint-james-fr/discogs_slskd`** (or the user’s fork they own). Never file into `mattpocock/skills`.
2. Know **symptom** (error string, URL, release id), **cause** (one sentence), and **verification** (test command ± manual step).

## Pipeline (default: fix in the same session)

Copy and tick mentally:

```
[ ] 1. Ticket
[ ] 2. Triage label
[ ] 3. Fix + regression test (if not done)
[ ] 4. Check ladder
[ ] 5. Commit (only if user asked or /ticketing implies ship)
[ ] 6. PR + Fixes #N
[ ] 7. CI green
[ ] 8. Close issue with closure comment
```

### 1. Ticket

**No issue yet** — create with a heredoc. Title: `fix(<scope>): <short symptom>` for bugs.

Body template:

```markdown
## Symptom
<exact UI/API error, route, release id if any>

## Repro
<steps; dev-web flags; no live app paths unless user explicitly used them>

## Expected / actual
Expected: …
Actual: …

## Acceptance
- [ ] `just test <filter>` (name the test)
- [ ] Manual: … (only if required)

## Notes
<optional root-cause hypothesis before fix lands>
```

```bash
gh issue create --title "..." --body "$(cat <<'EOF'
...
EOF
)"
```

**Issue exists** — `gh issue view <n> --json number,title,body,labels,state`. Append repro or AC with `gh issue comment` if the thread was in chat.

**Fix already committed** — still create (or use) an issue; reference the commit in the closure comment.

### 2. Triage

New issues get `needs-triage` automatically (`.github/workflows/triage-label.yml`).

| Situation | Labels |
|-----------|--------|
| You are implementing now, spec is clear | `--remove-label needs-triage --add-label ready-for-human` (or `ready-for-agent` if an AFK agent will take the next PR) |
| Missing repro / logs | `needs-info` + comment listing what you need |
| Duplicate / invalid | `wontfix` + close comment |

Assign yourself when you claim it: `gh issue edit <n> --add-assignee @me`.

### 3. Fix + test

Follow **AGENTS.md** placement (domain `decide` + table test for rules, scenario for journeys, etc.).

- Bug in download/refusal → smallest **domain** or **scenario** test that fails without the fix.
- New refusal reason → corpus manifest if the project already tracks that axis ([`AGENTS.md`](../../AGENTS.md) “corpus” row).

### 4. Check ladder

While iterating: `just check-changed`.

Before push / PR: `bash scripts/check-ci.sh` (matches CI **gate**) or `just check` if the user asked for full gate.

Name the **exact** `just test …` or `cargo test -p …` in the issue AC and PR test plan.

### 5. Commit

Only when the user asked to commit or **`/ticketing`** clearly means ship. Conventional commits: `fix(acquire): …`.

### 6. PR

```bash
git push -u origin HEAD
gh pr create --title "..." --body "$(cat <<'EOF'
## Summary
- …

Fixes #<N>

## Test plan
- [ ] `just test …`
- [ ] Manual: …

EOF
)"
```

Do not push or merge unless the user asked.

### 7. CI

`gh pr checks` — **gate** and **slskd contract** must pass. If red, fix and push; do not close the issue on a failing PR.

### 8. Close issue

After merge (or if the user only wanted local fix + documented issue):

```bash
gh issue comment <n> --body "Fixed in <PR URL or commit sha>.
Root cause: …
Regression: <test name>.
Manual: <verified or not — say what you did>."
gh issue close <n>
```

If the PR is open but merged via UI, close when merge lands.

## Modes

| User intent | Order |
|-------------|--------|
| **`/ticketing` on live bug** | Repro → issue → fix → test → check → commit/PR (ask before push if unclear) |
| **`/ticketing` after fix in chat** | Issue (retro) → point at commit → PR if not on remote → close |
| **`/ticketing issue-only`** | Steps 1–2 only; label `needs-info` or `ready-for-agent` with AC |
| **`/ticketing #42`** | Fetch issue → implement AC → PR `Fixes #42` → close |

## Output back to the user

End with:

1. Issue URL
2. PR URL (if any)
3. Commands run for verification
4. Manual step left for them (e.g. restart dev-web, retry release page) if you did not run it

## Do not

- Close an issue without a regression test or an explicit “won’t add test because …” in the closure comment.
- Label `ready-for-agent` without runnable acceptance criteria.
- Treat issue close as release (R7: release is manual workflows).
- Force-push or merge without user request.

## Reference

- Triage labels: [`docs/agents/triage-labels.md`](../../docs/agents/triage-labels.md)
- `gh` commands: [`docs/agents/issue-tracker.md`](../../docs/agents/issue-tracker.md)
- CI: [`docs/agents/ci.md`](../../docs/agents/ci.md)