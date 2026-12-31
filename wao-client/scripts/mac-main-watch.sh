#!/bin/bash
set -euo pipefail
umask 077

[[ "$(uname -s)" == Darwin && "$(uname -m)" == arm64 ]] || { echo '需要 Apple 芯片 Mac'; exit 1; }
label=cn.wayuwa.wao-main-build
domain="gui/$(id -u)"
root="$HOME/Library/Application Support/WAO-Main-Build"
checkout="$root/repo"
plist="$HOME/Library/LaunchAgents/$label.plist"
origin=https://github.com/wayuwadi/wao.git
script=wao-client/scripts/mac-main-watch.sh

case "${1:-status}" in
  install)
    for tool in node npm cargo python3; do
      command -v "$tool" >/dev/null || { echo "缺少本机构建命令 $tool"; exit 1; }
    done
    source_repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
    mkdir -p "$root" "$(dirname "$plist")"
    touch "$root/.metadata_never_index"
    if [[ ! -d "$checkout/.git" ]]; then
      git clone --no-tags --branch main --reference-if-able "$source_repo" --dissociate "$origin" "$checkout"
    fi
    [[ -f "$checkout/$script" ]] || { echo '请先将构建流程同步到官方 main'; exit 1; }
    tool_path="$(dirname "$(command -v node)")":"$(dirname "$(command -v cargo)")":/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
    python3 - "$plist" "$label" "$checkout/$script" "$tool_path" "$root" <<'PY'
import os
import plistlib
import sys
import tempfile

path, label, script, tool_path, root = sys.argv[1:]
with tempfile.NamedTemporaryFile(dir=os.path.dirname(path), delete=False) as pending:
    plistlib.dump({
        "Label": label,
        "ProgramArguments": ["/bin/bash", script, "run"],
        "EnvironmentVariables": {"PATH": tool_path, "GIT_TERMINAL_PROMPT": "0"},
        "RunAtLoad": True,
        "StartInterval": 60,
        "ProcessType": "Background",
        "Nice": 10,
        "StandardErrorPath": root + "/runner.log",
    }, pending)
os.replace(pending.name, path)
PY
    if ! launchctl print "$domain/$label" >/dev/null 2>&1; then
      launchctl bootstrap "$domain" "$plist"
    fi
    echo '已启用 WAO 本机跟进 main'
    ;;
  run)
    cd "$checkout"
    [[ "$(git remote get-url origin)" == "$origin" ]] || { echo '后台构建必须使用 WAO 官方仓库'; exit 1; }
    touch "$root/.metadata_never_index"
    lock="$root/watch.lock"
    /usr/bin/shlock -f "$lock" -p "$$" || exit 0
    LSREGISTER='/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'
    cleanup_watch_run() {
      local bundle_dir="$checkout/wao-client/src-tauri/target/release/bundle/macos"
      if [[ -d "$bundle_dir" ]]; then
        local candidate
        shopt -s nullglob
        for candidate in "$bundle_dir"/*.app; do
          if [[ -x "$LSREGISTER" ]]; then
            "$LSREGISTER" -u "$candidate" >/dev/null 2>&1 || true
          fi
          rm -rf "$candidate" || true
        done
        shopt -u nullglob
      fi
      rm -f "$lock"
    }
    trap cleanup_watch_run EXIT
    node wao-client/scripts/main-monitor.mjs
    ;;
  status)
    if launchctl print "$domain/$label" >/dev/null 2>&1; then
      echo 'WAO 本机跟进 main 已启用'
    else
      echo 'WAO 本机跟进 main 未启用'
    fi
    if [[ -f "$root/status" ]]; then cat "$root/status"; fi
    ;;
  uninstall)
    if launchctl print "$domain/$label" >/dev/null 2>&1; then
      launchctl bootout "$domain/$label"
    fi
    rm -f "$plist" "$root/available.json" "$root/request"
    echo '已停用 WAO 本机跟进 main'
    ;;
  *) echo '使用 install、status、run 或 uninstall'; exit 2 ;;
esac
