#!/usr/bin/env bash
# Naming and staleness for the dev slskd container, shared by scripts/dev.sh and its checks.
#
# A run names its container after the checkout it belongs to and its own PID:
#
#   darksoulseek-dev-web-<slug>-<pid>
#
# The PID is what makes cleanup safe with step worktrees: a container whose PID is still alive belongs to a
# `dev.sh` that is still running somewhere (another worktree, another clone) and must not be touched. Only a name
# whose PID is gone is a leftover from a run that was killed outright — SIGKILL cannot be trapped.
#
# Earlier runs used `darksoulseek-dev-web-<pid>` and `darksoulseek-web-<pid>`. Those still parse, so one cleanup
# pass after upgrading does not leave orphans behind.

# feat/mobile-ui → feat-mobile-ui: readable in `docker ps`, safe in a container name.
engine_slug() {
    basename "$1" | tr -cs 'A-Za-z0-9_.-' '-' | sed -e 's/^-*//' -e 's/-*$//' | cut -c1-24
}

engine_container_name() {
    local slug
    slug="$(engine_slug "$1")"
    [[ -n "$slug" ]] || slug="checkout"
    printf 'darksoulseek-dev-web-%s-%s' "$slug" "$2"
}

# Trailing PID of a dev-engine container name; fails on names that are not ours.
engine_pid() {
    if [[ "$1" =~ ^darksoulseek-web-([0-9]+)$ ]]; then
        printf '%s' "${BASH_REMATCH[1]}"
    elif [[ "$1" =~ ^darksoulseek-dev-web-(.*-)?([0-9]+)$ ]]; then
        printf '%s' "${BASH_REMATCH[2]}"
    else
        return 1
    fi
}

# Alive means "this PID still exists", which is the only claim cleanup needs. A reused PID errs towards keeping a
# container, never towards deleting a live one.
engine_alive() {
    kill -0 "$1" 2>/dev/null
}

# Remove dev-engine containers whose dev.sh PID is gone; leave a live sibling worktree's engine alone. Anything
# that is not one of our names is ignored. SIGKILL cannot be trapped, so this is the only cleanup for those runs.
reap_stale_engines() {
    local name pid
    while IFS= read -r name; do
        pid="$(engine_pid "$name")" || continue
        if engine_alive "$pid"; then
            continue
        fi
        printf '  removing stale dev engine %s (pid %s is gone)\n' "$name" "$pid"
        docker rm -f "$name" >/dev/null 2>&1 || true
    done < <(docker ps -a --format '{{.Names}}' 2>/dev/null || true)
}
