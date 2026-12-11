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
    lock="$root/watch.lock"
    /usr/bin/shlock -f "$lock" -p "$$" || exit 0
    trap 'rm -f "$lock"' EXIT
    status="$root/status"
    if [[ "$(git symbolic-ref --quiet --short HEAD)" != main || -n "$(git status --porcelain)" ]]; then
      echo '后台构建目录需要干净的 main' > "$status"
      exit 1
    fi
    if ! git fetch --quiet --no-tags origin refs/heads/main:refs/remotes/origin/main ||
       ! git merge --quiet --ff-only refs/remotes/origin/main; then
      echo '同步 main 失败，下个周期重试' > "$status"
      exit 1
    fi
    head=$(git rev-parse HEAD)
    [[ "$head" == "$(git rev-parse refs/remotes/origin/main)" ]] || { echo '后台 main 与官方分支不同' > "$status"; exit 1; }
    handled="$root/last-main"
    last=$(cat "$handled" 2>/dev/null || true)
    if [[ "$last" == "$head" ]]; then
      if grep -q '^同步 main 失败' "$status"; then echo "已同步当前 main：$head" > "$status"; fi
      exit 0
    fi
    if [[ "$last" =~ ^[a-f0-9]{40}$ ]] && git merge-base --is-ancestor "$last" "$head" &&
       git diff --quiet "$last" "$head" -- wao-client wao-web wao-game deploy/actions/desktop_ui.py deploy/actions/receive.py ':(exclude)*.md'; then
      echo "无 Mac 构建输入变化：$head" > "$status"
    else
      echo "正在处理：$head" > "$status"
      if ! WAO_MAC_SYNC_DEPS=1 bash wao-client/scripts/build-mac.sh main-update > "$root/build.log" 2>&1; then
        echo "构建暂未完成，下个周期重试：$head，见 build.log" > "$status"
        exit 1
      fi
      tail -n 4 "$root/build.log" > "$status"
    fi
    printf '%s\n' "$head" > "$handled"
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
    rm -f "$plist"
    echo '已停用 WAO 本机跟进 main'
    ;;
  *) echo '使用 install、status、run 或 uninstall'; exit 2 ;;
esac
