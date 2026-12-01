#!/usr/bin/env bash
# Formats a file the agent just edited. Fails open.
input="$(cat)"
file="$(jq -r '.file_path // empty' <<<"$input")"
root="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"

case "$file" in
  "$root"/*.rs | *.rs)
    rustfmt --edition 2024 --config-path "$root/rustfmt.toml" "$file" >/dev/null 2>&1
    ;;
  "$root"/web/*.ts | "$root"/web/*.vue | "$root"/web/*.css | web/*)
    prettier="$root/web/node_modules/.bin/prettier"
    [[ -x "$prettier" ]] && (cd "$root/web" && "$prettier" --write --log-level silent "$file" >/dev/null 2>&1)
    ;;
  *) ;;
esac

exit 0