#!/usr/bin/env bash
# Fails on any source file over 1,000 lines, warns over 600.
set -euo pipefail
cd "$(dirname "$0")/.."

status=0
while IFS= read -r file; do
  [[ -f "$file" ]] || continue
  lines="$(wc -l <"$file" | tr -d ' ')"
  if ((lines > 1000)); then
    echo "over 1000 lines ($lines): $file"
    status=1
  elif ((lines > 600)); then
    echo "warning, over 600 lines ($lines): $file"
  fi
done < <(git ls-files --cached --others --exclude-standard -- \
  'crates/*.rs' 'src-tauri/*.rs' 'web/src/*.ts' 'web/src/*.vue' \
  ':!web/src/shared/ipc/bindings.ts')

exit "$status"
