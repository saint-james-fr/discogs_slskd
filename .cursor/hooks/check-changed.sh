#!/usr/bin/env bash
# Cursor stop hook: run scoped checks when the agent stops with uncommitted changes (see docs/agents/check-pipeline.md).
input="$(cat)"
status="$(jq -r '.status // "completed"' <<<"$input")"
[[ "$status" == "completed" ]] || { echo '{}'; exit 0; }

root="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
if [[ -z "$(git -C "$root" status --porcelain)" ]]; then
  echo '{}'
  exit 0
fi

if output="$(cd "$root" && just check-changed 2>&1)"; then
  echo '{}'
  exit 0
fi

jq -n --arg out "$output" \
  '{followup_message: ("`just check-changed` failed. Fix these before finishing:\n\n" + $out)}'
exit 0