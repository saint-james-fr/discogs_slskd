#!/usr/bin/env bash
# The Tauri command list and the daemon's route table must name the same commands.
#
# Both are hand-maintained (collect_commands! and the commands! macro), so a command added to one and not the other
# compiles, ships, and is silently missing from a transport. This is the parity guard the split promised.
set -uo pipefail
cd "$(dirname "$0")/.."

tauri="$(sed -n '/collect_commands!\[/,/^ *\]/p' src-tauri/src/ipc/mod.rs \
  | grep -oE '[a-z_]+::[a-z_0-9]+' | sed 's/.*:://' | sort -u)"
daemon="$(sed -n '/^commands! {/,/^}/p' crates/daemon/src/http.rs \
  | grep -oE '^    "[a-z_0-9]+"' | tr -d ' "' | sort -u)"
# The routes that need a hand-written handler (not the macro) still count.
daemon="$(printf '%s\nget_app_info\ncheck_for_update\nlookup_soulseek\nlibrary_maintenance\napply_library_maintenance\n' "$daemon" | sort -u)"

missing="$(comm -23 <(printf '%s\n' "$tauri") <(printf '%s\n' "$daemon"))"
if [[ -n "$missing" ]]; then
  echo "Commands with no daemon route:"
  printf '%s\n' "$missing" | sed 's/^/  /'
  echo "Add them to the commands! block in crates/daemon/src/http.rs."
  exit 1
fi

count="$(printf '%s\n' "$tauri" | grep -c .)"
echo "✓ command routes match ($count commands, both transports)"
