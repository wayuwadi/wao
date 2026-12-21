#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
xcodebuild -checkFirstLaunchStatus || { echo '请在 Xcode 中完成首次启动和 iOS 组件安装。' >&2; exit 1; }
# The exported project already contains generated assets and a shared scheme.
if [[ -f project.yml ]]; then
  bash scripts/prepare-app-icon.sh
  xcodegen generate
fi
args=(-project WAO.xcodeproj -scheme WAO -derivedDataPath "$PWD/DerivedData")
case "${1:-package}" in
  test)
    xcodebuild "${args[@]}" -destination "${WAO_IOS_DESTINATION:-platform=iOS Simulator,name=iPhone 16 Pro}" \
      -parallel-testing-enabled NO test
    ;;
  package)
    xcodebuild "${args[@]}" -configuration Release -destination 'generic/platform=iOS' \
      CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO build
    app="$PWD/DerivedData/Build/Products/Release-iphoneos/WAO.app"
    plist="$app/Info.plist"
    [[ "$(plutil -extract CFBundleSupportedPlatforms.0 raw "$plist")" == iPhoneOS ]]
    [[ -x "$app/WAO" && -f "$app/Assets.car" ]]
    [[ -f "$app/chat-emoji-index.json" ]] || { echo '错误：WAO.app 缺少 chat-emoji-index.json' >&2; exit 1; }
    [[ -n "$(plutil -extract CFBundleIdentifier raw "$plist")" ]]
    [[ "$(plutil -extract UIDeviceFamily json -o - "$plist")" == '[1]' ]]
    [[ "$(plutil -extract CFBundleIcons.CFBundlePrimaryIcon.CFBundleIconName raw "$plist" 2>/dev/null || true)" == AppIcon ]] || {
      echo '错误：Info.plist 缺少 CFBundleIcons.CFBundlePrimaryIcon.CFBundleIconName=AppIcon' >&2
      exit 1
    }
    [[ "$(plutil -extract UIUserInterfaceStyle raw "$plist" 2>/dev/null || true)" == Light ]] || {
      echo '错误：Info.plist 缺少 UIUserInterfaceStyle=Light' >&2
      exit 1
    }
    xcrun --sdk iphoneos assetutil --info "$app/Assets.car" | python3 -c '
import json, sys
required = {"AppIcon", "Mark", "ChatAtlas", "ChatDaily", "ChatIndex"}
entries = json.load(sys.stdin)
names = {item.get("Name") for item in entries if isinstance(item, dict) and item.get("Name")}
missing = sorted(required - names)
if missing:
    print(f"错误：Assets.car 缺少必需资源：{missing}", file=sys.stderr)
    sys.exit(1)
'
    xcrun lipo "$app/WAO" -verify_arch arm64
    xcrun vtool -show-build "$app/WAO" | grep -E 'platform[[:space:]]+IOS[[:space:]]*$'
    [[ ! -e "$app/embedded.mobileprovision" && ! -d "$app/_CodeSignature" ]]
    version=$(plutil -extract CFBundleShortVersionString raw "$plist")
    mkdir -p build
    stage=$(mktemp -d "$PWD/build/ipa.XXXXXXXX")
    trap 'rm -rf "$stage"' EXIT
    mkdir "$stage/Payload"
    ditto --norsrc "$app" "$stage/Payload/WAO.app"
    file="WAO-iPhone-$version-unsigned.ipa"
    (cd "$stage" && /usr/bin/zip -qryX "$file" Payload)
    unzip -tq "$stage/$file"
    unzip -p "$stage/$file" Payload/WAO.app/WAO | cmp - "$app/WAO"
    mv "$stage/$file" "build/$file"
    (cd build && shasum -a 256 "$file" | tee "$file.sha256")
    ;;
  *) echo '用法：bash scripts/build-iphone.sh test|package' >&2; exit 2 ;;
esac
