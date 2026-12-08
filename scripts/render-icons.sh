#!/usr/bin/env bash
# Regenerates every ModelProbe icon from scripts/render-icon.swift:
#   - src-tauri/icons/*   (Dock / Finder / bundle icons, via `tauri icon`)
#   - src/assets/brand-logo.png   (full-bleed sidebar logo)
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

swift "$root/scripts/render-icon.swift" "$tmp/master.png" 1024
swift "$root/scripts/render-icon.swift" "$root/src/assets/brand-logo.png" 256 --full-bleed

(cd "$root" && pnpm exec tauri icon "$tmp/master.png" -o "$tmp/out" >/dev/null 2>&1)

icons="$root/src-tauri/icons"
for f in 32x32.png 64x64.png 128x128.png 128x128@2x.png icon.icns icon.png; do
  cp "$tmp/out/$f" "$icons/$f"
done
for s in 256 512 1024; do
  sips -z "$s" "$s" "$tmp/master.png" --out "$icons/${s}x${s}.png" >/dev/null
done
cp "$tmp/master.png" "$icons/icon-master.png"
swift "$root/scripts/render-icon.swift" "$icons/tray-template.png" 22 --tray-template
swift "$root/scripts/render-icon.swift" "$icons/tray-template@2x.png" 44 --tray-template

echo "icons written to $icons and src/assets/brand-logo.png"
