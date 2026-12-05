#!/usr/bin/env bash
# Fail when VERSION disagrees with derived manifests (run after editing VERSION: just sync-version).
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
want="$(tr -d '[:space:]' <"$root/VERSION")"

cargo_ver="$(
  awk '
    /^\[workspace\.package\]/ { in_pkg=1; next }
    /^\[/ { if (in_pkg) exit }
    in_pkg && /^version = "/ {
      gsub(/^version = "|"$/, "", $0)
      print
      exit
    }
  ' "$root/Cargo.toml"
)"
tauri_ver="$(perl -ne 'print $1 if /"version": "(.*)"/' "$root/src-tauri/tauri.conf.json" | head -1)"
web_ver="$(node --input-type=module -e "
import { readFileSync } from 'node:fs';
const pkg = JSON.parse(readFileSync('$root/web/package.json', 'utf8'));
console.log(pkg.version);
")"

fail=0
mismatch() {
  echo "version drift: $1 is $2, VERSION is $want (run just sync-version)" >&2
  fail=1
}

[[ -n "$cargo_ver" ]] || mismatch "Cargo.toml [workspace.package]" "(missing)"
[[ "$cargo_ver" == "$want" ]] || mismatch "Cargo.toml [workspace.package]" "$cargo_ver"
[[ "$tauri_ver" == "$want" ]] || mismatch "src-tauri/tauri.conf.json" "$tauri_ver"
[[ "$web_ver" == "$want" ]] || mismatch "web/package.json" "$web_ver"

exit "$fail"