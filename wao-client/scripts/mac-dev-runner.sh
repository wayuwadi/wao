#!/bin/bash
set -euo pipefail

# UserNotifications requires an application bundle on macOS. Cargo still owns
# the dev binary and Tauri still controls its restart after native changes.
binary=$1
shift
bundle="$(dirname "$binary")/WAO 开发版.app"
contents="$bundle/Contents"
mkdir -p "$contents/MacOS" "$contents/Resources"
cp -p icons/icon-macos.icns "$contents/Resources/icon-macos.icns"
identifier=$(node -p "require('./tauri.dev.conf.json').identifier")
cat > "$contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>$identifier</string>
  <key>CFBundleName</key><string>WAO 开发版</string>
  <key>CFBundleDisplayName</key><string>WAO 开发版</string>
  <key>CFBundleExecutable</key><string>wao-client</string>
  <key>CFBundleIconFile</key><string>icon-macos.icns</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
EOF
executable=$(mktemp "$contents/MacOS/.wao-client.XXXXXX")
trap 'rm -f "$executable"' EXIT
cp -p "$binary" "$executable"
mv -f "$executable" "$contents/MacOS/wao-client"
# Ad-hoc signatures change identity on each native rebuild.
bash ../scripts/sign-local-mac.sh "$bundle" dev
exec "$contents/MacOS/wao-client" "$@"
