#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
action="${1:-package}"
case "$action" in
  test|package) ;;
  *) echo '用法：bash scripts/build-iphone.sh test|package' >&2; exit 2 ;;
esac
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
xcodebuild -checkFirstLaunchStatus || { echo '请在 Xcode 中完成首次启动和 iOS 组件安装。' >&2; exit 1; }
# The exported project already contains generated assets and a shared scheme.
if [[ -f project.yml ]]; then
  bash scripts/prepare-app-icon.sh
  xcodegen generate
fi
LSREGISTER='/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'
unregister_apps_under() {
  local dir="$1"
  [[ -d "$dir" ]] || return 0
  if [[ -x "$LSREGISTER" ]]; then
    while IFS= read -r -d '' bundle; do
      "$LSREGISTER" -u "$bundle" >/dev/null 2>&1 || true
    done < <(find "$dir" -name '*.app' -type d -print0 2>/dev/null)
  fi
}
work_dir=$(mktemp -d /tmp/wao-ios-build.XXXXXXXX)
derived_data="$work_dir/DerivedData.noindex"
mkdir -p "$derived_data"
touch "$work_dir/.metadata_never_index" "$derived_data/.metadata_never_index"
stage=''
cleanup_exit() {
  if [[ -n "$stage" && -d "$stage" ]]; then
    unregister_apps_under "$stage"
    rm -rf "$stage" || true
  fi
  if [[ -n "$work_dir" && -d "$work_dir" ]]; then
    unregister_apps_under "$work_dir"
    rm -rf "$work_dir" || true
  fi
}
trap cleanup_exit EXIT
args=(-project WAO.xcodeproj -scheme WAO -derivedDataPath "$derived_data")
case "$action" in
  test)
    xcodebuild "${args[@]}" -destination "${WAO_IOS_DESTINATION:-platform=iOS Simulator,name=iPhone 16 Pro}" \
      -parallel-testing-enabled NO test
    ;;
  package)
    xcodebuild "${args[@]}" -configuration Release -destination 'generic/platform=iOS' \
      CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO build
    app="$derived_data/Build/Products/Release-iphoneos/WAO.app"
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
    stage=$(mktemp -d "$work_dir/ipa.XXXXXXXX")
    touch "$stage/.metadata_never_index"
    mkdir "$stage/Payload"
    ditto --norsrc "$app" "$stage/Payload/WAO.app"
    file="WAO-iPhone-$version-unsigned.ipa"
    (cd "$stage" && /usr/bin/zip -qryX "$file" Payload)
    unzip -tq "$stage/$file"
    unzip -p "$stage/$file" Payload/WAO.app/WAO | cmp - "$app/WAO"
    mv "$stage/$file" "build/$file"
    (cd build && shasum -a 256 "$file" | tee "$file.sha256")
    ;;
esac
