#!/bin/zsh
set -euo pipefail
cd "${0:A:h}/.."
output="${1:?Output directory is required}"
dest="$output/OMP Pocket.app"
[ ! -e "$dest" ] || { echo 'Choose a new output directory'; exit 1; }
mkdir -p "$dest/Contents/MacOS" "$dest/Contents/Resources"
# The module cache is some 200 MB for an app of 300 KB, and a later build cannot reuse it.
scratch="$(mktemp -d "$output/.build-XXXXXX")"
trap 'rm -rf "$scratch"' EXIT
mkdir "$scratch/Pocket.iconset"
cp macos/Info.plist "$dest/Contents/"
cp LICENSE "$dest/Contents/Resources/LICENSE"
cp web/omp/LICENSE "$dest/Contents/Resources/OhMyPi-LICENSE"
cp web/omp/favicon-180x180.png "$dest/Contents/Resources/pocket.png"
cp web/omp/favicon-512x512.png "$scratch/Pocket.iconset/icon_512x512.png"
cp web/omp/favicon-512x512.png "$scratch/Pocket.iconset/icon_256x256@2x.png"
cp web/omp/LICENSE "$dest/Contents/Resources/OMP-LICENSE"
iconutil --convert icns -o "$dest/Contents/Resources/Pocket.icns" "$scratch/Pocket.iconset"
swiftc -parse-as-library -module-cache-path "$scratch/swift-modules" -O -target "$(uname -m)-apple-macos13.0" -framework AppKit -framework ServiceManagement -framework IOKit -framework UserNotifications macos/Pocket.swift macos/Language.swift macos/Projects.swift macos/Waiting.swift macos/Owner.swift macos/Reminders.swift macos/System.swift -o "$dest/Contents/MacOS/OMP Pocket"
plutil -lint "$dest/Contents/Info.plist"
codesign --force --sign - --identifier io.github.harryhuang0719.omp-pocket "$dest"
codesign --verify --strict --deep "$dest"
