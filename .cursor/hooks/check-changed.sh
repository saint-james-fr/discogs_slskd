#!/usr/bin/env bash
# When the agent stops with uncommitted changes under rebuild/, run the scoped checks.
# If they fail, send the summary back so the agent fixes it before finishing.
input="$(cat)"
status="$(jq -r '.status // "completed"' <<<"$input")"
[[ "$status" == "completed" ]] || { echo '{}'; exit 0; }

root="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
if [[ -z "$(git -C "$root" status --porcelain -- rebuild)" ]]; then
  echo '{}'
  exit 0
fi

export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
# shellcheck disable=SC1091
[[ -s "$NVM_DIR/nvm.sh" ]] && . "$NVM_DIR/nvm.sh" >/dev/null 2>&1 && nvm use 26 >/dev/null 2>&1

if output="$(cd "$root/rebuild" && just check-changed 2>&1)"; then
  echo '{}'
  exit 0
fi

jq -n --arg out "$output" \
  '{followup_message: ("`just check-changed` failed in rebuild/. Fix these before finishing:\n\n" + $out)}'
exit 0
