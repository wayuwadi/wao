#!/bin/bash
set -euo pipefail
umask 077

# ---------------------------------------------------------------------------
# WAO iOS main-watch: automatic Wi-Fi / wired in-place upgrade daemon script.
# Designed for macOS LaunchAgent (StartInterval=120) or manual invocation.
# All personal / device identifiers must come from env vars or $STATE_DIR/config.env.
# ---------------------------------------------------------------------------

log() {
  printf '[%s] [wao-ios-watch] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"
}

warn() {
  printf '[%s] [wao-ios-watch] WARN: %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >&2
}

die() {
  printf '[%s] [wao-ios-watch] ERROR: %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >&2
  exit 1
}

# Preserve explicit caller-provided environment overrides before sourcing config.env.
_OVERRIDE_VARS=(
  WAO_IOS_STATE_DIR
  WAO_IOS_REPO_URL
  WAO_IOS_BRANCH
  WAO_IOS_DEVICE_ID
  WAO_IOS_DEVICE_NAME
  WAO_IOS_BUNDLE_ID
  WAO_IOS_TEAM_ID
  WAO_IOS_APP_NAME
  WAO_IOS_CONFIGURATION
  WAO_IOS_DEBOUNCE_SECONDS
  WAO_IOS_DEBOUNCE_MAX_ROUNDS
  WAO_IOS_BACKOFF_SECONDS
  WAO_IOS_RESIGN_DAYS
  WAO_IOS_PROFILE_BUFFER_HOURS
  WAO_IOS_POST_INSTALL_HOOK
  WAO_IOS_NOTIFY
  WAO_IOS_FORCE_INSTALL
)

for _v in "${_OVERRIDE_VARS[@]}"; do
  if [[ -n "${!_v+x}" ]]; then
    printf -v "_SAVED_${_v}" '%s' "${!_v}"
  fi
done

STATE_DIR="${WAO_IOS_STATE_DIR:-$HOME/Library/Application Support/WAO-iOS-AutoInstall}"
CONFIG_FILE="$STATE_DIR/config.env"

if [[ -f "$CONFIG_FILE" ]]; then
  # shellcheck disable=SC1090
  source "$CONFIG_FILE"
fi

for _v in "${_OVERRIDE_VARS[@]}"; do
  _saved_name="_SAVED_${_v}"
  if [[ -n "${!_saved_name+x}" ]]; then
    printf -v "$_v" '%s' "${!_saved_name}"
  fi
done

STATE_DIR="${WAO_IOS_STATE_DIR:-$HOME/Library/Application Support/WAO-iOS-AutoInstall}"
REPO_URL="${WAO_IOS_REPO_URL:-https://github.com/wayuwadi/wao.git}"
BRANCH="${WAO_IOS_BRANCH:-main}"
DEVICE_ID="${WAO_IOS_DEVICE_ID:-}"
DEVICE_NAME="${WAO_IOS_DEVICE_NAME:-}"
BUNDLE_ID="${WAO_IOS_BUNDLE_ID:-}"
TEAM_ID="${WAO_IOS_TEAM_ID:-}"
APP_NAME="${WAO_IOS_APP_NAME:-WAO 开发版}"
CONFIGURATION="${WAO_IOS_CONFIGURATION:-Debug}"
DEBOUNCE_SECONDS="${WAO_IOS_DEBOUNCE_SECONDS:-50}"
DEBOUNCE_MAX_ROUNDS="${WAO_IOS_DEBOUNCE_MAX_ROUNDS:-3}"
BACKOFF_SECONDS="${WAO_IOS_BACKOFF_SECONDS:-600}"
RESIGN_DAYS="${WAO_IOS_RESIGN_DAYS:-5}"
PROFILE_BUFFER_HOURS="${WAO_IOS_PROFILE_BUFFER_HOURS:-48}"
POST_INSTALL_HOOK="${WAO_IOS_POST_INSTALL_HOOK:-}"
NOTIFY_ENABLED="${WAO_IOS_NOTIFY:-1}"
FORCE_INSTALL="${WAO_IOS_FORCE_INSTALL:-0}"

REPO_DIR="$STATE_DIR/repo"
DERIVED_DATA_DIR="$STATE_DIR/DerivedData"
PAUSED_FILE="$STATE_DIR/paused"
LOCK_DIR="$STATE_DIR/run.lock"
LOCK_PID_FILE="$LOCK_DIR/pid"
BACKOFF_FILE="$STATE_DIR/backoff_until"
LAST_SHA_FILE="$STATE_DIR/last_installed_ios_sha"
STATE_JSON="$STATE_DIR/state.json"
PENDING_SHA_FILE="$STATE_DIR/pending_ios_sha"

LSREGISTER='/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'
LOCK_ACQUIRED=0
WORK_DIR=""

unregister_apps_under() {
  local dir="$1"
  [[ -d "$dir" ]] || return 0
  if [[ -x "$LSREGISTER" ]]; then
    while IFS= read -r -d '' bundle; do
      "$LSREGISTER" -u "$bundle" >/dev/null 2>&1 || true
    done < <(find "$dir" -name '*.app' -type d -print0 2>/dev/null)
  fi
}

cleanup() {
  if [[ -n "$WORK_DIR" && -d "$WORK_DIR" ]]; then
    unregister_apps_under "$WORK_DIR"
    rm -rf "$WORK_DIR" || true
  fi
  rm -f "$PENDING_SHA_FILE" || true
  if [[ "$LOCK_ACQUIRED" -eq 1 ]]; then
    rm -rf "$LOCK_DIR" || true
    LOCK_ACQUIRED=0
  fi
}

acquire_lock() {
  mkdir -p "$STATE_DIR"
  touch "$STATE_DIR/.metadata_never_index"

  if mkdir "$LOCK_DIR" 2>/dev/null; then
    printf '%s\n' "$$" > "$LOCK_PID_FILE"
    LOCK_ACQUIRED=1
    return 0
  fi

  local existing_pid=""
  if [[ -f "$LOCK_PID_FILE" ]]; then
    existing_pid="$(tr -dc '0-9' < "$LOCK_PID_FILE" 2>/dev/null || true)"
  fi

  if [[ -n "$existing_pid" ]] && kill -0 "$existing_pid" 2>/dev/null; then
    log "跳过：已有实例正在运行（PID=${existing_pid}）"
    return 1
  fi

  # Reclaim stale lock directory.
  warn "检测到残留锁目录（PID=${existing_pid:-unknown}），自动回收"
  rm -rf "$LOCK_DIR" || true
  if mkdir "$LOCK_DIR" 2>/dev/null; then
    printf '%s\n' "$$" > "$LOCK_PID_FILE"
    LOCK_ACQUIRED=1
    return 0
  fi

  log "跳过：并发竞争获取单飞锁未成功"
  return 1
}

write_backoff() {
  local reason="${1:-unknown}"
  local now until
  now="$(date +%s)"
  until="$(( now + BACKOFF_SECONDS ))"
  local tmp_file="$STATE_DIR/.backoff_until.$$.tmp"
  printf '%s\n' "$until" > "$tmp_file"
  mv -f "$tmp_file" "$BACKOFF_FILE"
  warn "操作失败（${reason}），写入退避至 $(date -r "$until" '+%Y-%m-%d %H:%M:%S')（${BACKOFF_SECONDS}s），不推进 last_installed_ios_sha"
}

check_backoff() {
  [[ -f "$BACKOFF_FILE" ]] || return 0
  local until now
  until="$(tr -dc '0-9' < "$BACKOFF_FILE" 2>/dev/null || true)"
  [[ -n "$until" ]] || return 0
  now="$(date +%s)"
  if (( until > now )); then
    log "跳过：处于失败退避期，剩余 $(( until - now ))s（解除时间 $(date -r "$until" '+%Y-%m-%d %H:%M:%S')）"
    return 1
  fi
  rm -f "$BACKOFF_FILE" || true
  return 0
}

send_notification() {
  local title="$1"
  local message="$2"
  [[ "$NOTIFY_ENABLED" == "1" ]] || return 0
  command -v osascript >/dev/null 2>&1 || return 0
  /usr/bin/osascript - "$title" "$message" <<'APPLESCRIPT' >/dev/null 2>&1 || true
on run argv
  set nTitle to item 1 of argv
  set nMessage to item 2 of argv
  display notification nMessage with title nTitle
end run
APPLESCRIPT
}

ensure_repo() {
  if [[ ! -d "$REPO_DIR/.git" ]]; then
    log "初始化隔离仓库：$REPO_DIR"
    mkdir -p "$(dirname "$REPO_DIR")"
    GIT_TERMINAL_PROMPT=0 git clone --quiet --no-tags --branch "$BRANCH" "$REPO_URL" "$REPO_DIR"
  fi
}

fetch_latest_ios_sha() {
  GIT_TERMINAL_PROMPT=0 git -C "$REPO_DIR" fetch --quiet origin "$BRANCH"
  git -C "$REPO_DIR" rev-list -1 "origin/$BRANCH" -- wao-ios/
}

check_resign_due() {
  /usr/bin/python3 - "$STATE_JSON" "$RESIGN_DAYS" "$PROFILE_BUFFER_HOURS" <<'PY'
import json
import os
import sys
from datetime import datetime, timezone

state_path, resign_days_s, buffer_hours_s = sys.argv[1:4]
resign_days = float(resign_days_s)
buffer_hours = float(buffer_hours_s)

if not os.path.isfile(state_path):
    sys.exit(1)

try:
    with open(state_path, "r", encoding="utf-8") as f:
        state = json.load(f)
except Exception:
    sys.exit(1)

def parse_iso(val):
    if not val:
        return None
    s = str(val).strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(s)
        return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)
    except ValueError:
        return None

now = datetime.now(timezone.utc)
reasons = []

last_installed_at = parse_iso(state.get("lastInstalledAt"))
hours_since_install = None
if last_installed_at is not None:
    hours_since_install = (now - last_installed_at).total_seconds() / 3600.0
    if hours_since_install >= resign_days * 24.0:
        reasons.append("age_due")

profile_expires_at = parse_iso(state.get("profileExpiresAt"))
if profile_expires_at is not None:
    hours_left = (profile_expires_at - now).total_seconds() / 3600.0
    # Guard against immediate re-trigger loops right after an install.
    if hours_left < buffer_hours and (hours_since_install is None or hours_since_install >= 24.0):
        reasons.append("profile_due")

if reasons:
    print(",".join(reasons))
    sys.exit(0)
sys.exit(1)
PY
}

probe_device_reachable() {
  local tmp_json
  tmp_json="$(mktemp "${TMPDIR:-/tmp}/wao-ios-devices.XXXXXX")"
  if ! /usr/bin/xcrun devicectl list devices --json-output "$tmp_json" >/dev/null 2>&1; then
    rm -f "$tmp_json" || true
    return 1
  fi

  local probe_out
  if ! probe_out="$(/usr/bin/python3 - "$tmp_json" "$DEVICE_ID" <<'PY'
import json
import sys

path, target_id = sys.argv[1:3]
try:
    with open(path, "r", encoding="utf-8") as f:
        data = json.load(f)
except Exception:
    sys.exit(2)

devices = data.get("result", {}).get("devices", [])
for dev in devices:
    hw = dev.get("hardwareProperties", {}) or {}
    cp = dev.get("connectionProperties", {}) or {}
    dp = dev.get("deviceProperties", {}) or {}
    udid = hw.get("udid") or ""
    core_id = dev.get("identifier") or ""
    if target_id not in (udid, core_id):
        continue
    reality = hw.get("reality") or ""
    pairing = cp.get("pairingState") or ""
    tunnel = cp.get("tunnelState") or ""
    transport = cp.get("transportType") or ""
    name = dp.get("name") or ""
    if reality != "physical":
        print(f"not_physical:{reality}")
        sys.exit(1)
    if pairing != "paired":
        print(f"not_paired:{pairing}")
        sys.exit(1)
    if tunnel not in ("connected", "disconnected", "connecting"):
        print(f"unavailable:{tunnel}")
        sys.exit(1)
    if transport not in ("localNetwork", "wired"):
        print(f"no_transport:{transport}")
        sys.exit(1)
    print(f"OK|{udid}|{core_id}|{transport}|{tunnel}|{name}")
    sys.exit(0)

print("not_found")
sys.exit(1)
PY
  )"; then
    rm -f "$tmp_json" || true
    printf '%s\n' "${probe_out:-unknown}"
    return 1
  fi

  rm -f "$tmp_json" || true
  printf '%s\n' "$probe_out"
  return 0
}

purge_cached_profiles() {
  local bundle_id="$1"
  local profile_dirs=(
    "$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles"
    "$HOME/Library/MobileDevice/Provisioning Profiles"
  )
  local removed=0
  local dir file plist_out
  for dir in "${profile_dirs[@]}"; do
    [[ -d "$dir" ]] || continue
    while IFS= read -r -d '' file; do
      if plist_out="$(/usr/bin/security cms -D -i "$file" 2>/dev/null)"; then
        if printf '%s' "$plist_out" | grep -Fq "$bundle_id"; then
          rm -f "$file" && removed=$(( removed + 1 ))
        fi
      fi
    done < <(find "$dir" -maxdepth 1 -name '*.mobileprovision' -type f -print0 2>/dev/null)
  done
  log "续签清理旧描述文件缓存：已移除 ${removed} 份匹配 ${bundle_id} 的缓存"
}

verify_app_bundle() {
  local app_path="$1"
  local expected_bundle_id="$2"
  local expected_build="$3"
  local expected_commit="$4"
  local plist="$app_path/Info.plist"

  [[ -d "$app_path" && -f "$plist" ]] || { warn "构建产物缺失：$app_path"; return 1; }

  if ! /usr/bin/codesign --verify --strict --verbose=2 "$app_path" >/dev/null 2>&1; then
    warn "codesign 签名校验失败：$app_path"
    return 1
  fi

  local actual_bundle_id actual_build actual_commit actual_style marketing_version
  actual_bundle_id="$(/usr/bin/plutil -extract CFBundleIdentifier raw "$plist" 2>/dev/null || true)"
  actual_build="$(/usr/bin/plutil -extract CFBundleVersion raw "$plist" 2>/dev/null || true)"
  actual_commit="$(/usr/bin/plutil -extract WAOBuildCommit raw "$plist" 2>/dev/null || true)"
  actual_style="$(/usr/bin/plutil -extract UIUserInterfaceStyle raw "$plist" 2>/dev/null || true)"
  marketing_version="$(/usr/bin/plutil -extract CFBundleShortVersionString raw "$plist" 2>/dev/null || true)"

  if [[ "$actual_bundle_id" != "$expected_bundle_id" ]]; then
    warn "CFBundleIdentifier 不匹配：期望 ${expected_bundle_id}，实际 ${actual_bundle_id}"
    return 1
  fi
  if [[ "$actual_build" != "$expected_build" ]]; then
    warn "CFBundleVersion 不匹配：期望 ${expected_build}，实际 ${actual_build}"
    return 1
  fi
  if [[ "$actual_commit" != "$expected_commit" ]]; then
    warn "WAOBuildCommit 不匹配：期望 ${expected_commit}，实际 ${actual_commit}"
    return 1
  fi
  if [[ "$actual_style" != "Light" ]]; then
    warn "UIUserInterfaceStyle 不匹配：期望 Light，实际 ${actual_style}"
    return 1
  fi
  if [[ -z "$marketing_version" ]]; then
    warn "Info.plist 缺少 CFBundleShortVersionString"
    return 1
  fi

  local profile_path="$app_path/embedded.mobileprovision"
  [[ -f "$profile_path" ]] || { warn "缺少 embedded.mobileprovision"; return 1; }

  local expires_iso
  expires_iso="$(/usr/bin/security cms -D -i "$profile_path" 2>/dev/null | /usr/bin/python3 -c '
import plistlib, sys
from datetime import timezone
data = plistlib.loads(sys.stdin.buffer.read())
exp = data.get("ExpirationDate")
if exp is None:
    sys.exit(1)
if exp.tzinfo is None:
    exp = exp.replace(tzinfo=timezone.utc)
print(exp.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"))
')" || { warn "无法解析 embedded.mobileprovision ExpirationDate"; return 1; }

  printf '%s|%s\n' "$marketing_version" "$expires_iso"
  return 0
}

verify_installed_app_singleton() {
  local tmp_json
  tmp_json="$(mktemp "${TMPDIR:-/tmp}/wao-ios-apps.XXXXXX")"
  if ! /usr/bin/xcrun devicectl device info apps --device "$DEVICE_ID" --json-output "$tmp_json" >/dev/null 2>&1; then
    rm -f "$tmp_json" || true
    warn "无法查询设备已装应用列表以校验单例"
    return 1
  fi

  local count
  count="$(/usr/bin/python3 - "$tmp_json" "$BUNDLE_ID" <<'PY'
import json
import sys

path, bundle_id = sys.argv[1:3]
with open(path, "r", encoding="utf-8") as f:
    data = json.load(f)
apps = data.get("result", {}).get("apps", []) or []
matched = [a for a in apps if a.get("bundleIdentifier") == bundle_id]
print(len(matched))
PY
  )" || { rm -f "$tmp_json" || true; return 1; }

  rm -f "$tmp_json" || true
  if [[ "$count" != "1" ]]; then
    warn "设备应用单例校验失败：bundleId=${BUNDLE_ID} 匹配数量=${count}"
    return 1
  fi
  return 0
}

write_success_state() {
  local ios_sha="$1"
  local main_sha="$2"
  local profile_expires_iso="$3"
  local app_version="$4"
  local build_number="$5"

  local tmp_sha="$STATE_DIR/.last_installed_ios_sha.$$.tmp"
  printf '%s\n' "$ios_sha" > "$tmp_sha"
  mv -f "$tmp_sha" "$LAST_SHA_FILE"

  /usr/bin/python3 - "$STATE_JSON" "$ios_sha" "$main_sha" "$profile_expires_iso" "$app_version" "$build_number" <<'PY'
import json
import os
import sys
import tempfile
from datetime import datetime, timezone

state_path, ios_sha, main_sha, profile_expires, app_version, build_number = sys.argv[1:7]
now_local = datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")
payload = {
    "lastInstalledIosCommit": ios_sha,
    "lastInstalledMainCommit": main_sha,
    "lastInstalledAt": now_local,
    "profileExpiresAt": profile_expires,
    "appVersion": app_version,
    "buildNumber": int(build_number),
}
os.makedirs(os.path.dirname(state_path), exist_ok=True)
fd, tmp_path = tempfile.mkstemp(dir=os.path.dirname(state_path), prefix=".state-", suffix=".tmp")
try:
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
        f.write("\n")
    os.replace(tmp_path, state_path)
except Exception:
    if os.path.exists(tmp_path):
        os.unlink(tmp_path)
    raise
PY
  rm -f "$BACKOFF_FILE" || true
}

cmd_pause() {
  mkdir -p "$STATE_DIR"
  touch "$PAUSED_FILE"
  log "已开启暂停开关：$PAUSED_FILE"
}

cmd_resume() {
  rm -f "$PAUSED_FILE"
  log "已移除暂停开关，恢复自动升级"
}

cmd_status() {
  local paused_state="未暂停"
  [[ -f "$PAUSED_FILE" ]] && paused_state="已暂停（${PAUSED_FILE}）"

  local lock_state="空闲"
  if [[ -d "$LOCK_DIR" ]]; then
    local pid=""
    [[ -f "$LOCK_PID_FILE" ]] && pid="$(tr -dc '0-9' < "$LOCK_PID_FILE" 2>/dev/null || true)"
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
      lock_state="运行中（PID=${pid}）"
    else
      lock_state="残留锁（PID=${pid:-unknown}）"
    fi
  fi

  local backoff_state="无"
  if [[ -f "$BACKOFF_FILE" ]]; then
    local until now
    until="$(tr -dc '0-9' < "$BACKOFF_FILE" 2>/dev/null || true)"
    now="$(date +%s)"
    if [[ -n "$until" ]] && (( until > now )); then
      backoff_state="退避中（剩余 $(( until - now ))s，至 $(date -r "$until" '+%Y-%m-%d %H:%M:%S')）"
    fi
  fi

  local last_sha="无"
  [[ -f "$LAST_SHA_FILE" ]] && last_sha="$(tr -d '[:space:]' < "$LAST_SHA_FILE")"

  printf '状态目录：%s\n' "$STATE_DIR"
  printf '暂停开关：%s\n' "$paused_state"
  printf '并发锁：%s\n' "$lock_state"
  printf '失败退避：%s\n' "$backoff_state"
  printf '已装 iOS SHA：%s\n' "$last_sha"
  if [[ -f "$PENDING_SHA_FILE" ]]; then
    printf '防抖待合入 SHA：%s\n' "$(tr -d '[:space:]' < "$PENDING_SHA_FILE")"
  fi
  if [[ -f "$STATE_JSON" ]]; then
    printf '状态详情：\n'
    cat "$STATE_JSON"
  fi
}

cmd_run() {
  local no_debounce=0
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --no-debounce) no_debounce=1 ;;
      *) die "未知参数：$1" ;;
    esac
    shift
  done

  # 1. Pause switch
  if [[ -f "$PAUSED_FILE" ]]; then
    log "跳过：检测到暂停开关（${PAUSED_FILE}）"
    exit 0
  fi

  # 2. Atomic single-flight lock
  if ! acquire_lock; then
    exit 0
  fi
  trap cleanup EXIT INT TERM

  # 3. Failure backoff check
  if ! check_backoff; then
    exit 0
  fi

  # Validate required config after fast-exit guards so pause/backoff work even in minimal env.
  [[ -n "$DEVICE_ID" ]] || die "缺少环境变量 WAO_IOS_DEVICE_ID"
  [[ -n "$BUNDLE_ID" ]] || die "缺少环境变量 WAO_IOS_BUNDLE_ID"
  [[ -n "$TEAM_ID" ]] || die "缺少环境变量 WAO_IOS_TEAM_ID"

  local display_device="${DEVICE_NAME:-$DEVICE_ID}"

  # 4. Strict wao-ios/ change filter + resign window check
  ensure_repo
  local latest_ios_sha
  if ! latest_ios_sha="$(fetch_latest_ios_sha)"; then
    write_backoff "git_fetch_failed"
    exit 1
  fi
  [[ -n "$latest_ios_sha" ]] || die "无法获取 origin/${BRANCH} 的 wao-ios/ 最新提交"

  local last_installed_sha=""
  if [[ -f "$LAST_SHA_FILE" ]]; then
    last_installed_sha="$(tr -d '[:space:]' < "$LAST_SHA_FILE")"
  fi

  local commit_changed=0
  local resign_reasons=""
  if [[ "$FORCE_INSTALL" == "1" ]]; then
    resign_reasons="forced"
  elif [[ "$latest_ios_sha" != "$last_installed_sha" ]]; then
    commit_changed=1
  else
    resign_reasons="$(check_resign_due || true)"
  fi

  if [[ "$commit_changed" -eq 0 && -z "$resign_reasons" ]]; then
    log "no-op：wao-ios/ 无新提交（${latest_ios_sha:0:8}）且未到续签窗口，0 编译跳过"
    exit 0
  fi

  # 5. Short debounce (45-60s) for commit changes to coalesce burst merges
  if [[ "$commit_changed" -eq 1 && "$no_debounce" -eq 0 && "$DEBOUNCE_SECONDS" -gt 0 ]]; then
    local round=1
    local observed_sha="$latest_ios_sha"
    while (( round <= DEBOUNCE_MAX_ROUNDS )); do
      printf '%s\n' "$observed_sha" > "$PENDING_SHA_FILE"
      log "发现新 iOS 提交 ${observed_sha:0:8}（上次已装：${last_installed_sha:0:8}），防抖等待 ${DEBOUNCE_SECONDS}s（第 ${round}/${DEBOUNCE_MAX_ROUNDS} 轮）"
      sleep "$DEBOUNCE_SECONDS"
      local next_sha
      if ! next_sha="$(fetch_latest_ios_sha)"; then
        write_backoff "debounce_fetch_failed"
        exit 1
      fi
      if [[ "$next_sha" == "$observed_sha" ]]; then
        latest_ios_sha="$next_sha"
        break
      fi
      log "防抖期间检测到更新提交 ${next_sha:0:8}，合并顺延"
      observed_sha="$next_sha"
      latest_ios_sha="$next_sha"
      round=$(( round + 1 ))
    done
    rm -f "$PENDING_SHA_FILE" || true
  fi

  # 6. Pre-compile Wi-Fi / wired device reachability probe (no backoff if offline)
  local probe_result
  if ! probe_result="$(probe_device_reachable)"; then
    log "目标设备暂不可达（${probe_result:-unknown}），静默等待下周期重试"
    exit 0
  fi
  local target_udid target_transport target_tunnel probed_name
  IFS='|' read -r _ target_udid _ target_transport target_tunnel probed_name <<< "$probe_result"
  [[ -n "$DEVICE_NAME" && -n "$probed_name" ]] || display_device="${DEVICE_NAME:-${probed_name:-$DEVICE_ID}}"
  log "设备可达：${display_device}（transport=${target_transport}, tunnel=${target_tunnel}），准备构建安装 ${latest_ios_sha:0:8}"

  # 7. Isolated archive build + in-place overwrite install
  export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
  command -v xcodegen >/dev/null 2>&1 || { write_backoff "missing_xcodegen"; exit 1; }
  command -v xcodebuild >/dev/null 2>&1 || { write_backoff "missing_xcodebuild"; exit 1; }

  local main_commit_sha
  main_commit_sha="$(git -C "$REPO_DIR" rev-parse "origin/$BRANCH")"

  WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/wao-ios-autoinstall.XXXXXXXX")"
  mkdir -p "$WORK_DIR/src" "$DERIVED_DATA_DIR"
  touch "$WORK_DIR/.metadata_never_index" "$DERIVED_DATA_DIR/.metadata_never_index"

  if ! git -C "$REPO_DIR" archive "origin/$BRANCH" | tar -x -C "$WORK_DIR/src"; then
    write_backoff "git_archive_failed"
    exit 1
  fi

  local ios_src="$WORK_DIR/src/wao-ios"
  [[ -f "$ios_src/project.yml" ]] || { write_backoff "missing_project_yml"; exit 1; }

  local base_build ios_commit_count build_number ios_short_sha build_date
  base_build="$(awk '/CURRENT_PROJECT_VERSION:/ {print $2; exit}' "$ios_src/project.yml" | tr -dc '0-9')"
  base_build="${base_build:-1}"
  ios_commit_count="$(git -C "$REPO_DIR" rev-list --count "origin/$BRANCH" -- wao-ios)"
  if (( ios_commit_count > base_build )); then
    build_number="$ios_commit_count"
  else
    build_number="$base_build"
  fi
  ios_short_sha="${latest_ios_sha:0:8}"
  build_date="$(date '+%m-%d %H:%M')"

  if [[ "$resign_reasons" == *age_due* || "$resign_reasons" == *profile_due* ]]; then
    purge_cached_profiles "$BUNDLE_ID"
  fi

  log "生成 Xcode 工程并开始编译（Build=${build_number}, SHA=${ios_short_sha}, Config=${CONFIGURATION}）"
  if [[ -f "$ios_src/scripts/prepare-app-icon.sh" ]]; then
    if ! (cd "$ios_src" && bash scripts/prepare-app-icon.sh); then
      write_backoff "prepare_app_icon_failed"
      exit 1
    fi
  fi

  if ! (cd "$ios_src" && xcodegen generate >/dev/null); then
    write_backoff "xcodegen_failed"
    exit 1
  fi

  local build_log="$WORK_DIR/xcodebuild.log"
  if ! (
    cd "$ios_src" && /usr/bin/xcodebuild \
      -project WAO.xcodeproj \
      -scheme WAO \
      -configuration "$CONFIGURATION" \
      -destination "platform=iOS,id=$target_udid" \
      -derivedDataPath "$DERIVED_DATA_DIR" \
      -allowProvisioningUpdates \
      -allowProvisioningDeviceRegistration \
      PRODUCT_BUNDLE_IDENTIFIER="$BUNDLE_ID" \
      INFOPLIST_KEY_CFBundleDisplayName="$APP_NAME" \
      DEVELOPMENT_TEAM="$TEAM_ID" \
      CODE_SIGN_STYLE=Automatic \
      CURRENT_PROJECT_VERSION="$build_number" \
      WAO_BUILD_COMMIT="$ios_short_sha" \
      WAO_BUILD_DATE="$build_date" \
      build >"$build_log" 2>&1
  ); then
    tail -n 40 "$build_log" >&2 || true
    write_backoff "xcodebuild_failed"
    exit 1
  fi

  local app_path="$DERIVED_DATA_DIR/Build/Products/${CONFIGURATION}-iphoneos/WAO.app"
  local verify_out marketing_version profile_expires_iso
  if ! verify_out="$(verify_app_bundle "$app_path" "$BUNDLE_ID" "$build_number" "$ios_short_sha")"; then
    write_backoff "bundle_verify_failed"
    exit 1
  fi
  IFS='|' read -r marketing_version profile_expires_iso <<< "$verify_out"

  local app_version="${marketing_version} (${build_number} · ${ios_short_sha})"
  log "产物校验通过：${app_version}，签名到期 ${profile_expires_iso}，开始原地覆盖安装至 ${display_device}"

  local install_log="$WORK_DIR/install.log"
  if ! /usr/bin/xcrun devicectl device install app --device "$DEVICE_ID" "$app_path" >"$install_log" 2>&1; then
    tail -n 20 "$install_log" >&2 || true
    write_backoff "devicectl_install_failed"
    exit 1
  fi

  if ! verify_installed_app_singleton; then
    write_backoff "post_install_verify_failed"
    exit 1
  fi

  write_success_state "$latest_ios_sha" "$main_commit_sha" "$profile_expires_iso" "$app_version" "$build_number"

  # Clean temp build dir before running optional post-install hook.
  unregister_apps_under "$WORK_DIR"
  rm -rf "$WORK_DIR" || true
  WORK_DIR=""

  if [[ -n "$POST_INSTALL_HOOK" && -x "$POST_INSTALL_HOOK" ]]; then
    if ! IOS_COMMIT_SHA="$latest_ios_sha" \
         MAIN_COMMIT_SHA="$main_commit_sha" \
         APP_VERSION="$app_version" \
         BUILD_NUMBER="$build_number" \
         PROFILE_EXPIRES_ISO="$profile_expires_iso" \
         IOS_SHORT_SHA="$ios_short_sha" \
         "$POST_INSTALL_HOOK"; then
      warn "后置同步钩子执行失败（不影响本次已安装状态）：$POST_INSTALL_HOOK"
    fi
  fi

  log "升级成功：${APP_NAME} ${app_version} 已安装至 ${display_device}（签名到期 ${profile_expires_iso}）"
  send_notification "${APP_NAME} 已自动更新" "${display_device} 已更新至 ${app_version}"
}

subcmd="${1:-run}"
if [[ $# -gt 0 ]]; then
  shift
fi

case "$subcmd" in
  run) cmd_run "$@" ;;
  status) cmd_status ;;
  pause) cmd_pause ;;
  resume) cmd_resume ;;
  *)
    printf '用法：%s [run [--no-debounce]|status|pause|resume]\n' "$(basename "$0")" >&2
    exit 2
    ;;
esac
