#!/usr/bin/env bash
# Puts a first-launch README.txt at the root of a release zip, where someone who just unzipped it will see it.
#
# `zip -u` adds it as an extra entry rather than rewriting the archive, so the app payload is left exactly as
# electron-builder produced it. The entry is named README.txt in both zips: a user who opens the archive sees one
# file called README.txt, not a platform-specific name they have to recognise.
set -euo pipefail

usage() {
  echo "usage: $0 <zip> <readme>" >&2
  exit 2
}

[[ $# -eq 2 ]] || usage
# Resolved up front: the archive is updated from inside a temp directory, where a relative path would not resolve.
zip="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
readme="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"

if [[ ! -f "$zip" ]]; then
  echo "No such zip: $zip" >&2
  exit 1
fi
if [[ ! -f "$readme" ]]; then
  echo "Missing $readme" >&2
  exit 1
fi

# The source file is named per platform (README-win.txt), but the entry inside the zip is always README.txt.
staged="$(mktemp -d)"
trap 'rm -rf "$staged"' EXIT
cp "$readme" "$staged/README.txt"

(
  cd "$staged"
  zip -q -u "$zip" README.txt
)

echo "Bundled README.txt in $(basename "$zip")"
