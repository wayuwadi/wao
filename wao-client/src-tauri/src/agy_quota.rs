use chrono::DateTime;
use reqwest::blocking::Client;
use serde_json::{json, Value};
use std::{
    ffi::OsString,
    fs,
    io::Read,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager};

use super::{read, tray_hub::AgyQuotaTraySnapshot, Result, State, HOST};

const MAX_STDOUT_BYTES: usize = 524_288;
const MAX_GROUPS: usize = 10;
const MAX_BUCKETS_PER_GROUP: usize = 6;
const MAX_EPOCH_SECONDS: i64 = 253_402_300_799;
const COMMAND_TIMEOUT: Duration = Duration::from_secs(20);
const REPORT_TIMEOUT: Duration = Duration::from_secs(15);
pub(super) const POLL_INTERVAL: Duration = Duration::from_secs(30);
const SYNC_INTERVAL: Duration = Duration::from_secs(300);
pub(super) const RETRY_BACKOFF_SECS: &[u64] = &[60, 180, 600];

pub(crate) fn retry_backoff_for_failures(consecutive_failures: u32) -> Duration {
    if consecutive_failures == 0 {
        return Duration::ZERO;
    }
    let idx = (consecutive_failures as usize - 1).min(RETRY_BACKOFF_SECS.len() - 1);
    Duration::from_secs(RETRY_BACKOFF_SECS[idx])
}

const ALLOWED_ENV: &[&str] = &[
    "HOME",
    "USER",
    "LOGNAME",
    "TMPDIR",
    "PATH",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "NO_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
    "no_proxy",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_CACHE_HOME",
    "ANTIGRAVITY_HOME",
    "GEMINI_HOME",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
];

static SYNC_GUARD: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Default)]
pub(crate) struct SharedAgyQuotaState(pub(crate) Arc<Mutex<AgyQuotaTraySnapshot>>);

impl SharedAgyQuotaState {
    pub(crate) fn snapshot(&self) -> AgyQuotaTraySnapshot {
        match self.0.lock() {
            Ok(guard) => guard.clone(),
            Err(poisoned) => poisoned.into_inner().clone(),
        }
    }

    pub(crate) fn update(&self, next: AgyQuotaTraySnapshot) -> bool {
        let mut guard = match self.0.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        if *guard == next {
            return false;
        }
        *guard = next;
        true
    }

    pub(crate) fn mark_offline(&self) -> bool {
        let mut guard = match self.0.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        if guard.offline {
            return false;
        }
        guard.offline = true;
        true
    }
}

fn current_epoch_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn is_gemini_group(group: &Value) -> bool {
    if group
        .get("name")
        .and_then(Value::as_str)
        .is_some_and(|name| name.to_ascii_lowercase().contains("gemini"))
    {
        return true;
    }
    group
        .get("buckets")
        .and_then(Value::as_array)
        .is_some_and(|buckets| {
            buckets.iter().any(|bucket| {
                bucket
                    .get("id")
                    .and_then(Value::as_str)
                    .is_some_and(|id| id.to_ascii_lowercase().starts_with("gemini-"))
            })
        })
}

fn find_window_bucket<'a>(groups: &'a [Value], window: &str) -> Option<&'a Value> {
    if let Some(gemini_group) = groups.iter().find(|g| is_gemini_group(g)) {
        if let Some(bucket) = gemini_group
            .get("buckets")
            .and_then(Value::as_array)
            .and_then(|buckets| {
                buckets
                    .iter()
                    .find(|b| b.get("window").and_then(Value::as_str) == Some(window))
            })
        {
            return Some(bucket);
        }
    }
    groups.iter().find_map(|group| {
        group
            .get("buckets")
            .and_then(Value::as_array)
            .and_then(|buckets| {
                buckets
                    .iter()
                    .find(|b| b.get("window").and_then(Value::as_str) == Some(window))
            })
    })
}

fn bucket_percent(bucket: &Value) -> Option<u8> {
    let raw = bucket.get("remainingPercent")?;
    let pct = raw
        .as_i64()
        .or_else(|| raw.as_f64().filter(|v| v.is_finite()).map(|v| v.round() as i64))?;
    Some(pct.clamp(0, 100) as u8)
}

fn bucket_reset_secs(bucket: &Value) -> Option<i64> {
    bucket
        .get("resetsAt")
        .and_then(Value::as_i64)
        .filter(|&ts| (1..=MAX_EPOCH_SECONDS).contains(&ts))
}

pub(crate) fn extract_tray_snapshot_from_groups(
    groups: &[Value],
    now_epoch_secs: i64,
) -> Option<AgyQuotaTraySnapshot> {
    let weekly_bucket = find_window_bucket(groups, "weekly");
    let five_hour_bucket = find_window_bucket(groups, "5h");

    let weekly_remaining_percent = weekly_bucket.and_then(bucket_percent);
    let five_hour_remaining_percent = five_hour_bucket.and_then(bucket_percent);
    if weekly_remaining_percent.is_none() && five_hour_remaining_percent.is_none() {
        return None;
    }

    let five_hour_reset = five_hour_bucket.and_then(bucket_reset_secs);
    let weekly_reset = weekly_bucket.and_then(bucket_reset_secs);
    let next_reset_epoch_secs = [five_hour_reset, weekly_reset]
        .into_iter()
        .flatten()
        .filter(|&ts| ts > now_epoch_secs)
        .min()
        .or(five_hour_reset)
        .or(weekly_reset);

    Some(AgyQuotaTraySnapshot {
        weekly_remaining_percent,
        five_hour_remaining_percent,
        next_reset_epoch_secs,
        offline: false,
    })
}

pub(crate) fn extract_tray_snapshot_from_accounts(
    accounts: &[Value],
    now_epoch_secs: i64,
) -> Option<AgyQuotaTraySnapshot> {
    let extract_account = |account: &Value| {
        account
            .get("groups")
            .and_then(Value::as_array)
            .and_then(|groups| extract_tray_snapshot_from_groups(groups, now_epoch_secs))
    };
    accounts
        .iter()
        .filter(|account| account.get("fresh").and_then(Value::as_bool) == Some(true))
        .find_map(extract_account)
        .or_else(|| accounts.iter().find_map(extract_account))
}

fn fetch_remote_accounts(client: &Client) -> std::result::Result<Vec<Value>, ReportError> {
    let response = client
        .get(format!("{HOST}/agy-quota"))
        .timeout(REPORT_TIMEOUT)
        .send()
        .map_err(|_| ReportError::Failed("读取服务端 Agy 额度失败".into()))?;
    let status = response.status().as_u16();
    if status == 401 {
        return Err(ReportError::Unauthorized);
    }
    if status == 403 {
        return Err(ReportError::Forbidden);
    }
    if !response.status().is_success() {
        return Err(ReportError::Failed(format!("读取服务端 Agy 额度失败（HTTP {status}）")));
    }
    let body: Value = response
        .json()
        .map_err(|_| ReportError::Failed("服务端 Agy 额度响应格式无效".into()))?;
    if body.get("code").and_then(Value::as_i64) != Some(0) {
        return Err(ReportError::Failed("服务端 Agy 额度返回业务错误".into()));
    }
    Ok(body
        .get("data")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default())
}

fn update_tray_snapshot(app: &AppHandle, snap: AgyQuotaTraySnapshot) {
    if let Some(shared) = app.try_state::<SharedAgyQuotaState>() {
        if shared.update(snap) {
            super::refresh_tray_menu(app);
        }
    }
}

fn mark_tray_snapshot_offline(app: &AppHandle) {
    if let Some(shared) = app.try_state::<SharedAgyQuotaState>() {
        if shared.mark_offline() {
            super::refresh_tray_menu(app);
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
enum ReportError {
    Unauthorized,
    Forbidden,
    Failed(String),
}

struct SessionSnapshot {
    client: Client,
    cookies: Arc<reqwest::cookie::Jar>,
    is_admin: Option<bool>,
}

fn is_executable_file(path: &Path) -> bool {
    fs::metadata(path)
        .map(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
        .unwrap_or(false)
}

fn resolve_executable_in_path(name: &Path, path_var: Option<&std::ffi::OsStr>) -> Option<PathBuf> {
    if name.components().count() > 1 {
        return is_executable_file(name).then(|| name.to_path_buf());
    }
    let path_var = path_var?;
    for dir in std::env::split_paths(path_var) {
        let candidate = dir.join(name);
        if is_executable_file(&candidate) {
            return Some(candidate);
        }
    }
    None
}

fn resolve_executable(home: &Path) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH");
    if let Some(configured) = std::env::var_os("WAO_AGY_QUOTA_EXECUTABLE") {
        let text = configured.to_string_lossy();
        let trimmed = text.trim();
        if !trimmed.is_empty() {
            return resolve_executable_in_path(Path::new(trimmed), path_var.as_deref());
        }
    }
    for candidate in [
        home.join(".local/bin/agy"),
        PathBuf::from("/opt/homebrew/bin/agy"),
        PathBuf::from("/usr/local/bin/agy"),
    ] {
        if is_executable_file(&candidate) {
            return Some(candidate);
        }
    }
    resolve_executable_in_path(Path::new("agy"), path_var.as_deref())
}

fn build_child_path(home: &Path) -> OsString {
    let mut paths = vec![
        home.join(".local/bin"),
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ];
    if let Some(existing) = std::env::var_os("PATH") {
        for item in std::env::split_paths(&existing) {
            if !paths.contains(&item) {
                paths.push(item);
            }
        }
    }
    std::env::join_paths(paths).unwrap_or_else(|_| OsString::from("/usr/bin:/bin"))
}

fn read_local_usage(executable: &Path, home: &Path) -> Result<String> {
    let mut command = Command::new(executable);
    command
        .args(["--print", "/usage", "--output-format", "json"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    command.env_clear();
    for key in ALLOWED_ENV {
        if *key == "PATH" {
            continue;
        }
        if let Some(val) = std::env::var_os(key) {
            command.env(key, val);
        }
    }
    if std::env::var_os("HOME").is_none() {
        command.env("HOME", home);
    }
    command.env("PATH", build_child_path(home));

    let mut child = command.spawn().map_err(|_| "无法启动本机 Agy CLI")?;
    let stdout = child.stdout.take().ok_or("无法读取 Agy CLI 输出")?;
    let reader = thread::spawn(move || -> Result<Vec<u8>> {
        let mut buf = Vec::new();
        let mut chunk = [0u8; 8192];
        let mut reader = stdout;
        loop {
            let count = reader.read(&mut chunk)?;
            if count == 0 {
                return Ok(buf);
            }
            if buf.len() + count > MAX_STDOUT_BYTES {
                return Err("Agy 额度响应过长".into());
            }
            buf.extend_from_slice(&chunk[..count]);
        }
    });

    let deadline = Instant::now() + COMMAND_TIMEOUT;
    let status = loop {
        match child.try_wait()? {
            Some(status) => break status,
            None if Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = reader.join();
                return Err("读取本机 Agy 额度超时，请检查 Agy 登录和网络".into());
            }
            None => thread::sleep(Duration::from_millis(50)),
        }
    };

    let bytes = reader
        .join()
        .map_err(|_| "读取 Agy CLI 输出线程中断")??;
    if !status.success() {
        return Err("Agy 额度命令执行失败，请检查本机登录和网络".into());
    }
    String::from_utf8(bytes).map_err(|_| "Agy 额度输出不是有效 UTF-8".into())
}

fn validate_source(value: &str) -> Result<String> {
    let trimmed = value.trim();
    if trimmed.is_empty()
        || trimmed.len() > 40
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err("Agy 额度来源须为 1 到 40 位字母、数字、下划线或短横线".into());
    }
    Ok(trimmed.to_owned())
}

fn limit_text(value: &str, max_chars: usize) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(trimmed.chars().take(max_chars).collect())
}

fn parse_epoch_seconds(raw: Option<&str>) -> Option<i64> {
    let text = raw?.trim();
    if text.is_empty() {
        return None;
    }
    let dt = DateTime::parse_from_rfc3339(text).ok()?;
    let epoch = dt.timestamp();
    (1..=MAX_EPOCH_SECONDS).contains(&epoch).then_some(epoch)
}

fn parse_usage(raw_json: &str, source: &str, account_label: &str) -> Result<Value> {
    let valid_source = validate_source(source)?;
    let root: Value = serde_json::from_str(raw_json).map_err(|_| "Agy 额度输出无法解析")?;
    if root.get("status").and_then(Value::as_str) != Some("SUCCESS") {
        return Err("Agy 额度查询未成功，请检查本机登录和网络".into());
    }
    let command = root.get("command").ok_or("Agy 额度响应缺少 usage 数据")?;
    if command.get("name").and_then(Value::as_str) != Some("usage") {
        return Err("Agy 额度响应缺少 usage 数据".into());
    }
    let raw_groups = command
        .get("data")
        .and_then(|d| d.get("groups"))
        .and_then(Value::as_array)
        .ok_or("Agy 未返回可解析额度分组")?;

    let mut groups = Vec::new();
    for raw_group in raw_groups.iter().take(MAX_GROUPS) {
        let Some(group_name) = raw_group
            .get("name")
            .and_then(Value::as_str)
            .and_then(|s| limit_text(s, 100))
        else {
            continue;
        };
        let Some(raw_buckets) = raw_group.get("buckets").and_then(Value::as_array) else {
            continue;
        };
        let mut buckets = Vec::new();
        for raw_bucket in raw_buckets.iter().take(MAX_BUCKETS_PER_GROUP) {
            let Some(fraction) = raw_bucket
                .get("remaining_fraction")
                .and_then(Value::as_f64)
                .filter(|v| v.is_finite())
            else {
                continue;
            };
            let id = raw_bucket
                .get("id")
                .and_then(Value::as_str)
                .and_then(|s| limit_text(s, 64));
            let name = raw_bucket
                .get("name")
                .and_then(Value::as_str)
                .and_then(|s| limit_text(s, 100));
            let window = raw_bucket
                .get("window")
                .and_then(Value::as_str)
                .and_then(|s| limit_text(s, 32));
            if id.is_none() && window.is_none() {
                continue;
            }
            let remaining_percent = (fraction * 100.0).round().clamp(0.0, 100.0) as i64;
            let resets_at = parse_epoch_seconds(raw_bucket.get("reset_time").and_then(Value::as_str));
            buckets.push(json!({
                "id": id,
                "name": name,
                "window": window,
                "remainingPercent": remaining_percent,
                "resetsAt": resets_at,
            }));
        }
        if !buckets.is_empty() {
            groups.push(json!({
                "name": group_name,
                "buckets": buckets,
            }));
        }
    }
    if groups.is_empty() {
        return Err("Agy 未返回任何有效额度窗口".into());
    }
    let label = limit_text(account_label, 120).unwrap_or_else(|| "Agy".to_owned());
    Ok(json!({
        "source": valid_source,
        "accountLabel": label,
        "groups": groups,
    }))
}

fn configured_source() -> String {
    std::env::var("WAO_AGY_QUOTA_SOURCE")
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "mac".to_owned())
}

fn configured_account_label() -> String {
    std::env::var("WAO_AGY_QUOTA_ACCOUNT_LABEL")
        .ok()
        .and_then(|s| limit_text(&s, 120))
        .unwrap_or_else(|| "Agy".to_owned())
}

fn is_admin_role(role: Option<&str>) -> bool {
    matches!(role.map(str::trim), Some("管理员" | "超级管理员"))
}

fn read_session_snapshot(state: &State, expected_profile: Option<&str>) -> Result<Option<SessionSnapshot>> {
    let Some(session) = state.http_session() else {
        return Ok(None);
    };
    if let Some(profile) = expected_profile {
        if session.profile != profile {
            return Err("账号已切换".into());
        }
    }
    let Some(client) = session.client else {
        return Ok(None);
    };
    let guard = state.lock_vault().map_err(|_| "工作区已锁定")?;
    let Some(vault) = guard.as_ref() else {
        return Ok(None);
    };
    if !Arc::ptr_eq(&vault.cookies, &session.cookies) {
        return Ok(None);
    }
    let is_admin = read(&vault.db, "identity")
        .ok()
        .flatten()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|info| {
            info.get("auth")
                .and_then(|auth| auth.get("member"))
                .and_then(|member| member.get("role"))
                .and_then(Value::as_str)
                .map(|role| is_admin_role(Some(role)))
        });
    Ok(Some(SessionSnapshot {
        client,
        cookies: session.cookies,
        is_admin,
    }))
}

fn post_report(client: &Client, payload: &Value) -> std::result::Result<Value, ReportError> {
    let response = client
        .post(format!("{HOST}/agy-quota/report"))
        .json(payload)
        .timeout(REPORT_TIMEOUT)
        .send()
        .map_err(|_| ReportError::Failed("上报 Agy 额度失败，请检查网络连接".into()))?;
    let status = response.status().as_u16();
    if status == 401 {
        return Err(ReportError::Unauthorized);
    }
    if status == 403 {
        return Err(ReportError::Forbidden);
    }
    if !response.status().is_success() {
        return Err(ReportError::Failed(format!("上报 Agy 额度失败（HTTP {status}）")));
    }
    let body: Value = response
        .json()
        .map_err(|_| ReportError::Failed("Agy 额度上报响应格式无效".into()))?;
    if body.get("code").and_then(Value::as_i64) != Some(0) {
        let message = body
            .get("message")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("服务端拒绝 Agy 额度上报");
        return Err(ReportError::Failed(message.to_owned()));
    }
    Ok(body["data"].clone())
}

fn collect_and_report(client: &Client, home: &Path) -> std::result::Result<Value, ReportError> {
    let _guard = SYNC_GUARD
        .lock()
        .map_err(|_| ReportError::Failed("Agy 额度同步忙，请稍后重试".into()))?;
    let executable = resolve_executable(home)
        .ok_or_else(|| ReportError::Failed("未找到本机 agy 命令，请先安装 Antigravity CLI".into()))?;
    let raw_json = read_local_usage(&executable, home)
        .map_err(|err| ReportError::Failed(err.to_string()))?;
    let payload = parse_usage(&raw_json, &configured_source(), &configured_account_label())
        .map_err(|err| ReportError::Failed(err.to_string()))?;
    post_report(client, &payload)
}

fn emit_synced(app: &AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.emit("agy-quota-synced", ());
    }
}

pub(super) fn sync_now(app: &AppHandle, state: &State, profile: &str, home: &Path) -> Result<Value> {
    let Some(session) = read_session_snapshot(state, Some(profile))? else {
        return Err("请先联网登录管理员账号后再刷新本机 Agy 额度".into());
    };
    if session.is_admin == Some(false) {
        return Err("仅管理员账号可上报本机 Agy 额度".into());
    }
    match collect_and_report(&session.client, home) {
        Ok(data) => {
            if let Some(groups) = data.get("groups").and_then(Value::as_array) {
                if let Some(snap) = extract_tray_snapshot_from_groups(groups, current_epoch_secs()) {
                    update_tray_snapshot(app, snap);
                }
            }
            emit_synced(app);
            Ok(data)
        }
        Err(ReportError::Unauthorized) => Err("会话过期，请重新登录".into()),
        Err(ReportError::Forbidden) => Err("仅管理员账号可上报本机 Agy 额度".into()),
        Err(ReportError::Failed(message)) => Err(message.into()),
    }
}

pub(super) fn start(app: AppHandle, home: PathBuf, state: State) {
    let _ = thread::Builder::new().name("wao-agy-quota".into()).spawn(move || {
        let mut last_cookies: Option<Arc<reqwest::cookie::Jar>> = None;
        let mut last_success: Option<Instant> = None;
        let mut last_attempt: Option<Instant> = None;
        let mut local_failures: u32 = 0;
        let mut last_remote_success: Option<Instant> = None;
        let mut last_remote_attempt: Option<Instant> = None;
        let mut remote_failures: u32 = 0;
        let mut forbidden_for_session = false;

        loop {
            let session = read_session_snapshot(&state, None).ok().flatten();
            if let Some(session) = session {
                let session_changed = !last_cookies
                    .as_ref()
                    .is_some_and(|prev| Arc::ptr_eq(prev, &session.cookies));
                if session_changed {
                    last_cookies = Some(session.cookies.clone());
                    last_success = None;
                    last_attempt = None;
                    local_failures = 0;
                    last_remote_success = None;
                    last_remote_attempt = None;
                    remote_failures = 0;
                    forbidden_for_session = false;
                }

                let mut updated_from_local = false;
                let skip = forbidden_for_session || session.is_admin == Some(false);
                if !skip {
                    let due_success = last_success
                        .is_none_or(|prev| prev.elapsed() >= SYNC_INTERVAL);
                    let local_retry_wait = retry_backoff_for_failures(local_failures);
                    let due_retry = last_attempt
                        .is_none_or(|prev| prev.elapsed() >= local_retry_wait);
                    if due_success && due_retry {
                        last_attempt = Some(Instant::now());
                        if resolve_executable(&home).is_some() {
                            match collect_and_report(&session.client, &home) {
                                Ok(data) => {
                                    last_success = Some(Instant::now());
                                    last_remote_success = last_success;
                                    local_failures = 0;
                                    remote_failures = 0;
                                    if let Some(groups) = data.get("groups").and_then(Value::as_array) {
                                        if let Some(snap) = extract_tray_snapshot_from_groups(
                                            groups,
                                            current_epoch_secs(),
                                        ) {
                                            update_tray_snapshot(&app, snap);
                                            updated_from_local = true;
                                        }
                                    }
                                    emit_synced(&app);
                                }
                                Err(ReportError::Forbidden) => {
                                    forbidden_for_session = true;
                                }
                                Err(ReportError::Unauthorized | ReportError::Failed(_)) => {
                                    local_failures = local_failures.saturating_add(1);
                                }
                            }
                        } else {
                            local_failures = local_failures.saturating_add(1);
                        }
                    }
                }

                if !updated_from_local {
                    let due_remote_success = last_remote_success
                        .is_none_or(|prev| prev.elapsed() >= SYNC_INTERVAL);
                    let remote_retry_wait = retry_backoff_for_failures(remote_failures);
                    let due_remote_retry = last_remote_attempt
                        .is_none_or(|prev| prev.elapsed() >= remote_retry_wait);
                    if due_remote_success && due_remote_retry {
                        last_remote_attempt = Some(Instant::now());
                        if let Ok(accounts) = fetch_remote_accounts(&session.client) {
                            last_remote_success = Some(Instant::now());
                            remote_failures = 0;
                            let snap = extract_tray_snapshot_from_accounts(
                                &accounts,
                                current_epoch_secs(),
                            )
                            .unwrap_or_default();
                            update_tray_snapshot(&app, snap);
                        } else {
                            remote_failures = remote_failures.saturating_add(1);
                        }
                    }
                }
            } else {
                last_cookies = None;
                last_success = None;
                last_attempt = None;
                local_failures = 0;
                last_remote_success = None;
                last_remote_attempt = None;
                remote_failures = 0;
                forbidden_for_session = false;
                mark_tray_snapshot_offline(&app);
            }
            thread::sleep(POLL_INTERVAL);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE_USAGE_JSON: &str = r#"{
      "conversation_id": "",
      "status": "SUCCESS",
      "command": {
        "name": "usage",
        "data": {
          "groups": [
            {
              "name": "Gemini Models",
              "buckets": [
                {
                  "id": "gemini-weekly",
                  "name": "Weekly Limit Remaining",
                  "window": "weekly",
                  "remaining_fraction": 0.9276645183563232,
                  "reset_time": "2026-12-24T14:21:55Z"
                },
                {
                  "id": "gemini-5h",
                  "name": "Five Hour Limit Remaining",
                  "window": "5h",
                  "remaining_fraction": 0.9637173414230347,
                  "reset_time": "2026-12-18T17:35:34Z"
                }
              ]
            },
            {
              "name": "Claude and GPT models",
              "buckets": [
                {
                  "id": "3p-weekly",
                  "name": "Weekly Limit Remaining",
                  "window": "weekly",
                  "remaining_fraction": 1
                },
                {
                  "id": "3p-5h",
                  "name": "Five Hour Limit Remaining",
                  "window": "5h",
                  "remaining_fraction": 1,
                  "reset_time": "1970-01-01T00:00:00Z"
                }
              ]
            }
          ]
        }
      }
    }"#;

    #[test]
    fn parses_real_agy_usage_json_with_rounding_and_reset_time_cleanup() {
        let report = parse_usage(SAMPLE_USAGE_JSON, "mac", "Agy").expect("should parse usage");
        assert_eq!(report["source"], "mac");
        assert_eq!(report["accountLabel"], "Agy");
        let groups = report["groups"].as_array().unwrap();
        assert_eq!(groups.len(), 2);
        assert_eq!(groups[0]["name"], "Gemini Models");
        assert_eq!(groups[0]["buckets"][0]["remainingPercent"], 93);
        assert_eq!(groups[0]["buckets"][0]["resetsAt"], 1798122115);
        assert_eq!(groups[0]["buckets"][1]["remainingPercent"], 96);
        assert_eq!(groups[0]["buckets"][1]["resetsAt"], 1797615334);
        assert_eq!(groups[1]["name"], "Claude and GPT models");
        assert_eq!(groups[1]["buckets"][0]["remainingPercent"], 100);
        assert!(groups[1]["buckets"][0]["resetsAt"].is_null());
        assert_eq!(groups[1]["buckets"][1]["remainingPercent"], 100);
        assert!(groups[1]["buckets"][1]["resetsAt"].is_null());
    }

    #[test]
    fn rejects_invalid_status_empty_groups_and_bad_source() {
        assert!(parse_usage(r#"{"status":"FAILED","command":{"name":"usage","data":{"groups":[]}}}"#, "mac", "Agy").is_err());
        assert!(parse_usage(r#"{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[]}}}"#, "mac", "Agy").is_err());
        assert!(parse_usage(SAMPLE_USAGE_JSON, "bad source!", "Agy").is_err());
        assert!(parse_usage(SAMPLE_USAGE_JSON, "", "Agy").is_err());
    }

    #[test]
    fn clamps_fraction_and_requires_identifier() {
        let raw = r#"{
          "status": "SUCCESS",
          "command": {
            "name": "usage",
            "data": {
              "groups": [
                {
                  "name": "Gemini Models",
                  "buckets": [
                    {"id": "g-over", "window": "weekly", "remaining_fraction": 1.4},
                    {"id": "g-neg", "window": "5h", "remaining_fraction": -0.2},
                    {"name": "no-id-or-window", "remaining_fraction": 0.5}
                  ]
                }
              ]
            }
          }
        }"#;
        let report = parse_usage(raw, "mac-mini", "").expect("should sanitize");
        assert_eq!(report["accountLabel"], "Agy");
        let buckets = report["groups"][0]["buckets"].as_array().unwrap();
        assert_eq!(buckets.len(), 2);
        assert_eq!(buckets[0]["remainingPercent"], 100);
        assert_eq!(buckets[1]["remainingPercent"], 0);
    }

    #[test]
    fn checks_admin_roles() {
        assert!(is_admin_role(Some("管理员")));
        assert!(is_admin_role(Some(" 超级管理员 ")));
        assert!(!is_admin_role(Some("成员")));
        assert!(!is_admin_role(Some("")));
        assert!(!is_admin_role(None));
    }

    #[test]
    fn extracts_tray_snapshot_from_parsed_usage_and_server_accounts() {
        let now = 1_797_600_000_i64;
        let report = parse_usage(SAMPLE_USAGE_JSON, "mac", "Agy").expect("should parse usage");
        let groups = report["groups"].as_array().unwrap();
        let snap = extract_tray_snapshot_from_groups(groups, now)
            .expect("should extract tray snapshot");
        assert_eq!(snap.weekly_remaining_percent, Some(93));
        assert_eq!(snap.five_hour_remaining_percent, Some(96));
        // 5h reset (1797615334) is earlier than weekly reset (1798122115)
        assert_eq!(snap.next_reset_epoch_secs, Some(1_797_615_334));
        assert!(!snap.offline);

        // Server accounts array: prefers fresh account over stale account
        let accounts = vec![
            json!({
                "key": "stale",
                "fresh": false,
                "groups": [{
                    "name": "Gemini Models",
                    "buckets": [
                        { "id": "gemini-weekly", "window": "weekly", "remainingPercent": 11, "resetsAt": 1798122115 },
                        { "id": "gemini-5h", "window": "5h", "remainingPercent": 22, "resetsAt": 1797615334 }
                    ]
                }]
            }),
            json!({
                "key": "fresh",
                "fresh": true,
                "groups": [{
                    "name": "Gemini Models",
                    "buckets": [
                        { "id": "gemini-weekly", "window": "weekly", "remainingPercent": 88, "resetsAt": 1798122115 },
                        { "id": "gemini-5h", "window": "5h", "remainingPercent": 79, "resetsAt": 1797615334 }
                    ]
                }]
            }),
        ];
        let from_accounts = extract_tray_snapshot_from_accounts(&accounts, now)
            .expect("should pick fresh account");
        assert_eq!(from_accounts.weekly_remaining_percent, Some(88));
        assert_eq!(from_accounts.five_hour_remaining_percent, Some(79));

        // SharedAgyQuotaState offline transition preserves cached values and deduplicates updates
        let shared = SharedAgyQuotaState::default();
        assert!(shared.update(from_accounts.clone()));
        assert!(!shared.update(from_accounts));
        assert!(shared.mark_offline());
        assert!(!shared.mark_offline());
        let offline_snap = shared.snapshot();
        assert!(offline_snap.offline);
        assert_eq!(offline_snap.weekly_remaining_percent, Some(88));
        assert_eq!(offline_snap.five_hour_remaining_percent, Some(79));
    }

    #[test]
    fn retry_backoff_progresses_exponentially_and_caps() {
        assert_eq!(retry_backoff_for_failures(0), Duration::ZERO);
        assert_eq!(retry_backoff_for_failures(1), Duration::from_secs(60));
        assert_eq!(retry_backoff_for_failures(2), Duration::from_secs(180));
        assert_eq!(retry_backoff_for_failures(3), Duration::from_secs(600));
        assert_eq!(retry_backoff_for_failures(8), Duration::from_secs(600));
    }
}
