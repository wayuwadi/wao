#!/bin/bash
# Run only on a Mac. Production signing inputs belong to the maintainer's environment.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ "$(uname -s)" == Darwin ]] || { echo '需要 macOS' >&2; exit 1; }
mode=${1:-local}
unset WAO_LOCAL_UPDATE_PIN
case "$mode" in
  local) config='{}' ;;
  local-update)
    config='{}'
    WAO_LOCAL_UPDATE_PIN=$(node scripts/local-mac-update.mjs public)
    export WAO_LOCAL_UPDATE_PIN ;;
  release)
    : "${APPLE_SIGNING_IDENTITY:?缺少 Developer ID Application}"
    : "${TAURI_SIGNING_PRIVATE_KEY:?缺少更新签名密钥}"
    [[ "$APPLE_SIGNING_IDENTITY" == "Developer ID Application:"* ]] || exit 2
    [[ -n "${APPLE_ID:-}" && -n "${APPLE_PASSWORD:-}" && -n "${APPLE_TEAM_ID:-}" ]] ||
      [[ -n "${APPLE_API_KEY:-}" && -n "${APPLE_API_ISSUER:-}" && -n "${APPLE_API_KEY_PATH:-}" ]] ||
      { echo '缺少公证凭据' >&2; exit 2; }
    config=$(node -p 'JSON.stringify({bundle:{createUpdaterArtifacts:true,macOS:{signingIdentity:process.env.APPLE_SIGNING_IDENTITY}}})') ;;
  *) echo '使用 local、local-update 或 release' >&2; exit 2 ;;
esac
npm test
(cd src-tauri && cargo test --locked --lib)
npm run tauri build -- --bundles app --config "$config"
out=src-tauri/target/release/bundle
app="$out/macos/WAO Mac.app"
if [[ "$mode" == local-update ]]; then
  bash scripts/sign-local-mac.sh "$app"
fi
codesign --verify --deep --strict "$app"
cmp src-tauri/icons/icon-macos.icns "$app/Contents/Resources/icon-macos.icns"
version=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Contents/Info.plist")
arch=$(uname -m)
mkdir -p "$out/dmg"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
ditto "$app" "$stage/WAO Mac.app"
ln -s /Applications "$stage/Applications"
dmg="$out/dmg/WAO-Mac-$version-$arch-$mode.dmg"
hdiutil create -ov -format UDZO -volname "WAO Mac" -srcfolder "$stage" "$dmg"
if [[ "$mode" == release ]]; then
  spctl --assess --type execute "$app"
  test -s "$app.tar.gz.sig"
  codesign --timestamp -s "$APPLE_SIGNING_IDENTITY" "$dmg"
  if [[ -n "${APPLE_API_KEY_PATH:-}" ]]; then
    xcrun notarytool submit "$dmg" --key "$APPLE_API_KEY_PATH" --key-id "$APPLE_API_KEY" --issuer "$APPLE_API_ISSUER" --wait
  else
    xcrun notarytool submit "$dmg" --apple-id "$APPLE_ID" --password "$APPLE_PASSWORD" --team-id "$APPLE_TEAM_ID" --wait
  fi
  xcrun stapler staple "$dmg"
  xcrun stapler validate "$dmg"
fi
hdiutil verify "$dmg"
shasum -a 256 "$dmg"
if [[ "$mode" == local-update ]]; then
  node scripts/local-mac-update.mjs stage "$app" "$version" "${2:-}"
fi
