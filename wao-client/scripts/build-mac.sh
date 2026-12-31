#!/bin/bash
# Run only on a Mac. Production signing inputs belong to the maintainer's environment.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ "$(uname -s)" == Darwin ]] || { echo '需要 macOS' >&2; exit 1; }
mode=${1:-local}
unset WAO_LOCAL_UPDATE_PIN WAO_MAIN_COMMIT
LSREGISTER='/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'
main_build_root="$HOME/Library/Application Support/WAO-Main-Build"
if [[ -d "$main_build_root" ]]; then
  touch "$main_build_root/.metadata_never_index" 2>/dev/null || true
fi
update_lock=''
owns_update_lock=0
stage=''
cleanup_macos_bundles=0
unregister_app_bundle() {
  local bundle="$1"
  if [[ -d "$bundle" && -x "$LSREGISTER" ]]; then
    "$LSREGISTER" -u "$bundle" >/dev/null 2>&1 || true
  fi
}
cleanup_bundled_macos_apps() {
  local bundle_dir="$PWD/src-tauri/target/release/bundle/macos"
  [[ -d "$bundle_dir" ]] || return 0
  local candidate
  shopt -s nullglob
  for candidate in "$bundle_dir"/*.app; do
    unregister_app_bundle "$candidate"
    rm -rf "$candidate" || true
  done
  shopt -u nullglob
}
cleanup_exit() {
  if [[ -n "$stage" && -d "$stage" ]]; then
    unregister_app_bundle "$stage/WAO.app"
    rm -rf "$stage" || true
  fi
  if [[ "$cleanup_macos_bundles" == 1 ]]; then
    cleanup_bundled_macos_apps
  fi
  if [[ "$owns_update_lock" == 1 && -n "$update_lock" ]]; then
    rm -f "$update_lock" || true
  fi
}
trap cleanup_exit EXIT
# Report only stages for the active LaunchAgent request, never manual packages.
report_stage() {
  [[ "$mode" == main-update && "${WAO_MAC_SYNC_DEPS:-}" == 1 ]] || return 0
  local root="$HOME/Library/Application Support/WAO-Main-Build" tmp id="${WAO_MAIN_REQUEST_ID:-}"
  # The user may have clicked while this package was being prepared.
  if [[ -z "$id" && -f "$root/request" ]]; then id=$(cat "$root/request") || return 0; fi
  [[ "$id" =~ ^[a-f0-9]{64}$ ]] || return 0
  tmp=$(mktemp "$root/progress.XXXXXX") || return 0
  if ! printf '{"id":"%s","stage":"%s"}\n' "$id" "$1" > "$tmp" ||
     ! mv -f "$tmp" "$root/progress.json"; then
    rm -f "$tmp" || true
  fi
}
verify_main() {
  case "$(git remote get-url origin)" in
    https://github.com/wayuwadi/wao.git|https://github.com/wayuwadi/wao|git@github.com:wayuwadi/wao.git|ssh://git@github.com/wayuwadi/wao.git) ;;
    *) echo '请使用 WAO 官方仓库作为 origin' >&2; exit 1 ;;
  esac
  if [[ "$(git symbolic-ref --quiet --short HEAD)" != main ||
        "$(git rev-parse --is-shallow-repository)" != false ||
        -n "$(git status --porcelain)" ]]; then
    echo '请使用完整历史、工作区干净的 main 构建' >&2
    exit 1
  fi
  remote_main=$(git ls-remote --exit-code origin refs/heads/main)
  if [[ "${remote_main%%$'\t'*}" != "$commit" || "$(git rev-parse HEAD)" != "$commit" ]]; then
    echo 'main 已有新提交，请同步后重新构建' >&2
    exit 1
  fi
}

case "$mode" in
  local) config='{}' ;;
  local-update|main-update)
    if [[ "$mode" == main-update ]]; then
      [[ "$(uname -m)" == arm64 ]] || { echo 'main-update 需要 Apple 芯片原生终端' >&2; exit 1; }
      unset WAO_FROZEN_UI
      commit=$(git rev-parse HEAD)
      export WAO_MAIN_COMMIT="$commit"
      verify_main
      sequence=$(git rev-list --first-parent --count "$commit")
      requested_version=$(node scripts/mac-main-version.mjs "$sequence")
      echo "从 main ${commit} 构建 Mac ${requested_version}"
    fi
    WAO_LOCAL_UPDATE_PIN=$(node scripts/local-mac-update.mjs public)
    export WAO_LOCAL_UPDATE_PIN
    update_lock="$HOME/Library/Application Support/WAO-Local-Updater/build.lock"
    # A maintenance build or cleanup may already own the lock. Wait before
    # checking the signed manifest so identical requests share its output.
    waiting=
    deadline=$((SECONDS + 600))
    until /usr/bin/shlock -f "$update_lock" -p "$$"; do
      [[ -w "$(dirname "$update_lock")" ]] || { echo '无法创建本机构建锁，请检查更新目录权限' >&2; exit 1; }
      (( SECONDS < deadline )) || { echo '等待本机构建超时' >&2; exit 1; }
      if [[ -z "${waiting:-}" ]]; then report_stage waiting; echo '正在等待已有任务完成，随后复用已验签的更新包'; waiting=1; fi
      sleep 2
    done
    owns_update_lock=1
    if [[ "$mode" == main-update && -n "${waiting:-}" ]]; then verify_main; fi
    config='{}'
    if [[ "$mode" == main-update ]]; then
      installed=''
      for candidate in '/Applications/WAO.app/Contents/Info.plist' '/Applications/WAO Mac.app/Contents/Info.plist'; do
        if [[ -f "$candidate" ]]; then
          installed="$candidate"
          break
        fi
      done
      if [[ -n "$installed" ]]; then
        current_version=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$installed")
        if [[ "$current_version" == "$requested_version" ]]; then
          echo "本机已安装 Mac ${requested_version}"
          exit 0
        fi
        node scripts/mac-main-version.mjs "$sequence" "$current_version" >/dev/null
      fi
      if node scripts/local-mac-update.mjs ready "$requested_version" "$commit"; then
        echo "本机更新已就绪：Mac ${requested_version}（${commit}）"
        exit 0
      fi
      config=$(node -p 'JSON.stringify({version:process.argv[1]})' "$requested_version")
    fi ;;
  release)
    : "${APPLE_SIGNING_IDENTITY:?缺少 Developer ID Application}"
    : "${TAURI_SIGNING_PRIVATE_KEY:?缺少更新签名密钥}"
    [[ "$APPLE_SIGNING_IDENTITY" == "Developer ID Application:"* ]] || exit 2
    [[ -n "${APPLE_ID:-}" && -n "${APPLE_PASSWORD:-}" && -n "${APPLE_TEAM_ID:-}" ]] ||
      [[ -n "${APPLE_API_KEY:-}" && -n "${APPLE_API_ISSUER:-}" && -n "${APPLE_API_KEY_PATH:-}" ]] ||
      { echo '缺少公证凭据' >&2; exit 2; }
    config=$(node -p 'JSON.stringify({bundle:{createUpdaterArtifacts:true,macOS:{signingIdentity:process.env.APPLE_SIGNING_IDENTITY}}})') ;;
  *) echo '使用 main-update、local、local-update 或 release' >&2; exit 2 ;;
esac
report_stage check
if [[ "$mode" == main-update && "${WAO_MAC_SYNC_DEPS:-}" == 1 ]]; then
  node_version=$(node --version)
  for project in ../wao-game ../wao-web .; do
    stamp="$project/node_modules/.wao-build-lock"
    lock="$(git hash-object "$project/package-lock.json") $node_version"
    if [[ ! -f "$stamp" || "$(cat "$stamp")" != "$lock" ]]; then
      npm ci --prefix "$project" --no-audit --no-fund
      printf '%s\n' "$lock" > "$stamp"
    fi
  done
fi
phase=$SECONDS
npm test
# Tauri's Rust tests expand generate_context! and require the bundled frontend.
npm run build
(cd src-tauri && cargo test --locked --lib)
echo "客户端验证耗时 $((SECONDS - phase)) 秒"
phase=$SECONDS
config=$(node -p 'JSON.stringify({...JSON.parse(process.argv[1]), build:{beforeBuildCommand:null}})' "$config")
report_stage package
cleanup_macos_bundles=1
(umask 022 && npm run tauri build -- --bundles app --config "$config")
echo "Mac 打包耗时 $((SECONDS - phase)) 秒"
out=src-tauri/target/release/bundle
app="$out/macos/WAO.app"
normalize_bundle_permissions() {
  chmod -R u+rwX,go+rX,go-w "$1"
}
verify_bundle_display_name() {
  local bundle="$1" dir file mode name display localized
  name=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleName' "$bundle/Contents/Info.plist")
  display=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleDisplayName' "$bundle/Contents/Info.plist")
  localized=$(/usr/libexec/PlistBuddy -c 'Print :LSHasLocalizedDisplayName' "$bundle/Contents/Info.plist")
  [[ "$name" == 'WAO' && "$display" == 'WAO' && "$localized" == 'true' ]] || {
    echo "Info.plist 显示名配置异常：name=$name display=$display localized=$localized" >&2
    exit 1
  }
  for dir in \
    "$bundle/Contents" \
    "$bundle/Contents/Resources" \
    "$bundle/Contents/_CodeSignature" \
    "$bundle/Contents/Resources/Base.lproj" \
    "$bundle/Contents/Resources/en.lproj" \
    "$bundle/Contents/Resources/zh-Hans.lproj"; do
    mode=$(stat -f '%Lp' "$dir")
    [[ "$mode" == '755' ]] || { echo "目录权限异常（期望 755，实际 $mode）：$dir" >&2; exit 1; }
  done
  for file in \
    "$bundle/Contents/Info.plist" \
    "$bundle/Contents/Resources/Base.lproj/InfoPlist.strings" \
    "$bundle/Contents/Resources/en.lproj/InfoPlist.strings" \
    "$bundle/Contents/Resources/zh-Hans.lproj/InfoPlist.strings"; do
    mode=$(stat -f '%Lp' "$file")
    [[ "$mode" == '644' ]] || { echo "文件权限异常（期望 644，实际 $mode）：$file" >&2; exit 1; }
  done
  for file in \
    "$bundle/Contents/Resources/Base.lproj/InfoPlist.strings" \
    "$bundle/Contents/Resources/en.lproj/InfoPlist.strings" \
    "$bundle/Contents/Resources/zh-Hans.lproj/InfoPlist.strings"; do
    plutil -lint "$file" >/dev/null
    grep -Fxq '"CFBundleDisplayName" = "WAO";' "$file" || { echo "InfoPlist.strings 缺少 CFBundleDisplayName = WAO：$file" >&2; exit 1; }
    grep -Fxq '"CFBundleName" = "WAO";' "$file" || { echo "InfoPlist.strings 缺少 CFBundleName = WAO：$file" >&2; exit 1; }
  done
}
stage_local_update() {
  local target_app="$1" ver="$2" notes="${3:-}" rev="${4:-}"
  local compat_dir='' staged_app="$target_app" status=0 legacy_bundle_name=''
  # Only pre-a0920fa3 /Applications/WAO Mac.app binaries (CFBundleName != WAO) expect
  # WAO Mac.app as the outer directory name inside update.zip.
  if [[ ! -d '/Applications/WAO.app' && -d '/Applications/WAO Mac.app' ]]; then
    legacy_bundle_name=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleName' '/Applications/WAO Mac.app/Contents/Info.plist' 2>/dev/null || true)
    if [[ "$legacy_bundle_name" != 'WAO' ]]; then
      compat_dir=$(mktemp -d)
      staged_app="$compat_dir/WAO Mac.app"
      ditto "$target_app" "$staged_app"
    fi
  fi
  if [[ -n "$rev" ]]; then
    node scripts/local-mac-update.mjs stage "$staged_app" "$ver" "$notes" "$rev" || status=$?
  else
    node scripts/local-mac-update.mjs stage "$staged_app" "$ver" "$notes" || status=$?
  fi
  if [[ -n "$compat_dir" ]]; then
    unregister_app_bundle "$staged_app"
    rm -rf "$compat_dir"
  fi
  return "$status"
}
if [[ "$mode" == local-update || "$mode" == main-update ]]; then
  if [[ "$mode" == main-update ]]; then
    /usr/libexec/PlistBuddy -c "Add :WAOMainCommit string $commit" "$app/Contents/Info.plist"
  fi
  normalize_bundle_permissions "$app"
  report_stage verify
  bash scripts/sign-local-mac.sh "$app"
  normalize_bundle_permissions "$app"
elif [[ "$mode" == local ]]; then
  normalize_bundle_permissions "$app"
fi
codesign --verify --deep --strict "$app"
verify_bundle_display_name "$app"
cmp src-tauri/icons/icon-macos.icns "$app/Contents/Resources/icon-macos.icns"
version=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Contents/Info.plist")
if [[ "$mode" == main-update ]]; then
  [[ "$version" == "$requested_version" ]] || { echo 'Mac 应用包版本与 main 构建版本不符' >&2; exit 1; }
  verify_main
  stage_local_update "$app" "$version" "${2:-$(git log -1 --format=%s "$commit")}" "$commit"
  node scripts/local-mac-update.mjs ready "$version" "$commit"
  cleanup_bundled_macos_apps
  echo "本机更新已就绪：Mac ${version}（${commit}）"
  exit 0
fi
arch=$(uname -m)
mkdir -p "$out/dmg"
stage=$(mktemp -d)
ditto "$app" "$stage/WAO.app"
ln -s /Applications "$stage/Applications"
dmg="$out/dmg/WAO-$version-$arch-$mode.dmg"
hdiutil create -ov -format UDZO -volname "WAO" -srcfolder "$stage" "$dmg"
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
  stage_local_update "$app" "$version" "${2:-}"
fi
