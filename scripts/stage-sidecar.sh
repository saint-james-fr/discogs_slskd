#!/usr/bin/env bash
# Stages the bundled slskd at the one path tauri.conf.json ships: dist/sidecar/slskd[.exe].
#
# The target may be a Rust triple (`aarch64-apple-darwin`, `x86_64-pc-windows-msvc`) or an slskd target name
# (`darwin-arm64`, `win32-x64`). With no argument it uses the host triple, which is what `just dev-desktop` needs.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
given="${1:-$(rustc -vV | sed -n 's/^host: //p')}"

case "$given" in
  aarch64-apple-darwin | darwin-arm64) target="darwin-arm64" exe="slskd" ;;
  x86_64-apple-darwin | darwin-x64) target="darwin-x64" exe="slskd" ;;
  x86_64-pc-windows-msvc | win32-x64) target="win32-x64" exe="slskd.exe" ;;
  *) echo "unknown target $given (aarch64-apple-darwin, x86_64-apple-darwin, x86_64-pc-windows-msvc)" >&2; exit 2 ;;
esac

"$root/scripts/fetch-slskd.sh" "$target"

# slskd resolves wwwroot/ next to its binary (ContentPath), so the whole distribution is the sidecar,
# not just the executable. mac and Windows builds failed to start without it.
rm -rf "$root/dist/sidecar"
mkdir -p "$root/dist/sidecar"
cp -R "$root/dist/slskd-$target/." "$root/dist/sidecar/"
rm -f "$root/dist/sidecar/.version"
chmod +x "$root/dist/sidecar/$exe" 2>/dev/null || true
echo "staged $target sidecar at dist/sidecar/$exe (with wwwroot)"
