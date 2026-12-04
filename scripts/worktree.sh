#!/usr/bin/env bash
# Worktrees for concurrent agents: one branch, one working tree, one target/ — one shared .git.
#
#   just worktree list                  # branch, dirty count, ahead/behind develop, target size, web deps
#   just worktree add feat/my-thing     # .worktrees/feat-my-thing, branch from origin/develop
#   just worktree add fix/x main        # …from another base
#   just worktree remove feat-my-thing  # refuses when the worktree is dirty
#
# Worktrees live under .worktrees/ (gitignored). The rules that keep concurrent dev runs from colliding — ports,
# stores, target/ — are in docs/agents/concurrent-sessions.md.
set -euo pipefail
cd "$(dirname "$0")/.."
repo="$(pwd -P)"

say() { printf '  %s\n' "$*"; }
die() {
    printf 'error: %s\n' "$*" >&2
    exit 1
}

usage() {
    sed -n '2,/^set -euo pipefail$/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'
    exit 0
}

# origin/develop is the integration branch; fall back for a clone that has never fetched.
base_ref() {
    if git rev-parse --verify --quiet refs/remotes/origin/develop >/dev/null; then
        printf 'origin/develop'
    else
        printf 'develop'
    fi
}

branch_slug() {
    printf '%s' "$1" | tr '/' '-' | tr -cs 'A-Za-z0-9_.-' '-' | sed -e 's/^-*//' -e 's/-*$//'
}

list_worktrees() {
    local root base path name branch dirty counts behind ahead target deps
    root="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"
    base="$(base_ref)"
    printf '%-36s %-26s %6s %6s %6s %8s %5s\n' WORKTREE BRANCH DIRTY BEHIND AHEAD TARGET WEB
    while IFS= read -r path; do
        [[ -d "$path" ]] || continue
        if [[ "$path" == "$root" ]]; then
            name="."
        elif [[ "$path" == "$root"/* ]]; then
            name="${path#"$root"/}"
        else
            name="$path"
        fi
        branch="$(git -C "$path" branch --show-current 2>/dev/null || true)"
        [[ -n "$branch" ]] || branch="(detached)"
        dirty="$(git -C "$path" status --porcelain 2>/dev/null | wc -l | tr -d ' ' || true)"
        counts="$(git -C "$path" rev-list --left-right --count "$base"...HEAD 2>/dev/null || printf '?\t?')"
        behind="${counts%%$'\t'*}"
        ahead="${counts##*$'\t'}"
        target="$(du -sh "$path/target" 2>/dev/null | cut -f1 || true)"
        [[ -n "$target" ]] || target="—"
        if [[ -x "$path/web/node_modules/.bin/vite" ]]; then deps="yes"; else deps="no"; fi
        printf '%-36s %-26s %6s %6s %6s %8s %5s\n' "$name" "$branch" "$dirty" "$behind" "$ahead" "$target" "$deps"
    done < <(git worktree list --porcelain | sed -n 's/^worktree //p')
    if git worktree list --porcelain | grep -q '^prunable'; then
        printf '\n  a worktree directory is gone; run `git worktree prune`.\n'
    fi
    printf '\n  ahead/behind is against %s. WEB=no means run `yarn --cwd web install --frozen-lockfile` there.\n' "$base"
    printf '  Concurrent `just dev-web` needs one port set per worktree (see docs/agents/concurrent-sessions.md).\n'
}

add_worktree() {
    local branch="${1:-}" base="${2:-$(base_ref)}" slug dir
    [[ -n "$branch" ]] || die "usage: just worktree add <branch> [base]"
    slug="$(branch_slug "$branch")"
    [[ -n "$slug" ]] || die "'$branch' has no usable name"
    dir="$repo/.worktrees/$slug"
    [[ ! -e "$dir" ]] || die "$dir already exists"
    mkdir -p "$repo/.worktrees"
    if git show-ref --verify --quiet "refs/heads/$branch"; then
        git worktree add "$dir" "$branch"
        say "created $dir on existing branch $branch"
    elif git show-ref --verify --quiet "refs/remotes/origin/$branch"; then
        git worktree add "$dir" --track -b "$branch" "origin/$branch"
        say "created $dir on new branch $branch (tracking origin/$branch)"
    else
        git worktree add "$dir" -b "$branch" "$base"
        say "created $dir on new branch $branch (base $base)"
    fi
    say "next: yarn --cwd web install --frozen-lockfile   # worktrees do not share node_modules"
    say "next: just check-changed, then a dev run on four free ports:"
    say "      PORT=… VITE_PORT=… SLSKD_PORT=… SLSKD_WEB_PORT=… just dev-web --scratch-db --scratch-library"
}

remove_worktree() {
    local name="${1:-}" dir
    [[ -n "$name" ]] || die "usage: just worktree remove <name>"
    if [[ -d "$name" ]]; then
        dir="$name"
    else
        dir="$repo/.worktrees/$name"
    fi
    [[ -d "$dir" ]] || die "no worktree at $dir"
    dir="$(cd "$dir" && pwd -P)"
    [[ "$dir" != "$repo" ]] || die "refusing to remove the main worktree"
    if [[ -n "$(git -C "$dir" status --porcelain 2>/dev/null)" ]]; then
        die "$dir has uncommitted changes; commit them, or \`git worktree remove --force $dir\` to discard"
    fi
    git worktree remove "$dir"
    git worktree prune
    say "removed $dir"
}

case "${1:-list}" in
list) list_worktrees ;;
add) shift && add_worktree "$@" ;;
remove | rm) shift && remove_worktree "$@" ;;
-h | --help | help) usage ;;
*) die "unknown command '${1}' (list, add, remove)" ;;
esac
