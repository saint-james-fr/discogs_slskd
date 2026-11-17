#!/usr/bin/env bash
# Formats a file the agent just edited, for files under rebuild/ only. Fails open.
input="$(cat)"
file="$(jq -r '.file_path // empty' <<<"$input")"
root="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"

case "$file" in
  "$root"/rebuild/*.rs | rebuild/*.rs)
    rustfmt --edition 2024 --config-path "$root/rebuild/rustfmt.toml" "$file" >/dev/null 2>&1
    ;;
  "$root"/rebuild/web/*.ts | "$root"/rebuild/web/*.vue | "$root"/rebuild/web/*.css | rebuild/web/*)
    prettier="$root/rebuild/web/node_modules/.bin/prettier"
    [[ -x "$prettier" ]] && (cd "$root/rebuild/web" && "$prettier" --write --log-level silent "$file" >/dev/null 2>&1)
    ;;
  *) ;;
esac

exit 0
