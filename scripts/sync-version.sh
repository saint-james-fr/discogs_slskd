#!/usr/bin/env bash
# Propagate root VERSION into Cargo workspace, Tauri config, and web/package.json.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
version_file="$root/VERSION"
[[ -f "$version_file" ]] || { echo "missing $version_file" >&2; exit 1; }
version="$(tr -d '[:space:]' <"$version_file")"

if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+([-.+][0-9A-Za-z.-]+)?$ ]]; then
  echo "VERSION must be semver (got: $version)" >&2
  exit 1
fi

cargo_toml="$root/Cargo.toml"
if ! awk '/^\[workspace\.package\]/{p=1} /^\[/ && !/^\[workspace\.package\]/{if(p) exit} p && /^version = /{found=1} END{exit !found}' "$cargo_toml"; then
  perl -i -0pe 's/(\[workspace\.package\]\n)/$1version = "'"$version"'"\n/' "$cargo_toml"
else
  perl -i -0pe 's/(\[workspace\.package\][^\[]*?)version = "[^"]*"/$1version = "'"$version"'"/s' "$cargo_toml"
fi

tauri_conf="$root/src-tauri/tauri.conf.json"
perl -i -pe 's/"version": "[^"]*"/"version": "'"$version"'"/' "$tauri_conf"

node --input-type=module -e "
import { readFileSync, writeFileSync } from 'node:fs';
const path = '$root/web/package.json';
const pkg = JSON.parse(readFileSync(path, 'utf8'));
pkg.version = '$version';
writeFileSync(path, JSON.stringify(pkg, null, 2) + '\n');
"

echo "synced $version from VERSION"