use chrono::{SecondsFormat, TimeZone, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    ffi::{CStr, OsStr, OsString},
    fs,
    io::{Read, Write},
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc, Condvar, Mutex,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::Manager;
use tauri_plugin_opener::OpenerExt;

use super::{
    orca_handoff_queue::{
        self, HandoffQueueReason, NewQueuedHandoff, OrcaHandoffQueueState,
        PersistedAttachmentInput, PersistedStagedFile, QueuedDeliveryOutcome, QueuedHandoffRecord,
    },
    orca_handoff_tracker::{self, NewTrackedHandoff},
    orca_monitor::run_bounded_pool,
    random, web_protocol, Result,
};

const MAX_STDOUT_BYTES: usize = 2 * 1024 * 1024;
const MAX_STDERR_BYTES: usize = 256 * 1024;
const DISCOVERY_TIMEOUT: Duration = Duration::from_secs(8);
const SEND_TIMEOUT: Duration = Duration::from_secs(20);
const OPEN_TIMEOUT: Duration = Duration::from_secs(5);
const STAGING_RETENTION: Duration = Duration::from_secs(7 * 24 * 3600);
const MAX_ORCA_ATTACHMENTS: usize = 60;
const MAX_ORCA_ATTACHMENT_BYTES: usize = 20 * 1024 * 1024;
const MAX_ORCA_TOTAL_ATTACHMENT_BYTES: usize = 200 * 1024 * 1024;
const ATTACHMENT_DOWNLOAD_CONCURRENCY: usize = 6;
const ATTACHMENT_RETRY_DELAY: Duration = Duration::from_millis(150);
const ATTACHMENT_MAX_TRANSIENT_RETRIES: usize = 1;
const AGENT_SEND_MAX_PROMPT_CHARS: usize = 20_000;
pub(crate) const INBOX_LOOKUP_LIMIT: usize = 30;
pub(crate) const INBOX_LOOKUP_MAX_ATTEMPTS: usize = 3;
pub(crate) const INBOX_LOOKUP_RETRY_DELAY: Duration = Duration::from_millis(100);
pub(crate) const REMOTE_DISCOVERY_BACKOFF_SECS: &[u64] = &[60, 120, 300, 600];
pub(crate) const BOT_CACHE_FRESH_TTL: Duration = Duration::from_secs(60);
pub(crate) const BOT_CACHE_MIN_REFRESH_GAP: Duration = Duration::from_secs(5);
const REMOTE_DISCOVERY_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_CONCURRENT_ENV_PROBES: usize = 3;
const BOT_CACHE_SCHEMA_VERSION: u32 = 1;
const BOT_CACHE_FILE_NAME: &str = "orca-bots-cache-v1.json";

const ONE_WAY_NOTE: &str = "> 说明：此消息由 WAO 客户端单向转交，无需调用 orca orchestration reply 回复发件人，直接在当前对话响应并按正常流程推进即可。";

// Explicitly exclude all ORCA_* variables so child CLI never inherits a parent Orca terminal identity.
const ALLOWED_ENV: &[&str] = &[
    "HOME",
    "USER",
    "LOGNAME",
    "TMPDIR",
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
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "LANG",
    "LC_ALL",
];

#[derive(Debug, Clone)]
pub(super) struct StageAttachmentMeta {
    pub(super) marker: String,
    pub(super) file_name: String,
}

#[derive(Debug, Clone)]
pub(super) struct StageAttachmentInput {
    pub(super) marker: String,
    pub(super) file_name: String,
    pub(super) path: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct StagedAttachment {
    pub(super) marker: String,
    pub(super) file_name: String,
    pub(super) local_path: String,
}

#[derive(Debug, Clone)]
pub(super) struct DeliverRequest {
    pub(super) bot_id: String,
    pub(super) bot_name: String,
    pub(super) mode: String,
    pub(super) subject: String,
    pub(super) prompt: String,
    pub(super) retry_request_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum StageFilesError {
    Permanent(String),
    Offline(String),
    AttachmentPending(String),
}

impl StageFilesError {
    fn message(&self) -> &str {
        match self {
            Self::Permanent(msg) | Self::Offline(msg) | Self::AttachmentPending(msg) => msg,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum DeliveryFailureKind {
    Offline,
    NetworkRetry,
    Permanent,
}

pub(crate) struct CommandOutput {
    pub(crate) success: bool,
    pub(crate) stdout: String,
    pub(crate) stderr: String,
}

pub(crate) enum RunError {
    Timeout,
    Spawn(String),
}

fn is_executable_file(path: &Path) -> bool {
    fs::metadata(path)
        .map(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
        .unwrap_or(false)
}

fn resolve_in_path(name: &Path, path_var: Option<&OsStr>) -> Option<PathBuf> {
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

fn resolve_orca_executable_with(
    home: &Path,
    override_env: Option<&OsStr>,
    path_var: Option<&OsStr>,
    extra_candidates: &[PathBuf],
) -> Option<PathBuf> {
    if let Some(configured) = override_env {
        let text = configured.to_string_lossy();
        let trimmed = text.trim();
        if !trimmed.is_empty() {
            return resolve_in_path(Path::new(trimmed), path_var);
        }
    }
    for candidate in extra_candidates {
        if is_executable_file(candidate) {
            return Some(candidate.clone());
        }
    }
    let user_local = home.join(".local/bin/orca");
    if is_executable_file(&user_local) {
        return Some(user_local);
    }
    resolve_in_path(Path::new("orca"), path_var)
}

pub(crate) fn resolve_orca_executable(home: &Path) -> Option<PathBuf> {
    let candidates = [
        PathBuf::from("/Applications/Orca.app/Contents/Resources/bin/orca"),
        PathBuf::from("/usr/local/bin/orca"),
        PathBuf::from("/opt/homebrew/bin/orca"),
    ];
    resolve_orca_executable_with(
        home,
        std::env::var_os("WAO_ORCA_CLI").as_deref(),
        std::env::var_os("PATH").as_deref(),
        &candidates,
    )
}

fn build_child_path(home: &Path) -> OsString {
    let paths = [
        PathBuf::from("/usr/local/bin"),
        PathBuf::from("/opt/homebrew/bin"),
        home.join(".local/bin"),
        PathBuf::from("/usr/bin"),
        PathBuf::from("/bin"),
        PathBuf::from("/usr/sbin"),
        PathBuf::from("/sbin"),
    ];
    std::env::join_paths(paths).unwrap_or_else(|_| OsString::from("/usr/bin:/bin"))
}

fn build_clean_env<I>(home: &Path, inherited: I) -> Vec<(OsString, OsString)>
where
    I: IntoIterator<Item = (OsString, OsString)>,
{
    let mut env = Vec::new();
    let mut has_home = false;
    for (key, val) in inherited {
        let Some(name) = key.to_str() else {
            continue;
        };
        if name.starts_with("ORCA_") || !ALLOWED_ENV.contains(&name) {
            continue;
        }
        if name == "HOME" {
            has_home = true;
        }
        env.push((key, val));
    }
    if !has_home {
        env.push((OsString::from("HOME"), home.as_os_str().to_owned()));
    }
    env.push((OsString::from("PATH"), build_child_path(home)));
    env
}

fn spawn_bounded_reader<R: Read + Send + 'static>(
    mut reader: R,
    max_bytes: usize,
) -> thread::JoinHandle<std::result::Result<Vec<u8>, String>> {
    thread::spawn(move || {
        let mut buf = Vec::new();
        let mut chunk = [0u8; 8192];
        let mut truncated = false;
        loop {
            let count = reader
                .read(&mut chunk)
                .map_err(|e| format!("读取 Orca 输出失败：{e}"))?;
            if count == 0 {
                return Ok(buf);
            }
            if truncated {
                continue;
            }
            let remaining = max_bytes.saturating_sub(buf.len());
            if count > remaining {
                buf.extend_from_slice(&chunk[..remaining]);
                truncated = true;
            } else {
                buf.extend_from_slice(&chunk[..count]);
            }
        }
    })
}

pub(crate) fn run_orca_command(
    exe: &Path,
    home: &Path,
    args: &[String],
    timeout: Duration,
) -> std::result::Result<CommandOutput, RunError> {
    let mut command = Command::new(exe);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    command.env_clear();
    for (k, v) in build_clean_env(home, std::env::vars_os()) {
        command.env(k, v);
    }

    let mut child = command
        .spawn()
        .map_err(|e| RunError::Spawn(format!("无法启动本机 Orca CLI：{e}")))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| RunError::Spawn("无法读取 Orca CLI 标准输出".to_owned()))?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| RunError::Spawn("无法读取 Orca CLI 错误输出".to_owned()))?;
    let stdout_handle = spawn_bounded_reader(stdout, MAX_STDOUT_BYTES);
    let stderr_handle = spawn_bounded_reader(stderr, MAX_STDERR_BYTES);

    let deadline = Instant::now() + timeout;
    let mut poll_step: usize = 0;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stdout_handle.join();
                let _ = stderr_handle.join();
                return Err(RunError::Timeout);
            }
            Ok(None) => {
                let delay_ms = if poll_step < 4 {
                    5
                } else if poll_step < 10 {
                    15
                } else if poll_step < 20 {
                    40
                } else {
                    80
                };
                poll_step = poll_step.saturating_add(1);
                thread::sleep(Duration::from_millis(delay_ms));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stdout_handle.join();
                let _ = stderr_handle.join();
                return Err(RunError::Spawn(format!("等待 Orca CLI 退出失败：{e}")));
            }
        }
    };

    let stdout_bytes = stdout_handle
        .join()
        .map_err(|_| RunError::Spawn("读取 Orca 输出线程中断".to_owned()))?
        .map_err(RunError::Spawn)?;
    let stderr_bytes = stderr_handle
        .join()
        .map_err(|_| RunError::Spawn("读取 Orca 错误输出线程中断".to_owned()))?
        .map_err(RunError::Spawn)?;
    Ok(CommandOutput {
        success: status.success(),
        stdout: String::from_utf8_lossy(&stdout_bytes).into_owned(),
        stderr: String::from_utf8_lossy(&stderr_bytes).into_owned(),
    })
}

pub(crate) fn is_valid_bot_id(raw: &str) -> bool {
    !raw.is_empty()
        && raw != "access-request"
        && raw.len() <= 128
        && raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub(crate) fn is_valid_bot_name(raw: &str) -> bool {
    let trimmed = raw.trim();
    !trimmed.is_empty()
        && trimmed.chars().count() <= 128
        && !trimmed.starts_with('-')
        && !trimmed
            .chars()
            .any(|ch| ch.is_control() || ch == '/' || ch == '\\')
}

pub(crate) fn is_valid_environment(raw: &str) -> bool {
    let trimmed = raw.trim();
    !trimmed.is_empty()
        && trimmed.len() <= 128
        && !trimmed.starts_with('-')
        && !trimmed
            .chars()
            .any(|ch| ch.is_control() || ch.is_whitespace() || ch == '/' || ch == '\\')
}

pub(crate) fn is_valid_bot_item(num: u64) -> bool {
    (1..=9_999_999_999).contains(&num)
}

pub(crate) fn build_bot_deep_link(bot_id: &str, bot_item: Option<u64>) -> Result<String> {
    if !is_valid_bot_id(bot_id) {
        return Err("Orca Bot 标识无效".into());
    }
    match bot_item {
        Some(num) if !is_valid_bot_item(num) => Err("Orca 待决定编号无效".into()),
        Some(num) => Ok(format!("orca://bot/{bot_id}?botItem={num}")),
        None => Ok(format!("orca://bot/{bot_id}")),
    }
}

pub(crate) fn open_bot_item_in_env(
    app: &tauri::AppHandle,
    bot_id: &str,
    bot_item: Option<u64>,
    environment: Option<&str>,
) -> Result<()> {
    let url = build_bot_deep_link(bot_id, bot_item)?;
    app.opener()
        .open_url(&url, None::<&str>)
        .map_err(|_| "无法打开 Orca，请确认已安装 Orca。")?;
    super::orca_monitor::record_pending_return(app, environment, Some(bot_id), bot_item);
    Ok(())
}

pub(crate) fn open_bot_item(
    app: &tauri::AppHandle,
    bot_id: &str,
    bot_item: Option<u64>,
) -> Result<()> {
    open_bot_item_in_env(app, bot_id, bot_item, None)
}

pub(super) fn normalize_chat_id(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let without_chat = trimmed.strip_prefix("chat:").unwrap_or(trimmed);
    let bare = without_chat
        .strip_prefix("orca_session_id:")
        .unwrap_or(without_chat);
    is_valid_bot_id(bare).then(|| bare.to_owned())
}

pub(super) fn is_valid_uuid(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    if bytes.len() != 36 {
        return false;
    }
    for (idx, &b) in bytes.iter().enumerate() {
        if matches!(idx, 8 | 13 | 18 | 23) {
            if b != b'-' {
                return false;
            }
        } else if !b.is_ascii_hexdigit() {
            return false;
        }
    }
    true
}

fn is_valid_handoff_id(raw: &str) -> bool {
    !raw.is_empty()
        && raw.len() <= 64
        && raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub(super) fn generate_handoff_id() -> Result<String> {
    let token = random()?;
    let short = &token[..token.len().min(32)];
    Ok(format!("wao_{short}"))
}

pub(super) fn sanitize_filename(raw: &str, index: usize) -> String {
    let base = raw
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .chars()
        .map(|ch| {
            if ch.is_control() || "/\\:*?\"<>|".contains(ch) {
                '_'
            } else {
                ch
            }
        })
        .collect::<String>();
    let trimmed = base.trim_matches(|c: char| c == ' ' || c == '.');
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        return format!("attachment-{index}");
    }
    let char_count = trimmed.chars().count();
    if char_count <= 120 {
        return trimmed.to_owned();
    }
    if let Some((stem, ext)) = trimmed.rsplit_once('.') {
        let ext_len = ext.chars().count();
        if ext_len > 0 && ext_len <= 16 && !ext.contains(' ') {
            let keep_stem = 120usize.saturating_sub(ext_len + 1).max(1);
            let short_stem: String = stem.chars().take(keep_stem).collect();
            return format!("{short_stem}.{ext}");
        }
    }
    trimmed.chars().take(120).collect()
}

pub(super) fn handoffs_root(home: &Path) -> PathBuf {
    home.join("Library/Caches/WAO/orca-handoffs")
}

pub(super) fn cleanup_old_handoff_dirs(root: &Path, now: SystemTime, max_age: Duration) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_dir() {
            continue;
        }
        let Ok(modified) = meta.modified() else {
            continue;
        };
        if let Ok(elapsed) = now.duration_since(modified) {
            if elapsed > max_age {
                let _ = fs::remove_dir_all(&path);
            }
        }
    }
}

static HANDOFF_CLEANUP_RUNNING: AtomicBool = AtomicBool::new(false);

pub(super) fn spawn_cleanup_old_handoff_dirs(root: PathBuf) {
    if HANDOFF_CLEANUP_RUNNING
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return;
    }
    let spawned = thread::Builder::new()
        .name("wao-orca-cleanup".into())
        .spawn(move || {
            cleanup_old_handoff_dirs(&root, SystemTime::now(), STAGING_RETENTION);
            HANDOFF_CLEANUP_RUNNING.store(false, Ordering::Release);
        });
    if spawned.is_err() {
        HANDOFF_CLEANUP_RUNNING.store(false, Ordering::Release);
    }
}

fn ensure_private_dir(dir: &Path) -> Result<()> {
    fs::create_dir_all(dir)?;
    let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    Ok(())
}

fn format_total_size_exceeded_error(max_total_bytes: usize) -> String {
    let max_mb = (max_total_bytes / (1024 * 1024)).max(1);
    format!("单次附带附件总大小超过 {max_mb} MB 上限，已中止发送")
}

fn record_first_error(
    cancelled: &AtomicBool,
    first_error: &Mutex<Option<String>>,
    msg: String,
) {
    cancelled.store(true, Ordering::Release);
    if let Ok(mut guard) = first_error.lock() {
        if guard.is_none() {
            *guard = Some(msg);
        }
    }
}

fn stage_bytes_into_handoff_with_limits(
    root: &Path,
    handoff_id: &str,
    items: Vec<(StageAttachmentMeta, Vec<u8>)>,
    max_single_bytes: usize,
    max_total_bytes: usize,
) -> Result<Vec<StagedAttachment>> {
    if !is_valid_handoff_id(handoff_id) {
        return Err("暂存目录标识无效".into());
    }
    if items.len() > MAX_ORCA_ATTACHMENTS {
        return Err("单次最多附带 60 个图片或文件".into());
    }
    if items.is_empty() {
        return Ok(Vec::new());
    }
    ensure_private_dir(root)?;
    cleanup_old_handoff_dirs(root, SystemTime::now(), STAGING_RETENTION);

    let handoff_dir = root.join(handoff_id);
    ensure_private_dir(&handoff_dir)?;

    let mut total_bytes: usize = 0;
    let mut staged = Vec::with_capacity(items.len());
    for (idx, (meta, bytes)) in items.into_iter().enumerate() {
        if bytes.is_empty() || bytes.len() > max_single_bytes {
            let _ = fs::remove_dir_all(&handoff_dir);
            return Err(format!("附件「{}」为空或超过 20 MB 上限", meta.file_name).into());
        }
        total_bytes = total_bytes.saturating_add(bytes.len());
        if total_bytes > max_total_bytes {
            let _ = fs::remove_dir_all(&handoff_dir);
            return Err(format_total_size_exceeded_error(max_total_bytes).into());
        }
        let safe_name = sanitize_filename(&meta.file_name, idx + 1);
        let target_name = format!("{:02}-{safe_name}", idx + 1);
        let target_path = handoff_dir.join(&target_name);
        if let Err(err) = fs::File::create(&target_path).and_then(|mut file| {
            file.write_all(&bytes)?;
            file.flush()
        }) {
            let _ = fs::remove_dir_all(&handoff_dir);
            return Err(format!("暂存附件「{}」失败：{err}", meta.file_name).into());
        }
        let _ = fs::set_permissions(&target_path, fs::Permissions::from_mode(0o600));
        staged.push(StagedAttachment {
            marker: meta.marker,
            file_name: safe_name,
            local_path: target_path.to_string_lossy().into_owned(),
        });
    }
    Ok(staged)
}

pub(super) fn stage_bytes_into_handoff(
    root: &Path,
    handoff_id: &str,
    items: Vec<(StageAttachmentMeta, Vec<u8>)>,
) -> Result<Vec<StagedAttachment>> {
    stage_bytes_into_handoff_with_limits(
        root,
        handoff_id,
        items,
        MAX_ORCA_ATTACHMENT_BYTES,
        MAX_ORCA_TOTAL_ATTACHMENT_BYTES,
    )
}

fn stage_chat_files_with_retry_fetcher_detailed<F>(
    root: &Path,
    handoff_id: &str,
    attachments: &[StageAttachmentInput],
    concurrency: usize,
    max_single_bytes: usize,
    max_total_bytes: usize,
    max_retries: usize,
    retry_delay: Duration,
    fetch_bytes: F,
) -> std::result::Result<Vec<StagedAttachment>, StageFilesError>
where
    F: Fn(&StageAttachmentInput) -> std::result::Result<Vec<u8>, web_protocol::ChatFileFetchError>
        + Sync,
{
    if attachments.len() > MAX_ORCA_ATTACHMENTS {
        return Err(StageFilesError::Permanent("单次最多附带 60 个图片或文件".to_owned()));
    }
    if attachments.is_empty() {
        return Ok(Vec::new());
    }
    if !is_valid_handoff_id(handoff_id) {
        return Err(StageFilesError::Permanent("暂存目录标识无效".to_owned()));
    }
    for att in attachments {
        if !web_protocol::chat_file_path(&att.path) {
            return Err(StageFilesError::Permanent(format!(
                "附件「{}」地址无效，已中止发送",
                att.file_name
            )));
        }
    }

    ensure_private_dir(root)
        .map_err(|err| StageFilesError::Permanent(format!("创建附件暂存目录失败：{err}")))?;
    spawn_cleanup_old_handoff_dirs(root.to_path_buf());
    let handoff_dir = root.join(handoff_id);
    ensure_private_dir(&handoff_dir)
        .map_err(|err| StageFilesError::Permanent(format!("创建附件暂存目录失败：{err}")))?;

    let worker_count = concurrency.max(1).min(attachments.len());
    let next_idx = AtomicUsize::new(0);
    let cancelled = AtomicBool::new(false);
    let total_bytes = AtomicUsize::new(0);
    let first_error: Mutex<Option<StageFilesError>> = Mutex::new(None);
    let slots: Vec<Mutex<Option<StagedAttachment>>> =
        (0..attachments.len()).map(|_| Mutex::new(None)).collect();

    let record_typed_error = |err: StageFilesError| {
        cancelled.store(true, Ordering::Release);
        if let Ok(mut guard) = first_error.lock() {
            if guard.is_none() {
                *guard = Some(err);
            }
        }
    };

    let run_worker = || loop {
        if cancelled.load(Ordering::Acquire) {
            break;
        }
        let idx = next_idx.fetch_add(1, Ordering::Relaxed);
        if idx >= attachments.len() {
            break;
        }
        let att = &attachments[idx];
        let mut attempts = 0usize;
        let bytes = loop {
            if cancelled.load(Ordering::Acquire) {
                return;
            }
            match fetch_bytes(att) {
                Ok(bytes) => break bytes,
                Err(err)
                    if err.retryable
                        && attempts < max_retries
                        && !cancelled.load(Ordering::Acquire) =>
                {
                    attempts += 1;
                    if !retry_delay.is_zero() {
                        thread::sleep(retry_delay);
                    }
                }
                Err(err) => {
                    let safe_msg = sanitize_user_error(&err.message);
                    let typed = match err.kind {
                        web_protocol::ChatFileFetchErrorKind::Offline => {
                            StageFilesError::Offline(format!(
                                "附件「{}」暂未同步（离线）：{safe_msg}",
                                att.file_name
                            ))
                        }
                        web_protocol::ChatFileFetchErrorKind::Network => {
                            StageFilesError::AttachmentPending(format!(
                                "附件「{}」暂时无法拉取，已转为后台重试",
                                att.file_name
                            ))
                        }
                        web_protocol::ChatFileFetchErrorKind::Permanent => {
                            StageFilesError::Permanent(format!(
                                "未能读取附件「{}」：{safe_msg}",
                                att.file_name
                            ))
                        }
                    };
                    record_typed_error(typed);
                    return;
                }
            }
        };
        if cancelled.load(Ordering::Acquire) {
            break;
        }
        if bytes.is_empty() {
            record_typed_error(StageFilesError::Permanent(format!(
                "附件「{}」为空或超过 20 MB 上限",
                att.file_name
            )));
            break;
        }
        if bytes.len() > max_single_bytes {
            record_typed_error(StageFilesError::Permanent(format!(
                "附件「{}」超过 20 MB 上限，已中止发送",
                att.file_name
            )));
            break;
        }
        let prev = total_bytes.fetch_add(bytes.len(), Ordering::AcqRel);
        if prev.saturating_add(bytes.len()) > max_total_bytes {
            record_typed_error(StageFilesError::Permanent(format_total_size_exceeded_error(
                max_total_bytes,
            )));
            break;
        }
        let safe_name = sanitize_filename(&att.file_name, idx + 1);
        let target_name = format!("{:02}-{safe_name}", idx + 1);
        let target_path = handoff_dir.join(&target_name);
        if let Err(err) = fs::File::create(&target_path).and_then(|mut file| {
            file.write_all(&bytes)?;
            file.flush()
        }) {
            record_typed_error(StageFilesError::Permanent(format!(
                "暂存附件「{}」失败：{err}",
                att.file_name
            )));
            break;
        }
        drop(bytes);
        let _ = fs::set_permissions(&target_path, fs::Permissions::from_mode(0o600));
        if let Ok(mut slot) = slots[idx].lock() {
            *slot = Some(StagedAttachment {
                marker: att.marker.clone(),
                file_name: safe_name,
                local_path: target_path.to_string_lossy().into_owned(),
            });
        }
    };

    thread::scope(|scope| {
        for _ in 0..worker_count.saturating_sub(1) {
            scope.spawn(run_worker);
        }
        run_worker();
    });

    if let Ok(mut guard) = first_error.lock() {
        if let Some(err) = guard.take() {
            let _ = fs::remove_dir_all(&handoff_dir);
            return Err(err);
        }
    }

    let mut staged = Vec::with_capacity(attachments.len());
    for slot in slots {
        let item = match slot.into_inner() {
            Ok(Some(item)) => item,
            Ok(None) => {
                let _ = fs::remove_dir_all(&handoff_dir);
                return Err(StageFilesError::AttachmentPending(
                    "附件下载被中断，已转入后台重试".to_owned(),
                ));
            }
            Err(_) => {
                let _ = fs::remove_dir_all(&handoff_dir);
                return Err(StageFilesError::Permanent(
                    "附件暂存线程状态异常，请重试".to_owned(),
                ));
            }
        };
        staged.push(item);
    }
    Ok(staged)
}

fn stage_chat_files_with_retry_fetcher<F>(
    root: &Path,
    handoff_id: &str,
    attachments: &[StageAttachmentInput],
    concurrency: usize,
    max_single_bytes: usize,
    max_total_bytes: usize,
    max_retries: usize,
    retry_delay: Duration,
    fetch_bytes: F,
) -> Result<Vec<StagedAttachment>>
where
    F: Fn(&StageAttachmentInput) -> std::result::Result<Vec<u8>, web_protocol::ChatFileFetchError>
        + Sync,
{
    stage_chat_files_with_retry_fetcher_detailed(
        root,
        handoff_id,
        attachments,
        concurrency,
        max_single_bytes,
        max_total_bytes,
        max_retries,
        retry_delay,
        fetch_bytes,
    )
    .map_err(|err| err.message().to_owned().into())
}

fn stage_chat_files_with_fetcher<F>(
    root: &Path,
    handoff_id: &str,
    attachments: &[StageAttachmentInput],
    concurrency: usize,
    max_single_bytes: usize,
    max_total_bytes: usize,
    fetch_bytes: F,
) -> Result<Vec<StagedAttachment>>
where
    F: Fn(&StageAttachmentInput) -> std::result::Result<Vec<u8>, String> + Sync,
{
    stage_chat_files_with_retry_fetcher(
        root,
        handoff_id,
        attachments,
        concurrency,
        max_single_bytes,
        max_total_bytes,
        0,
        Duration::ZERO,
        |att| fetch_bytes(att).map_err(web_protocol::ChatFileFetchError::permanent),
    )
}

pub(super) fn stage_chat_files_for_orca_detailed(
    app: &tauri::AppHandle,
    label: &str,
    home: &Path,
    handoff_id: &str,
    attachments: &[StageAttachmentInput],
) -> std::result::Result<Vec<StagedAttachment>, StageFilesError> {
    if attachments.is_empty() {
        return Ok(Vec::new());
    }
    let paths: Vec<String> = attachments.iter().map(|a| a.path.clone()).collect();
    let batch = web_protocol::prepare_chat_file_batch(app, label, &paths)
        .map_err(|err| StageFilesError::Permanent(sanitize_user_error(&err.to_string())))?;
    let result = stage_chat_files_with_retry_fetcher_detailed(
        &handoffs_root(home),
        handoff_id,
        attachments,
        ATTACHMENT_DOWNLOAD_CONCURRENCY,
        MAX_ORCA_ATTACHMENT_BYTES,
        MAX_ORCA_TOTAL_ATTACHMENT_BYTES,
        ATTACHMENT_MAX_TRANSIENT_RETRIES,
        ATTACHMENT_RETRY_DELAY,
        |att| batch.fetch_bytes(&att.path),
    );
    batch.flush_cache_writes_async();
    result
}

pub(super) fn stage_chat_files_for_orca(
    app: &tauri::AppHandle,
    label: &str,
    home: &Path,
    handoff_id: &str,
    attachments: &[StageAttachmentInput],
) -> Result<Vec<StagedAttachment>> {
    stage_chat_files_for_orca_detailed(app, label, home, handoff_id, attachments)
        .map_err(|err| err.message().to_owned().into())
}

pub(super) fn warm_attachments(
    app: &tauri::AppHandle,
    label: &str,
    args: &Value,
) -> Result<Value> {
    let mut seen = HashSet::new();
    let mut paths = Vec::new();
    if let Some(items) = args["paths"].as_array() {
        for item in items {
            if paths.len() >= MAX_ORCA_ATTACHMENTS {
                break;
            }
            let Some(raw) = item.as_str().map(str::trim) else {
                continue;
            };
            if web_protocol::chat_file_path(raw) && seen.insert(raw.to_owned()) {
                paths.push(raw.to_owned());
            }
        }
    }
    let generation = web_protocol::warm_chat_files_background(app, label, &paths)?;
    Ok(json!({ "ok": true, "generation": generation }))
}

pub(super) fn cancel_warm_attachments(args: &Value) -> Result<Value> {
    let generation = args["generation"].as_u64();
    web_protocol::cancel_warm_chat_files(generation);
    Ok(json!({ "ok": true }))
}

pub(super) fn build_final_prompt(
    body: &str,
    staged: &[StagedAttachment],
    include_one_way_note: bool,
) -> String {
    let mut out = body.trim_end().to_owned();
    if !staged.is_empty() {
        out.push_str("\n\n### 附带图片与文件（请优先使用 read_file 读取以下本机原图查看细节）");
        for item in staged {
            out.push_str(&format!(
                "\n- {} {}：`{}`",
                item.marker, item.file_name, item.local_path
            ));
        }
    }
    if include_one_way_note && !out.contains(ONE_WAY_NOTE) {
        out.push_str("\n\n");
        out.push_str(ONE_WAY_NOTE);
    }
    out
}

fn is_valid_environment_label(raw: &str) -> bool {
    let trimmed = raw.trim();
    !trimmed.is_empty()
        && trimmed.chars().count() <= 128
        && !trimmed.starts_with('-')
        && !trimmed
            .chars()
            .any(|ch| ch.is_control() || ch == '/' || ch == '\\')
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SavedEnvironment {
    pub(crate) id: String,
    pub(crate) name: String,
}

pub(crate) fn parse_saved_environments(stdout: &str) -> Vec<SavedEnvironment> {
    let Ok(root) = serde_json::from_str::<Value>(stdout) else {
        return Vec::new();
    };
    if root["ok"].as_bool() != Some(true) {
        return Vec::new();
    }
    let Some(items) = root["result"]["environments"].as_array() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for entry in items {
        let Some(id) = entry["id"].as_str().map(str::trim) else {
            continue;
        };
        let Some(name) = entry["name"].as_str().map(str::trim) else {
            continue;
        };
        if !is_valid_environment(id)
            || !is_valid_environment_label(name)
            || !seen.insert(id.to_owned())
        {
            continue;
        }
        out.push(SavedEnvironment {
            id: id.to_owned(),
            name: name.to_owned(),
        });
    }
    out
}

fn is_local_server_marker(raw: &str) -> bool {
    let lower = raw.trim().to_ascii_lowercase();
    lower == "local" || lower == "this machine"
}

/// 从 `orca bot list` 单条 Bot 对象提取远端配对服务器 `(selector, display_name)`。
/// 刻意排除 `onClient` / `clientName` / `clientId` / `peer*` 等反向客户端标记。
pub(crate) fn extract_bot_remote_server(bot: &Value) -> Option<(String, String)> {
    let obj = bot.as_object()?;
    if let Some(server) = obj.get("server") {
        if let Some(s) = server.as_str().map(str::trim).filter(|s| !s.is_empty()) {
            if !is_local_server_marker(s) {
                return Some((s.to_owned(), s.to_owned()));
            }
        } else if let Some(srv_obj) = server.as_object() {
            let selector = ["on", "id", "environment", "name"]
                .into_iter()
                .find_map(|k| {
                    srv_obj
                        .get(k)
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty() && !is_local_server_marker(s))
                });
            let display = ["name", "on", "id", "environment"]
                .into_iter()
                .find_map(|k| {
                    srv_obj
                        .get(k)
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty() && !is_local_server_marker(s))
                });
            if let Some(sel) = selector {
                return Some((sel.to_owned(), display.unwrap_or(sel).to_owned()));
            }
        }
    }
    const SERVER_KEYS: &[&str] = &[
        "on",
        "pairedServer",
        "paired_server",
        "remoteServer",
        "remote_server",
        "serverName",
        "server_name",
        "serverId",
        "server_id",
        "pairedHost",
        "paired_host",
        "remoteHost",
        "remote_host",
        "environment",
    ];
    for key in SERVER_KEYS {
        if let Some(s) = obj
            .get(*key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty() && !is_local_server_marker(s))
        {
            return Some((s.to_owned(), s.to_owned()));
        }
    }
    if let Some(host) = obj.get("host") {
        if let Some(s) = host
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty() && !is_local_server_marker(s))
        {
            return Some((s.to_owned(), s.to_owned()));
        } else if let Some(host_obj) = host.as_object() {
            let kind = host_obj
                .get("kind")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if !kind.is_empty() && !kind.eq_ignore_ascii_case("local") {
                let selector = ["environment", "id", "name"].into_iter().find_map(|k| {
                    host_obj
                        .get(k)
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty() && !is_local_server_marker(s))
                });
                let display = ["name", "id", "environment"].into_iter().find_map(|k| {
                    host_obj
                        .get(k)
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty() && !is_local_server_marker(s))
                });
                if let Some(sel) = selector {
                    return Some((sel.to_owned(), display.unwrap_or(sel).to_owned()));
                }
            }
        }
    }
    None
}

/// 将配对服务器名称或 ID 解析为稳定的 CLI `--environment` 选择器与展示名。
pub(crate) fn resolve_environment_selector(
    raw_selector: &str,
    display_name: &str,
    saved_envs: &[SavedEnvironment],
) -> Option<(String, String)> {
    let sel = raw_selector.trim();
    let disp = display_name.trim();
    if sel.is_empty() || is_local_server_marker(sel) {
        return None;
    }
    if let Some(found) = saved_envs.iter().find(|env| env.id == sel) {
        return Some((found.id.clone(), found.name.clone()));
    }
    if let Some(found) = saved_envs.iter().find(|env| env.name == sel) {
        return Some((found.id.clone(), found.name.clone()));
    }
    if !disp.is_empty() {
        if let Some(found) = saved_envs.iter().find(|env| env.name == disp) {
            return Some((found.id.clone(), found.name.clone()));
        }
    }
    if let Some(found) = saved_envs.iter().find(|env| {
        env.name.eq_ignore_ascii_case(sel)
            || (!disp.is_empty() && env.name.eq_ignore_ascii_case(disp))
    }) {
        return Some((found.id.clone(), found.name.clone()));
    }
    if is_valid_environment_label(sel) {
        let label = if !disp.is_empty() && is_valid_environment_label(disp) {
            disp
        } else {
            sel
        };
        return Some((sel.to_owned(), label.to_owned()));
    }
    None
}

pub(crate) fn is_remote_bot_entry(bot: &Value) -> bool {
    let Some(obj) = bot.as_object() else {
        return true;
    };
    if obj.get("remote").and_then(Value::as_bool) == Some(true)
        || obj.get("isRemote").and_then(Value::as_bool) == Some(true)
        || obj.get("local").and_then(Value::as_bool) == Some(false)
        || obj.get("isLocal").and_then(Value::as_bool) == Some(false)
    {
        return true;
    }
    const REMOTE_KEYS: &[&str] = &[
        "on",
        "onClient",
        "on_client",
        "server",
        "serverId",
        "server_id",
        "serverName",
        "server_name",
        "pairedServer",
        "paired_server",
        "pairedHost",
        "paired_host",
        "clientId",
        "client_id",
        "clientName",
        "client_name",
        "remoteHost",
        "remote_host",
        "remoteServer",
        "remote_server",
        "peer",
        "peerId",
        "peerName",
    ];
    for key in REMOTE_KEYS {
        if let Some(val) = obj.get(*key) {
            if val.as_str().is_some_and(|s| !s.trim().is_empty()) || val.is_object() {
                return true;
            }
        }
    }
    if let Some(host) = obj.get("host") {
        if let Some(s) = host.as_str().map(str::trim).filter(|s| !s.is_empty()) {
            let lower = s.to_ascii_lowercase();
            if lower != "local" && lower != "this machine" {
                return true;
            }
        } else if let Some(kind) = host
            .get("kind")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            if !kind.eq_ignore_ascii_case("local") {
                return true;
            }
        }
    }
    for key in ["environment", "origin", "scope", "source"] {
        if let Some(s) = obj
            .get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let lower = s.to_ascii_lowercase();
            if lower != "local" && lower != "this machine" {
                return true;
            }
        }
    }
    false
}

/// 扫描本机 `~/.orca/bots/<dir>/bot.json`，获取本机实际托管的 Bot ID 集合。
pub(crate) fn read_local_hosted_bot_ids(home: &Path) -> HashSet<String> {
    let mut ids = HashSet::new();
    let bots_root = home.join(".orca").join("bots");
    let Ok(entries) = fs::read_dir(&bots_root) else {
        return ids;
    };
    for entry in entries.flatten() {
        let bot_json = entry.path().join("bot.json");
        let Ok(raw) = fs::read_to_string(&bot_json) else {
            continue;
        };
        let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        if let Some(id) = parsed["id"].as_str().map(str::trim) {
            if is_valid_bot_id(id) {
                ids.insert(id.to_owned());
            }
        }
    }
    ids
}

/// 仅保留本机托管且不带配对远端标记的 Bot，避免把配对 Windows/远程机器上的 Bot 挂在本机名下上报。
pub(crate) fn filter_local_hosted_bots(
    items: &[Value],
    local_hosted_ids: &HashSet<String>,
) -> Vec<Value> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for bot in items {
        let Some(id) = bot["id"].as_str().map(str::trim) else {
            continue;
        };
        let Some(name) = bot["name"].as_str().map(str::trim) else {
            continue;
        };
        if !is_valid_bot_id(id)
            || name.is_empty()
            || is_remote_bot_entry(bot)
            || !local_hosted_ids.contains(id)
            || !seen.insert(id.to_owned())
        {
            continue;
        }
        out.push(json!({
            "id": id,
            "name": name,
            "agent": bot["agent"].as_str().unwrap_or(""),
            "paused": bot["paused"].as_bool().unwrap_or(false),
            "specialty": bot["specialty"].as_str().unwrap_or(""),
            "hasHomeChat": bot["chats"]["home"].as_bool().unwrap_or(false),
            "chatCount": bot["chats"]["count"].as_u64().unwrap_or(0),
        }));
    }
    out
}

pub(super) fn orca_status_and_bots(home: &Path) -> Value {
    let Some(exe) = resolve_orca_executable(home) else {
        return json!({
            "installed": false,
            "running": false,
            "bots": [],
            "error": "未检测到本机 Orca，请先安装官方 Orca 桌面端。"
        });
    };
    let status_args = vec!["status".to_owned(), "--json".to_owned()];
    let status_out = match run_orca_command(&exe, home, &status_args, DISCOVERY_TIMEOUT) {
        Ok(out) => out,
        Err(RunError::Timeout) => {
            return json!({
                "installed": true,
                "running": false,
                "executable": exe.to_string_lossy(),
                "bots": [],
                "error": "连接本机 Orca 超时，请确认 Orca 正在运行。"
            });
        }
        Err(RunError::Spawn(msg)) => {
            return json!({
                "installed": true,
                "running": false,
                "executable": exe.to_string_lossy(),
                "bots": [],
                "error": msg
            });
        }
    };
    let status_json: Option<Value> = serde_json::from_str(&status_out.stdout).ok();
    let app_running = status_json
        .as_ref()
        .and_then(|v| v["result"]["app"]["running"].as_bool())
        .unwrap_or(false);
    let runtime_reachable = status_json
        .as_ref()
        .and_then(|v| v["result"]["runtime"]["reachable"].as_bool())
        .unwrap_or(false);
    if !status_out.success || !app_running || !runtime_reachable {
        return json!({
            "installed": true,
            "running": false,
            "executable": exe.to_string_lossy(),
            "bots": [],
            "error": "Orca 当前未运行，请先打开 Orca 后重试。"
        });
    }

    let list_args = vec![
        "bot".to_owned(),
        "list".to_owned(),
        "--environment".to_owned(),
        "local".to_owned(),
        "--json".to_owned(),
    ];
    let list_out = match run_orca_command(&exe, home, &list_args, DISCOVERY_TIMEOUT) {
        Ok(out) => out,
        Err(RunError::Timeout) => {
            return json!({
                "installed": true,
                "running": true,
                "executable": exe.to_string_lossy(),
                "bots": [],
                "error": "读取 Orca Bot 列表超时，请重试。"
            });
        }
        Err(RunError::Spawn(msg)) => {
            return json!({
                "installed": true,
                "running": true,
                "executable": exe.to_string_lossy(),
                "bots": [],
                "error": msg
            });
        }
    };
    let Ok(list_json) = serde_json::from_str::<Value>(&list_out.stdout) else {
        return json!({
            "installed": true,
            "running": true,
            "executable": exe.to_string_lossy(),
            "bots": [],
            "error": "无法解析 Orca Bot 列表，请确认 Orca 版本正常。"
        });
    };
    if list_json["ok"].as_bool() != Some(true) {
        let message = list_json["error"]["message"]
            .as_str()
            .unwrap_or("读取 Orca Bot 列表失败");
        return json!({
            "installed": true,
            "running": true,
            "executable": exe.to_string_lossy(),
            "bots": [],
            "error": message
        });
    }
    let local_hosted_ids = read_local_hosted_bot_ids(home);
    let bots: Vec<Value> = list_json["result"]["bots"]
        .as_array()
        .map(|items| filter_local_hosted_bots(items, &local_hosted_ids))
        .unwrap_or_default();
    json!({
        "installed": true,
        "running": true,
        "executable": exe.to_string_lossy(),
        "bots": bots
    })
}

pub(crate) fn sanitize_user_error(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "操作暂时无法完成，已转入后台重试".to_owned();
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.contains("reqwest")
        || lower.contains("error sending request")
        || lower.contains("dns error")
        || lower.contains("connection refused")
        || lower.contains("connection reset")
        || lower.contains("timed out")
        || lower.contains("broken pipe")
        || lower.contains("network is unreachable")
        || lower.contains("failed to lookup address")
        || lower.contains("hyper::")
        || lower.contains("tcp connect error")
    {
        return "网络暂时不可用，已转为后台自动重试".to_owned();
    }
    trimmed.chars().take(240).collect()
}

pub(crate) fn classify_delivery_failure(resp: &Value) -> DeliveryFailureKind {
    let code = resp["errorCode"]
        .as_str()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let msg = resp["error"].as_str().unwrap_or("").trim();
    let lower = msg.to_ascii_lowercase();

    if matches!(
        code.as_str(),
        "bot_paused" | "invalid_bot" | "not_found" | "permission_denied" | "forbidden"
    ) || msg.contains("已暂停")
        || msg.contains("不存在")
        || msg.contains("未找到")
        || msg.contains("标识无效")
        || msg.contains("权限")
        || msg.contains("撤回")
        || msg.contains("上限")
        || lower.contains("bot is paused")
        || lower.contains("no bot named")
    {
        return DeliveryFailureKind::Permanent;
    }

    if resp["retryable"].as_bool() == Some(true)
        || matches!(
            code.as_str(),
            "runtime_timeout" | "runtime_unavailable" | "operation_unknown" | "offline" | "network_error"
        )
        || msg.contains("离线")
        || msg.contains("未运行")
        || msg.contains("未检测到本机 Orca")
        || msg.contains("无法启动本机 Orca")
        || lower.contains("unreachable")
        || lower.contains("not running")
        || lower.contains("offline")
        || lower.contains("econnrefused")
        || lower.contains("connection refused")
        || lower.contains("connection reset")
        || lower.contains("disconnected")
    {
        return if msg.contains("离线")
            || msg.contains("未运行")
            || msg.contains("未检测到本机 Orca")
            || lower.contains("offline")
            || lower.contains("unreachable")
            || lower.contains("not running")
            || lower.contains("disconnected")
        {
            DeliveryFailureKind::Offline
        } else {
            DeliveryFailureKind::NetworkRetry
        };
    }

    if msg.contains("超时")
        || lower.contains("timeout")
        || lower.contains("timed out")
        || lower.contains("reqwest")
        || lower.contains("error sending request")
        || lower.contains("socket")
        || lower.contains("dns")
        || lower.contains("network")
        || lower.contains("temporarily unavailable")
        || lower.contains("502")
        || lower.contains("503")
        || lower.contains("504")
    {
        return DeliveryFailureKind::NetworkRetry;
    }

    DeliveryFailureKind::Permanent
}

fn format_iso8601_now() -> String {
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64;
    Utc.timestamp_millis_opt(ms)
        .single()
        .unwrap_or_else(Utc::now)
        .to_rfc3339_opts(SecondsFormat::Secs, true)
}

pub(crate) fn local_host_name() -> String {
    let mut buf = [0u8; 256];
    let ok = unsafe { libc::gethostname(buf.as_mut_ptr() as *mut libc::c_char, buf.len() - 1) };
    if ok != 0 {
        return "本机".to_owned();
    }
    let raw = unsafe { CStr::from_ptr(buf.as_ptr() as *const libc::c_char) }
        .to_string_lossy()
        .trim()
        .to_owned();
    let stripped = raw.strip_suffix(".local").unwrap_or(&raw).trim();
    if stripped.is_empty() {
        "本机".to_owned()
    } else {
        stripped.to_owned()
    }
}

pub(crate) fn bot_cache_path(home: &Path) -> PathBuf {
    home.join("Library/Caches/WAO").join(BOT_CACHE_FILE_NAME)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DiscoveredBotEntry {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) agent: String,
    pub(crate) paused: bool,
    pub(crate) specialty: String,
    pub(crate) has_home_chat: bool,
    pub(crate) chat_count: u64,
    pub(crate) environment: String,
    pub(crate) host_name: String,
    pub(crate) is_local: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) server_id: Option<String>,
    pub(crate) reachable: bool,
    pub(crate) cached_at: String,
    pub(crate) stale: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DiscoveredBotGroup {
    pub(crate) environment: String,
    pub(crate) host_name: String,
    pub(crate) is_local: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) server_id: Option<String>,
    pub(crate) reachable: bool,
    pub(crate) cached_at: String,
    pub(crate) stale: bool,
    pub(crate) bots: Vec<DiscoveredBotEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PersistedBotCache {
    pub(crate) version: u32,
    pub(crate) installed: bool,
    pub(crate) running: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) executable: Option<String>,
    pub(crate) cached_at: String,
    pub(crate) groups: Vec<DiscoveredBotGroup>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) error: Option<String>,
}

impl PersistedBotCache {
    pub(crate) fn to_response_json(&self, force_stale: bool) -> Value {
        let mut groups = Vec::with_capacity(self.groups.len());
        let mut flat_bots = Vec::new();
        let mut any_stale = force_stale;
        for group in &self.groups {
            let group_stale = force_stale || group.stale;
            if group_stale {
                any_stale = true;
            }
            let bots: Vec<DiscoveredBotEntry> = group
                .bots
                .iter()
                .map(|b| {
                    let mut entry = b.clone();
                    entry.stale = force_stale || b.stale;
                    entry
                })
                .collect();
            flat_bots.extend(bots.iter().cloned());
            groups.push(DiscoveredBotGroup {
                environment: group.environment.clone(),
                host_name: group.host_name.clone(),
                is_local: group.is_local,
                server_id: group.server_id.clone(),
                reachable: group.reachable,
                cached_at: group.cached_at.clone(),
                stale: group_stale,
                bots,
            });
        }
        let mut root = json!({
            "installed": self.installed,
            "running": self.running,
            "cachedAt": self.cached_at,
            "stale": any_stale,
            "bots": flat_bots,
            "groups": groups,
        });
        if let Some(obj) = root.as_object_mut() {
            if let Some(exe) = self.executable.as_deref().filter(|s| !s.is_empty()) {
                obj.insert("executable".to_owned(), json!(exe));
            }
            if let Some(err) = self.error.as_deref().filter(|s| !s.is_empty()) {
                obj.insert("error".to_owned(), json!(err));
            }
        }
        root
    }

    pub(crate) fn lookup_bot_route(&self, bot_id: &str) -> Option<(String, String, bool)> {
        for group in &self.groups {
            if group.bots.iter().any(|b| b.id == bot_id) {
                return Some((
                    group.environment.clone(),
                    group.host_name.clone(),
                    group.is_local,
                ));
            }
        }
        None
    }
}

fn load_bot_cache_from_disk(home: &Path) -> Option<PersistedBotCache> {
    let raw = fs::read_to_string(bot_cache_path(home)).ok()?;
    let parsed: PersistedBotCache = serde_json::from_str(&raw).ok()?;
    (parsed.version == BOT_CACHE_SCHEMA_VERSION).then_some(parsed)
}

fn save_bot_cache_to_disk(home: &Path, cache: &PersistedBotCache) {
    if let Ok(bytes) = serde_json::to_vec(cache) {
        let _ = orca_handoff_queue::atomic_write_private(&bot_cache_path(home), &bytes);
    }
}

fn make_stale_groups(prev: Option<&PersistedBotCache>) -> Vec<DiscoveredBotGroup> {
    let Some(prev) = prev else {
        return Vec::new();
    };
    prev.groups
        .iter()
        .map(|group| {
            let bots = group
                .bots
                .iter()
                .map(|b| {
                    let mut entry = b.clone();
                    entry.reachable = false;
                    entry.stale = true;
                    entry
                })
                .collect();
            DiscoveredBotGroup {
                environment: group.environment.clone(),
                host_name: group.host_name.clone(),
                is_local: group.is_local,
                server_id: group.server_id.clone(),
                reachable: false,
                cached_at: group.cached_at.clone(),
                stale: true,
                bots,
            }
        })
        .collect()
}

fn find_prev_remote_group<'a>(
    prev: Option<&'a PersistedBotCache>,
    env_id: &str,
    host_name: &str,
) -> Option<&'a DiscoveredBotGroup> {
    let prev = prev?;
    prev.groups.iter().find(|g| {
        !g.is_local
            && (g.environment == env_id
                || g.server_id.as_deref() == Some(env_id)
                || g.host_name.eq_ignore_ascii_case(host_name))
    })
}

fn parse_remote_env_entries(
    stdout: &str,
    env: &SavedEnvironment,
    cached_at: &str,
) -> Option<Vec<DiscoveredBotEntry>> {
    let root: Value = serde_json::from_str(stdout).ok()?;
    if root["ok"].as_bool() != Some(true) {
        return None;
    }
    let items = root["result"]["bots"].as_array()?;
    let mut out = Vec::with_capacity(items.len());
    let mut seen = HashSet::new();
    for entry in items {
        let Some(id) = entry["id"].as_str().map(str::trim) else {
            continue;
        };
        let Some(name) = entry["name"].as_str().map(str::trim) else {
            continue;
        };
        if !is_valid_bot_id(id) || name.is_empty() || !seen.insert(id.to_owned()) {
            continue;
        }
        if is_remote_bot_entry(entry) && extract_bot_remote_server(entry).is_none() {
            continue;
        }
        let has_home_chat = entry
            .get("chats")
            .and_then(|c| c["home"].as_bool())
            .unwrap_or(true);
        let chat_count = entry
            .get("chats")
            .and_then(|c| c["count"].as_u64())
            .unwrap_or(0);
        out.push(DiscoveredBotEntry {
            id: id.to_owned(),
            name: name.to_owned(),
            agent: entry["agent"].as_str().unwrap_or("").trim().to_owned(),
            paused: entry["paused"].as_bool().unwrap_or(false),
            specialty: entry["specialty"].as_str().unwrap_or("").trim().to_owned(),
            has_home_chat,
            chat_count,
            environment: env.id.clone(),
            host_name: env.name.clone(),
            is_local: false,
            server_id: Some(env.id.clone()),
            reachable: true,
            cached_at: cached_at.to_owned(),
            stale: false,
        });
    }
    Some(out)
}

#[derive(Debug, Clone)]
struct DiscoveryBackoffEntry {
    failures: u32,
    next_retry_at: Instant,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct DiscoveryBackoffTracker {
    entries: HashMap<String, DiscoveryBackoffEntry>,
}

impl DiscoveryBackoffTracker {
    fn normalize_env_key(env: &str) -> &str {
        let trimmed = env.trim();
        if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("local") {
            "local"
        } else {
            trimmed
        }
    }

    pub(crate) fn should_skip(&self, env: &str, now: Instant) -> bool {
        let key = Self::normalize_env_key(env);
        if key == "local" {
            return false;
        }
        self.entries
            .get(key)
            .is_some_and(|entry| entry.next_retry_at > now)
    }

    pub(crate) fn record_failure(&mut self, env: &str, now: Instant) -> Duration {
        let key = Self::normalize_env_key(env);
        if key == "local" {
            return Duration::ZERO;
        }
        let failures = self
            .entries
            .get(key)
            .map(|e| e.failures.saturating_add(1))
            .unwrap_or(1);
        let idx = (failures as usize - 1).min(REMOTE_DISCOVERY_BACKOFF_SECS.len() - 1);
        let delay = Duration::from_secs(REMOTE_DISCOVERY_BACKOFF_SECS[idx]);
        self.entries.insert(
            key.to_owned(),
            DiscoveryBackoffEntry {
                failures,
                next_retry_at: now + delay,
            },
        );
        delay
    }

    pub(crate) fn record_success(&mut self, env: &str) {
        let key = Self::normalize_env_key(env);
        if key != "local" {
            self.entries.remove(key);
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn discover_multihost_bots_with_runner<F>(
    exe_label: Option<&str>,
    local_hosted_ids: &HashSet<String>,
    local_host: &str,
    prev_cache: Option<&PersistedBotCache>,
    bypass_backoff: bool,
    backoff: &mut DiscoveryBackoffTracker,
    now: Instant,
    now_iso: &str,
    run_cli: F,
) -> PersistedBotCache
where
    F: Fn(&[String], Duration) -> std::result::Result<CommandOutput, RunError> + Sync,
{
    let status_args = vec!["status".to_owned(), "--json".to_owned()];
    let status_out = match run_cli(&status_args, DISCOVERY_TIMEOUT) {
        Ok(out) => out,
        Err(RunError::Timeout) => {
            return PersistedBotCache {
                version: BOT_CACHE_SCHEMA_VERSION,
                installed: true,
                running: false,
                executable: exe_label.map(str::to_owned),
                cached_at: now_iso.to_owned(),
                groups: make_stale_groups(prev_cache),
                error: Some("连接本机 Orca 超时，请确认 Orca 正在运行。".to_owned()),
            };
        }
        Err(RunError::Spawn(msg)) => {
            return PersistedBotCache {
                version: BOT_CACHE_SCHEMA_VERSION,
                installed: true,
                running: false,
                executable: exe_label.map(str::to_owned),
                cached_at: now_iso.to_owned(),
                groups: make_stale_groups(prev_cache),
                error: Some(sanitize_user_error(&msg)),
            };
        }
    };
    let status_json: Option<Value> = serde_json::from_str(&status_out.stdout).ok();
    let app_running = status_json
        .as_ref()
        .and_then(|v| v["result"]["app"]["running"].as_bool())
        .unwrap_or(false);
    let runtime_reachable = status_json
        .as_ref()
        .and_then(|v| v["result"]["runtime"]["reachable"].as_bool())
        .unwrap_or(false);
    if !status_out.success || !app_running || !runtime_reachable {
        return PersistedBotCache {
            version: BOT_CACHE_SCHEMA_VERSION,
            installed: true,
            running: false,
            executable: exe_label.map(str::to_owned),
            cached_at: now_iso.to_owned(),
            groups: make_stale_groups(prev_cache),
            error: Some("Orca 当前未运行，请先打开 Orca 后重试。".to_owned()),
        };
    }

    let list_args = vec![
        "bot".to_owned(),
        "list".to_owned(),
        "--environment".to_owned(),
        "local".to_owned(),
        "--json".to_owned(),
    ];
    let list_out = match run_cli(&list_args, DISCOVERY_TIMEOUT) {
        Ok(out) => out,
        Err(RunError::Timeout) => {
            return PersistedBotCache {
                version: BOT_CACHE_SCHEMA_VERSION,
                installed: true,
                running: true,
                executable: exe_label.map(str::to_owned),
                cached_at: now_iso.to_owned(),
                groups: make_stale_groups(prev_cache),
                error: Some("读取 Orca Bot 列表超时，请重试。".to_owned()),
            };
        }
        Err(RunError::Spawn(msg)) => {
            return PersistedBotCache {
                version: BOT_CACHE_SCHEMA_VERSION,
                installed: true,
                running: true,
                executable: exe_label.map(str::to_owned),
                cached_at: now_iso.to_owned(),
                groups: make_stale_groups(prev_cache),
                error: Some(sanitize_user_error(&msg)),
            };
        }
    };
    let Ok(list_json) = serde_json::from_str::<Value>(&list_out.stdout) else {
        return PersistedBotCache {
            version: BOT_CACHE_SCHEMA_VERSION,
            installed: true,
            running: true,
            executable: exe_label.map(str::to_owned),
            cached_at: now_iso.to_owned(),
            groups: make_stale_groups(prev_cache),
            error: Some("无法解析 Orca Bot 列表，请确认 Orca 版本正常。".to_owned()),
        };
    };
    if list_json["ok"].as_bool() != Some(true) {
        let message = list_json["error"]["message"]
            .as_str()
            .unwrap_or("读取 Orca Bot 列表失败");
        return PersistedBotCache {
            version: BOT_CACHE_SCHEMA_VERSION,
            installed: true,
            running: true,
            executable: exe_label.map(str::to_owned),
            cached_at: now_iso.to_owned(),
            groups: make_stale_groups(prev_cache),
            error: Some(sanitize_user_error(message)),
        };
    }

    let env_args = vec![
        "environment".to_owned(),
        "list".to_owned(),
        "--json".to_owned(),
    ];
    let saved_envs = run_cli(&env_args, DISCOVERY_TIMEOUT)
        .ok()
        .filter(|out| out.success)
        .map(|out| parse_saved_environments(&out.stdout))
        .unwrap_or_default();

    let result_obj = &list_json["result"];
    let raw_bots = result_obj["bots"].as_array().map(Vec::as_slice).unwrap_or(&[]);
    let has_unreachable_field = result_obj.get("unreachable").is_some();

    let mut local_bots = Vec::new();
    let mut seen_local_ids = HashSet::new();
    let mut remote_groups: HashMap<String, DiscoveredBotGroup> = HashMap::new();
    let mut seen_remote_ids = HashSet::new();

    for entry in raw_bots {
        let Some(id) = entry["id"].as_str().map(str::trim) else {
            continue;
        };
        let Some(name) = entry["name"].as_str().map(str::trim) else {
            continue;
        };
        if !is_valid_bot_id(id) || name.is_empty() {
            continue;
        }
        if let Some((raw_sel, raw_display)) = extract_bot_remote_server(entry) {
            let Some((env_sel, display)) =
                resolve_environment_selector(&raw_sel, &raw_display, &saved_envs)
            else {
                continue;
            };
            if !seen_remote_ids.insert(id.to_owned()) {
                continue;
            }
            backoff.record_success(&env_sel);
            let has_home_chat = entry
                .get("chats")
                .and_then(|c| c["home"].as_bool())
                .unwrap_or(true);
            let chat_count = entry
                .get("chats")
                .and_then(|c| c["count"].as_u64())
                .unwrap_or(0);
            let group = remote_groups
                .entry(env_sel.clone())
                .or_insert_with(|| DiscoveredBotGroup {
                    environment: env_sel.clone(),
                    host_name: display.clone(),
                    is_local: false,
                    server_id: Some(env_sel.clone()),
                    reachable: true,
                    cached_at: now_iso.to_owned(),
                    stale: false,
                    bots: Vec::new(),
                });
            group.bots.push(DiscoveredBotEntry {
                id: id.to_owned(),
                name: name.to_owned(),
                agent: entry["agent"].as_str().unwrap_or("").trim().to_owned(),
                paused: entry["paused"].as_bool().unwrap_or(false),
                specialty: entry["specialty"].as_str().unwrap_or("").trim().to_owned(),
                has_home_chat,
                chat_count,
                environment: env_sel.clone(),
                host_name: display,
                is_local: false,
                server_id: Some(env_sel),
                reachable: true,
                cached_at: now_iso.to_owned(),
                stale: false,
            });
            continue;
        }
        if is_remote_bot_entry(entry)
            || !local_hosted_ids.contains(id)
            || !seen_local_ids.insert(id.to_owned())
        {
            continue;
        }
        local_bots.push(DiscoveredBotEntry {
            id: id.to_owned(),
            name: name.to_owned(),
            agent: entry["agent"].as_str().unwrap_or("").trim().to_owned(),
            paused: entry["paused"].as_bool().unwrap_or(false),
            specialty: entry["specialty"].as_str().unwrap_or("").trim().to_owned(),
            has_home_chat: entry["chats"]["home"].as_bool().unwrap_or(false),
            chat_count: entry["chats"]["count"].as_u64().unwrap_or(0),
            environment: "local".to_owned(),
            host_name: local_host.to_owned(),
            is_local: true,
            server_id: None,
            reachable: true,
            cached_at: now_iso.to_owned(),
            stale: false,
        });
    }

    // 处理 local `bot list` 直接上报的 unreachable 远端服务器。
    if let Some(unreachable_arr) = result_obj["unreachable"].as_array() {
        for item in unreachable_arr {
            let raw_name = item
                .as_str()
                .or_else(|| item["name"].as_str())
                .or_else(|| item["id"].as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let Some(raw) = raw_name else {
                continue;
            };
            let matched = saved_envs
                .iter()
                .find(|env| env.id.eq_ignore_ascii_case(raw) || env.name.eq_ignore_ascii_case(raw));
            let (env_id, host_name) = match matched {
                Some(env) => (env.id.clone(), env.name.clone()),
                None => (raw.to_owned(), raw.to_owned()),
            };
            backoff.record_failure(&env_id, now);
            if remote_groups.contains_key(&env_id) {
                continue;
            }
            let (cached_at, bots) = if let Some(prev_group) =
                find_prev_remote_group(prev_cache, &env_id, &host_name)
            {
                let stale_bots = prev_group
                    .bots
                    .iter()
                    .map(|b| {
                        let mut entry = b.clone();
                        entry.reachable = false;
                        entry.stale = true;
                        entry
                    })
                    .collect();
                (prev_group.cached_at.clone(), stale_bots)
            } else {
                (now_iso.to_owned(), Vec::new())
            };
            remote_groups.insert(
                env_id.clone(),
                DiscoveredBotGroup {
                    environment: env_id.clone(),
                    host_name,
                    is_local: false,
                    server_id: Some(env_id),
                    reachable: false,
                    cached_at,
                    stale: true,
                    bots,
                },
            );
        }
    }

    // 兼容未在 local `bot list` 中自动聚合远端配对服务器的旧版 Orca CLI。
    if !has_unreachable_field && remote_groups.is_empty() && !saved_envs.is_empty() {
        let mut to_probe = Vec::new();
        for env in &saved_envs {
            if !bypass_backoff && backoff.should_skip(&env.id, now) {
                let (cached_at, bots) =
                    if let Some(prev_group) = find_prev_remote_group(prev_cache, &env.id, &env.name)
                    {
                        let stale_bots = prev_group
                            .bots
                            .iter()
                            .map(|b| {
                                let mut entry = b.clone();
                                entry.reachable = false;
                                entry.stale = true;
                                entry
                            })
                            .collect();
                        (prev_group.cached_at.clone(), stale_bots)
                    } else {
                        (now_iso.to_owned(), Vec::new())
                    };
                remote_groups.insert(
                    env.id.clone(),
                    DiscoveredBotGroup {
                        environment: env.id.clone(),
                        host_name: env.name.clone(),
                        is_local: false,
                        server_id: Some(env.id.clone()),
                        reachable: false,
                        cached_at,
                        stale: true,
                        bots,
                    },
                );
            } else {
                to_probe.push(env.clone());
            }
        }
        let probe_results = run_bounded_pool(&to_probe, MAX_CONCURRENT_ENV_PROBES, |env| {
            let args = vec![
                "bot".to_owned(),
                "list".to_owned(),
                "--environment".to_owned(),
                env.id.clone(),
                "--json".to_owned(),
            ];
            (env.clone(), run_cli(&args, REMOTE_DISCOVERY_TIMEOUT))
        });
        for (env, res) in probe_results {
            match res {
                Ok(out) if out.success => {
                    if let Some(entries) = parse_remote_env_entries(&out.stdout, &env, now_iso) {
                        backoff.record_success(&env.id);
                        remote_groups.insert(
                            env.id.clone(),
                            DiscoveredBotGroup {
                                environment: env.id.clone(),
                                host_name: env.name.clone(),
                                is_local: false,
                                server_id: Some(env.id.clone()),
                                reachable: true,
                                cached_at: now_iso.to_owned(),
                                stale: false,
                                bots: entries,
                            },
                        );
                    } else {
                        backoff.record_failure(&env.id, now);
                        let (cached_at, bots) = if let Some(prev_group) =
                            find_prev_remote_group(prev_cache, &env.id, &env.name)
                        {
                            let stale_bots = prev_group
                                .bots
                                .iter()
                                .map(|b| {
                                    let mut entry = b.clone();
                                    entry.reachable = false;
                                    entry.stale = true;
                                    entry
                                })
                                .collect();
                            (prev_group.cached_at.clone(), stale_bots)
                        } else {
                            (now_iso.to_owned(), Vec::new())
                        };
                        remote_groups.insert(
                            env.id.clone(),
                            DiscoveredBotGroup {
                                environment: env.id.clone(),
                                host_name: env.name.clone(),
                                is_local: false,
                                server_id: Some(env.id.clone()),
                                reachable: false,
                                cached_at,
                                stale: true,
                                bots,
                            },
                        );
                    }
                }
                _ => {
                    backoff.record_failure(&env.id, now);
                    let (cached_at, bots) = if let Some(prev_group) =
                        find_prev_remote_group(prev_cache, &env.id, &env.name)
                    {
                        let stale_bots = prev_group
                            .bots
                            .iter()
                            .map(|b| {
                                let mut entry = b.clone();
                                entry.reachable = false;
                                entry.stale = true;
                                entry
                            })
                            .collect();
                        (prev_group.cached_at.clone(), stale_bots)
                    } else {
                        (now_iso.to_owned(), Vec::new())
                    };
                    remote_groups.insert(
                        env.id.clone(),
                        DiscoveredBotGroup {
                            environment: env.id.clone(),
                            host_name: env.name.clone(),
                            is_local: false,
                            server_id: Some(env.id.clone()),
                            reachable: false,
                            cached_at,
                            stale: true,
                            bots,
                        },
                    );
                }
            }
        }
    }

    let mut groups = Vec::with_capacity(1 + remote_groups.len());
    groups.push(DiscoveredBotGroup {
        environment: "local".to_owned(),
        host_name: local_host.to_owned(),
        is_local: true,
        server_id: None,
        reachable: true,
        cached_at: now_iso.to_owned(),
        stale: false,
        bots: local_bots,
    });
    let mut remotes: Vec<DiscoveredBotGroup> = remote_groups.into_values().collect();
    remotes.sort_by(|a, b| {
        b.reachable
            .cmp(&a.reachable)
            .then_with(|| a.host_name.to_lowercase().cmp(&b.host_name.to_lowercase()))
    });
    groups.extend(remotes);

    PersistedBotCache {
        version: BOT_CACHE_SCHEMA_VERSION,
        installed: true,
        running: true,
        executable: exe_label.map(str::to_owned),
        cached_at: now_iso.to_owned(),
        groups,
        error: None,
    }
}

#[derive(Default)]
struct BotDiscoveryInner {
    loaded_disk: bool,
    cached: Option<(PersistedBotCache, Instant)>,
    refresh_in_flight: bool,
    last_refresh_started: Option<Instant>,
    backoff: DiscoveryBackoffTracker,
}

#[derive(Clone, Default)]
pub(crate) struct OrcaBotDiscoveryState {
    inner: Arc<Mutex<BotDiscoveryInner>>,
    cond: Arc<Condvar>,
    refresh_count: Arc<AtomicUsize>,
}

impl OrcaBotDiscoveryState {
    #[cfg(test)]
    pub(crate) fn refresh_count(&self) -> usize {
        self.refresh_count.load(Ordering::Acquire)
    }

    pub(crate) fn record_remote_failure(&self, environment: &str) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.backoff.record_failure(environment, Instant::now());
        }
    }

    pub(crate) fn record_remote_success(&self, environment: &str) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.backoff.record_success(environment);
        }
    }

    pub(crate) fn lookup_bot_route(&self, home: &Path, bot_id: &str) -> Option<(String, String, bool)> {
        let Ok(mut inner) = self.inner.lock() else {
            return None;
        };
        if !inner.loaded_disk {
            inner.loaded_disk = true;
            if let Some(disk) = load_bot_cache_from_disk(home) {
                let stale_instant = Instant::now()
                    .checked_sub(BOT_CACHE_FRESH_TTL)
                    .unwrap_or_else(Instant::now);
                inner.cached = Some((disk, stale_instant));
            }
        }
        inner
            .cached
            .as_ref()
            .and_then(|(cache, _)| cache.lookup_bot_route(bot_id))
    }

    pub(crate) fn get_or_refresh_with<F>(
        &self,
        home: &Path,
        force: bool,
        now: Instant,
        refresh_fn: F,
    ) -> Value
    where
        F: FnOnce(Option<&PersistedBotCache>, &mut DiscoveryBackoffTracker) -> PersistedBotCache
            + Send
            + 'static,
    {
        let mut inner = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => {
                return json!({
                    "installed": true,
                    "running": false,
                    "bots": [],
                    "groups": [],
                    "error": "机器人发现状态异常，请重试"
                });
            }
        };
        if !inner.loaded_disk {
            inner.loaded_disk = true;
            if let Some(disk) = load_bot_cache_from_disk(home) {
                let stale_instant = now
                    .checked_sub(BOT_CACHE_FRESH_TTL)
                    .unwrap_or(now);
                inner.cached = Some((disk, stale_instant));
            }
        }

        if !force {
            if let Some((cached, fetched_at)) = inner.cached.as_ref() {
                if cached.installed && cached.running {
                    let age = now.saturating_duration_since(*fetched_at);
                    let is_stale = age >= BOT_CACHE_FRESH_TTL;
                    let response = cached.to_response_json(is_stale);
                    let can_bg_refresh = !inner.refresh_in_flight
                        && inner.last_refresh_started.is_none_or(|prev| {
                            now.saturating_duration_since(prev) >= BOT_CACHE_MIN_REFRESH_GAP
                        })
                        && (is_stale || age >= BOT_CACHE_MIN_REFRESH_GAP);
                    if can_bg_refresh {
                        let prev_snapshot = Some(cached.clone());
                        inner.refresh_in_flight = true;
                        inner.last_refresh_started = Some(now);
                        let state = self.clone();
                        let home_buf = home.to_path_buf();
                        drop(inner);
                        let spawned = thread::Builder::new()
                            .name("wao-orca-bots-refresh".into())
                            .spawn(move || {
                                state.execute_refresh_locked_slot(
                                    &home_buf,
                                    prev_snapshot,
                                    refresh_fn,
                                );
                            });
                        if spawned.is_err() {
                            if let Ok(mut guard) = self.inner.lock() {
                                guard.refresh_in_flight = false;
                                self.cond.notify_all();
                            }
                        }
                    }
                    return response;
                }
            }
        }

        // Cold start or force refresh: single-flight coalesce concurrent callers.
        if inner.refresh_in_flight {
            while inner.refresh_in_flight {
                inner = match self.cond.wait(inner) {
                    Ok(g) => g,
                    Err(_) => {
                        return json!({
                            "installed": true,
                            "running": false,
                            "bots": [],
                            "groups": [],
                            "error": "刷新 Orca 机器人列表中断，请重试"
                        });
                    }
                };
            }
            if let Some((cached, fetched_at)) = inner.cached.as_ref() {
                let is_stale = now.saturating_duration_since(*fetched_at) >= BOT_CACHE_FRESH_TTL;
                return cached.to_response_json(is_stale);
            }
            return json!({
                "installed": true,
                "running": false,
                "bots": [],
                "groups": [],
                "error": "刷新 Orca 机器人列表中断，请重试"
            });
        }

        inner.refresh_in_flight = true;
        inner.last_refresh_started = Some(now);
        let prev_snapshot = inner.cached.as_ref().map(|(c, _)| c.clone());
        drop(inner);

        let updated = self.execute_refresh_locked_slot(home, prev_snapshot, refresh_fn);
        updated.to_response_json(false)
    }

    fn execute_refresh_locked_slot<F>(
        &self,
        home: &Path,
        prev_snapshot: Option<PersistedBotCache>,
        refresh_fn: F,
    ) -> PersistedBotCache
    where
        F: FnOnce(Option<&PersistedBotCache>, &mut DiscoveryBackoffTracker) -> PersistedBotCache,
    {
        self.refresh_count.fetch_add(1, Ordering::AcqRel);
        let mut backoff_copy = DiscoveryBackoffTracker::default();
        if let Ok(inner) = self.inner.lock() {
            backoff_copy = inner.backoff.clone();
        }
        let updated = refresh_fn(prev_snapshot.as_ref(), &mut backoff_copy);
        if updated.installed && updated.running {
            save_bot_cache_to_disk(home, &updated);
        }
        if let Ok(mut inner) = self.inner.lock() {
            inner.backoff = backoff_copy;
            inner.cached = Some((updated.clone(), Instant::now()));
            inner.refresh_in_flight = false;
            self.cond.notify_all();
        }
        updated
    }
}

pub(super) fn list_bots(app: &tauri::AppHandle, args: &Value) -> Result<Value> {
    let home = app.path().home_dir()?;
    let force = args["force"].as_bool() == Some(true) || args["refresh"].as_bool() == Some(true);
    let state = app.state::<OrcaBotDiscoveryState>().inner().clone();
    let home_for_refresh = home.clone();
    Ok(state.get_or_refresh_with(&home, force, Instant::now(), move |prev, backoff| {
        let now_iso = format_iso8601_now();
        let Some(exe) = resolve_orca_executable(&home_for_refresh) else {
            return PersistedBotCache {
                version: BOT_CACHE_SCHEMA_VERSION,
                installed: false,
                running: false,
                executable: None,
                cached_at: now_iso,
                groups: make_stale_groups(prev),
                error: Some("未检测到本机 Orca，请先安装官方 Orca 桌面端。".to_owned()),
            };
        };
        let exe_label = exe.to_string_lossy().into_owned();
        let local_ids = read_local_hosted_bot_ids(&home_for_refresh);
        let local_host = local_host_name();
        discover_multihost_bots_with_runner(
            Some(&exe_label),
            &local_ids,
            &local_host,
            prev,
            force,
            backoff,
            Instant::now(),
            &now_iso,
            |cli_args, timeout| run_orca_command(&exe, &home_for_refresh, cli_args, timeout),
        )
    }))
}

pub(crate) fn find_home_chat_id_with_runner_in_env<F>(
    run_cli: &mut F,
    environment: &str,
    bot_selector: &str,
) -> Result<Option<String>>
where
    F: FnMut(&[String], Duration) -> std::result::Result<CommandOutput, RunError>,
{
    let args = vec![
        "bot".to_owned(),
        "chats".to_owned(),
        "--environment".to_owned(),
        environment.to_owned(),
        "--bot".to_owned(),
        bot_selector.to_owned(),
        "--json".to_owned(),
    ];
    let out = match run_cli(&args, DISCOVERY_TIMEOUT) {
        Ok(out) => out,
        Err(RunError::Timeout) => return Err("查询目标 Bot 主对话超时，请重试".into()),
        Err(RunError::Spawn(msg)) => return Err(msg.into()),
    };
    let Ok(parsed) = serde_json::from_str::<Value>(&out.stdout) else {
        return Ok(None);
    };
    if parsed["ok"].as_bool() != Some(true) {
        return Ok(None);
    }
    let home_id = parsed["result"]["chats"].as_array().and_then(|chats| {
        chats.iter().find_map(|chat| {
            let is_home = chat["home"].as_bool().unwrap_or(false);
            let is_closed = chat["closed"].as_bool().unwrap_or(false);
            if !is_home || is_closed {
                return None;
            }
            chat["id"].as_str().and_then(normalize_chat_id)
        })
    });
    Ok(home_id)
}

pub(crate) fn find_home_chat_id_with_runner<F>(run_cli: &mut F, bot_selector: &str) -> Result<Option<String>>
where
    F: FnMut(&[String], Duration) -> std::result::Result<CommandOutput, RunError>,
{
    find_home_chat_id_with_runner_in_env(run_cli, "local", bot_selector)
}

fn extract_error_response(out: &CommandOutput) -> Value {
    if let Ok(parsed) = serde_json::from_str::<Value>(&out.stdout) {
        let code = parsed["error"]["code"].as_str().unwrap_or("");
        let message = parsed["error"]["message"]
            .as_str()
            .or_else(|| parsed["result"]["message"].as_str())
            .unwrap_or("发送到 Orca 失败，请重试。");
        let retry_request_id = parsed["error"]["data"]["orchestrationRequestId"]
            .as_str()
            .filter(|id| is_valid_uuid(id));
        let retryable = retry_request_id.is_some()
            && matches!(
                code,
                "runtime_timeout" | "runtime_unavailable" | "operation_unknown" | ""
            );
        return json!({
            "ok": false,
            "errorCode": code,
            "retryable": retryable,
            "retryRequestId": retry_request_id,
            "error": sanitize_user_error(message)
        });
    }
    let fallback = if !out.stderr.trim().is_empty() {
        sanitize_user_error(out.stderr.trim())
    } else if !out.stdout.trim().is_empty() {
        sanitize_user_error(out.stdout.trim())
    } else {
        "发送到 Orca 失败，请确认 Orca 正在运行。".to_owned()
    };
    json!({
        "ok": false,
        "retryable": false,
        "error": fallback
    })
}

pub(crate) fn extract_orchestration_chat_id(parsed: &Value) -> Option<String> {
    let result = &parsed["result"];
    for candidate in [
        result["chatId"].as_str(),
        result["chat"]["id"].as_str(),
        result["sessionId"].as_str(),
        result["orcaSessionId"].as_str(),
        result["conversationId"].as_str(),
        result["targetChatId"].as_str(),
        result["to"].as_str(),
        result["to_handle"].as_str(),
        result["toHandle"].as_str(),
        result["recipient"].as_str(),
        result["message"]["to"].as_str(),
        result["message"]["to_handle"].as_str(),
        result["message"]["toHandle"].as_str(),
    ] {
        if let Some(cid) = candidate.and_then(normalize_chat_id) {
            return Some(cid);
        }
    }
    None
}

pub(crate) fn extract_orchestration_message_id(parsed: &Value) -> Option<String> {
    let result = &parsed["result"];
    for candidate in [
        result["messageId"].as_str(),
        result["id"].as_str(),
        result["message"]["id"].as_str(),
    ] {
        if let Some(mid) = candidate.map(str::trim).filter(|s| !s.is_empty()) {
            return Some(mid.to_owned());
        }
    }
    None
}

pub(crate) fn extract_chat_id_from_inbox(parsed: &Value, message_id: &str) -> Option<String> {
    if parsed.get("ok").is_some() && parsed["ok"].as_bool() != Some(true) {
        return None;
    }
    let target_id = message_id.trim();
    if target_id.is_empty() {
        return None;
    }
    let messages = parsed["result"]["messages"]
        .as_array()
        .or_else(|| parsed["messages"].as_array())?;
    for msg in messages {
        let matched = msg["id"].as_str().map(str::trim) == Some(target_id)
            || msg["messageId"].as_str().map(str::trim) == Some(target_id);
        if !matched {
            continue;
        }
        for candidate in [
            msg["to_handle"].as_str(),
            msg["to"].as_str(),
            msg["toHandle"].as_str(),
            msg["recipient"].as_str(),
            msg["chatId"].as_str(),
        ] {
            if let Some(cid) = candidate.and_then(normalize_chat_id) {
                return Some(cid);
            }
        }
    }
    None
}

pub(crate) fn lookup_chat_id_from_inbox_with_runner_in_env<F>(
    run_cli: &mut F,
    environment: &str,
    message_id: &str,
    max_attempts: usize,
    retry_delay: Duration,
) -> Option<String>
where
    F: FnMut(&[String], Duration) -> std::result::Result<CommandOutput, RunError>,
{
    let target_id = message_id.trim();
    if target_id.is_empty() {
        return None;
    }
    let limit = INBOX_LOOKUP_LIMIT.to_string();
    let args_full = vec![
        "orchestration".to_owned(),
        "inbox".to_owned(),
        "--environment".to_owned(),
        environment.to_owned(),
        "--limit".to_owned(),
        limit.clone(),
        "--full".to_owned(),
        "--json".to_owned(),
    ];
    let args_compact = vec![
        "orchestration".to_owned(),
        "inbox".to_owned(),
        "--environment".to_owned(),
        environment.to_owned(),
        "--limit".to_owned(),
        limit,
        "--json".to_owned(),
    ];
    let attempts = max_attempts.max(1);
    for attempt in 0..attempts {
        match run_cli(&args_full, DISCOVERY_TIMEOUT) {
            Ok(out) if out.success => {
                if let Ok(parsed) = serde_json::from_str::<Value>(&out.stdout) {
                    if let Some(cid) = extract_chat_id_from_inbox(&parsed, target_id) {
                        return Some(cid);
                    }
                }
            }
            Ok(out)
                if out.stdout.contains("Unknown flag") || out.stderr.contains("Unknown flag") =>
            {
                if let Ok(compact_out) = run_cli(&args_compact, DISCOVERY_TIMEOUT) {
                    if compact_out.success {
                        if let Ok(parsed) = serde_json::from_str::<Value>(&compact_out.stdout) {
                            if let Some(cid) = extract_chat_id_from_inbox(&parsed, target_id) {
                                return Some(cid);
                            }
                        }
                    }
                }
            }
            _ => {}
        }
        if attempt + 1 < attempts && !retry_delay.is_zero() {
            thread::sleep(retry_delay);
        }
    }
    None
}

pub(crate) fn lookup_chat_id_from_inbox_with_runner<F>(
    run_cli: &mut F,
    message_id: &str,
    max_attempts: usize,
    retry_delay: Duration,
) -> Option<String>
where
    F: FnMut(&[String], Duration) -> std::result::Result<CommandOutput, RunError>,
{
    lookup_chat_id_from_inbox_with_runner_in_env(run_cli, "local", message_id, max_attempts, retry_delay)
}

pub(crate) fn extract_non_home_chat_ids(parsed: &Value) -> Option<HashSet<String>> {
    if parsed.get("ok").is_some() && parsed["ok"].as_bool() != Some(true) {
        return None;
    }
    let chats = parsed["result"]["chats"]
        .as_array()
        .or_else(|| parsed["chats"].as_array())?;
    let mut ids = HashSet::new();
    for chat in chats {
        let is_home = chat["home"].as_bool().unwrap_or(false);
        let is_closed = chat["closed"].as_bool().unwrap_or(false);
        if is_home || is_closed {
            continue;
        }
        if let Some(cid) = chat["id"].as_str().and_then(normalize_chat_id) {
            ids.insert(cid);
        }
    }
    Some(ids)
}

pub(crate) fn diff_single_new_non_home_chat_id(
    before: &HashSet<String>,
    after: &HashSet<String>,
) -> Option<String> {
    let mut added = after.difference(before);
    let first = added.next()?.clone();
    if added.next().is_some() {
        return None;
    }
    Some(first)
}

pub(crate) fn fetch_non_home_chat_ids_with_runner_in_env<F>(
    run_cli: &mut F,
    environment: &str,
    bot_id: &str,
) -> Option<HashSet<String>>
where
    F: FnMut(&[String], Duration) -> std::result::Result<CommandOutput, RunError>,
{
    let args = vec![
        "bot".to_owned(),
        "chats".to_owned(),
        "--environment".to_owned(),
        environment.to_owned(),
        "--bot".to_owned(),
        bot_id.to_owned(),
        "--json".to_owned(),
    ];
    let out = run_cli(&args, DISCOVERY_TIMEOUT).ok()?;
    if !out.success {
        return None;
    }
    let parsed = serde_json::from_str::<Value>(&out.stdout).ok()?;
    extract_non_home_chat_ids(&parsed)
}

pub(crate) fn fetch_non_home_chat_ids_with_runner<F>(
    run_cli: &mut F,
    bot_id: &str,
) -> Option<HashSet<String>>
where
    F: FnMut(&[String], Duration) -> std::result::Result<CommandOutput, RunError>,
{
    fetch_non_home_chat_ids_with_runner_in_env(run_cli, "local", bot_id)
}

pub(crate) fn resolve_orchestration_chat_id_with_runner_in_env<F>(
    run_cli: &mut F,
    environment: &str,
    parsed_send: &Value,
    bot_id: &str,
    is_new_chat: bool,
    before_non_home_chats: Option<&HashSet<String>>,
    inbox_max_attempts: usize,
    inbox_retry_delay: Duration,
) -> Option<String>
where
    F: FnMut(&[String], Duration) -> std::result::Result<CommandOutput, RunError>,
{
    if let Some(cid) = extract_orchestration_chat_id(parsed_send) {
        return Some(cid);
    }
    if let Some(message_id) = extract_orchestration_message_id(parsed_send) {
        if let Some(cid) = lookup_chat_id_from_inbox_with_runner_in_env(
            run_cli,
            environment,
            &message_id,
            inbox_max_attempts,
            inbox_retry_delay,
        ) {
            return Some(cid);
        }
    }
    if is_new_chat {
        if let Some(before) = before_non_home_chats {
            if let Some(after) = fetch_non_home_chat_ids_with_runner_in_env(run_cli, environment, bot_id) {
                return diff_single_new_non_home_chat_id(before, &after);
            }
        }
    }
    None
}

pub(crate) fn resolve_orchestration_chat_id_with_runner<F>(
    run_cli: &mut F,
    parsed_send: &Value,
    bot_id: &str,
    is_new_chat: bool,
    before_non_home_chats: Option<&HashSet<String>>,
    inbox_max_attempts: usize,
    inbox_retry_delay: Duration,
) -> Option<String>
where
    F: FnMut(&[String], Duration) -> std::result::Result<CommandOutput, RunError>,
{
    resolve_orchestration_chat_id_with_runner_in_env(
        run_cli,
        "local",
        parsed_send,
        bot_id,
        is_new_chat,
        before_non_home_chats,
        inbox_max_attempts,
        inbox_retry_delay,
    )
}

pub(crate) fn build_orchestration_send_args_for_env(
    environment: &str,
    bot_id: &str,
    subject: &str,
    body_path: &str,
    mode: &str,
    retry_request_id: Option<&str>,
) -> Vec<String> {
    let mut args = vec![
        "orchestration".to_owned(),
        "send".to_owned(),
        "--environment".to_owned(),
        environment.to_owned(),
        "--to".to_owned(),
        format!("bot:{bot_id}"),
        "--type".to_owned(),
        "handoff".to_owned(),
        "--from".to_owned(),
        "wao".to_owned(),
        "--subject".to_owned(),
        subject.to_owned(),
        "--body-file".to_owned(),
        body_path.to_owned(),
        "--json".to_owned(),
    ];
    if mode == "new_chat" {
        args.push("--chat".to_owned());
        args.push("new".to_owned());
    }
    if let Some(rid) = retry_request_id {
        args.push("--retry-request".to_owned());
        args.push(rid.to_owned());
    }
    args
}

pub(crate) fn build_orchestration_send_args(
    bot_id: &str,
    subject: &str,
    body_path: &str,
    mode: &str,
    retry_request_id: Option<&str>,
) -> Vec<String> {
    build_orchestration_send_args_for_env(
        "local",
        bot_id,
        subject,
        body_path,
        mode,
        retry_request_id,
    )
}

#[derive(Debug, Clone, Default)]
pub(super) struct PreloadedDeliverContext {
    pub(super) home_chat_id: Option<Option<String>>,
    pub(super) before_non_home_chats: Option<HashSet<String>>,
}

pub(super) fn preload_deliver_context_for_env(
    exe: &Path,
    home: &Path,
    environment: &str,
    mode: &str,
    bot_id: &str,
    bot_name: &str,
    estimated_prompt_chars: usize,
) -> PreloadedDeliverContext {
    let mut ctx = PreloadedDeliverContext::default();
    if mode == "home" && estimated_prompt_chars <= AGENT_SEND_MAX_PROMPT_CHARS {
        let mut runner = |args: &[String], timeout: Duration| run_orca_command(exe, home, args, timeout);
        if let Ok(found) = find_home_chat_id_with_runner_in_env(&mut runner, environment, bot_name) {
            ctx.home_chat_id = Some(found);
        }
    } else if mode == "new_chat" {
        let mut runner = |args: &[String], timeout: Duration| run_orca_command(exe, home, args, timeout);
        ctx.before_non_home_chats =
            fetch_non_home_chat_ids_with_runner_in_env(&mut runner, environment, bot_id);
    }
    ctx
}

pub(super) fn preload_deliver_context(
    exe: &Path,
    home: &Path,
    mode: &str,
    bot_id: &str,
    bot_name: &str,
    estimated_prompt_chars: usize,
) -> PreloadedDeliverContext {
    preload_deliver_context_for_env(
        exe,
        home,
        "local",
        mode,
        bot_id,
        bot_name,
        estimated_prompt_chars,
    )
}

fn send_via_orchestration_with_runner_and_preloaded<F>(
    run_cli: &mut F,
    environment: &str,
    req: &DeliverRequest,
    inbox_max_attempts: usize,
    inbox_retry_delay: Duration,
    preloaded_before_non_home: Option<HashSet<String>>,
) -> Result<Value>
where
    F: FnMut(&[String], Duration) -> std::result::Result<CommandOutput, RunError>,
{
    let env = if environment.trim().is_empty() {
        "local"
    } else {
        environment.trim()
    };
    let is_new_chat = req.mode == "new_chat";
    let before_non_home_chats = if is_new_chat {
        match preloaded_before_non_home {
            Some(cached) => Some(cached),
            None => fetch_non_home_chat_ids_with_runner_in_env(run_cli, env, &req.bot_id),
        }
    } else {
        None
    };

    let body_text = if req.prompt.contains(ONE_WAY_NOTE) {
        req.prompt.clone()
    } else {
        format!("{}\n\n{ONE_WAY_NOTE}", req.prompt.trim_end())
    };
    let mut body_file = tempfile::NamedTempFile::new()?;
    let _ = fs::set_permissions(body_file.path(), fs::Permissions::from_mode(0o600));
    body_file.write_all(body_text.as_bytes())?;
    body_file.flush()?;
    let body_path = body_file.path().to_string_lossy().into_owned();

    let args = build_orchestration_send_args_for_env(
        env,
        &req.bot_id,
        &req.subject,
        &body_path,
        &req.mode,
        req.retry_request_id.as_deref(),
    );

    let out = match run_cli(&args, SEND_TIMEOUT) {
        Ok(out) => out,
        Err(RunError::Timeout) => {
            return Ok(json!({
                "ok": false,
                "errorCode": "runtime_timeout",
                "retryable": req.retry_request_id.is_some(),
                "retryRequestId": req.retry_request_id,
                "error": "等待 Orca 响应超时，请先在 Orca 中核对是否已收到，避免重复发送。"
            }));
        }
        Err(RunError::Spawn(msg)) => return Err(msg.into()),
    };

    if out.success {
        if let Ok(parsed) = serde_json::from_str::<Value>(&out.stdout) {
            if parsed["ok"].as_bool() == Some(true) {
                let message_id = extract_orchestration_message_id(&parsed);
                let resolved_chat_id = resolve_orchestration_chat_id_with_runner_in_env(
                    run_cli,
                    env,
                    &parsed,
                    &req.bot_id,
                    is_new_chat,
                    before_non_home_chats.as_ref(),
                    inbox_max_attempts,
                    inbox_retry_delay,
                );
                return Ok(json!({
                    "ok": true,
                    "channel": "orchestration_send",
                    "mode": req.mode,
                    "botId": req.bot_id,
                    "botName": req.bot_name,
                    "chatId": resolved_chat_id,
                    "messageId": message_id,
                }));
            }
        }
    }
    Ok(extract_error_response(&out))
}

fn deliver_to_orca_with_options_and_preloaded_in_env<F>(
    environment: &str,
    req: &DeliverRequest,
    inbox_max_attempts: usize,
    inbox_retry_delay: Duration,
    preloaded: PreloadedDeliverContext,
    mut run_cli: F,
) -> Result<Value>
where
    F: FnMut(&[String], Duration) -> std::result::Result<CommandOutput, RunError>,
{
    if !is_valid_bot_id(&req.bot_id) {
        return Err("Orca Bot 标识无效".into());
    }
    if req.bot_name.trim().is_empty() {
        return Err("请选择目标 Orca Bot".into());
    }
    if req.mode != "home" && req.mode != "new_chat" {
        return Err("不支持的投递模式".into());
    }
    let env = if environment.trim().is_empty() {
        "local"
    } else {
        environment.trim()
    };
    if env != "local" && !is_valid_environment(env) && !is_valid_environment_label(env) {
        return Err("Orca 目标环境标识无效".into());
    }
    if let Some(rid) = req.retry_request_id.as_deref() {
        if !is_valid_uuid(rid) {
            return Err("重试请求标识无效".into());
        }
    }

    if req.mode == "home" && req.prompt.chars().count() <= AGENT_SEND_MAX_PROMPT_CHARS {
        let home_chat_id = match preloaded.home_chat_id {
            Some(cached) => cached,
            None => find_home_chat_id_with_runner_in_env(&mut run_cli, env, &req.bot_name)?,
        };
        if let Some(chat_id) = home_chat_id {
            let mut args = vec![
                "agent".to_owned(),
                "send".to_owned(),
                "--environment".to_owned(),
                env.to_owned(),
                "--id".to_owned(),
                format!("orca_session_id:{chat_id}"),
                format!("--text={}", req.prompt),
                "--json".to_owned(),
            ];
            if let Some(rid) = req.retry_request_id.as_deref() {
                args.push("--retry-request".to_owned());
                args.push(rid.to_owned());
            }
            let out = match run_cli(&args, SEND_TIMEOUT) {
                Ok(out) => out,
                Err(RunError::Timeout) => {
                    return Ok(json!({
                        "ok": false,
                        "errorCode": "runtime_timeout",
                        "retryable": req.retry_request_id.is_some(),
                        "retryRequestId": req.retry_request_id,
                        "error": "等待 Orca 响应超时，请先在 Orca 中核对是否已收到，避免重复发送。"
                    }));
                }
                Err(RunError::Spawn(msg)) => return Err(msg.into()),
            };
            if out.success {
                if let Ok(parsed) = serde_json::from_str::<Value>(&out.stdout) {
                    if parsed["ok"].as_bool() == Some(true)
                        && parsed["result"]["status"].as_str() == Some("accepted")
                    {
                        return Ok(json!({
                            "ok": true,
                            "channel": "agent_send",
                            "mode": "home",
                            "botId": req.bot_id,
                            "botName": req.bot_name,
                            "chatId": chat_id,
                            "requestId": parsed["result"]["receipt"]["requestId"].as_str(),
                            "delivery": parsed["result"]["receipt"]["delivery"].as_str(),
                        }));
                    }
                }
            }
            return Ok(extract_error_response(&out));
        }
    }

    send_via_orchestration_with_runner_and_preloaded(
        &mut run_cli,
        env,
        req,
        inbox_max_attempts,
        inbox_retry_delay,
        preloaded.before_non_home_chats,
    )
}

fn deliver_to_orca_with_options_and_preloaded<F>(
    req: &DeliverRequest,
    inbox_max_attempts: usize,
    inbox_retry_delay: Duration,
    preloaded: PreloadedDeliverContext,
    run_cli: F,
) -> Result<Value>
where
    F: FnMut(&[String], Duration) -> std::result::Result<CommandOutput, RunError>,
{
    deliver_to_orca_with_options_and_preloaded_in_env(
        "local",
        req,
        inbox_max_attempts,
        inbox_retry_delay,
        preloaded,
        run_cli,
    )
}

fn deliver_to_orca_with_options<F>(
    req: &DeliverRequest,
    inbox_max_attempts: usize,
    inbox_retry_delay: Duration,
    run_cli: F,
) -> Result<Value>
where
    F: FnMut(&[String], Duration) -> std::result::Result<CommandOutput, RunError>,
{
    deliver_to_orca_with_options_and_preloaded(
        req,
        inbox_max_attempts,
        inbox_retry_delay,
        PreloadedDeliverContext::default(),
        run_cli,
    )
}

fn deliver_to_orca_with_runner<F>(req: &DeliverRequest, run_cli: F) -> Result<Value>
where
    F: FnMut(&[String], Duration) -> std::result::Result<CommandOutput, RunError>,
{
    deliver_to_orca_with_options(
        req,
        INBOX_LOOKUP_MAX_ATTEMPTS,
        INBOX_LOOKUP_RETRY_DELAY,
        run_cli,
    )
}

pub(super) fn deliver_to_orca_for_env(
    exe: &Path,
    home: &Path,
    environment: &str,
    req: &DeliverRequest,
    preloaded: PreloadedDeliverContext,
) -> Result<Value> {
    deliver_to_orca_with_options_and_preloaded_in_env(
        environment,
        req,
        INBOX_LOOKUP_MAX_ATTEMPTS,
        INBOX_LOOKUP_RETRY_DELAY,
        preloaded,
        |args, timeout| run_orca_command(exe, home, args, timeout),
    )
}

pub(super) fn deliver_to_orca_with_preloaded(
    exe: &Path,
    home: &Path,
    req: &DeliverRequest,
    preloaded: PreloadedDeliverContext,
) -> Result<Value> {
    deliver_to_orca_for_env(exe, home, "local", req, preloaded)
}

pub(super) fn deliver_to_orca(exe: &Path, home: &Path, req: &DeliverRequest) -> Result<Value> {
    deliver_to_orca_with_preloaded(exe, home, req, PreloadedDeliverContext::default())
}

fn parse_stage_attachments(raw: &Value) -> Result<Vec<StageAttachmentInput>> {
    let Some(items) = raw.as_array() else {
        return Ok(Vec::new());
    };
    let mut parsed = Vec::with_capacity(items.len());
    for (idx, item) in items.iter().enumerate() {
        let path = item["path"].as_str().unwrap_or("").trim();
        let file_name = item["fileName"].as_str().unwrap_or("").trim();
        let marker = item["marker"].as_str().unwrap_or("").trim();
        if path.is_empty() {
            return Err("附件地址不能为空".into());
        }
        parsed.push(StageAttachmentInput {
            marker: if marker.is_empty() {
                format!("[附件{}]", idx + 1)
            } else {
                marker.chars().take(24).collect()
            },
            file_name: if file_name.is_empty() {
                format!("attachment-{}", idx + 1)
            } else {
                file_name.chars().take(255).collect()
            },
            path: path.to_owned(),
        });
    }
    Ok(parsed)
}

fn parse_retry_staged_files(root: &Path, raw: &Value) -> Option<Vec<StagedAttachment>> {
    let items = raw.as_array()?;
    let canonical_root = root.canonicalize().ok()?;
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        let local_path = item["localPath"].as_str()?;
        let path = Path::new(local_path);
        let meta = fs::symlink_metadata(path).ok()?;
        if meta.file_type().is_symlink() || !meta.is_file() {
            return None;
        }
        let canonical = path.canonicalize().ok()?;
        if !canonical.starts_with(&canonical_root) {
            return None;
        }
        out.push(StagedAttachment {
            marker: item["marker"].as_str()?.to_owned(),
            file_name: item["fileName"].as_str()?.to_owned(),
            local_path: canonical.to_string_lossy().into_owned(),
        });
    }
    Some(out)
}

fn parse_room_id_from_chat_path(path: &str) -> Option<String> {
    let parts: Vec<&str> = path.split('/').collect();
    if let ["", "api", "conversations", room, "files", ..] = parts.as_slice() {
        if room.len() == 32 && room.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Some((*room).to_owned());
        }
    }
    None
}

fn parse_room_id_and_message_ids(args: &Value, inputs: &[StageAttachmentInput]) -> (String, Vec<String>) {
    let room_id = args["roomId"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .or_else(|| {
            inputs
                .iter()
                .find_map(|att| parse_room_id_from_chat_path(&att.path))
        })
        .unwrap_or_default();

    let mut message_ids = Vec::new();
    let arr = args["messageIds"]
        .as_array()
        .or_else(|| args["seqs"].as_array());
    if let Some(items) = arr {
        for item in items {
            if let Some(s) = item.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                message_ids.push(s.to_owned());
            } else if let Some(n) = item.as_u64() {
                message_ids.push(n.to_string());
            } else if let Some(n) = item.as_i64() {
                message_ids.push(n.to_string());
            }
        }
    }
    (room_id, message_ids)
}

fn to_persisted_attachments(inputs: &[StageAttachmentInput]) -> Vec<PersistedAttachmentInput> {
    inputs
        .iter()
        .map(|item| PersistedAttachmentInput {
            marker: item.marker.clone(),
            file_name: item.file_name.clone(),
            path: item.path.clone(),
        })
        .collect()
}

fn to_persisted_staged_files(staged: &[StagedAttachment]) -> Vec<PersistedStagedFile> {
    staged
        .iter()
        .map(|item| PersistedStagedFile {
            marker: item.marker.clone(),
            file_name: item.file_name.clone(),
            local_path: item.local_path.clone(),
        })
        .collect()
}

fn resolve_target_route(app: &tauri::AppHandle, home: &Path, bot_id: &str, args: &Value) -> (Option<String>, Option<String>) {
    let explicit_env = args["targetEnvironment"]
        .as_str()
        .or_else(|| args["environment"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let explicit_host = args["hostName"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);

    if let Some(env) = explicit_env {
        return (Some(env), explicit_host);
    }
    if let Some((env, host, _is_local)) = app.state::<OrcaBotDiscoveryState>().lookup_bot_route(home, bot_id) {
        return (Some(env), explicit_host.or(Some(host)));
    }
    (None, explicit_host)
}

#[allow(clippy::too_many_arguments)]
fn enqueue_handoff_response(
    app: &tauri::AppHandle,
    home: &Path,
    reason: HandoffQueueReason,
    room_id: String,
    message_ids: Vec<String>,
    bot_id: &str,
    bot_name: &str,
    mode: &str,
    subject: &str,
    body: &str,
    inputs: &[StageAttachmentInput],
    target_environment: Option<String>,
    host_name: Option<String>,
    handoff_id: &str,
    staged: &[StagedAttachment],
    retry_request_id: Option<String>,
    conversion_id: Option<String>,
    dispatch_id: Option<String>,
    error_note: String,
) -> Result<Value> {
    let target_env_label = target_environment
        .clone()
        .unwrap_or_else(|| "local".to_owned());
    let dto = app.state::<OrcaHandoffQueueState>().enqueue_with_app(
        app,
        home,
        NewQueuedHandoff {
            room_id,
            message_ids,
            target_bot: bot_name.to_owned(),
            bot_id: bot_id.to_owned(),
            bot_name: bot_name.to_owned(),
            mode: mode.to_owned(),
            subject: subject.to_owned(),
            body: body.to_owned(),
            attachments: to_persisted_attachments(inputs),
            target_environment: Some(target_env_label.clone()),
            host_name,
            handoff_id: Some(handoff_id.to_owned()),
            staged_files: to_persisted_staged_files(staged),
            retry_request_id,
            conversion_id,
            dispatch_id,
            reason,
            last_error: Some(sanitize_user_error(&error_note)),
        },
    )?;
    Ok(json!({
        "ok": true,
        "status": "queued",
        "queueId": dto.queue_id,
        "queuedAt": dto.queued_at,
        "targetEnvironment": dto.target_environment.unwrap_or(target_env_label),
        "reason": reason.as_str(),
        "mode": mode,
        "botId": bot_id,
        "botName": bot_name,
        "handoffId": handoff_id,
        "stagedFiles": staged
            .iter()
            .map(|s| json!({
                "marker": s.marker,
                "fileName": s.file_name,
                "localPath": s.local_path
            }))
            .collect::<Vec<_>>(),
    }))
}

pub(super) fn send_to_orca(app: &tauri::AppHandle, label: &str, args: &Value) -> Result<Value> {
    let bot_id = args["botId"].as_str().unwrap_or("").trim();
    let bot_name = args["botName"].as_str().unwrap_or("").trim();
    let mode = args["mode"].as_str().unwrap_or("home").trim();
    let subject = args["subject"].as_str().unwrap_or("").trim();
    let body = args["body"].as_str().unwrap_or("");
    let retry_request_id = args["retryRequestId"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);

    if !is_valid_bot_id(bot_id) {
        return Err("Orca Bot 标识无效".into());
    }
    if bot_name.is_empty() {
        return Err("请选择目标 Orca Bot".into());
    }
    if mode != "home" && mode != "new_chat" {
        return Err("不支持的投递模式".into());
    }
    if subject.is_empty() || body.trim().is_empty() {
        return Err("需求主题或正文不能为空".into());
    }

    let home = app.path().home_dir()?;
    let root = handoffs_root(&home);
    let inputs = parse_stage_attachments(&args["attachments"])?;
    let (mut room_id, message_ids) = parse_room_id_and_message_ids(args, &inputs);
    let conversion_id = args["conversionId"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let explicit_dispatch_id = args["dispatchId"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let explicit_item_number = args["itemNumber"]
        .as_u64()
        .or_else(|| args["botItem"].as_u64())
        .filter(|&n| is_valid_bot_item(n));
    let (body_room_id, body_seq) = orca_handoff_tracker::extract_room_and_seq_from_handoff_body(body);
    if room_id.is_empty() {
        if let Some(br) = body_room_id {
            room_id = br;
        }
    }
    let primary_seq = args["seq"]
        .as_u64()
        .filter(|&n| n > 0)
        .or_else(|| {
            message_ids
                .iter()
                .filter_map(|s| s.parse::<u64>().ok())
                .filter(|&n| n > 0)
                .min()
        })
        .or(body_seq)
        .unwrap_or(0);
    let (target_environment, host_name) = resolve_target_route(app, &home, bot_id, args);
    let env_selector = target_environment
        .as_deref()
        .unwrap_or("local")
        .to_owned();

    let Some(exe) = resolve_orca_executable(&home) else {
        let handoff_id = generate_handoff_id()?;
        return enqueue_handoff_response(
            app,
            &home,
            HandoffQueueReason::Offline,
            room_id,
            message_ids,
            bot_id,
            bot_name,
            mode,
            subject,
            body,
            &inputs,
            Some(env_selector),
            host_name,
            &handoff_id,
            &[],
            retry_request_id,
            conversion_id,
            explicit_dispatch_id,
            "未检测到本机 Orca，已转入后台排队".to_owned(),
        );
    };

    let (handoff_id, staged, preloaded) = if retry_request_id.is_some() {
        let reused_id = args["retryHandoffId"]
            .as_str()
            .filter(|id| is_valid_handoff_id(id))
            .map(str::to_owned);
        let reused_files = parse_retry_staged_files(&root, &args["retryStagedFiles"]);
        match (reused_id, reused_files) {
            (Some(id), Some(files)) => (id, files, PreloadedDeliverContext::default()),
            _ => {
                let id = generate_handoff_id()?;
                let estimated_chars =
                    body.chars().count().saturating_add(inputs.len().saturating_mul(140));
                let (files_res, preloaded) = if inputs.is_empty() {
                    (Ok(Vec::new()), PreloadedDeliverContext::default())
                } else {
                    thread::scope(|scope| {
                        let preload_handle = scope.spawn(|| {
                            preload_deliver_context_for_env(
                                &exe,
                                &home,
                                &env_selector,
                                mode,
                                bot_id,
                                bot_name,
                                estimated_chars,
                            )
                        });
                        let stage_res =
                            stage_chat_files_for_orca_detailed(app, label, &home, &id, &inputs);
                        let preloaded = preload_handle.join().unwrap_or_default();
                        (stage_res, preloaded)
                    })
                };
                match files_res {
                    Ok(files) => (id, files, preloaded),
                    Err(StageFilesError::Offline(msg)) => {
                        return enqueue_handoff_response(
                            app,
                            &home,
                            HandoffQueueReason::Offline,
                            room_id,
                            message_ids,
                            bot_id,
                            bot_name,
                            mode,
                            subject,
                            body,
                            &inputs,
                            Some(env_selector),
                            host_name,
                            &id,
                            &[],
                            retry_request_id,
                            conversion_id,
                            explicit_dispatch_id,
                            msg,
                        );
                    }
                    Err(StageFilesError::AttachmentPending(msg)) => {
                        return enqueue_handoff_response(
                            app,
                            &home,
                            HandoffQueueReason::AttachmentPending,
                            room_id,
                            message_ids,
                            bot_id,
                            bot_name,
                            mode,
                            subject,
                            body,
                            &inputs,
                            Some(env_selector),
                            host_name,
                            &id,
                            &[],
                            retry_request_id,
                            conversion_id,
                            explicit_dispatch_id,
                            msg,
                        );
                    }
                    Err(StageFilesError::Permanent(msg)) => {
                        return Err(sanitize_user_error(&msg).into());
                    }
                }
            }
        }
    } else {
        let id = generate_handoff_id()?;
        let estimated_chars = body.chars().count().saturating_add(inputs.len().saturating_mul(140));
        let (files_res, preloaded) = if inputs.is_empty() {
            (Ok(Vec::new()), PreloadedDeliverContext::default())
        } else {
            thread::scope(|scope| {
                let preload_handle = scope.spawn(|| {
                    preload_deliver_context_for_env(
                        &exe,
                        &home,
                        &env_selector,
                        mode,
                        bot_id,
                        bot_name,
                        estimated_chars,
                    )
                });
                let stage_res = stage_chat_files_for_orca_detailed(app, label, &home, &id, &inputs);
                let preloaded = preload_handle.join().unwrap_or_default();
                (stage_res, preloaded)
            })
        };
        match files_res {
            Ok(files) => (id, files, preloaded),
            Err(StageFilesError::Offline(msg)) => {
                return enqueue_handoff_response(
                    app,
                    &home,
                    HandoffQueueReason::Offline,
                    room_id,
                    message_ids,
                    bot_id,
                    bot_name,
                    mode,
                    subject,
                    body,
                    &inputs,
                    Some(env_selector),
                    host_name,
                    &id,
                    &[],
                    retry_request_id,
                    conversion_id,
                    explicit_dispatch_id,
                    msg,
                );
            }
            Err(StageFilesError::AttachmentPending(msg)) => {
                return enqueue_handoff_response(
                    app,
                    &home,
                    HandoffQueueReason::AttachmentPending,
                    room_id,
                    message_ids,
                    bot_id,
                    bot_name,
                    mode,
                    subject,
                    body,
                    &inputs,
                    Some(env_selector),
                    host_name,
                    &id,
                    &[],
                    retry_request_id,
                    conversion_id,
                    explicit_dispatch_id,
                    msg,
                );
            }
            Err(StageFilesError::Permanent(msg)) => {
                return Err(sanitize_user_error(&msg).into());
            }
        }
    };

    let prompt = build_final_prompt(body, &staged, mode == "new_chat");
    let deliver_result = deliver_to_orca_for_env(
        &exe,
        &home,
        &env_selector,
        &DeliverRequest {
            bot_id: bot_id.to_owned(),
            bot_name: bot_name.to_owned(),
            mode: mode.to_owned(),
            subject: subject.to_owned(),
            prompt,
            retry_request_id: retry_request_id.clone(),
        },
        preloaded,
    );

    let mut response = match deliver_result {
        Ok(resp) => resp,
        Err(err) => {
            let err_msg = err.to_string();
            let synthetic = json!({ "ok": false, "error": err_msg });
            let kind = classify_delivery_failure(&synthetic);
            if matches!(kind, DeliveryFailureKind::Offline | DeliveryFailureKind::NetworkRetry) {
                if env_selector != "local" {
                    app.state::<OrcaBotDiscoveryState>()
                        .record_remote_failure(&env_selector);
                }
                let reason = if kind == DeliveryFailureKind::Offline {
                    HandoffQueueReason::Offline
                } else {
                    HandoffQueueReason::NetworkRetry
                };
                return enqueue_handoff_response(
                    app,
                    &home,
                    reason,
                    room_id,
                    message_ids,
                    bot_id,
                    bot_name,
                    mode,
                    subject,
                    body,
                    &inputs,
                    Some(env_selector),
                    host_name,
                    &handoff_id,
                    &staged,
                    retry_request_id,
                    conversion_id,
                    explicit_dispatch_id,
                    err_msg,
                );
            }
            return Err(sanitize_user_error(&err_msg).into());
        }
    };

    if response["ok"].as_bool() == Some(true) {
        if env_selector != "local" {
            app.state::<OrcaBotDiscoveryState>()
                .record_remote_success(&env_selector);
        }
        if !room_id.is_empty() && primary_seq > 0 {
            let profile = app
                .try_state::<super::State>()
                .and_then(|s| s.http_session())
                .map(|s| s.profile);
            let tracked_dispatch_id = explicit_dispatch_id
                .clone()
                .unwrap_or_else(|| handoff_id.clone());
            orca_handoff_tracker::record_handoff(
                app,
                &home,
                NewTrackedHandoff {
                    conversion_id: conversion_id.clone(),
                    dispatch_id: tracked_dispatch_id,
                    room_id: room_id.clone(),
                    seq: primary_seq,
                    bot_id: bot_id.to_owned(),
                    bot_name: Some(bot_name.to_owned()),
                    environment: env_selector.clone(),
                    item_number: explicit_item_number,
                    chat_id: response["chatId"].as_str().map(str::to_owned),
                    subject: Some(subject.to_owned()),
                    target_id: Some(handoff_id.clone()),
                    profile,
                },
            );
        }
        if let Some(obj) = response.as_object_mut() {
            obj.insert("status".to_owned(), json!("sent"));
            obj.insert("targetEnvironment".to_owned(), json!(env_selector));
            obj.insert("handoffId".to_owned(), json!(handoff_id));
            obj.insert(
                "stagedFiles".to_owned(),
                json!(staged
                    .iter()
                    .map(|s| json!({
                        "marker": s.marker,
                        "fileName": s.file_name,
                        "localPath": s.local_path
                    }))
                    .collect::<Vec<_>>()),
            );
        }
        return Ok(response);
    }

    let kind = classify_delivery_failure(&response);
    if matches!(kind, DeliveryFailureKind::Offline | DeliveryFailureKind::NetworkRetry) {
        if env_selector != "local" {
            app.state::<OrcaBotDiscoveryState>()
                .record_remote_failure(&env_selector);
        }
        let reason = if kind == DeliveryFailureKind::Offline {
            HandoffQueueReason::Offline
        } else {
            HandoffQueueReason::NetworkRetry
        };
        let next_retry_id = response["retryRequestId"]
            .as_str()
            .filter(|id| is_valid_uuid(id))
            .map(str::to_owned)
            .or(retry_request_id);
        let note = response["error"]
            .as_str()
            .unwrap_or("投递暂未成功，已转为后台自动重试")
            .to_owned();
        return enqueue_handoff_response(
            app,
            &home,
            reason,
            room_id,
            message_ids,
            bot_id,
            bot_name,
            mode,
            subject,
            body,
            &inputs,
            Some(env_selector),
            host_name,
            &handoff_id,
            &staged,
            next_retry_id,
            conversion_id,
            explicit_dispatch_id,
            note,
        );
    }

    if let Some(obj) = response.as_object_mut() {
        obj.remove("errorCode");
        if let Some(msg) = obj.get("error").and_then(Value::as_str).map(sanitize_user_error) {
            obj.insert("error".to_owned(), json!(msg));
        }
        obj.insert("handoffId".to_owned(), json!(handoff_id));
        obj.insert(
            "stagedFiles".to_owned(),
            json!(staged
                .iter()
                .map(|s| json!({
                    "marker": s.marker,
                    "fileName": s.file_name,
                    "localPath": s.local_path
                }))
                .collect::<Vec<_>>()),
        );
    }
    Ok(response)
}

pub(crate) fn execute_queued_delivery(
    app: &tauri::AppHandle,
    home: &Path,
    record: &QueuedHandoffRecord,
) -> QueuedDeliveryOutcome {
    let env_selector = record
        .target_environment
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("local")
        .to_owned();
    let Some(exe) = resolve_orca_executable(home) else {
        return QueuedDeliveryOutcome::Retryable {
            reason: HandoffQueueReason::Offline,
            handoff_id: record.handoff_id.clone(),
            staged_files: record.staged_files.clone(),
            retry_request_id: record.retry_request_id.clone(),
            message: "未检测到本机 Orca，等待稍后重试".to_owned(),
        };
    };

    let root = handoffs_root(home);
    let handoff_id = record
        .handoff_id
        .as_deref()
        .filter(|id| is_valid_handoff_id(id))
        .map(str::to_owned)
        .or_else(|| generate_handoff_id().ok())
        .unwrap_or_else(|| "wao_queued".to_owned());

    let reused_staged = if !record.staged_files.is_empty() {
        let raw_json = json!(record.staged_files);
        parse_retry_staged_files(&root, &raw_json)
    } else if record.attachments.is_empty() {
        Some(Vec::new())
    } else {
        None
    };

    let staged = match reused_staged {
        Some(files) => files,
        None => {
            let inputs: Vec<StageAttachmentInput> = record
                .attachments
                .iter()
                .map(|att| StageAttachmentInput {
                    marker: att.marker.clone(),
                    file_name: att.file_name.clone(),
                    path: att.path.clone(),
                })
                .collect();
            match stage_chat_files_for_orca_detailed(app, "main", home, &handoff_id, &inputs) {
                Ok(files) => files,
                Err(StageFilesError::Offline(msg)) => {
                    return QueuedDeliveryOutcome::Retryable {
                        reason: HandoffQueueReason::Offline,
                        handoff_id: Some(handoff_id),
                        staged_files: vec![],
                        retry_request_id: record.retry_request_id.clone(),
                        message: sanitize_user_error(&msg),
                    };
                }
                Err(StageFilesError::AttachmentPending(msg)) => {
                    return QueuedDeliveryOutcome::Retryable {
                        reason: HandoffQueueReason::AttachmentPending,
                        handoff_id: Some(handoff_id),
                        staged_files: vec![],
                        retry_request_id: record.retry_request_id.clone(),
                        message: sanitize_user_error(&msg),
                    };
                }
                Err(StageFilesError::Permanent(msg)) => {
                    return QueuedDeliveryOutcome::PermanentFailure {
                        message: sanitize_user_error(&msg),
                    };
                }
            }
        }
    };

    let persisted_staged = to_persisted_staged_files(&staged);
    let prompt = build_final_prompt(&record.body, &staged, record.mode == "new_chat");
    let deliver_res = deliver_to_orca_for_env(
        &exe,
        home,
        &env_selector,
        &DeliverRequest {
            bot_id: record.bot_id.clone(),
            bot_name: record.bot_name.clone(),
            mode: record.mode.clone(),
            subject: record.subject.clone(),
            prompt,
            retry_request_id: record.retry_request_id.clone(),
        },
        PreloadedDeliverContext::default(),
    );

    match deliver_res {
        Ok(resp) if resp["ok"].as_bool() == Some(true) => {
            if env_selector != "local" {
                app.state::<OrcaBotDiscoveryState>()
                    .record_remote_success(&env_selector);
            }
            let (body_room, body_seq) =
                orca_handoff_tracker::extract_room_and_seq_from_handoff_body(&record.body);
            let resolved_room = if !record.room_id.trim().is_empty() {
                record.room_id.trim().to_owned()
            } else {
                body_room.unwrap_or_default()
            };
            let resolved_seq = record
                .message_ids
                .iter()
                .filter_map(|s| s.parse::<u64>().ok())
                .filter(|&n| n > 0)
                .min()
                .or(body_seq)
                .unwrap_or(0);
            if !resolved_room.is_empty() && resolved_seq > 0 {
                let profile = app
                    .try_state::<super::State>()
                    .and_then(|s| s.http_session())
                    .map(|s| s.profile);
                let tracked_dispatch_id = record
                    .dispatch_id
                    .clone()
                    .unwrap_or_else(|| handoff_id.clone());
                orca_handoff_tracker::record_handoff(
                    app,
                    home,
                    NewTrackedHandoff {
                        conversion_id: record.conversion_id.clone(),
                        dispatch_id: tracked_dispatch_id,
                        room_id: resolved_room,
                        seq: resolved_seq,
                        bot_id: record.bot_id.clone(),
                        bot_name: Some(record.bot_name.clone()),
                        environment: env_selector.clone(),
                        item_number: None,
                        chat_id: resp["chatId"].as_str().map(str::to_owned),
                        subject: Some(record.subject.clone()),
                        target_id: Some(handoff_id.clone()),
                        profile,
                    },
                );
            }
            QueuedDeliveryOutcome::Sent
        }
        Ok(resp) => {
            let kind = classify_delivery_failure(&resp);
            let msg = sanitize_user_error(resp["error"].as_str().unwrap_or("投递失败"));
            if matches!(kind, DeliveryFailureKind::Offline | DeliveryFailureKind::NetworkRetry) {
                if env_selector != "local" {
                    app.state::<OrcaBotDiscoveryState>()
                        .record_remote_failure(&env_selector);
                }
                let next_retry_id = resp["retryRequestId"]
                    .as_str()
                    .filter(|id| is_valid_uuid(id))
                    .map(str::to_owned)
                    .or_else(|| record.retry_request_id.clone());
                QueuedDeliveryOutcome::Retryable {
                    reason: if kind == DeliveryFailureKind::Offline {
                        HandoffQueueReason::Offline
                    } else {
                        HandoffQueueReason::NetworkRetry
                    },
                    handoff_id: Some(handoff_id),
                    staged_files: persisted_staged,
                    retry_request_id: next_retry_id,
                    message: msg,
                }
            } else {
                QueuedDeliveryOutcome::PermanentFailure { message: msg }
            }
        }
        Err(err) => {
            let msg = sanitize_user_error(&err.to_string());
            let synthetic = json!({ "ok": false, "error": err.to_string() });
            let kind = classify_delivery_failure(&synthetic);
            if matches!(kind, DeliveryFailureKind::Offline | DeliveryFailureKind::NetworkRetry) {
                if env_selector != "local" {
                    app.state::<OrcaBotDiscoveryState>()
                        .record_remote_failure(&env_selector);
                }
                QueuedDeliveryOutcome::Retryable {
                    reason: if kind == DeliveryFailureKind::Offline {
                        HandoffQueueReason::Offline
                    } else {
                        HandoffQueueReason::NetworkRetry
                    },
                    handoff_id: Some(handoff_id),
                    staged_files: persisted_staged,
                    retry_request_id: record.retry_request_id.clone(),
                    message: msg,
                }
            } else {
                QueuedDeliveryOutcome::PermanentFailure { message: msg }
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct OpenBotTarget {
    pub(crate) bot_id: Option<String>,
    pub(crate) bot_name: Option<String>,
    pub(crate) chat_id: Option<String>,
    pub(crate) environment: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum OpenBotOutcome {
    OpenedChat { bot_name: String, chat_id: String },
    FallbackDeepLink { bot_id: String },
}

pub(crate) fn select_preferred_chat_id(chats: &[Value]) -> Option<String> {
    let mut best_open_home: Option<(u64, String)> = None;
    let mut best_open: Option<(u64, String)> = None;
    let mut best_closed_home: Option<(u64, String)> = None;
    let mut best_closed: Option<(u64, String)> = None;

    for chat in chats {
        let Some(id) = chat["id"].as_str().and_then(normalize_chat_id) else {
            continue;
        };
        let is_home = chat["home"].as_bool().unwrap_or(false);
        let is_closed = chat["closed"].as_bool().unwrap_or(false);
        let activity = chat["lastActivityAt"].as_u64().unwrap_or(0);
        let slot = match (is_closed, is_home) {
            (false, true) => &mut best_open_home,
            (false, false) => &mut best_open,
            (true, true) => &mut best_closed_home,
            (true, false) => &mut best_closed,
        };
        if slot.as_ref().is_none_or(|(best_ts, _)| activity > *best_ts) {
            *slot = Some((activity, id));
        }
    }

    best_open_home
        .or(best_open)
        .or(best_closed_home)
        .or(best_closed)
        .map(|(_, id)| id)
}

pub(crate) fn match_bot_from_list(
    bots: &[Value],
    bot_id: Option<&str>,
    bot_name: Option<&str>,
) -> Option<(String, String)> {
    match_bot_entry_from_list(bots, bot_id, bot_name).map(|(id, name, _)| (id, name))
}

fn match_bot_entry_from_list(
    bots: &[Value],
    bot_id: Option<&str>,
    bot_name: Option<&str>,
) -> Option<(String, String, Option<String>)> {
    let valid_bots: Vec<(&str, &str, &Value)> = bots
        .iter()
        .filter_map(|bot| {
            let id = bot["id"].as_str()?.trim();
            let name = bot["name"].as_str()?.trim();
            (is_valid_bot_id(id) && is_valid_bot_name(name)).then_some((id, name, bot))
        })
        .collect();

    let to_tuple = |(id, name, bot): &(&str, &str, &Value)| {
        let remote_env = extract_bot_remote_server(bot).map(|(sel, _)| sel);
        ((*id).to_owned(), (*name).to_owned(), remote_env)
    };

    if let Some(target_id) = bot_id {
        if let Some(found) = valid_bots.iter().find(|(id, _, _)| *id == target_id) {
            return Some(to_tuple(found));
        }
    }
    if let Some(target_name) = bot_name {
        if let Some(found) = valid_bots.iter().find(|(_, name, _)| *name == target_name) {
            return Some(to_tuple(found));
        }
        let target_lower = target_name.to_lowercase();
        if let Some(found) = valid_bots
            .iter()
            .find(|(_, name, _)| name.to_lowercase() == target_lower)
        {
            return Some(to_tuple(found));
        }
        if target_name.chars().count() >= 12 {
            let prefix_matches: Vec<&(&str, &str, &Value)> = valid_bots
                .iter()
                .filter(|(_, name, _)| name.starts_with(target_name))
                .collect();
            if prefix_matches.len() == 1 {
                return Some(to_tuple(prefix_matches[0]));
            }
        }
    }
    None
}

pub(crate) fn parse_open_bot_target(args: &Value) -> Result<OpenBotTarget> {
    let raw_bot_id = args["botId"].as_str().map(str::trim).unwrap_or("");
    let bot_id = if raw_bot_id.is_empty() {
        None
    } else if is_valid_bot_id(raw_bot_id) {
        Some(raw_bot_id.to_owned())
    } else {
        return Err("Orca Bot 标识无效".into());
    };

    let raw_bot_name = args["botName"].as_str().map(str::trim).unwrap_or("");
    let bot_name = if raw_bot_name.is_empty() {
        None
    } else if is_valid_bot_name(raw_bot_name) {
        Some(raw_bot_name.to_owned())
    } else {
        return Err("Orca Bot 名称无效".into());
    };

    let raw_chat_id = args["chatId"].as_str().map(str::trim).unwrap_or("");
    let chat_id = if raw_chat_id.is_empty() {
        None
    } else if let Some(cid) = normalize_chat_id(raw_chat_id) {
        Some(cid)
    } else {
        return Err("Orca 会话标识无效".into());
    };

    let raw_env = args["environment"].as_str().map(str::trim).unwrap_or("");
    let environment = if raw_env.is_empty() {
        "local".to_owned()
    } else if is_valid_environment(raw_env) {
        raw_env.to_owned()
    } else {
        return Err("Orca 环境标识无效".into());
    };

    if bot_id.is_none() && bot_name.is_none() {
        return Err("缺少目标 Orca 机器人信息".into());
    }

    Ok(OpenBotTarget {
        bot_id,
        bot_name,
        chat_id,
        environment,
    })
}

fn extract_cli_error_message(out: &CommandOutput, fallback: &str) -> String {
    if let Ok(parsed) = serde_json::from_str::<Value>(&out.stdout) {
        if let Some(msg) = parsed["error"]["message"]
            .as_str()
            .or_else(|| parsed["result"]["message"].as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return msg.chars().take(240).collect();
        }
    }
    let stderr = out.stderr.trim();
    if !stderr.is_empty() {
        return stderr.chars().take(240).collect();
    }
    fallback.to_owned()
}

fn cli_run_error_message(err: RunError, timeout_msg: &str) -> String {
    match err {
        RunError::Timeout => timeout_msg.to_owned(),
        RunError::Spawn(msg) => msg,
    }
}

fn try_open_bot_chat<F>(
    run_cli: &mut F,
    environment: &str,
    bot_name: &str,
    chat_id: &str,
) -> std::result::Result<(), String>
where
    F: FnMut(&[String], Duration) -> std::result::Result<CommandOutput, RunError>,
{
    let args = vec![
        "bot".to_owned(),
        "chats".to_owned(),
        "open".to_owned(),
        chat_id.to_owned(),
        "--environment".to_owned(),
        environment.to_owned(),
        "--bot".to_owned(),
        bot_name.to_owned(),
        "--focus".to_owned(),
        "--json".to_owned(),
    ];
    let out = run_cli(&args, OPEN_TIMEOUT)
        .map_err(|err| cli_run_error_message(err, "打开 Orca 对话超时，请确认 Orca 正在运行。"))?;
    if out.success {
        let parsed = serde_json::from_str::<Value>(&out.stdout).ok();
        if parsed.as_ref().and_then(|v| v["ok"].as_bool()) != Some(false) {
            return Ok(());
        }
    }
    Err(extract_cli_error_message(
        &out,
        "无法打开目标 Orca 对话，请确认 Orca 正在运行。",
    ))
}

fn fetch_bot_chats_with_runner<F>(
    run_cli: &mut F,
    environment: &str,
    bot_name: &str,
) -> std::result::Result<Vec<Value>, String>
where
    F: FnMut(&[String], Duration) -> std::result::Result<CommandOutput, RunError>,
{
    let args = vec![
        "bot".to_owned(),
        "chats".to_owned(),
        "--environment".to_owned(),
        environment.to_owned(),
        "--bot".to_owned(),
        bot_name.to_owned(),
        "--json".to_owned(),
    ];
    let out = run_cli(&args, DISCOVERY_TIMEOUT)
        .map_err(|err| cli_run_error_message(err, "查询 Orca 机器人对话超时，请确认 Orca 正在运行。"))?;
    let parsed = serde_json::from_str::<Value>(&out.stdout).ok();
    if out.success {
        if let Some(json) = parsed.as_ref() {
            if json["ok"].as_bool() == Some(true) {
                return Ok(json["result"]["chats"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default());
            }
        }
    }
    Err(extract_cli_error_message(
        &out,
        "查询目标 Orca 机器人对话失败，请确认机器人存在且 Orca 正在运行。",
    ))
}

fn list_bots_with_runner<F>(
    run_cli: &mut F,
    environment: &str,
) -> std::result::Result<Vec<Value>, String>
where
    F: FnMut(&[String], Duration) -> std::result::Result<CommandOutput, RunError>,
{
    let args = vec![
        "bot".to_owned(),
        "list".to_owned(),
        "--environment".to_owned(),
        environment.to_owned(),
        "--json".to_owned(),
    ];
    let out = run_cli(&args, DISCOVERY_TIMEOUT)
        .map_err(|err| cli_run_error_message(err, "读取 Orca 机器人列表超时，请确认 Orca 正在运行。"))?;
    let parsed = serde_json::from_str::<Value>(&out.stdout).ok();
    if out.success {
        if let Some(json) = parsed.as_ref() {
            if json["ok"].as_bool() == Some(true) {
                return Ok(json["result"]["bots"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default());
            }
        }
    }
    Err(extract_cli_error_message(
        &out,
        "无法读取 Orca 机器人列表，请确认 Orca 正在运行。",
    ))
}

pub(crate) fn open_bot_chat_with_runner<F>(
    target: &OpenBotTarget,
    mut run_cli: F,
) -> Result<OpenBotOutcome>
where
    F: FnMut(&[String], Duration) -> std::result::Result<CommandOutput, RunError>,
{
    let mut resolved_id = target.bot_id.clone();
    let mut resolved_name = target.bot_name.clone();
    let mut cached_bots: Option<Vec<Value>> = None;

    if resolved_name.is_none() {
        let bots = list_bots_with_runner(&mut run_cli, &target.environment)?;
        let matched = match_bot_entry_from_list(&bots, resolved_id.as_deref(), None);
        cached_bots = Some(bots);
        if let Some((id, name, remote_env)) = matched {
            resolved_id = Some(id.clone());
            resolved_name = Some(name.clone());
            if target.environment == "local" {
                if let Some(env_sel) = remote_env {
                    if let Some(cid) = target.chat_id.as_deref() {
                        if try_open_bot_chat(&mut run_cli, &env_sel, &name, cid).is_ok() {
                            return Ok(OpenBotOutcome::OpenedChat {
                                bot_name: name,
                                chat_id: cid.to_owned(),
                            });
                        }
                    }
                    return Ok(OpenBotOutcome::FallbackDeepLink { bot_id: id });
                }
            }
        } else {
            return Err("未在 Orca 中找到对应机器人，可能已被删除或尚未启动。".into());
        }
    }

    let mut current_name = resolved_name
        .clone()
        .ok_or("缺少目标 Orca 机器人名称")?;

    if let Some(cid) = target.chat_id.as_deref() {
        if try_open_bot_chat(&mut run_cli, &target.environment, &current_name, cid).is_ok() {
            return Ok(OpenBotOutcome::OpenedChat {
                bot_name: current_name,
                chat_id: cid.to_owned(),
            });
        }
    }

    let chats = match fetch_bot_chats_with_runner(&mut run_cli, &target.environment, &current_name) {
        Ok(chats) => chats,
        Err(first_err) => {
            let bots = match cached_bots.take() {
                Some(bots) => bots,
                None => match list_bots_with_runner(&mut run_cli, &target.environment) {
                    Ok(bots) => bots,
                    Err(_) => return Err(first_err.into()),
                },
            };
            let Some((matched_id, matched_name, remote_env)) =
                match_bot_entry_from_list(&bots, resolved_id.as_deref(), Some(&current_name))
            else {
                return Err(format!("未在 Orca 中找到机器人「{current_name}」，请确认该机器人存在。").into());
            };
            if target.environment == "local" {
                if let Some(env_sel) = remote_env {
                    if let Some(cid) = target.chat_id.as_deref() {
                        if try_open_bot_chat(&mut run_cli, &env_sel, &matched_name, cid).is_ok() {
                            return Ok(OpenBotOutcome::OpenedChat {
                                bot_name: matched_name,
                                chat_id: cid.to_owned(),
                            });
                        }
                    }
                    return Ok(OpenBotOutcome::FallbackDeepLink { bot_id: matched_id });
                }
            }
            resolved_id = Some(matched_id);
            if matched_name != current_name {
                current_name = matched_name;
                if let Some(cid) = target.chat_id.as_deref() {
                    if try_open_bot_chat(&mut run_cli, &target.environment, &current_name, cid)
                        .is_ok()
                    {
                        return Ok(OpenBotOutcome::OpenedChat {
                            bot_name: current_name,
                            chat_id: cid.to_owned(),
                        });
                    }
                }
                fetch_bot_chats_with_runner(&mut run_cli, &target.environment, &current_name)
                    .map_err(|err| err)?
            } else {
                return Err(first_err.into());
            }
        }
    };

    if let Some(cid) = select_preferred_chat_id(&chats) {
        try_open_bot_chat(&mut run_cli, &target.environment, &current_name, &cid)?;
        return Ok(OpenBotOutcome::OpenedChat {
            bot_name: current_name,
            chat_id: cid,
        });
    }

    if target.environment == "local" {
        if resolved_id.is_none() {
            let bots = match cached_bots.take() {
                Some(bots) => bots,
                None => list_bots_with_runner(&mut run_cli, &target.environment).unwrap_or_default(),
            };
            if let Some((matched_id, _)) =
                match_bot_from_list(&bots, None, Some(&current_name))
            {
                resolved_id = Some(matched_id);
            }
        }
        if let Some(id) = resolved_id {
            return Ok(OpenBotOutcome::FallbackDeepLink { bot_id: id });
        }
    }

    Err(format!("机器人「{current_name}」暂无可打开的对话。").into())
}

fn activate_orca_app() -> Result<()> {
    let status = Command::new("/usr/bin/open")
        .args(["-a", "Orca"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|_| "无法启动 Orca 应用")?;
    if !status.success() {
        return Err("启动 Orca 失败，请确认已安装 Orca。".into());
    }
    Ok(())
}

pub(crate) fn open_bot(app: &tauri::AppHandle, args: &Value) -> Result<Value> {
    if args["launchOnly"] == true {
        activate_orca_app()?;
        return Ok(json!(true));
    }

    let bot_item = match args.get("botItem") {
        None | Some(Value::Null) => None,
        Some(value) => {
            let num = value.as_u64().ok_or("Orca 待决定编号无效")?;
            if !is_valid_bot_item(num) {
                return Err("Orca 待决定编号无效".into());
            }
            Some(num)
        }
    };
    if bot_item.is_some() {
        let bot_id = args["botId"].as_str().unwrap_or("").trim();
        if !is_valid_bot_id(bot_id) {
            return Err("Orca Bot 标识无效".into());
        }
        let env = args["environment"].as_str().map(str::trim).filter(|s| !s.is_empty());
        open_bot_item_in_env(app, bot_id, bot_item, env)?;
        return Ok(json!(true));
    }

    let target = parse_open_bot_target(args)?;
    let home = app.path().home_dir()?;
    let exe = resolve_orca_executable(&home)
        .ok_or("未检测到本机 Orca，请先安装官方 Orca 桌面端。")?;

    match open_bot_chat_with_runner(&target, |cli_args, timeout| {
        run_orca_command(&exe, &home, cli_args, timeout)
    })? {
        OpenBotOutcome::OpenedChat { .. } => {
            activate_orca_app()?;
            super::orca_monitor::record_pending_return(
                app,
                Some(&target.environment),
                target.bot_id.as_deref(),
                None,
            );
            Ok(json!(true))
        }
        OpenBotOutcome::FallbackDeepLink { bot_id } => {
            open_bot_item_in_env(app, &bot_id, None, Some(&target.environment))?;
            Ok(json!(true))
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct OpenWorkerTarget {
    pub(crate) dispatch_id: Option<String>,
    pub(crate) chat_id: Option<String>,
    pub(crate) worktree: Option<String>,
    pub(crate) bot_id: Option<String>,
    pub(crate) environment: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum OpenWorkerOutcome {
    OpenedChat { bot_name: String, chat_id: String },
    OpenedWorktree { selector: String },
    FallbackDeepLink { bot_id: String },
}

fn is_valid_dispatch_id(raw: &str) -> bool {
    !raw.is_empty()
        && !raw.starts_with('-')
        && raw.len() <= 128
        && raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-' || b == b':')
}

fn is_valid_worktree_input(raw: &str) -> bool {
    !raw.is_empty()
        && !raw.starts_with('-')
        && raw.chars().count() <= 256
        && !raw.chars().any(char::is_control)
}

pub(crate) fn normalize_worktree_selector(raw: &str) -> String {
    let trimmed = raw.trim();
    for prefix in [
        "identity:",
        "id:",
        "folder:",
        "name:",
        "branch:",
        "issue:",
        "path:",
    ] {
        if trimmed.starts_with(prefix) {
            return trimmed.to_owned();
        }
    }
    if trimmed.contains("::") {
        return format!("id:{trimmed}");
    }
    if trimmed.starts_with('/') {
        return format!("path:{trimmed}");
    }
    if let Some(last) = trimmed
        .rsplit('/')
        .map(str::trim)
        .find(|s| !s.is_empty())
    {
        if trimmed.contains('/') {
            return format!("name:{last}");
        }
    }
    format!("name:{trimmed}")
}

pub(crate) fn parse_open_worker_target(args: &Value) -> Result<OpenWorkerTarget> {
    let raw_dispatch = args["dispatchId"].as_str().map(str::trim).unwrap_or("");
    let dispatch_id = if raw_dispatch.is_empty() {
        None
    } else if is_valid_dispatch_id(raw_dispatch) {
        Some(raw_dispatch.to_owned())
    } else {
        return Err("Worker dispatchId 无效".into());
    };

    let raw_chat = args["chatId"].as_str().map(str::trim).unwrap_or("");
    let chat_id = if raw_chat.is_empty() {
        None
    } else if let Some(cid) = normalize_chat_id(raw_chat) {
        Some(cid)
    } else {
        return Err("Orca 会话标识无效".into());
    };

    let raw_wt = args["worktree"].as_str().map(str::trim).unwrap_or("");
    let worktree = if raw_wt.is_empty() {
        None
    } else if is_valid_worktree_input(raw_wt) {
        Some(raw_wt.to_owned())
    } else {
        return Err("Worker worktree 标识无效".into());
    };

    let raw_bot_id = args["botId"].as_str().map(str::trim).unwrap_or("");
    let bot_id = if raw_bot_id.is_empty() {
        None
    } else if is_valid_bot_id(raw_bot_id) {
        Some(raw_bot_id.to_owned())
    } else {
        return Err("Orca Bot 标识无效".into());
    };

    let raw_env = args["environment"].as_str().map(str::trim).unwrap_or("");
    let environment = if raw_env.is_empty() {
        "local".to_owned()
    } else if is_valid_environment(raw_env) {
        raw_env.to_owned()
    } else {
        return Err("Orca 环境标识无效".into());
    };

    if chat_id.is_none() && worktree.is_none() && bot_id.is_none() {
        return Err("缺少目标 Worker 标识信息".into());
    }

    Ok(OpenWorkerTarget {
        dispatch_id,
        chat_id,
        worktree,
        bot_id,
        environment,
    })
}

fn try_activate_worktree<F>(
    run_cli: &mut F,
    environment: &str,
    selector: &str,
) -> std::result::Result<(), String>
where
    F: FnMut(&[String], Duration) -> std::result::Result<CommandOutput, RunError>,
{
    let activate_args = vec![
        "worktree".to_owned(),
        "activate".to_owned(),
        "--worktree".to_owned(),
        selector.to_owned(),
        "--environment".to_owned(),
        environment.to_owned(),
        "--json".to_owned(),
    ];
    let out = run_cli(&activate_args, OPEN_TIMEOUT)
        .map_err(|err| cli_run_error_message(err, "打开 Orca 工作区超时，请确认 Orca 正在运行。"))?;
    if out.success {
        let parsed = serde_json::from_str::<Value>(&out.stdout).ok();
        if parsed.as_ref().and_then(|v| v["ok"].as_bool()) != Some(false) {
            return Ok(());
        }
    }
    if environment == "local" {
        let open_args = vec![
            "open".to_owned(),
            "--new-window".to_owned(),
            "--worktree".to_owned(),
            selector.to_owned(),
            "--json".to_owned(),
        ];
        if let Ok(open_out) = run_cli(&open_args, OPEN_TIMEOUT) {
            if open_out.success {
                let parsed = serde_json::from_str::<Value>(&open_out.stdout).ok();
                if parsed.as_ref().and_then(|v| v["ok"].as_bool()) != Some(false) {
                    return Ok(());
                }
            }
        }
    }
    Err(extract_cli_error_message(
        &out,
        "无法打开目标 Worker 工作区，请确认 Orca 正在运行。",
    ))
}

pub(crate) fn open_worker_with_runner<F>(
    target: &OpenWorkerTarget,
    mut run_cli: F,
) -> Result<OpenWorkerOutcome>
where
    F: FnMut(&[String], Duration) -> std::result::Result<CommandOutput, RunError>,
{
    // 1. Prefer direct bot chat focus when both botId and chatId are available.
    if let (Some(bot_id), Some(chat_id)) = (target.bot_id.as_deref(), target.chat_id.as_deref()) {
        let bot_target = OpenBotTarget {
            bot_id: Some(bot_id.to_owned()),
            bot_name: None,
            chat_id: Some(chat_id.to_owned()),
            environment: target.environment.clone(),
        };
        if let Ok(OpenBotOutcome::OpenedChat { bot_name, chat_id }) =
            open_bot_chat_with_runner(&bot_target, &mut run_cli)
        {
            return Ok(OpenWorkerOutcome::OpenedChat { bot_name, chat_id });
        }
    }

    // 2. Otherwise activate the worker worktree directly.
    let mut last_wt_err = None;
    if let Some(wt) = target.worktree.as_deref() {
        let selector = normalize_worktree_selector(wt);
        match try_activate_worktree(&mut run_cli, &target.environment, &selector) {
            Ok(()) => return Ok(OpenWorkerOutcome::OpenedWorktree { selector }),
            Err(err) => last_wt_err = Some(err),
        }
    }

    // 3. Fallback to owning bot chat / deep link when botId is present.
    if let Some(bot_id) = target.bot_id.as_deref() {
        let bot_target = OpenBotTarget {
            bot_id: Some(bot_id.to_owned()),
            bot_name: None,
            chat_id: target.chat_id.clone(),
            environment: target.environment.clone(),
        };
        return match open_bot_chat_with_runner(&bot_target, &mut run_cli)? {
            OpenBotOutcome::OpenedChat { bot_name, chat_id } => {
                Ok(OpenWorkerOutcome::OpenedChat { bot_name, chat_id })
            }
            OpenBotOutcome::FallbackDeepLink { bot_id } => {
                Ok(OpenWorkerOutcome::FallbackDeepLink { bot_id })
            }
        };
    }

    Err(last_wt_err
        .unwrap_or_else(|| "无法打开目标 Worker，请确认 Orca 正在运行。".to_owned())
        .into())
}

pub(crate) fn open_worker(app: &tauri::AppHandle, args: &Value) -> Result<Value> {
    let target = parse_open_worker_target(args)?;
    let home = app.path().home_dir()?;
    let exe = resolve_orca_executable(&home)
        .ok_or("未检测到本机 Orca，请先安装官方 Orca 桌面端。")?;

    match open_worker_with_runner(&target, |cli_args, timeout| {
        run_orca_command(&exe, &home, cli_args, timeout)
    })? {
        OpenWorkerOutcome::OpenedChat { .. } | OpenWorkerOutcome::OpenedWorktree { .. } => {
            activate_orca_app()?;
            super::orca_monitor::record_pending_return(
                app,
                Some(&target.environment),
                target.bot_id.as_deref(),
                None,
            );
            Ok(json!(true))
        }
        OpenWorkerOutcome::FallbackDeepLink { bot_id } => {
            open_bot_item_in_env(app, &bot_id, None, Some(&target.environment))?;
            Ok(json!(true))
        }
    }
}

#[tauri::command]
pub(super) fn orca_open_worker(
    app: tauri::AppHandle,
    request: Value,
) -> std::result::Result<bool, String> {
    open_worker(&app, &request)
        .map(|v| v.as_bool().unwrap_or(true))
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_executable(path: &Path) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, b"#!/bin/sh\nexit 0\n").unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    }

    #[test]
    fn resolve_orca_executable_prefers_override_and_fallback_order() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let override_bin = dir.path().join("override/orca");
        let app_bin = dir.path().join("app/orca");
        let local_bin = home.join(".local/bin/orca");
        let path_dir = dir.path().join("pathbin");
        let path_bin = path_dir.join("orca");

        make_executable(&app_bin);
        make_executable(&local_bin);
        make_executable(&path_bin);
        make_executable(&override_bin);

        // 1. Explicit env override wins.
        let got = resolve_orca_executable_with(
            &home,
            Some(override_bin.as_os_str()),
            Some(path_dir.as_os_str()),
            std::slice::from_ref(&app_bin),
        );
        assert_eq!(got.as_deref(), Some(override_bin.as_path()));

        // 2. App/system candidates win over ~/.local/bin and PATH.
        let got = resolve_orca_executable_with(
            &home,
            None,
            Some(path_dir.as_os_str()),
            std::slice::from_ref(&app_bin),
        );
        assert_eq!(got.as_deref(), Some(app_bin.as_path()));

        // 3. ~/.local/bin wins over PATH.
        let got = resolve_orca_executable_with(&home, None, Some(path_dir.as_os_str()), &[]);
        assert_eq!(got.as_deref(), Some(local_bin.as_path()));

        // 4. PATH fallback works when nothing else exists.
        let empty_home = dir.path().join("empty-home");
        let got =
            resolve_orca_executable_with(&empty_home, None, Some(path_dir.as_os_str()), &[]);
        assert_eq!(got.as_deref(), Some(path_bin.as_path()));
    }

    #[test]
    fn clean_env_strips_all_orca_vars_and_keeps_allowlist() {
        let home = Path::new("/tmp/fictional-home");
        let inherited = vec![
            (OsString::from("ORCA_CLI_COMMAND"), OsString::from("/fake/orca")),
            (OsString::from("ORCA_SESSION_ID"), OsString::from("sess-123")),
            (OsString::from("ORCA_TERMINAL_HANDLE"), OsString::from("term_123")),
            (OsString::from("ORCA_ENVIRONMENT"), OsString::from("remote")),
            (OsString::from("ORCA_PAIRING_CODE"), OsString::from("secret")),
            (OsString::from("AWS_SECRET_ACCESS_KEY"), OsString::from("should-drop")),
            (OsString::from("HTTPS_PROXY"), OsString::from("http://127.0.0.1:7890")),
            (OsString::from("USER"), OsString::from("tester")),
        ];
        let cleaned = build_clean_env(home, inherited);
        let keys: Vec<&str> = cleaned.iter().filter_map(|(k, _)| k.to_str()).collect();
        for forbidden in [
            "ORCA_CLI_COMMAND",
            "ORCA_SESSION_ID",
            "ORCA_TERMINAL_HANDLE",
            "ORCA_ENVIRONMENT",
            "ORCA_PAIRING_CODE",
            "AWS_SECRET_ACCESS_KEY",
        ] {
            assert!(!keys.contains(&forbidden), "expected {forbidden} to be stripped");
        }
        assert!(keys.contains(&"HOME"));
        assert!(keys.contains(&"PATH"));
        assert!(keys.contains(&"HTTPS_PROXY"));
        assert!(keys.contains(&"USER"));
        let path_val = cleaned
            .iter()
            .find(|(k, _)| k == "PATH")
            .unwrap()
            .1
            .to_string_lossy();
        assert!(path_val.contains("/usr/local/bin"));
        assert!(path_val.contains("/opt/homebrew/bin"));
    }

    #[test]
    fn sanitize_filename_removes_unsafe_chars_and_preserves_extension() {
        assert_eq!(sanitize_filename("../../a:b?.png", 1), "a_b_.png");
        assert_eq!(sanitize_filename("  ...  ", 3), "attachment-3");
        assert_eq!(sanitize_filename("shot\u{0000}1.jpg", 2), "shot_1.jpg");
        let long = format!("{}.webp", "a".repeat(180));
        let sanitized = sanitize_filename(&long, 1);
        assert!(sanitized.ends_with(".webp"));
        assert!(sanitized.chars().count() <= 120);
    }

    #[test]
    fn cleanup_old_handoff_dirs_removes_expired_and_keeps_recent() {
        let dir = tempfile::tempdir().unwrap();
        let old_dir = dir.path().join("wao_old");
        let fresh_dir = dir.path().join("wao_fresh");
        fs::create_dir_all(&old_dir).unwrap();
        fs::create_dir_all(&fresh_dir).unwrap();
        fs::write(old_dir.join("01-demo.png"), b"old").unwrap();
        fs::write(fresh_dir.join("01-demo.png"), b"fresh").unwrap();

        // Set old_dir mtime to 10 days ago using macOS touch.
        let status = Command::new("/usr/bin/touch")
            .args(["-t", "202001010000"])
            .arg(&old_dir)
            .status()
            .unwrap();
        assert!(status.success());

        cleanup_old_handoff_dirs(dir.path(), SystemTime::now(), STAGING_RETENTION);
        assert!(!old_dir.exists());
        assert!(fresh_dir.exists());
    }

    #[test]
    fn validates_bot_id_and_chat_id_strictly() {
        assert!(is_valid_bot_id("6e606fbf-8f4d-4d3b-8aa2-d937c012bc07"));
        assert!(is_valid_bot_id("bot_alpha-1"));
        assert!(!is_valid_bot_id(""));
        assert!(!is_valid_bot_id("access-request"));
        assert!(!is_valid_bot_id("../evil"));
        assert!(!is_valid_bot_id("bot?x=1"));
        assert!(!is_valid_bot_id("bot with space"));
        assert!(!is_valid_bot_id(&"a".repeat(129)));

        assert!(!is_valid_bot_item(0));
        assert!(is_valid_bot_item(1));
        assert!(is_valid_bot_item(9_999_999_999));
        assert!(!is_valid_bot_item(10_000_000_000));

        assert_eq!(
            build_bot_deep_link("bot_alpha-1", None).unwrap(),
            "orca://bot/bot_alpha-1"
        );
        assert_eq!(
            build_bot_deep_link("bot_alpha-1", Some(42)).unwrap(),
            "orca://bot/bot_alpha-1?botItem=42"
        );
        assert!(build_bot_deep_link("access-request", Some(1)).is_err());
        assert!(build_bot_deep_link("bot_alpha-1", Some(0)).is_err());
        assert!(build_bot_deep_link("bot_alpha-1", Some(10_000_000_000)).is_err());

        assert_eq!(
            normalize_chat_id("chat:orca_session_id:640f5d34-70da-42ad-9ddb-f0c4e1d61911"),
            Some("640f5d34-70da-42ad-9ddb-f0c4e1d61911".to_owned())
        );
        assert_eq!(
            normalize_chat_id("640f5d34-70da-42ad-9ddb-f0c4e1d61911"),
            Some("640f5d34-70da-42ad-9ddb-f0c4e1d61911".to_owned())
        );
        assert_eq!(normalize_chat_id("bad/chat"), None);

        assert!(is_valid_uuid("640f5d34-70da-42ad-9ddb-f0c4e1d61911"));
        assert!(!is_valid_uuid("not-a-uuid"));
        assert!(is_valid_handoff_id("wao_0123456789abcdef0123456789abcdef"));
        assert!(!is_valid_handoff_id(&"a".repeat(65)));
    }

    #[test]
    fn global_shortcut_parses_cmd_shift_slash() {
        use std::str::FromStr;
        use tauri_plugin_global_shortcut::{Code, Modifiers, Shortcut};

        let shortcut = Shortcut::from_str("CommandOrControl+Shift+Slash")
            .expect("CommandOrControl+Shift+Slash should parse");
        assert_eq!(shortcut.key, Code::Slash);
        #[cfg(target_os = "macos")]
        assert_eq!(shortcut.mods, Modifiers::SUPER | Modifiers::SHIFT);
        #[cfg(not(target_os = "macos"))]
        assert_eq!(shortcut.mods, Modifiers::CONTROL | Modifiers::SHIFT);
    }

    #[test]
    fn builds_orchestration_args_for_new_chat_and_extracts_chat_id() {
        let new_chat = build_orchestration_send_args(
            "bot_1",
            "需求标题",
            "/tmp/body.txt",
            "new_chat",
            None,
        );
        let chat_pos = new_chat.iter().position(|a| a == "--chat").unwrap();
        assert_eq!(new_chat[chat_pos + 1], "new");

        let parsed = json!({
            "ok": true,
            "result": { "chatId": "orca_session_id:640f5d34-70da-42ad-9ddb-f0c4e1d61911" }
        });
        assert_eq!(
            extract_orchestration_chat_id(&parsed).as_deref(),
            Some("640f5d34-70da-42ad-9ddb-f0c4e1d61911")
        );
    }

    #[test]
    fn build_final_prompt_formats_attachments_and_one_way_note() {
        let staged = vec![StagedAttachment {
            marker: "[图1]".to_owned(),
            file_name: "demo.png".to_owned(),
            local_path: "/tmp/demo/01-demo.png".to_owned(),
        }];
        let home_prompt = build_final_prompt("需求正文", &staged, false);
        assert!(home_prompt.contains("[图1] demo.png：`/tmp/demo/01-demo.png`"));
        assert!(!home_prompt.contains(ONE_WAY_NOTE));

        let new_chat_prompt = build_final_prompt("需求正文", &staged, true);
        assert!(new_chat_prompt.contains(ONE_WAY_NOTE));
    }

    #[test]
    fn parse_open_bot_target_validates_and_blocks_flag_or_path_injection() {
        let valid = parse_open_bot_target(&json!({
            "botId": "bot_alpha-1",
            "botName": "WAO负责人",
            "chatId": "chat:orca_session_id:640f5d34-70da-42ad-9ddb-f0c4e1d61911",
            "environment": "relayed-wsl:home-mac"
        }))
        .unwrap();
        assert_eq!(valid.bot_id.as_deref(), Some("bot_alpha-1"));
        assert_eq!(valid.bot_name.as_deref(), Some("WAO负责人"));
        assert_eq!(
            valid.chat_id.as_deref(),
            Some("640f5d34-70da-42ad-9ddb-f0c4e1d61911")
        );
        assert_eq!(valid.environment, "relayed-wsl:home-mac");

        // botName-only is allowed and defaults environment to local.
        let name_only = parse_open_bot_target(&json!({ "botName": "Demo Bot" })).unwrap();
        assert_eq!(name_only.bot_id, None);
        assert_eq!(name_only.bot_name.as_deref(), Some("Demo Bot"));
        assert_eq!(name_only.environment, "local");

        // Missing both botId and botName is rejected.
        assert!(parse_open_bot_target(&json!({})).is_err());

        // Injection attempts are rejected.
        assert!(parse_open_bot_target(&json!({ "botName": "--evil-flag" })).is_err());
        assert!(parse_open_bot_target(&json!({ "botName": "bot\nrm -rf" })).is_err());
        assert!(parse_open_bot_target(&json!({ "botName": "../escape" })).is_err());
        assert!(parse_open_bot_target(&json!({ "botId": "bad;cmd", "botName": "Demo" })).is_err());
        assert!(parse_open_bot_target(&json!({ "botName": "Demo", "chatId": "../bad" })).is_err());
        assert!(parse_open_bot_target(&json!({ "botName": "Demo", "environment": "--remote" })).is_err());
        assert!(parse_open_bot_target(&json!({ "botName": "Demo", "environment": "bad env" })).is_err());
    }

    #[test]
    fn select_preferred_chat_id_prefers_open_home_then_latest_active() {
        let chats = vec![
            json!({ "id": "chat-closed-home", "home": true, "closed": true, "lastActivityAt": 900 }),
            json!({ "id": "chat-open-recent", "home": false, "closed": false, "lastActivityAt": 500 }),
            json!({ "id": "chat:orca_session_id:chat-open-home", "home": true, "closed": false, "lastActivityAt": 300 }),
        ];
        assert_eq!(
            select_preferred_chat_id(&chats).as_deref(),
            Some("chat-open-home")
        );

        let no_home = vec![
            json!({ "id": "chat-older", "home": false, "closed": false, "lastActivityAt": 100 }),
            json!({ "id": "chat-newer", "home": false, "closed": false, "lastActivityAt": 800 }),
            json!({ "id": "chat-closed", "home": false, "closed": true, "lastActivityAt": 999 }),
        ];
        assert_eq!(
            select_preferred_chat_id(&no_home).as_deref(),
            Some("chat-newer")
        );
    }

    #[test]
    fn open_bot_chat_direct_chat_id_invokes_open_with_focus_and_environment() {
        let target = parse_open_bot_target(&json!({
            "botName": "WAO负责人",
            "chatId": "chat:orca_session_id:chat-123",
            "environment": "mac-studio"
        }))
        .unwrap();

        let mut seen_calls: Vec<Vec<String>> = Vec::new();
        let outcome = open_bot_chat_with_runner(&target, |args, _| {
            seen_calls.push(args.to_vec());
            Ok(CommandOutput {
                success: true,
                stdout: json!({ "ok": true }).to_string(),
                stderr: String::new(),
            })
        })
        .unwrap();

        assert_eq!(
            outcome,
            OpenBotOutcome::OpenedChat {
                bot_name: "WAO负责人".to_owned(),
                chat_id: "chat-123".to_owned(),
            }
        );
        assert_eq!(seen_calls.len(), 1);
        assert_eq!(
            seen_calls[0],
            vec![
                "bot",
                "chats",
                "open",
                "chat-123",
                "--environment",
                "mac-studio",
                "--bot",
                "WAO负责人",
                "--focus",
                "--json"
            ]
        );
    }

    #[test]
    fn open_bot_chat_without_chat_id_looks_up_home_chat_and_opens_it() {
        let target = parse_open_bot_target(&json!({
            "botName": "WAO负责人"
        }))
        .unwrap();

        let mut seen_calls: Vec<Vec<String>> = Vec::new();
        let outcome = open_bot_chat_with_runner(&target, |args, _| {
            seen_calls.push(args.to_vec());
            if args.get(1).map(String::as_str) == Some("chats")
                && args.get(2).map(String::as_str) != Some("open")
            {
                return Ok(CommandOutput {
                    success: true,
                    stdout: json!({
                        "ok": true,
                        "result": {
                            "chats": [
                                { "id": "chat-task-1", "home": false, "closed": false, "lastActivityAt": 500 },
                                { "id": "chat-home-1", "home": true, "closed": false, "lastActivityAt": 200 }
                            ]
                        }
                    })
                    .to_string(),
                    stderr: String::new(),
                });
            }
            Ok(CommandOutput {
                success: true,
                stdout: json!({ "ok": true }).to_string(),
                stderr: String::new(),
            })
        })
        .unwrap();

        assert_eq!(
            outcome,
            OpenBotOutcome::OpenedChat {
                bot_name: "WAO负责人".to_owned(),
                chat_id: "chat-home-1".to_owned(),
            }
        );
        assert_eq!(seen_calls.len(), 2);
        assert_eq!(
            seen_calls[0],
            vec![
                "bot",
                "chats",
                "--environment",
                "local",
                "--bot",
                "WAO负责人",
                "--json"
            ]
        );
        assert_eq!(
            seen_calls[1],
            vec![
                "bot",
                "chats",
                "open",
                "chat-home-1",
                "--environment",
                "local",
                "--bot",
                "WAO负责人",
                "--focus",
                "--json"
            ]
        );
    }

    #[test]
    fn open_bot_chat_returns_friendly_error_when_bot_missing_or_cli_fails() {
        let target = parse_open_bot_target(&json!({
            "botName": "GhostBot"
        }))
        .unwrap();

        let err = open_bot_chat_with_runner(&target, |args, _| {
            if args.get(1).map(String::as_str) == Some("list") {
                return Ok(CommandOutput {
                    success: true,
                    stdout: json!({
                        "ok": true,
                        "result": {
                            "bots": [{ "id": "b1", "name": "WAO负责人" }]
                        }
                    })
                    .to_string(),
                    stderr: String::new(),
                });
            }
            Ok(CommandOutput {
                success: false,
                stdout: json!({ "ok": false, "error": { "message": "bot not found" } }).to_string(),
                stderr: String::new(),
            })
        })
        .unwrap_err();
        assert!(err.to_string().contains("GhostBot"));

        let timeout_err = open_bot_chat_with_runner(&target, |_, _| Err(RunError::Timeout))
            .unwrap_err();
        assert!(timeout_err.to_string().contains("超时"));
    }

    #[test]
    fn read_local_hosted_bot_ids_and_filter_drop_paired_remote_bots() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let local_bot_dir = home.join(".orca/bots/mac-specialist");
        fs::create_dir_all(&local_bot_dir).unwrap();
        fs::write(
            local_bot_dir.join("bot.json"),
            r#"{"id":"mac-local-bot-1","name":"Mac 专员"}"#,
        )
        .unwrap();

        let local_ids = read_local_hosted_bot_ids(home);
        assert!(local_ids.contains("mac-local-bot-1"));
        assert!(!local_ids.contains("97160ca8-79d6-4c27-80e2-3631bf527429"));

        assert!(is_remote_bot_entry(&json!({ "id": "b1", "on": "Home-Win32G" })));
        assert!(is_remote_bot_entry(&json!({ "id": "b1", "onClient": "Windows1" })));
        assert!(is_remote_bot_entry(&json!({ "id": "b1", "host": { "kind": "environment" } })));
        assert!(!is_remote_bot_entry(&json!({ "id": "b1", "host": { "kind": "local" } })));

        let items = vec![
            json!({
                "id": "mac-local-bot-1",
                "name": "Mac 专员",
                "agent": "codex",
                "paused": false,
                "specialty": "负责苹果端打包",
                "chats": { "home": true, "count": 2 }
            }),
            json!({
                "id": "97160ca8-79d6-4c27-80e2-3631bf527429",
                "name": "WAO-研发负责人（24h）",
                "agent": "antigravity",
                "paused": false,
                "specialty": "运行在 Home-Win32G",
                "chats": { "home": true, "count": 1 }
            }),
            json!({
                "id": "mac-local-bot-1",
                "name": "伪装远端副本",
                "on": "Windows1",
                "paused": false
            }),
        ];

        let filtered = filter_local_hosted_bots(&items, &local_ids);
        assert_eq!(filtered.len(), 1);
        assert_eq!(filtered[0]["id"], "mac-local-bot-1");
        assert_eq!(filtered[0]["name"], "Mac 专员");
        assert_eq!(filtered[0]["hasHomeChat"], true);
    }

    #[test]
    #[ignore = "live end-to-end verification against local Orca runtime"]
    fn e2e_live_orca_handoff() {
        let bot_name = std::env::var("WAO_ORCA_E2E_BOT").expect("WAO_ORCA_E2E_BOT required");
        let image_path = std::env::var("WAO_ORCA_E2E_IMAGE").expect("WAO_ORCA_E2E_IMAGE required");
        let file_name = std::env::var("WAO_ORCA_E2E_FILENAME")
            .unwrap_or_else(|_| "screenshot.jpg".to_owned());
        let text = std::env::var("WAO_ORCA_E2E_TEXT").expect("WAO_ORCA_E2E_TEXT required");
        let instruction = std::env::var("WAO_ORCA_E2E_INSTRUCTION").unwrap_or_default();
        let mode = std::env::var("WAO_ORCA_E2E_MODE").unwrap_or_else(|_| "home".to_owned());

        let home = PathBuf::from(std::env::var_os("HOME").expect("HOME required"));
        let status = orca_status_and_bots(&home);
        assert_eq!(status["installed"], true, "Orca not installed: {status}");
        assert_eq!(status["running"], true, "Orca not running: {status}");
        let bot = status["bots"]
            .as_array()
            .expect("bots array")
            .iter()
            .find(|b| b["name"].as_str() == Some(bot_name.as_str()))
            .unwrap_or_else(|| panic!("Bot {bot_name} not found in {status}"))
            .clone();
        let bot_id = bot["id"].as_str().expect("bot id").to_owned();
        let exe = resolve_orca_executable(&home).expect("orca executable");

        let bytes = fs::read(&image_path).expect("read e2e image");
        let handoff_id = generate_handoff_id().expect("handoff id");
        let staged = stage_bytes_into_handoff(
            &handoffs_root(&home),
            &handoff_id,
            vec![(
                StageAttachmentMeta {
                    marker: "[图1]".to_owned(),
                    file_name,
                },
                bytes,
            )],
        )
        .expect("stage image");

        let mut body = String::from("【来自 WAO 聊天需求转交】\n");
        body.push_str("- 模式：本地 CLI 端到端链路验收\n");
        if !instruction.trim().is_empty() {
            body.push_str(&format!("- 补充指令：{}\n", instruction.trim()));
        }
        body.push_str("\n### 聊天原文\n");
        body.push_str(text.trim());
        body.push_str(" [图1]");

        let prompt = build_final_prompt(&body, &staged, mode == "new_chat");
        let receipt = deliver_to_orca(
            &exe,
            &home,
            &DeliverRequest {
                bot_id,
                bot_name: bot_name.clone(),
                mode,
                subject: "WAO 聊天需求端到端验收".to_owned(),
                prompt,
                retry_request_id: None,
            },
        )
        .expect("deliver_to_orca");

        println!("E2E_HANDOFF_ID={handoff_id}");
        println!("E2E_STAGED_PATH={}", staged[0].local_path);
        println!("E2E_RECEIPT={}", serde_json::to_string_pretty(&receipt).unwrap());
        assert_eq!(receipt["ok"], true, "delivery failed: {receipt}");
    }

    fn make_stage_inputs(count: usize) -> Vec<StageAttachmentInput> {
        (1..=count)
            .map(|i| StageAttachmentInput {
                marker: format!("[图{i}]"),
                file_name: format!("shot-{i}.png"),
                path: format!("/api/conversations/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/files/{i}"),
            })
            .collect()
    }

    #[test]
    fn stage_chat_files_supports_60_attachments_with_6_way_concurrency_and_preserves_order() {
        assert_eq!(MAX_ORCA_ATTACHMENTS, 60);
        assert_eq!(MAX_ORCA_ATTACHMENT_BYTES, 20 * 1024 * 1024);
        assert_eq!(MAX_ORCA_TOTAL_ATTACHMENT_BYTES, 200 * 1024 * 1024);
        assert_eq!(ATTACHMENT_DOWNLOAD_CONCURRENCY, 6);

        let dir = tempfile::tempdir().unwrap();
        let inputs = make_stage_inputs(60);
        let active = AtomicUsize::new(0);
        let max_active = AtomicUsize::new(0);

        let staged = stage_chat_files_with_fetcher(
            dir.path(),
            "wao_batch_60",
            &inputs,
            ATTACHMENT_DOWNLOAD_CONCURRENCY,
            MAX_ORCA_ATTACHMENT_BYTES,
            MAX_ORCA_TOTAL_ATTACHMENT_BYTES,
            |att| {
                let current = active.fetch_add(1, Ordering::AcqRel) + 1;
                max_active.fetch_max(current, Ordering::AcqRel);
                let idx = att.path.rsplit('/').next().unwrap().parse::<usize>().unwrap();
                let delay_ms = if idx <= 6 { 20 } else { 8 };
                thread::sleep(Duration::from_millis(delay_ms));
                active.fetch_sub(1, Ordering::AcqRel);
                Ok(format!("PNG-{idx}").into_bytes())
            },
        )
        .expect("60 attachments should stage cleanly");

        let peak = max_active.load(Ordering::Acquire);
        assert!((2..=6).contains(&peak), "expected bounded concurrency in [2,6], got {peak}");
        assert_eq!(staged.len(), 60);
        assert_eq!(staged[0].marker, "[图1]");
        assert_eq!(staged[20].marker, "[图21]");
        assert_eq!(staged[59].marker, "[图60]");
        assert!(staged[0].local_path.ends_with("01-shot-1.png"));
        assert!(staged[59].local_path.ends_with("60-shot-60.png"));

        for (idx, item) in staged.iter().enumerate() {
            let expected_idx = idx + 1;
            assert_eq!(item.marker, format!("[图{expected_idx}]"));
            assert_eq!(item.file_name, format!("shot-{expected_idx}.png"));
            assert!(
                item.local_path
                    .ends_with(&format!("{expected_idx:02}-shot-{expected_idx}.png"))
            );
            assert_eq!(
                fs::read(&item.local_path).unwrap(),
                format!("PNG-{expected_idx}").into_bytes()
            );
        }
    }

    #[test]
    fn stage_chat_files_rejects_over_60_attachments_with_clear_chinese_error() {
        let dir = tempfile::tempdir().unwrap();
        let inputs = make_stage_inputs(61);
        let fetch_calls = AtomicUsize::new(0);

        let err = stage_chat_files_with_fetcher(
            dir.path(),
            "wao_over_60",
            &inputs,
            ATTACHMENT_DOWNLOAD_CONCURRENCY,
            MAX_ORCA_ATTACHMENT_BYTES,
            MAX_ORCA_TOTAL_ATTACHMENT_BYTES,
            |_| {
                fetch_calls.fetch_add(1, Ordering::Relaxed);
                Ok(b"png".to_vec())
            },
        )
        .unwrap_err();
        assert_eq!(err.to_string(), "单次最多附带 60 个图片或文件");
        assert_eq!(fetch_calls.load(Ordering::Relaxed), 0);
        assert!(!dir.path().join("wao_over_60").exists());

        let byte_items: Vec<(StageAttachmentMeta, Vec<u8>)> = (1..=61)
            .map(|i| {
                (
                    StageAttachmentMeta {
                        marker: format!("[图{i}]"),
                        file_name: format!("shot-{i}.png"),
                    },
                    b"png".to_vec(),
                )
            })
            .collect();
        let bytes_err = stage_bytes_into_handoff(dir.path(), "wao_bytes_61", byte_items)
            .unwrap_err();
        assert_eq!(bytes_err.to_string(), "单次最多附带 60 个图片或文件");
        assert!(!dir.path().join("wao_bytes_61").exists());
    }

    #[test]
    fn stage_chat_files_enforces_200_mib_total_size_limit_and_cleans_up() {
        assert_eq!(
            format_total_size_exceeded_error(MAX_ORCA_TOTAL_ATTACHMENT_BYTES),
            "单次附带附件总大小超过 200 MB 上限，已中止发送"
        );

        let dir = tempfile::tempdir().unwrap();
        let inputs = make_stage_inputs(3);
        let fetch_err = stage_chat_files_with_fetcher(
            dir.path(),
            "wao_fetch_over_total",
            &inputs,
            ATTACHMENT_DOWNLOAD_CONCURRENCY,
            MAX_ORCA_ATTACHMENT_BYTES,
            2048,
            |_| Ok(vec![1u8; 1024]),
        )
        .unwrap_err();
        assert!(fetch_err.to_string().contains("单次附带附件总大小超过"));
        assert!(!dir.path().join("wao_fetch_over_total").exists());

        let byte_items: Vec<(StageAttachmentMeta, Vec<u8>)> = (1..=3)
            .map(|i| {
                (
                    StageAttachmentMeta {
                        marker: format!("[图{i}]"),
                        file_name: format!("big-{i}.png"),
                    },
                    vec![2u8; 1024],
                )
            })
            .collect();
        let stage_err = stage_bytes_into_handoff_with_limits(
            dir.path(),
            "wao_stage_over_total",
            byte_items,
            MAX_ORCA_ATTACHMENT_BYTES,
            2048,
        )
        .unwrap_err();
        assert!(stage_err.to_string().contains("单次附带附件总大小超过"));
        assert!(!dir.path().join("wao_stage_over_total").exists());
    }

    #[test]
    fn stage_chat_files_aborts_promptly_on_first_error_without_fetching_remaining() {
        let dir = tempfile::tempdir().unwrap();
        let inputs = make_stage_inputs(20);
        let fetch_calls = AtomicUsize::new(0);

        let err = stage_chat_files_with_fetcher(
            dir.path(),
            "wao_abort_fast",
            &inputs,
            ATTACHMENT_DOWNLOAD_CONCURRENCY,
            MAX_ORCA_ATTACHMENT_BYTES,
            MAX_ORCA_TOTAL_ATTACHMENT_BYTES,
            |att| {
                fetch_calls.fetch_add(1, Ordering::AcqRel);
                let idx = att.path.rsplit('/').next().unwrap().parse::<usize>().unwrap();
                if idx == 1 {
                    return Err("模拟拉图失败".to_owned());
                }
                thread::sleep(Duration::from_millis(30));
                Ok(vec![1u8; 16])
            },
        )
        .unwrap_err();

        assert!(
            err.to_string().contains("未能读取附件「shot-1.png」：模拟拉图失败"),
            "unexpected error: {err}"
        );
        let calls = fetch_calls.load(Ordering::Acquire);
        assert!(
            calls <= ATTACHMENT_DOWNLOAD_CONCURRENCY,
            "expected at most {ATTACHMENT_DOWNLOAD_CONCURRENCY} fetch calls, got {calls}"
        );
        assert!(
            !dir.path().join("wao_abort_fast").exists(),
            "handoff directory must be cleaned on failure"
        );
    }

    #[test]
    fn stage_chat_files_11_attachments_benchmark_6_way_beats_4_way_and_serial_with_full_integrity() {
        let inputs = make_stage_inputs(11);
        let latency = Duration::from_millis(40);
        let run_case = |dir_name: &str, concurrency: usize| {
            let dir = tempfile::tempdir().unwrap();
            let start = Instant::now();
            let staged = stage_chat_files_with_retry_fetcher(
                dir.path(),
                dir_name,
                &inputs,
                concurrency,
                MAX_ORCA_ATTACHMENT_BYTES,
                MAX_ORCA_TOTAL_ATTACHMENT_BYTES,
                0,
                Duration::ZERO,
                |att| {
                    let idx = att.path.rsplit('/').next().unwrap().parse::<usize>().unwrap();
                    thread::sleep(latency);
                    Ok(format!("IMG-DATA-{idx:02}").into_bytes())
                },
            )
            .expect("11 attachments should stage completely");
            let elapsed = start.elapsed();
            assert_eq!(staged.len(), 11);
            for (idx, item) in staged.iter().enumerate() {
                let n = idx + 1;
                assert_eq!(item.marker, format!("[图{n}]"));
                assert_eq!(item.file_name, format!("shot-{n}.png"));
                assert!(item.local_path.ends_with(&format!("{n:02}-shot-{n}.png")));
                assert_eq!(
                    fs::read(&item.local_path).unwrap(),
                    format!("IMG-DATA-{n:02}").into_bytes()
                );
            }
            elapsed
        };

        let serial_ms = run_case("wao_bench_serial", 1).as_millis();
        let four_way_ms = run_case("wao_bench_4way", 4).as_millis();
        let six_way_ms = run_case("wao_bench_6way", ATTACHMENT_DOWNLOAD_CONCURRENCY).as_millis();
        println!(
            "BENCH_11_ATTACHMENTS_40MS: serial={}ms, 4way={}ms, 6way={}ms",
            serial_ms, four_way_ms, six_way_ms
        );
        assert!(
            six_way_ms < serial_ms / 3,
            "expected 6-way ({six_way_ms}ms) << serial ({serial_ms}ms)"
        );
        assert!(
            six_way_ms < four_way_ms,
            "expected 6-way ({six_way_ms}ms) < 4-way ({four_way_ms}ms)"
        );
    }

    #[test]
    fn stage_chat_files_retries_transient_error_and_fails_fast_on_permanent_error() {
        let dir = tempfile::tempdir().unwrap();
        let inputs = make_stage_inputs(11);
        let attempt_5 = AtomicUsize::new(0);

        let staged = stage_chat_files_with_retry_fetcher(
            dir.path(),
            "wao_retry_ok",
            &inputs,
            ATTACHMENT_DOWNLOAD_CONCURRENCY,
            MAX_ORCA_ATTACHMENT_BYTES,
            MAX_ORCA_TOTAL_ATTACHMENT_BYTES,
            1,
            Duration::from_millis(5),
            |att| {
                let idx = att.path.rsplit('/').next().unwrap().parse::<usize>().unwrap();
                if idx == 5 && attempt_5.fetch_add(1, Ordering::AcqRel) == 0 {
                    return Err(web_protocol::ChatFileFetchError::transient("502 bad gateway"));
                }
                Ok(format!("OK-{idx}").into_bytes())
            },
        )
        .expect("transient error on attachment 5 should retry and succeed");
        assert_eq!(attempt_5.load(Ordering::Acquire), 2);
        assert_eq!(staged.len(), 11);
        for (idx, item) in staged.iter().enumerate() {
            let n = idx + 1;
            assert_eq!(item.marker, format!("[图{n}]"));
            assert_eq!(fs::read(&item.local_path).unwrap(), format!("OK-{n}").into_bytes());
        }

        let attempt_3 = AtomicUsize::new(0);
        let err = stage_chat_files_with_retry_fetcher(
            dir.path(),
            "wao_perm_fail",
            &inputs,
            ATTACHMENT_DOWNLOAD_CONCURRENCY,
            MAX_ORCA_ATTACHMENT_BYTES,
            MAX_ORCA_TOTAL_ATTACHMENT_BYTES,
            2,
            Duration::from_millis(5),
            |att| {
                let idx = att.path.rsplit('/').next().unwrap().parse::<usize>().unwrap();
                if idx == 3 {
                    attempt_3.fetch_add(1, Ordering::AcqRel);
                    return Err(web_protocol::ChatFileFetchError::permanent("附件已撤回或访问权限已变化"));
                }
                thread::sleep(Duration::from_millis(20));
                Ok(vec![1u8; 8])
            },
        )
        .unwrap_err();
        assert!(err.to_string().contains("附件已撤回或访问权限已变化"));
        assert_eq!(attempt_3.load(Ordering::Acquire), 1, "permanent error must not retry");
        assert!(!dir.path().join("wao_perm_fail").exists());
    }

    #[test]
    fn deliver_to_orca_with_preloaded_skips_bot_chats_queries() {
        let home_req = DeliverRequest {
            bot_id: "bot_dev_1".to_owned(),
            bot_name: "研发负责人".to_owned(),
            mode: "home".to_owned(),
            subject: "预加载测试".to_owned(),
            prompt: "正文".to_owned(),
            retry_request_id: None,
        };
        let mut home_calls = Vec::new();
        let home_resp = deliver_to_orca_with_options_and_preloaded(
            &home_req,
            3,
            Duration::ZERO,
            PreloadedDeliverContext {
                home_chat_id: Some(Some("preloaded-home-chat".to_owned())),
                before_non_home_chats: None,
            },
            |args, _| {
                home_calls.push(args.to_vec());
                Ok(CommandOutput {
                    success: true,
                    stdout: json!({
                        "ok": true,
                        "result": { "status": "accepted", "receipt": { "requestId": "req-p1", "delivery": "queued" } }
                    })
                    .to_string(),
                    stderr: String::new(),
                })
            },
        )
        .expect("preloaded home delivery should succeed");
        assert_eq!(home_resp["ok"], true);
        assert_eq!(home_resp["chatId"], "preloaded-home-chat");
        assert_eq!(home_calls.len(), 1);
        assert_eq!(home_calls[0][0], "agent");

        let new_req = DeliverRequest {
            bot_id: "bot_dev_1".to_owned(),
            bot_name: "研发负责人".to_owned(),
            mode: "new_chat".to_owned(),
            subject: "新对话预加载".to_owned(),
            prompt: "正文".to_owned(),
            retry_request_id: None,
        };
        let mut before = HashSet::new();
        before.insert("old-non-home".to_owned());
        let mut new_calls = Vec::new();
        let new_resp = deliver_to_orca_with_options_and_preloaded(
            &new_req,
            1,
            Duration::ZERO,
            PreloadedDeliverContext {
                home_chat_id: None,
                before_non_home_chats: Some(before),
            },
            |args, _| {
                new_calls.push(args.to_vec());
                if args.get(1).map(String::as_str) == Some("send") {
                    return Ok(CommandOutput {
                        success: true,
                        stdout: json!({ "ok": true, "result": { "messageId": "msg_preload" } }).to_string(),
                        stderr: String::new(),
                    });
                }
                if args.get(1).map(String::as_str) == Some("inbox") {
                    return Ok(CommandOutput {
                        success: true,
                        stdout: json!({ "ok": true, "result": { "messages": [] } }).to_string(),
                        stderr: String::new(),
                    });
                }
                if args.first().map(String::as_str) == Some("bot") {
                    return Ok(CommandOutput {
                        success: true,
                        stdout: json!({
                            "ok": true,
                            "result": {
                                "chats": [
                                    { "id": "old-non-home", "home": false, "closed": false },
                                    { "id": "brand-new-chat", "home": false, "closed": false }
                                ]
                            }
                        })
                        .to_string(),
                        stderr: String::new(),
                    });
                }
                panic!("unexpected call: {args:?}");
            },
        )
        .expect("preloaded new_chat delivery should succeed");
        assert_eq!(new_resp["ok"], true);
        assert_eq!(new_resp["chatId"], "brand-new-chat");
        assert_eq!(
            new_calls.iter().filter(|c| c.first().map(String::as_str) == Some("bot")).count(),
            1,
            "should skip pre-send bot chats call and only run post-send diff"
        );
    }

    #[test]
    fn deliver_to_orca_falls_back_to_orchestration_body_file_for_long_prompt_and_cleans_temp_file() {
        // 1. 短 prompt 走 home -> bot chats + agent send --text=...
        let short_req = DeliverRequest {
            bot_id: "bot_dev_1".to_owned(),
            bot_name: "研发负责人".to_owned(),
            mode: "home".to_owned(),
            subject: "短消息".to_owned(),
            prompt: "简短需求正文".to_owned(),
            retry_request_id: None,
        };
        let mut short_calls = Vec::new();
        let short_resp = deliver_to_orca_with_runner(&short_req, |args, _| {
            short_calls.push(args.to_vec());
            if args.get(1).map(String::as_str) == Some("chats") {
                return Ok(CommandOutput {
                    success: true,
                    stdout: json!({
                        "ok": true,
                        "result": {
                            "chats": [{ "id": "chat-home-1", "home": true, "closed": false }]
                        }
                    })
                    .to_string(),
                    stderr: String::new(),
                });
            }
            Ok(CommandOutput {
                success: true,
                stdout: json!({
                    "ok": true,
                    "result": { "status": "accepted", "receipt": { "requestId": "req-1", "delivery": "queued" } }
                })
                .to_string(),
                stderr: String::new(),
            })
        })
        .expect("short prompt should succeed");
        assert_eq!(short_resp["ok"], true);
        assert_eq!(short_resp["channel"], "agent_send");
        assert_eq!(short_calls.len(), 2);
        assert!(short_calls[1].iter().any(|a| a == "--text=简短需求正文"));

        // 2. 超长 prompt 跳过 bot chats / agent send，改走 orchestration send --body-file 并在完成后清理临时文件
        let long_prompt = "测".repeat(AGENT_SEND_MAX_PROMPT_CHARS + 1);
        let long_req = DeliverRequest {
            bot_id: "bot_dev_1".to_owned(),
            bot_name: "研发负责人".to_owned(),
            mode: "home".to_owned(),
            subject: "超长消息".to_owned(),
            prompt: long_prompt.clone(),
            retry_request_id: None,
        };
        let mut seen_body_path: Option<PathBuf> = None;
        let mut long_calls = Vec::new();
        let long_resp = deliver_to_orca_with_runner(&long_req, |args, _| {
            long_calls.push(args.to_vec());
            assert_eq!(args.first().map(String::as_str), Some("orchestration"));
            assert_eq!(args.get(1).map(String::as_str), Some("send"));
            assert!(!args.iter().any(|a| a == "--text-file"));
            assert!(!args.iter().any(|a| a == "--chat"));
            let body_pos = args.iter().position(|a| a == "--body-file").unwrap();
            let path = PathBuf::from(&args[body_pos + 1]);
            assert!(path.exists(), "temp body file must exist during CLI invocation");
            let content = fs::read_to_string(&path).unwrap();
            assert!(content.contains(&long_prompt));
            assert!(content.contains(ONE_WAY_NOTE));
            seen_body_path = Some(path);
            Ok(CommandOutput {
                success: true,
                stdout: json!({
                    "ok": true,
                    "result": { "chatId": "chat-home-1", "messageId": "msg-long-1" }
                })
                .to_string(),
                stderr: String::new(),
            })
        })
        .expect("long prompt should fall back to orchestration send");
        assert_eq!(long_resp["ok"], true);
        assert_eq!(long_resp["channel"], "orchestration_send");
        assert_eq!(long_calls.len(), 1);
        let cleaned_path = seen_body_path.expect("expected --body-file path");
        assert!(!cleaned_path.exists(), "temp body file must be removed after send");

        // 3. 超时失败路径同样必须清理临时文件
        let mut timeout_body_path: Option<PathBuf> = None;
        let timeout_resp = deliver_to_orca_with_runner(&long_req, |args, _| {
            let body_pos = args.iter().position(|a| a == "--body-file").unwrap();
            let path = PathBuf::from(&args[body_pos + 1]);
            assert!(path.exists());
            timeout_body_path = Some(path);
            Err(RunError::Timeout)
        })
        .expect("timeout should return structured error response");
        assert_eq!(timeout_resp["ok"], false);
        assert!(
            !timeout_body_path.expect("expected timeout --body-file path").exists(),
            "temp body file must be removed after timeout"
        );
    }

    #[test]
    fn extract_orchestration_chat_id_and_message_id_support_all_compat_fields() {
        let sample_id = "11111111-2222-3333-4444-555555555555";
        let cases = vec![
            json!({ "ok": true, "result": { "chatId": format!("orca_session_id:{sample_id}") } }),
            json!({ "ok": true, "result": { "chat": { "id": format!("chat:{sample_id}") } } }),
            json!({ "ok": true, "result": { "sessionId": sample_id } }),
            json!({ "ok": true, "result": { "orcaSessionId": format!("orca_session_id:{sample_id}") } }),
            json!({ "ok": true, "result": { "conversationId": sample_id } }),
            json!({ "ok": true, "result": { "targetChatId": sample_id } }),
            json!({ "ok": true, "result": { "to": format!("orca_session_id:{sample_id}") } }),
            json!({ "ok": true, "result": { "to_handle": format!("orca_session_id:{sample_id}") } }),
            json!({ "ok": true, "result": { "toHandle": sample_id } }),
            json!({ "ok": true, "result": { "recipient": format!("orca_session_id:{sample_id}") } }),
            json!({ "ok": true, "result": { "message": { "to": format!("orca_session_id:{sample_id}") } } }),
            json!({ "ok": true, "result": { "message": { "to_handle": format!("orca_session_id:{sample_id}") } } }),
            json!({ "ok": true, "result": { "message": { "toHandle": sample_id } } }),
        ];
        for case in cases {
            assert_eq!(
                extract_orchestration_chat_id(&case).as_deref(),
                Some(sample_id),
                "failed to extract from {case}"
            );
        }

        // Reject non-chat handles such as run: / bot:
        assert_eq!(
            extract_orchestration_chat_id(&json!({ "ok": true, "result": { "to_handle": "run:run_demo" } })),
            None
        );
        assert_eq!(
            extract_orchestration_chat_id(&json!({ "ok": true, "result": { "to": "bot:demo_bot" } })),
            None
        );

        assert_eq!(
            extract_orchestration_message_id(&json!({ "ok": true, "result": { "messageId": " msg_demo_001 " } })).as_deref(),
            Some("msg_demo_001")
        );
        assert_eq!(
            extract_orchestration_message_id(&json!({ "ok": true, "result": { "id": "msg_demo_002" } })).as_deref(),
            Some("msg_demo_002")
        );
        assert_eq!(
            extract_orchestration_message_id(&json!({ "ok": true, "result": { "message": { "id": "msg_demo_003" } } })).as_deref(),
            Some("msg_demo_003")
        );
        assert_eq!(
            extract_orchestration_message_id(&json!({ "ok": true, "result": { "messageId": "   " } })),
            None
        );

        let args = build_orchestration_send_args("bot_demo", "测试主题", "/tmp/body.md", "new_chat", None);
        assert!(!args.iter().any(|a| a == "--full"));
    }

    #[test]
    fn extract_chat_id_from_inbox_handles_full_compact_and_concurrent_same_subject() {
        let full_inbox = json!({
            "ok": true,
            "result": {
                "messages": [
                    {
                        "id": "msg_demo_a",
                        "subject": "@研发分身 HI",
                        "to_handle": "orca_session_id:aaaaaaaa-1111-2222-3333-444444444444",
                        "read": 1
                    },
                    {
                        "id": "msg_demo_b",
                        "subject": "@研发分身 HI",
                        "to_handle": "orca_session_id:bbbbbbbb-1111-2222-3333-444444444444",
                        "read": 0
                    }
                ]
            }
        });
        assert_eq!(
            extract_chat_id_from_inbox(&full_inbox, "msg_demo_a").as_deref(),
            Some("aaaaaaaa-1111-2222-3333-444444444444")
        );
        assert_eq!(
            extract_chat_id_from_inbox(&full_inbox, "msg_demo_b").as_deref(),
            Some("bbbbbbbb-1111-2222-3333-444444444444")
        );
        assert_eq!(extract_chat_id_from_inbox(&full_inbox, "msg_missing"), None);

        let compact_inbox = json!({
            "ok": true,
            "result": {
                "messages": [
                    {
                        "id": "msg_compact_1",
                        "subject": "@研发分身 HI",
                        "to": "orca_session_id:cccccccc-1111-2222-3333-444444444444",
                        "handled": true
                    },
                    {
                        "id": "msg_camel_2",
                        "subject": "@研发分身 HI",
                        "toHandle": "dddddddd-1111-2222-3333-444444444444",
                        "handled": false
                    }
                ]
            }
        });
        assert_eq!(
            extract_chat_id_from_inbox(&compact_inbox, "msg_compact_1").as_deref(),
            Some("cccccccc-1111-2222-3333-444444444444")
        );
        assert_eq!(
            extract_chat_id_from_inbox(&compact_inbox, "msg_camel_2").as_deref(),
            Some("dddddddd-1111-2222-3333-444444444444")
        );
    }

    #[test]
    fn deliver_to_orca_resolves_chat_id_via_inbox_retry_and_bot_chats_diff_fallback() {
        let new_req = DeliverRequest {
            bot_id: "bot_demo_1".to_owned(),
            bot_name: "研发分身".to_owned(),
            mode: "new_chat".to_owned(),
            subject: "@研发分身 HI".to_owned(),
            prompt: "你好".to_owned(),
            retry_request_id: None,
        };

        // 1. send returns messageId only -> inbox --full misses once, hits on 2nd attempt
        let mut inbox_attempts = 0usize;
        let resp = deliver_to_orca_with_options(&new_req, 3, Duration::ZERO, |args, _| {
            if args.first().map(String::as_str) == Some("bot") {
                return Ok(CommandOutput {
                    success: true,
                    stdout: json!({ "ok": true, "result": { "chats": [{ "id": "home-chat-1", "home": true, "closed": false }] } }).to_string(),
                    stderr: String::new(),
                });
            }
            if args.first().map(String::as_str) == Some("orchestration")
                && args.get(1).map(String::as_str) == Some("send")
            {
                assert!(!args.iter().any(|a| a == "--full"));
                return Ok(CommandOutput {
                    success: true,
                    stdout: json!({ "ok": true, "result": { "messageId": "msg_demo_retry", "next": "Check inbox" } }).to_string(),
                    stderr: String::new(),
                });
            }
            if args.first().map(String::as_str) == Some("orchestration")
                && args.get(1).map(String::as_str) == Some("inbox")
            {
                assert!(args.iter().any(|a| a == "--full"));
                inbox_attempts += 1;
                let messages = if inbox_attempts == 1 {
                    json!([])
                } else {
                    json!([{ "id": "msg_demo_retry", "to_handle": "orca_session_id:11111111-2222-3333-4444-555555555555" }])
                };
                return Ok(CommandOutput {
                    success: true,
                    stdout: json!({ "ok": true, "result": { "messages": messages } }).to_string(),
                    stderr: String::new(),
                });
            }
            panic!("unexpected cli args: {args:?}");
        })
        .expect("inbox retry delivery should succeed");
        assert_eq!(resp["ok"], true);
        assert_eq!(resp["chatId"], "11111111-2222-3333-4444-555555555555");
        assert_eq!(resp["messageId"], "msg_demo_retry");
        assert_eq!(inbox_attempts, 2);

        // 2. Layer 3 bot chats diff fallback: single new non-home accepted; 0 / 2 / home-only rejected
        let run_diff_case = |after_chats: Value| {
            let mut chats_calls = 0usize;
            deliver_to_orca_with_options(&new_req, 2, Duration::ZERO, |args, _| {
                if args.first().map(String::as_str) == Some("bot") {
                    chats_calls += 1;
                    let chats = if chats_calls == 1 {
                        json!([
                            { "id": "home-chat-1", "home": true, "closed": false },
                            { "id": "old-chat-1", "home": false, "closed": false }
                        ])
                    } else {
                        after_chats.clone()
                    };
                    return Ok(CommandOutput {
                        success: true,
                        stdout: json!({ "ok": true, "result": { "chats": chats } }).to_string(),
                        stderr: String::new(),
                    });
                }
                if args.get(1).map(String::as_str) == Some("send") {
                    return Ok(CommandOutput {
                        success: true,
                        stdout: json!({ "ok": true, "result": { "messageId": "msg_demo_diff" } }).to_string(),
                        stderr: String::new(),
                    });
                }
                Ok(CommandOutput {
                    success: true,
                    stdout: json!({ "ok": true, "result": { "messages": [] } }).to_string(),
                    stderr: String::new(),
                })
            })
            .expect("diff fallback should return ok json")
        };

        let single_hit = run_diff_case(json!([
            { "id": "home-chat-1", "home": true, "closed": false },
            { "id": "old-chat-1", "home": false, "closed": false },
            { "id": "new-chat-only-1", "home": false, "closed": false }
        ]));
        assert_eq!(single_hit["chatId"], "new-chat-only-1");

        let zero_new = run_diff_case(json!([
            { "id": "home-chat-1", "home": true, "closed": false },
            { "id": "old-chat-1", "home": false, "closed": false },
            { "id": "home-chat-2", "home": true, "closed": false }
        ]));
        assert!(zero_new["chatId"].is_null());

        let two_new = run_diff_case(json!([
            { "id": "home-chat-1", "home": true, "closed": false },
            { "id": "old-chat-1", "home": false, "closed": false },
            { "id": "new-chat-a", "home": false, "closed": false },
            { "id": "new-chat-b", "home": false, "closed": false }
        ]));
        assert!(two_new["chatId"].is_null());
    }

    #[test]
    fn parse_saved_environments_and_extract_bot_remote_server_handle_live_shapes() {
        let env_stdout = json!({
            "ok": true,
            "result": {
                "environments": [
                    { "id": "env-home-win", "name": "Home-Win32G" },
                    { "id": "env-with-space", "name": "Office PC" },
                    { "id": "env-home-win", "name": "Duplicate" },
                    { "id": "--bad", "name": "Bad" }
                ]
            }
        })
        .to_string();
        let envs = parse_saved_environments(&env_stdout);
        assert_eq!(
            envs,
            vec![
                SavedEnvironment {
                    id: "env-home-win".to_owned(),
                    name: "Home-Win32G".to_owned(),
                },
                SavedEnvironment {
                    id: "env-with-space".to_owned(),
                    name: "Office PC".to_owned(),
                },
            ]
        );

        let paired = json!({
            "id": "bot-pd-24h",
            "name": "产品经理-乔布斯（24h）",
            "server": { "name": "Home-Win32G", "on": "Home-Win32G" }
        });
        assert_eq!(
            extract_bot_remote_server(&paired),
            Some(("Home-Win32G".to_owned(), "Home-Win32G".to_owned()))
        );
        assert_eq!(
            resolve_environment_selector("Home-Win32G", "Home-Win32G", &envs),
            Some(("env-home-win".to_owned(), "Home-Win32G".to_owned()))
        );
        assert_eq!(
            resolve_environment_selector("Office PC", "Office PC", &envs),
            Some(("env-with-space".to_owned(), "Office PC".to_owned()))
        );
        assert_eq!(
            resolve_environment_selector("Unlisted-Win", "Unlisted-Win", &envs),
            Some(("Unlisted-Win".to_owned(), "Unlisted-Win".to_owned()))
        );

        let local_bot = json!({
            "id": "bot-local",
            "name": "WAO-研发负责人（Mac）",
            "chats": { "home": true, "count": 1 }
        });
        assert_eq!(extract_bot_remote_server(&local_bot), None);

        let client_bot = json!({
            "id": "bot-client",
            "name": "反向客户端",
            "onClient": "Windows1"
        });
        assert!(is_remote_bot_entry(&client_bot));
        assert_eq!(extract_bot_remote_server(&client_bot), None);
    }

    #[test]
    fn open_bot_chat_handles_paired_remote_bot_when_environment_defaults_to_local() {
        // 1. botId-only pointing to a paired remote bot falls back to deep link without querying local chats.
        let target = parse_open_bot_target(&json!({ "botId": "bot-pd-24h" })).unwrap();
        let mut seen = Vec::new();
        let outcome = open_bot_chat_with_runner(&target, |args, _| {
            seen.push(args.to_vec());
            Ok(CommandOutput {
                success: true,
                stdout: json!({
                    "ok": true,
                    "result": {
                        "bots": [{
                            "id": "bot-pd-24h",
                            "name": "产品经理-乔布斯（24h）",
                            "server": { "name": "Home-Win32G", "on": "Home-Win32G" }
                        }]
                    }
                })
                .to_string(),
                stderr: String::new(),
            })
        })
        .unwrap();
        assert_eq!(
            outcome,
            OpenBotOutcome::FallbackDeepLink {
                bot_id: "bot-pd-24h".to_owned(),
            }
        );
        assert_eq!(seen.len(), 1);

        // 2. botName + chatId pointing to a paired remote bot retries chats open against remote server.
        let with_chat = parse_open_bot_target(&json!({
            "botId": "bot-pd-24h",
            "botName": "产品经理-乔布斯（24h）",
            "chatId": "chat-remote-1"
        }))
        .unwrap();
        let mut calls = Vec::new();
        let opened = open_bot_chat_with_runner(&with_chat, |args, _| {
            calls.push(args.to_vec());
            if args.get(1).map(String::as_str) == Some("list") {
                return Ok(CommandOutput {
                    success: true,
                    stdout: json!({
                        "ok": true,
                        "result": {
                            "bots": [{
                                "id": "bot-pd-24h",
                                "name": "产品经理-乔布斯（24h）",
                                "server": { "name": "Home-Win32G", "on": "Home-Win32G" }
                            }]
                        }
                    })
                    .to_string(),
                    stderr: String::new(),
                });
            }
            let env_pos = args.iter().position(|a| a == "--environment").unwrap();
            if args.get(2).map(String::as_str) == Some("open") && args[env_pos + 1] == "Home-Win32G"
            {
                return Ok(CommandOutput {
                    success: true,
                    stdout: json!({ "ok": true }).to_string(),
                    stderr: String::new(),
                });
            }
            Ok(CommandOutput {
                success: false,
                stdout: json!({ "ok": false, "error": { "message": "No bot named 产品经理-乔布斯（24h）" } }).to_string(),
                stderr: String::new(),
            })
        })
        .unwrap();
        assert_eq!(
            opened,
            OpenBotOutcome::OpenedChat {
                bot_name: "产品经理-乔布斯（24h）".to_owned(),
                chat_id: "chat-remote-1".to_owned(),
            }
        );
        assert!(calls.iter().any(|c| {
            c.windows(2).any(|w| w == ["--environment", "Home-Win32G"])
                && c.get(2).map(String::as_str) == Some("open")
        }));
    }

    #[test]
    fn discover_multihost_bots_groups_local_and_paired_and_preserves_stale_cache_on_unreachable() {
        let mut local_ids = HashSet::new();
        local_ids.insert("mac-bot-1".to_owned());
        let mut backoff = DiscoveryBackoffTracker::default();
        let t0 = Instant::now();

        let snap1 = discover_multihost_bots_with_runner(
            Some("/Applications/Orca.app/Contents/Resources/bin/orca"),
            &local_ids,
            "MyMac",
            None,
            false,
            &mut backoff,
            t0,
            "2026-12-31T08:00:00Z",
            |args, _| {
                if args.first().map(String::as_str) == Some("status") {
                    return Ok(CommandOutput {
                        success: true,
                        stdout: json!({
                            "ok": true,
                            "result": { "app": { "running": true }, "runtime": { "reachable": true } }
                        })
                        .to_string(),
                        stderr: String::new(),
                    });
                }
                if args.first().map(String::as_str) == Some("environment") {
                    return Ok(CommandOutput {
                        success: true,
                        stdout: json!({
                            "ok": true,
                            "result": {
                                "environments": [
                                    { "id": "env-home-win", "name": "Home-Win32G" }
                                ]
                            }
                        })
                        .to_string(),
                        stderr: String::new(),
                    });
                }
                Ok(CommandOutput {
                    success: true,
                    stdout: json!({
                        "ok": true,
                        "result": {
                            "bots": [
                                {
                                    "id": "mac-bot-1",
                                    "name": "Mac研发",
                                    "agent": "antigravity",
                                    "paused": false,
                                    "specialty": "Mac 端",
                                    "chats": { "home": true, "count": 2 }
                                },
                                {
                                    "id": "win-bot-1",
                                    "name": "WAO-24h",
                                    "agent": "antigravity",
                                    "paused": false,
                                    "specialty": "Win 24h",
                                    "server": { "name": "Home-Win32G", "on": "Home-Win32G" }
                                }
                            ],
                            "unreachable": []
                        }
                    })
                    .to_string(),
                    stderr: String::new(),
                })
            },
        );
        assert!(snap1.installed && snap1.running);
        assert_eq!(snap1.groups.len(), 2);
        assert!(snap1.groups[0].is_local);
        assert_eq!(snap1.groups[0].environment, "local");
        assert_eq!(snap1.groups[0].host_name, "MyMac");
        assert_eq!(snap1.groups[1].environment, "env-home-win");
        assert_eq!(snap1.groups[1].host_name, "Home-Win32G");
        assert_eq!(snap1.groups[1].server_id.as_deref(), Some("env-home-win"));
        assert!(snap1.groups[1].reachable);

        let resp = snap1.to_response_json(false);
        assert_eq!(resp["bots"].as_array().unwrap().len(), 2);
        assert_eq!(resp["groups"].as_array().unwrap().len(), 2);
        assert_eq!(resp["stale"], false);
        assert_eq!(resp["cachedAt"], "2026-12-31T08:00:00Z");
        assert_eq!(resp["bots"][1]["environment"], "env-home-win");
        assert_eq!(resp["bots"][1]["hostName"], "Home-Win32G");
        assert_eq!(resp["bots"][1]["isLocal"], false);
        assert_eq!(resp["bots"][1]["reachable"], true);

        // Next refresh reports Home-Win32G unreachable -> preserves cached bots as stale & records backoff.
        let snap2 = discover_multihost_bots_with_runner(
            None,
            &local_ids,
            "MyMac",
            Some(&snap1),
            false,
            &mut backoff,
            t0 + Duration::from_secs(10),
            "2026-12-31T08:00:10Z",
            |args, _| {
                if args.first().map(String::as_str) == Some("status") {
                    return Ok(CommandOutput {
                        success: true,
                        stdout: json!({
                            "ok": true,
                            "result": { "app": { "running": true }, "runtime": { "reachable": true } }
                        })
                        .to_string(),
                        stderr: String::new(),
                    });
                }
                if args.first().map(String::as_str) == Some("environment") {
                    return Ok(CommandOutput {
                        success: true,
                        stdout: json!({
                            "ok": true,
                            "result": {
                                "environments": [
                                    { "id": "env-home-win", "name": "Home-Win32G" }
                                ]
                            }
                        })
                        .to_string(),
                        stderr: String::new(),
                    });
                }
                Ok(CommandOutput {
                    success: true,
                    stdout: json!({
                        "ok": true,
                        "result": {
                            "bots": [
                                {
                                    "id": "mac-bot-1",
                                    "name": "Mac研发",
                                    "agent": "antigravity",
                                    "paused": false,
                                    "chats": { "home": true, "count": 2 }
                                }
                            ],
                            "unreachable": ["Home-Win32G"]
                        }
                    })
                    .to_string(),
                    stderr: String::new(),
                })
            },
        );
        assert_eq!(snap2.groups.len(), 2);
        assert!(!snap2.groups[1].reachable);
        assert!(snap2.groups[1].stale);
        assert_eq!(snap2.groups[1].bots.len(), 1);
        assert_eq!(snap2.groups[1].bots[0].id, "win-bot-1");
        assert!(!snap2.groups[1].bots[0].reachable);
        assert!(snap2.groups[1].bots[0].stale);
        assert!(backoff.should_skip("env-home-win", t0 + Duration::from_secs(30)));
    }

    #[test]
    fn bot_discovery_disk_cache_first_and_single_flight_coalescing() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let seed = PersistedBotCache {
            version: BOT_CACHE_SCHEMA_VERSION,
            installed: true,
            running: true,
            executable: Some("/mock/orca".to_owned()),
            cached_at: "2026-12-31T08:00:00Z".to_owned(),
            groups: vec![DiscoveredBotGroup {
                environment: "local".to_owned(),
                host_name: "MyMac".to_owned(),
                is_local: true,
                server_id: None,
                reachable: true,
                cached_at: "2026-12-31T08:00:00Z".to_owned(),
                stale: false,
                bots: vec![DiscoveredBotEntry {
                    id: "cached-bot".to_owned(),
                    name: "缓存Bot".to_owned(),
                    agent: "codex".to_owned(),
                    paused: false,
                    specialty: String::new(),
                    has_home_chat: true,
                    chat_count: 1,
                    environment: "local".to_owned(),
                    host_name: "MyMac".to_owned(),
                    is_local: true,
                    server_id: None,
                    reachable: true,
                    cached_at: "2026-12-31T08:00:00Z".to_owned(),
                    stale: false,
                }],
            }],
            error: None,
        };
        save_bot_cache_to_disk(home, &seed);

        let state = OrcaBotDiscoveryState::default();
        let t0 = Instant::now();
        // Warm disk cache returns immediately with cached bot and stale=true before async refresh finishes.
        let instant_resp = state.get_or_refresh_with(home, false, t0, move |_prev, _backoff| {
            thread::sleep(Duration::from_millis(60));
            let mut updated = seed.clone();
            updated.cached_at = "2026-12-31T08:01:00Z".to_owned();
            updated
        });
        assert_eq!(instant_resp["bots"][0]["id"], "cached-bot");
        assert_eq!(instant_resp["stale"], true);
        thread::sleep(Duration::from_millis(120));
        assert_eq!(state.refresh_count(), 1);

        // Concurrent force refreshes coalesce into exactly one CLI refresh.
        let cold_state = Arc::new(OrcaBotDiscoveryState::default());
        let cold_home = dir.path().join("cold");
        let calls = Arc::new(AtomicUsize::new(0));
        let handles: Vec<_> = (0..4)
            .map(|_| {
                let s = Arc::clone(&cold_state);
                let h = cold_home.clone();
                let c = Arc::clone(&calls);
                thread::spawn(move || {
                    s.get_or_refresh_with(&h, true, Instant::now(), move |_prev, _backoff| {
                        c.fetch_add(1, Ordering::AcqRel);
                        thread::sleep(Duration::from_millis(40));
                        PersistedBotCache {
                            version: BOT_CACHE_SCHEMA_VERSION,
                            installed: true,
                            running: true,
                            executable: None,
                            cached_at: "2026-12-31T08:02:00Z".to_owned(),
                            groups: vec![],
                            error: None,
                        }
                    })
                })
            })
            .collect();
        for h in handles {
            let res = h.join().unwrap();
            assert_eq!(res["running"], true);
        }
        assert_eq!(calls.load(Ordering::Acquire), 1);
    }

    #[test]
    fn deliver_to_orca_routes_remote_environment_flags() {
        let remote_req = DeliverRequest {
            bot_id: "win-bot-1".to_owned(),
            bot_name: "WAO-24h".to_owned(),
            mode: "home".to_owned(),
            subject: "跨机测试".to_owned(),
            prompt: "远程投递".to_owned(),
            retry_request_id: None,
        };
        let mut seen = Vec::new();
        let resp = deliver_to_orca_with_options_and_preloaded_in_env(
            "env-home-win",
            &remote_req,
            INBOX_LOOKUP_MAX_ATTEMPTS,
            Duration::ZERO,
            PreloadedDeliverContext::default(),
            |args, _| {
            seen.push(args.to_vec());
            if args.get(1).map(String::as_str) == Some("chats") {
                return Ok(CommandOutput {
                    success: true,
                    stdout: json!({
                        "ok": true,
                        "result": { "chats": [{ "id": "remote-home-1", "home": true, "closed": false }] }
                    })
                    .to_string(),
                    stderr: String::new(),
                });
            }
            Ok(CommandOutput {
                success: true,
                stdout: json!({
                    "ok": true,
                    "result": { "status": "accepted", "receipt": { "requestId": "req-r1", "delivery": "queued" } }
                })
                .to_string(),
                stderr: String::new(),
            })
        })
        .unwrap();
        assert_eq!(resp["ok"], true);
        assert_eq!(seen.len(), 2);
        for cmd in &seen {
            assert!(cmd.windows(2).any(|w| w == ["--environment", "env-home-win"]));
        }
    }

    #[test]
    fn stage_chat_files_detailed_classifies_offline_pending_and_permanent_errors() {
        let dir = tempfile::tempdir().unwrap();
        let inputs = make_stage_inputs(1);

        let offline = stage_chat_files_with_retry_fetcher_detailed(
            dir.path(),
            "wao_off",
            &inputs,
            1,
            MAX_ORCA_ATTACHMENT_BYTES,
            MAX_ORCA_TOTAL_ATTACHMENT_BYTES,
            0,
            Duration::ZERO,
            |_| Err(web_protocol::ChatFileFetchError::offline("offline")),
        )
        .unwrap_err();
        assert!(matches!(offline, StageFilesError::Offline(_)));

        let pending = stage_chat_files_with_retry_fetcher_detailed(
            dir.path(),
            "wao_pend",
            &inputs,
            1,
            MAX_ORCA_ATTACHMENT_BYTES,
            MAX_ORCA_TOTAL_ATTACHMENT_BYTES,
            0,
            Duration::ZERO,
            |_| Err(web_protocol::ChatFileFetchError::transient("reqwest::Error dns")),
        )
        .unwrap_err();
        assert!(matches!(pending, StageFilesError::AttachmentPending(_)));
        assert!(!pending.message().to_ascii_lowercase().contains("reqwest"));

        let perm = stage_chat_files_with_retry_fetcher_detailed(
            dir.path(),
            "wao_perm",
            &inputs,
            1,
            MAX_ORCA_ATTACHMENT_BYTES,
            MAX_ORCA_TOTAL_ATTACHMENT_BYTES,
            0,
            Duration::ZERO,
            |_| Err(web_protocol::ChatFileFetchError::permanent("附件已撤回")),
        )
        .unwrap_err();
        assert!(matches!(perm, StageFilesError::Permanent(_)));
    }

    #[test]
    fn sanitize_user_error_and_classify_delivery_failure_hide_reqwest_details() {
        let sanitized = sanitize_user_error("reqwest::Error { kind: Request, url: https://wao.wayuwa.cn, source: dns error }");
        assert!(!sanitized.to_ascii_lowercase().contains("reqwest"));
        assert!(!sanitized.contains("https://"));

        assert_eq!(
            classify_delivery_failure(&json!({ "ok": false, "errorCode": "runtime_unavailable", "error": "Orca offline" })),
            DeliveryFailureKind::Offline
        );
        assert_eq!(
            classify_delivery_failure(&json!({ "ok": false, "retryable": true, "error": "等待 Orca 响应超时" })),
            DeliveryFailureKind::NetworkRetry
        );
        assert_eq!(
            classify_delivery_failure(&json!({ "ok": false, "errorCode": "bot_paused", "error": "目标 Bot 已暂停" })),
            DeliveryFailureKind::Permanent
        );
    }

    #[test]
    fn open_worker_prioritizes_chat_id_then_worktree_then_bot_fallback_and_rejects_flag_injection() {
        // Reject flag injection and empty target.
        assert!(parse_open_worker_target(&json!({})).is_err());
        assert!(parse_open_worker_target(&json!({ "worktree": "--rm" })).is_err());
        assert!(parse_open_worker_target(&json!({ "dispatchId": "-evil", "botId": "bot-1" })).is_err());
        assert!(parse_open_worker_target(&json!({ "environment": "--bad", "botId": "bot-1" })).is_err());

        // Selector normalization.
        assert_eq!(normalize_worktree_selector("wao/pacu"), "name:pacu");
        assert_eq!(normalize_worktree_selector("repo-1::/Users/a/wt"), "id:repo-1::/Users/a/wt");
        assert_eq!(normalize_worktree_selector("/Users/a/wt"), "path:/Users/a/wt");
        assert_eq!(normalize_worktree_selector("branch:feat/x"), "branch:feat/x");
        assert_eq!(normalize_worktree_selector("pacu"), "name:pacu");

        // 1. Both botId + chatId opens chat directly.
        let t1 = parse_open_worker_target(&json!({
            "botId": "bot-1",
            "chatId": "chat:orca_session_id:sess_1",
            "worktree": "wao/pacu",
            "dispatchId": "ctx_1",
            "environment": "Home-Win32G"
        }))
        .unwrap();
        let o1 = open_worker_with_runner(&t1, |args, _| {
            if args[0] == "bot" && args[1] == "list" {
                return Ok(CommandOutput {
                    success: true,
                    stdout: r#"{"ok":true,"result":{"bots":[{"id":"bot-1","name":"WAO研发"}]}}"#.to_owned(),
                    stderr: String::new(),
                });
            }
            if args[0] == "bot" && args[1] == "chats" && args[2] == "open" {
                assert_eq!(args[3], "sess_1");
                return Ok(CommandOutput {
                    success: true,
                    stdout: r#"{"ok":true}"#.to_owned(),
                    stderr: String::new(),
                });
            }
            panic!("unexpected args: {args:?}");
        })
        .unwrap();
        assert_eq!(
            o1,
            OpenWorkerOutcome::OpenedChat {
                bot_name: "WAO研发".to_owned(),
                chat_id: "sess_1".to_owned(),
            }
        );

        // 2. Without chatId (or if chat open fails), activates worktree.
        let t2 = parse_open_worker_target(&json!({
            "worktree": "wao/pacu",
            "botId": "bot-1",
            "environment": "Home-Win32G"
        }))
        .unwrap();
        let o2 = open_worker_with_runner(&t2, |args, _| {
            assert_eq!(args[0], "worktree");
            assert_eq!(args[1], "activate");
            assert_eq!(args[3], "name:pacu");
            assert_eq!(args[5], "Home-Win32G");
            Ok(CommandOutput {
                success: true,
                stdout: r#"{"ok":true}"#.to_owned(),
                stderr: String::new(),
            })
        })
        .unwrap();
        assert_eq!(
            o2,
            OpenWorkerOutcome::OpenedWorktree {
                selector: "name:pacu".to_owned()
            }
        );

        // 3. When worktree activation fails, falls back cleanly to owning bot deep link.
        let o3 = open_worker_with_runner(&t2, |args, _| {
            if args[0] == "worktree" {
                return Ok(CommandOutput {
                    success: false,
                    stdout: r#"{"ok":false,"error":{"message":"not found"}}"#.to_owned(),
                    stderr: String::new(),
                });
            }
            if args[0] == "bot" && args[1] == "list" {
                return Ok(CommandOutput {
                    success: true,
                    stdout: r#"{"ok":true,"result":{"bots":[{"id":"bot-1","name":"WAO研发"}]}}"#.to_owned(),
                    stderr: String::new(),
                });
            }
            if args[0] == "bot" && args[1] == "chats" {
                return Ok(CommandOutput {
                    success: true,
                    stdout: r#"{"ok":true,"result":{"chats":[]}}"#.to_owned(),
                    stderr: String::new(),
                });
            }
            panic!("unexpected args: {args:?}");
        });
        assert!(o3.is_err());

        let t3_local = parse_open_worker_target(&json!({
            "worktree": "wao/pacu",
            "botId": "bot-1"
        }))
        .unwrap();
        let o4 = open_worker_with_runner(&t3_local, |args, _| {
            if args[0] == "worktree" || args[0] == "open" {
                return Ok(CommandOutput {
                    success: false,
                    stdout: r#"{"ok":false}"#.to_owned(),
                    stderr: String::new(),
                });
            }
            if args[0] == "bot" && args[1] == "list" {
                return Ok(CommandOutput {
                    success: true,
                    stdout: r#"{"ok":true,"result":{"bots":[{"id":"bot-1","name":"WAO研发"}]}}"#.to_owned(),
                    stderr: String::new(),
                });
            }
            if args[0] == "bot" && args[1] == "chats" {
                return Ok(CommandOutput {
                    success: true,
                    stdout: r#"{"ok":true,"result":{"chats":[]}}"#.to_owned(),
                    stderr: String::new(),
                });
            }
            panic!("unexpected args: {args:?}");
        })
        .unwrap();
        assert_eq!(
            o4,
            OpenWorkerOutcome::FallbackDeepLink {
                bot_id: "bot-1".to_owned()
            }
        );
    }
}
