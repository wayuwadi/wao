//! Lightweight, bounded disk-persisted tracker for in-flight Orca handoffs with silent
//! automatic receipt callbacks (`orca-auto-report-v1`).
//!
//! Strictly enforces:
//! - Hard caps: max 50 tracked tasks, 7-day automatic eviction.
//! - Zero polling / zero timers / zero wakeups when there is no in-flight work or pending callback.
//! - No resident daemon threads: checks piggyback on existing `orca_monitor` refreshes and
//!   window-focus / online-recovery events.
//! - Personal-domain isolation: reuses `auto_evolve_relay` and `orca_regia` company/Codeup guards
//!   at both registration and receipt dispatch time.

use chrono::DateTime;
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::Manager;

use super::{
    auto_evolve_relay,
    orca_bridge::{
        is_valid_bot_id, is_valid_bot_item, is_valid_bot_name, resolve_orca_executable,
        run_orca_command, CommandOutput, RunError,
    },
    orca_handoff_queue::{atomic_write_private, now_millis},
    orca_monitor::{
        self, cached_snapshot, record_remote_env_failure, record_remote_env_success,
        run_bounded_pool, should_skip_remote_env, OrcaNeedsYouSnapshot, RemoteEnvBackoffTracker,
        CLI_TIMEOUT, MAX_CONCURRENT_ITEM_LISTS, REMOTE_CLI_TIMEOUT,
    },
    orca_regia, State, HOST,
};

pub(crate) const MAX_TRACKED_TASKS: usize = 50;
pub(crate) const TASK_TTL_MS: i64 = 7 * 24 * 60 * 60 * 1000;
pub(crate) const MAX_SUMMARY_CHARS: usize = 280;
pub(crate) const RECEIPT_RETRY_BACKOFF_SECS: &[u64] = &[15, 30, 60, 120, 300, 600];
pub(crate) const MAX_RECEIPT_RETRY_ATTEMPTS: u32 = 8;
pub(crate) const FOCUS_CHECK_COOLDOWN: Duration = Duration::from_secs(15);
pub(crate) const ONLINE_FLUSH_COOLDOWN: Duration = Duration::from_secs(5);
pub(crate) const ITEM_PROBE_COOLDOWN: Duration = Duration::from_secs(30);
const RECEIPT_HTTP_TIMEOUT: Duration = Duration::from_secs(12);
const TRACKER_SCHEMA_VERSION: u32 = 1;
const TRACKER_FILE_NAME: &str = "orca-handoff-tracker-v1.json";
const ITEM_LIST_LIMIT: usize = 20;
const SUBJECT_MATCH_SKEW_MS: i64 = 10_000;
const MIN_TITLE_OVERLAP_CHARS: usize = 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum TrackedTaskStatus {
    Delivered,
    Running,
    NeedsYou,
    Done,
    Failed,
}

impl TrackedTaskStatus {
    pub(crate) fn is_terminal(self) -> bool {
        matches!(self, Self::Done | Self::Failed)
    }

    pub(crate) fn is_reportable(self) -> bool {
        matches!(
            self,
            Self::Running | Self::NeedsYou | Self::Done | Self::Failed
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReceiptCallbackPayload {
    pub(crate) status: TrackedTaskStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) error_code: Option<String>,
    pub(crate) auto_notify: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) pr_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) bot_item: Option<u64>,
    pub(crate) source: String,
}

impl ReceiptCallbackPayload {
    pub(crate) fn new(
        status: TrackedTaskStatus,
        summary: Option<String>,
        error_code: Option<String>,
        pr_url: Option<String>,
        bot_item: Option<u64>,
    ) -> Self {
        let final_error = if status == TrackedTaskStatus::Failed {
            Some(
                sanitize_error_code(error_code.as_deref()).unwrap_or_else(|| "FAILED".to_owned()),
            )
        } else {
            None
        };
        Self {
            status,
            summary,
            error_code: final_error,
            auto_notify: true,
            pr_url,
            bot_item,
            source: "auto".to_owned(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PendingReceiptCallback {
    pub(crate) payload: ReceiptCallbackPayload,
    pub(crate) attempts: u32,
    pub(crate) next_retry_at_ms: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) last_error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrackedHandoff {
    pub(crate) conversion_id: String,
    pub(crate) dispatch_id: String,
    pub(crate) room_id: String,
    pub(crate) seq: u64,
    pub(crate) bot_id: String,
    pub(crate) environment: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) item_number: Option<u64>,
    pub(crate) created_at: i64,
    pub(crate) last_status: TrackedTaskStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) bot_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) chat_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) subject: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) target_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) profile: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) last_reported_status: Option<TrackedTaskStatus>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) last_summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) last_error_code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) last_pr_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) last_question_dedupe: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) pending_receipt: Option<PendingReceiptCallback>,
    #[serde(default)]
    pub(crate) updated_at: i64,
}

#[derive(Debug, Clone)]
pub(crate) struct NewTrackedHandoff {
    pub(crate) conversion_id: Option<String>,
    pub(crate) dispatch_id: String,
    pub(crate) room_id: String,
    pub(crate) seq: u64,
    pub(crate) bot_id: String,
    pub(crate) bot_name: Option<String>,
    pub(crate) environment: String,
    pub(crate) item_number: Option<u64>,
    pub(crate) chat_id: Option<String>,
    pub(crate) subject: Option<String>,
    pub(crate) target_id: Option<String>,
    pub(crate) profile: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct ObservedStatusUpdate {
    pub(crate) status: TrackedTaskStatus,
    pub(crate) summary: Option<String>,
    pub(crate) error_code: Option<String>,
    pub(crate) pr_url: Option<String>,
    pub(crate) bot_item: Option<u64>,
    pub(crate) repo_hint: Option<String>,
    pub(crate) question_dedupe: Option<String>,
    pub(crate) is_company_context: bool,
}

impl Default for TrackedTaskStatus {
    fn default() -> Self {
        Self::Delivered
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ObservedOrcaItem {
    pub(crate) uid: String,
    pub(crate) number: u64,
    pub(crate) bot_id: String,
    pub(crate) bot_name: String,
    pub(crate) title: String,
    pub(crate) status: TrackedTaskStatus,
    pub(crate) summary: Option<String>,
    pub(crate) error_code: Option<String>,
    pub(crate) pr_url: Option<String>,
    pub(crate) repo_hint: Option<String>,
    pub(crate) is_company_context: bool,
    pub(crate) chat_id: Option<String>,
    pub(crate) dispatch_id: Option<String>,
    pub(crate) question_dedupe: Option<String>,
    pub(crate) created_at: i64,
    pub(crate) updated_at: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct ItemDetailConclusion {
    pub(crate) summary: Option<String>,
    pub(crate) error_code: Option<String>,
    pub(crate) pr_url: Option<String>,
    pub(crate) repo_hint: Option<String>,
    pub(crate) is_company_context: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum CallbackDeliveryOutcome {
    Delivered,
    PermanentDrop { mark_terminal_failed: bool },
    Retryable { error: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedTrackerFile {
    version: u32,
    #[serde(default)]
    items: Vec<TrackedHandoff>,
}

pub(crate) fn tracker_file_path_for_app(app: &tauri::AppHandle) -> Option<PathBuf> {
    let root = app.path().app_local_data_dir().ok()?;
    #[cfg(feature = "live-dev")]
    let root = root.join("dev-session-v1");
    Some(root.join(TRACKER_FILE_NAME))
}

pub(crate) fn is_valid_path_id(raw: &str) -> bool {
    let trimmed = raw.trim();
    !trimmed.is_empty()
        && trimmed.len() <= 64
        && trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub(crate) fn normalize_env(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("local") {
        "local".to_owned()
    } else {
        trimmed.to_owned()
    }
}

pub(crate) fn retry_backoff_secs(attempts: u32) -> u64 {
    if attempts == 0 {
        return RECEIPT_RETRY_BACKOFF_SECS[0];
    }
    let idx = (attempts as usize - 1).min(RECEIPT_RETRY_BACKOFF_SECS.len() - 1);
    RECEIPT_RETRY_BACKOFF_SECS[idx]
}

/// Shared personal-domain isolation guard reusing `auto_evolve_relay::is_company_repo_or_url`.
///
/// NOTE: Deliberately does NOT call `validate_personal_wao_bot` (which restricts to coordinator
/// bots containing "娃哥"/"wao" and would reject personal WAO bots like "产品经理-乔布斯（24h）").
pub(crate) fn is_company_bot_or_context(
    bot_id: &str,
    bot_name: Option<&str>,
    repo_hint: Option<&str>,
    url_hint: Option<&str>,
) -> bool {
    auto_evolve_relay::is_company_repo_or_url(Some(bot_id), None)
        || auto_evolve_relay::is_company_repo_or_url(bot_name, None)
        || auto_evolve_relay::is_company_repo_or_url(repo_hint, url_hint)
}

pub(crate) fn sanitize_receipt_pr_url(
    raw_url: Option<&str>,
    repo_hint: Option<&str>,
) -> Option<String> {
    let (safe_url, _repo) = orca_regia::sanitize_regia_pr(repo_hint, raw_url)?;
    if !auto_evolve_relay::is_personal_wao_pr_url(&safe_url) {
        return None;
    }
    Some(safe_url.trim_end_matches('/').to_owned())
}

pub(crate) fn extract_personal_wao_pr_url_from_text(text: &str) -> Option<String> {
    let prefix = auto_evolve_relay::PERSONAL_WAO_PR_URL_PREFIX;
    let mut search = text;
    while let Some(pos) = search.find(prefix) {
        let rest = &search[pos..];
        let after_prefix = &rest[prefix.len()..];
        let rel_end = after_prefix
            .find(|c: char| {
                c.is_whitespace()
                    || c.is_control()
                    || matches!(
                        c,
                        ')' | ']' | '}' | ',' | '.' | ';' | '>' | '"' | '\'' | '，' | '。' | '）' | '】'
                    )
            })
            .unwrap_or(after_prefix.len());
        let end = prefix.len() + rel_end;
        let candidate = &rest[..end];
        if let Some(valid) = sanitize_receipt_pr_url(Some(candidate), None) {
            return Some(valid);
        }
        if end == 0 {
            break;
        }
        search = &rest[end..];
    }
    None
}

fn trim_token_punctuation(token: &str) -> &str {
    token.trim_matches(|c: char| {
        matches!(
            c,
            '(' | ')' | '[' | ']' | '{' | '}' | '<' | '>' | ',' | '.' | ';' | ':' | '"' | '\'' | '`' | '，' | '。' | '；' | '：' | '（' | '）' | '【' | '】'
        )
    })
}

fn is_forbidden_summary_token(token: &str) -> bool {
    let clean = trim_token_punctuation(token);
    if clean.is_empty() {
        return false;
    }
    let lower = clean.to_ascii_lowercase();
    if lower.contains("://") {
        return true;
    }
    if lower.starts_with("orcawh_")
        || lower.starts_with("wao_workspace_")
        || lower.starts_with("wao_orca_relay_")
        || lower.starts_with("orca_session_id")
        || lower.starts_with("sk-")
    {
        return true;
    }
    if lower.starts_with("/users/")
        || lower.starts_with("/home/")
        || lower.starts_with("/var/")
        || lower.starts_with("/tmp/")
    {
        return true;
    }
    if clean.len() >= 3 {
        let bytes = clean.as_bytes();
        if bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && bytes[2] == b'\\' {
            return true;
        }
    }
    if auto_evolve_relay::is_company_repo_or_url(Some(clean), Some(clean)) {
        return true;
    }
    false
}

pub(crate) fn sanitize_summary(raw: &str) -> Option<String> {
    let collapsed = raw
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>();
    let mut kept = Vec::new();
    let mut skip_next_bearer_secret = false;
    for token in collapsed.split_whitespace() {
        if skip_next_bearer_secret {
            skip_next_bearer_secret = false;
            continue;
        }
        let clean = trim_token_punctuation(token);
        if clean.eq_ignore_ascii_case("bearer") {
            skip_next_bearer_secret = true;
            continue;
        }
        if is_forbidden_summary_token(token) {
            continue;
        }
        kept.push(token);
    }
    let joined = kept.join(" ");
    let trimmed = joined.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.chars().count() <= MAX_SUMMARY_CHARS {
        return Some(trimmed.to_owned());
    }
    let mut truncated: String = trimmed
        .chars()
        .take(MAX_SUMMARY_CHARS.saturating_sub(1))
        .collect();
    truncated = truncated.trim_end().to_owned();
    if truncated.is_empty() {
        return None;
    }
    truncated.push('…');
    Some(truncated)
}

pub(crate) fn sanitize_error_code(raw: Option<&str>) -> Option<String> {
    let trimmed = raw?.trim().to_ascii_uppercase();
    if trimmed.is_empty() || trimmed.len() > 32 {
        return None;
    }
    trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
        .then_some(trimmed)
}

pub(crate) fn extract_room_and_seq_from_handoff_body(body: &str) -> (Option<String>, Option<u64>) {
    let mut room_id: Option<String> = None;
    let mut seq: Option<u64> = None;
    for line in body.lines() {
        let lower = line.to_ascii_lowercase();
        if room_id.is_none() {
            if let Some(pos) = lower.find("roomid:") {
                let after = line[pos + "roomid:".len()..].trim_start();
                let candidate: String = after
                    .chars()
                    .take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
                    .collect();
                if is_valid_path_id(&candidate) {
                    room_id = Some(candidate);
                }
            }
        }
        if seq.is_none() {
            if let Some(pos) = lower.find("seq:") {
                let after = line[pos + "seq:".len()..].trim_start();
                let digits: String = after.chars().take_while(|c| c.is_ascii_digit()).collect();
                if let Ok(parsed) = digits.parse::<u64>() {
                    if parsed > 0 {
                        seq = Some(parsed);
                    }
                }
            }
        }
        if room_id.is_some() && seq.is_some() {
            break;
        }
    }
    (room_id, seq)
}

pub(crate) fn receipt_endpoint_url(
    base_api_url: &str,
    room_id: &str,
    seq: u64,
    conversion_id: &str,
) -> Option<String> {
    if !is_valid_path_id(room_id) || seq == 0 || !is_valid_path_id(conversion_id) {
        return None;
    }
    let base = base_api_url.trim_end_matches('/');
    Some(format!(
        "{base}/conversations/{}/messages/{seq}/conversions/{}/receipt",
        room_id.trim(),
        conversion_id.trim()
    ))
}

pub(crate) fn build_receipt_request(
    client: &Client,
    base_api_url: &str,
    room_id: &str,
    seq: u64,
    conversion_id: &str,
    payload: &ReceiptCallbackPayload,
) -> Option<reqwest::blocking::RequestBuilder> {
    let url = receipt_endpoint_url(base_api_url, room_id, seq, conversion_id)?;
    Some(client.post(url).json(payload).timeout(RECEIPT_HTTP_TIMEOUT))
}

fn parse_timestamp_ms(val: &Value) -> i64 {
    if let Some(n) = val.as_i64().filter(|&v| v > 0) {
        return if n > 1_000_000_000_000 {
            n
        } else {
            n.saturating_mul(1000)
        };
    }
    if let Some(s) = val.as_str().map(str::trim).filter(|s| !s.is_empty()) {
        if let Ok(dt) = DateTime::parse_from_rfc3339(s) {
            return dt.timestamp_millis();
        }
    }
    0
}

fn map_orca_item_status(entry: &Value) -> Option<TrackedTaskStatus> {
    let raw = entry["status"]
        .as_str()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    match raw.as_str() {
        "needs_you" | "needs-you" | "waiting_for_user" | "blocked" => {
            Some(TrackedTaskStatus::NeedsYou)
        }
        "in_progress" | "in-progress" | "running" | "working" | "waiting" | "planned" => {
            Some(TrackedTaskStatus::Running)
        }
        "failed" | "error" | "errored" | "cancelled" | "canceled" | "abandoned" | "rejected" => {
            Some(TrackedTaskStatus::Failed)
        }
        "done" | "completed" | "closed" | "resolved" | "merged" | "succeeded" => {
            let outcome_text = [
                entry["outcome"].as_str(),
                entry["closedReason"].as_str(),
                entry["resolution"].as_str(),
            ]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join(" ")
            .to_ascii_lowercase();
            let is_failed = ["fail", "error", "cancel", "abort", "reject", "abandon"]
                .iter()
                .any(|kw| outcome_text.contains(kw));
            if is_failed {
                Some(TrackedTaskStatus::Failed)
            } else {
                Some(TrackedTaskStatus::Done)
            }
        }
        _ => None,
    }
}

fn extract_pr_info_from_item(entry: &Value) -> (Option<String>, Option<String>, bool) {
    let repo_hint = entry["repo"]
        .as_str()
        .or_else(|| entry["linkedPR"]["repo"].as_str())
        .or_else(|| entry["pr"]["repo"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);

    let mut raw_urls: Vec<String> = Vec::new();
    for raw in [
        entry["prUrl"].as_str(),
        entry["linkedPR"]["url"].as_str(),
        entry["linkedPR"]["htmlUrl"].as_str(),
        entry["pr"]["url"].as_str(),
        entry["pr"]["htmlUrl"].as_str(),
    ]
    .into_iter()
    .flatten()
    {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            raw_urls.push(trimmed.to_owned());
        }
    }
    if let Some(links) = entry["links"].as_array() {
        for link in links {
            if let Some(s) = link
                .as_str()
                .or_else(|| link["url"].as_str())
                .or_else(|| link["href"].as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                raw_urls.push(s.to_owned());
            }
        }
    }

    let mut is_company = auto_evolve_relay::is_company_repo_or_url(repo_hint.as_deref(), None);
    let mut pr_url: Option<String> = None;
    for raw in &raw_urls {
        if auto_evolve_relay::is_company_repo_or_url(None, Some(raw)) {
            is_company = true;
            continue;
        }
        if pr_url.is_none() {
            pr_url = sanitize_receipt_pr_url(Some(raw), repo_hint.as_deref());
        }
    }
    if pr_url.is_none() && !is_company {
        for candidate in [
            entry["resolution"].as_str(),
            entry["summary"].as_str(),
            entry["resultSummary"].as_str(),
            entry["lastUpdate"].as_str(),
        ]
        .into_iter()
        .flatten()
        {
            if auto_evolve_relay::is_company_repo_or_url(None, Some(candidate)) {
                is_company = true;
                break;
            }
            if pr_url.is_none() {
                pr_url = extract_personal_wao_pr_url_from_text(candidate);
            }
        }
    }
    if is_company {
        pr_url = None;
    }
    (pr_url, repo_hint, is_company)
}

fn extract_item_summary(entry: &Value, status: TrackedTaskStatus) -> Option<String> {
    let candidates: Vec<Option<&str>> = match status {
        TrackedTaskStatus::NeedsYou => vec![
            entry["question"]["gist"].as_str(),
            entry["question"]["text"].as_str(),
            entry["ask"]["gist"].as_str(),
            entry["ask"]["text"].as_str(),
            entry["summary"].as_str(),
            entry["title"].as_str(),
        ],
        TrackedTaskStatus::Done => vec![
            entry["resolution"].as_str(),
            entry["resultSummary"].as_str(),
            entry["summary"].as_str(),
            entry["lastUpdate"].as_str(),
            entry["lastMessage"].as_str(),
            entry["title"].as_str(),
        ],
        TrackedTaskStatus::Failed => vec![
            entry["error"]["message"].as_str(),
            entry["errorMessage"].as_str(),
            entry["closedReason"].as_str(),
            entry["resolution"].as_str(),
            entry["summary"].as_str(),
            entry["title"].as_str(),
        ],
        TrackedTaskStatus::Running | TrackedTaskStatus::Delivered => vec![
            entry["summary"].as_str(),
            entry["lastUpdate"].as_str(),
            entry["progress"].as_str(),
            entry["title"].as_str(),
        ],
    };
    candidates
        .into_iter()
        .flatten()
        .find_map(|s| sanitize_summary(s))
}

fn extract_item_dispatch_id(entry: &Value) -> Option<String> {
    for raw in [
        entry["dispatchId"].as_str(),
        entry["dispatch_id"].as_str(),
        entry["meta"]["dispatchId"].as_str(),
    ]
    .into_iter()
    .flatten()
    {
        let trimmed = raw.trim();
        if !trimmed.is_empty() && trimmed.len() <= 80 {
            return Some(trimmed.to_owned());
        }
    }
    let body = entry["description"]
        .as_str()
        .or_else(|| entry["body"].as_str())
        .or_else(|| entry["prompt"].as_str())?;
    let pos = body.find("dispatchId=")?;
    let cand: String = body[pos + "dispatchId=".len()..]
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .take(80)
        .collect();
    (!cand.is_empty()).then_some(cand)
}

pub(crate) fn parse_bot_items_all(
    stdout: &str,
    fallback_bot_id: &str,
    fallback_bot_name: &str,
) -> std::result::Result<Vec<ObservedOrcaItem>, ()> {
    let root: Value = serde_json::from_str(stdout).map_err(|_| ())?;
    if root["ok"].as_bool() != Some(true) {
        return Ok(Vec::new());
    }
    let result = &root["result"];
    let bot_id = result["botId"]
        .as_str()
        .map(str::trim)
        .filter(|s| is_valid_bot_id(s))
        .unwrap_or(fallback_bot_id);
    let bot_name = result["botName"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback_bot_name);
    let Some(raw_items) = result["items"].as_array() else {
        return Ok(Vec::new());
    };

    let mut out = Vec::with_capacity(raw_items.len());
    for entry in raw_items {
        let Some(status) = map_orca_item_status(entry) else {
            continue;
        };
        let Some(uid) = entry["uid"].as_str().map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        let Some(number) = entry["number"].as_u64().filter(|n| is_valid_bot_item(*n)) else {
            continue;
        };
        let item_bot_id = entry["owner"]["botId"]
            .as_str()
            .map(str::trim)
            .filter(|s| is_valid_bot_id(s))
            .unwrap_or(bot_id);
        let item_bot_name = entry["owner"]["name"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(bot_name);
        let title = entry["title"]
            .as_str()
            .map(str::trim)
            .unwrap_or("")
            .to_owned();
        let (pr_url, repo_hint, pr_company) = extract_pr_info_from_item(entry);
        let is_company_context = pr_company
            || is_company_bot_or_context(
                item_bot_id,
                Some(item_bot_name),
                repo_hint.as_deref(),
                pr_url.as_deref(),
            )
            || auto_evolve_relay::is_company_repo_or_url(Some(&title), None);
        let error_code = if status == TrackedTaskStatus::Failed {
            sanitize_error_code(
                entry["errorCode"]
                    .as_str()
                    .or_else(|| entry["error"]["code"].as_str())
                    .or_else(|| entry["closedReason"].as_str()),
            )
        } else {
            None
        };
        let question_dedupe = if status == TrackedTaskStatus::NeedsYou {
            let q_event = entry["question"]["eventId"]
                .as_str()
                .or_else(|| entry["ask"]["eventId"].as_str());
            let last_event = entry["lastEventId"].as_str().unwrap_or("");
            let key = orca_monitor::make_dedupe_key(uid, q_event, last_event);
            (!key.is_empty()).then_some(key)
        } else {
            None
        };
        let chat_id = entry["chatId"]
            .as_str()
            .or_else(|| entry["origin"]["chatId"].as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        let dispatch_id = extract_item_dispatch_id(entry);
        let created_at = parse_timestamp_ms(&entry["createdAt"]);
        let updated_at = {
            let u = parse_timestamp_ms(&entry["updatedAt"]);
            if u > 0 {
                u
            } else {
                parse_timestamp_ms(&entry["lastActivityAt"])
            }
        };
        let summary = if is_company_context {
            None
        } else {
            extract_item_summary(entry, status)
        };
        out.push(ObservedOrcaItem {
            uid: uid.to_owned(),
            number,
            bot_id: item_bot_id.to_owned(),
            bot_name: item_bot_name.to_owned(),
            title,
            status,
            summary,
            error_code,
            pr_url,
            repo_hint,
            is_company_context,
            chat_id,
            dispatch_id,
            question_dedupe,
            created_at,
            updated_at,
        });
    }
    Ok(out)
}

pub(crate) fn parse_item_show_detail(stdout: &str) -> Option<ItemDetailConclusion> {
    let root: Value = serde_json::from_str(stdout).ok()?;
    if root["ok"].as_bool() != Some(true) {
        return None;
    }
    let item = &root["result"]["item"];
    if !item.is_object() {
        return None;
    }
    let (mut pr_url, repo_hint, mut is_company_context) = extract_pr_info_from_item(item);
    let mut summary = [
        item["resolution"].as_str(),
        item["resultSummary"].as_str(),
        item["summary"].as_str(),
        item["lastUpdate"].as_str(),
    ]
    .into_iter()
    .flatten()
    .find_map(|s| sanitize_summary(s));
    let events = root["result"]["events"]
        .as_array()
        .or_else(|| item["events"].as_array());
    if let Some(arr) = events {
        for ev in arr.iter().rev() {
            let text = ev["summary"]
                .as_str()
                .or_else(|| ev["text"].as_str())
                .or_else(|| ev["message"].as_str());
            if let Some(raw) = text {
                if auto_evolve_relay::is_company_repo_or_url(None, Some(raw)) {
                    is_company_context = true;
                    break;
                }
                if pr_url.is_none() {
                    pr_url = extract_personal_wao_pr_url_from_text(raw);
                }
                if summary.is_none() {
                    summary = sanitize_summary(raw);
                }
            }
            if summary.is_some() && pr_url.is_some() {
                break;
            }
        }
    }
    if is_company_context {
        summary = None;
        pr_url = None;
    }
    let error_code = sanitize_error_code(
        item["errorCode"]
            .as_str()
            .or_else(|| item["error"]["code"].as_str())
            .or_else(|| item["closedReason"].as_str()),
    );
    Some(ItemDetailConclusion {
        summary,
        error_code,
        pr_url,
        repo_hint,
        is_company_context,
    })
}

fn normalized_match_text(raw: &str) -> String {
    raw.chars()
        .filter(|c| !c.is_whitespace() && !c.is_control() && !c.is_ascii_punctuation())
        .flat_map(char::to_lowercase)
        .collect()
}

fn title_overlap_score(subject: &str, title: &str) -> usize {
    let s = normalized_match_text(subject);
    let t = normalized_match_text(title);
    if s.chars().count() < MIN_TITLE_OVERLAP_CHARS || t.chars().count() < MIN_TITLE_OVERLAP_CHARS {
        return 0;
    }
    if s == t {
        return s.chars().count().saturating_mul(2);
    }
    if s.contains(&t) {
        return t.chars().count();
    }
    if t.contains(&s) {
        return s.chars().count();
    }
    let s_chars: Vec<char> = s.chars().collect();
    let t_chars: Vec<char> = t.chars().collect();
    let mut best = 0usize;
    for i in 0..s_chars.len() {
        for j in 0..t_chars.len() {
            let mut k = 0usize;
            while i + k < s_chars.len()
                && j + k < t_chars.len()
                && s_chars[i + k] == t_chars[j + k]
            {
                k += 1;
            }
            if k > best {
                best = k;
            }
        }
    }
    if best >= MIN_TITLE_OVERLAP_CHARS {
        best
    } else {
        0
    }
}

pub(crate) fn match_item_for_task<'a>(
    task: &TrackedHandoff,
    items: &'a [ObservedOrcaItem],
) -> Option<&'a ObservedOrcaItem> {
    if let Some(num) = task.item_number {
        if let Some(hit) = items.iter().find(|it| it.number == num) {
            return Some(hit);
        }
    }
    if !task.dispatch_id.is_empty() {
        if let Some(hit) = items
            .iter()
            .find(|it| it.dispatch_id.as_deref() == Some(task.dispatch_id.as_str()))
        {
            return Some(hit);
        }
    }
    if let Some(cid) = task.chat_id.as_deref().filter(|s| !s.is_empty()) {
        if let Some(hit) = items.iter().find(|it| it.chat_id.as_deref() == Some(cid)) {
            return Some(hit);
        }
    }
    if let Some(subject) = task.subject.as_deref().filter(|s| !s.trim().is_empty()) {
        let min_ts = task.created_at.saturating_sub(SUBJECT_MATCH_SKEW_MS);
        return items
            .iter()
            .filter(|it| it.created_at >= min_ts || it.updated_at >= min_ts)
            .filter_map(|it| {
                let score = title_overlap_score(subject, &it.title);
                (score >= MIN_TITLE_OVERLAP_CHARS).then_some((score, it.updated_at, it))
            })
            .max_by_key(|(score, updated, _)| (*score, *updated))
            .map(|(_, _, it)| it);
    }
    None
}

pub(crate) fn resolve_conversion_id_from_list(
    body: &Value,
    seq: u64,
    bot_name: Option<&str>,
    created_at_ms: i64,
) -> Option<String> {
    let arr = body["data"]
        .as_array()
        .or_else(|| body.as_array())?;
    let wanted_label = bot_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_lowercase());
    arr.iter()
        .filter(|entry| {
            entry["kind"].as_str() == Some("orca")
                && entry["mine"].as_bool() == Some(true)
                && entry["seq"].as_u64() == Some(seq)
                && entry["status"].as_str() != Some("revoked")
        })
        .filter_map(|entry| {
            let id = entry["id"].as_str()?.trim();
            if !is_valid_path_id(id) {
                return None;
            }
            let entry_label = entry["meta"]["label"]
                .as_str()
                .map(|s| s.trim().to_ascii_lowercase())
                .unwrap_or_default();
            let label_match = match wanted_label.as_deref() {
                Some(wl) if !entry_label.is_empty() => {
                    entry_label == wl || wl.contains(&entry_label) || entry_label.contains(wl)
                }
                _ => false,
            };
            let entry_ts = parse_timestamp_ms(&entry["createdAt"]);
            let distance = if entry_ts > 0 {
                entry_ts.abs_diff(created_at_ms)
            } else {
                u64::MAX
            };
            Some((!label_match, distance, id.to_owned()))
        })
        .min_by_key(|(label_miss, distance, _)| (*label_miss, *distance))
        .map(|(_, _, id)| id)
}

pub(crate) struct HandoffTrackerStore {
    path: PathBuf,
    items: Vec<TrackedHandoff>,
}

impl HandoffTrackerStore {
    pub(crate) fn load_or_default(path: PathBuf, now_ms: i64) -> Self {
        let mut items = Vec::new();
        let mut dirty = false;
        if let Ok(raw) = fs::read_to_string(&path) {
            if let Ok(parsed) = serde_json::from_str::<PersistedTrackerFile>(&raw) {
                let raw_len = parsed.items.len();
                items = parsed
                    .items
                    .into_iter()
                    .filter(|item| {
                        is_valid_path_id(&item.room_id)
                            && item.seq > 0
                            && is_valid_bot_id(&item.bot_id)
                            && !item.dispatch_id.trim().is_empty()
                            && !is_company_bot_or_context(
                                &item.bot_id,
                                item.bot_name.as_deref(),
                                None,
                                item.last_pr_url.as_deref(),
                            )
                    })
                    .collect();
                if items.len() != raw_len {
                    dirty = true;
                }
            }
        }
        let mut store = Self { path, items };
        if store.prune(now_ms) || dirty {
            let _ = store.save();
        }
        store
    }

    pub(crate) fn save(&self) -> std::result::Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let payload = PersistedTrackerFile {
            version: TRACKER_SCHEMA_VERSION,
            items: self.items.clone(),
        };
        let bytes = serde_json::to_vec(&payload)?;
        atomic_write_private(&self.path, &bytes)
    }

    pub(crate) fn items(&self) -> &[TrackedHandoff] {
        &self.items
    }

    pub(crate) fn get(&self, dispatch_id: &str) -> Option<&TrackedHandoff> {
        self.items.iter().find(|item| item.dispatch_id == dispatch_id)
    }

    pub(crate) fn prune(&mut self, now_ms: i64) -> bool {
        let before = self.items.len();
        self.items
            .retain(|item| now_ms.saturating_sub(item.created_at) < TASK_TTL_MS);
        while self.items.len() > MAX_TRACKED_TASKS {
            let drop_idx = self
                .items
                .iter()
                .enumerate()
                .filter(|(_, item)| item.last_status.is_terminal() && item.pending_receipt.is_none())
                .min_by_key(|(_, item)| (item.created_at, item.updated_at))
                .or_else(|| {
                    self.items
                        .iter()
                        .enumerate()
                        .min_by_key(|(_, item)| (item.created_at, item.updated_at))
                })
                .map(|(idx, _)| idx);
            if let Some(idx) = drop_idx {
                self.items.remove(idx);
            } else {
                break;
            }
        }
        self.items.len() != before
    }

    pub(crate) fn track(&mut self, input: NewTrackedHandoff, now_ms: i64) -> bool {
        let dispatch_id = input.dispatch_id.trim();
        let room_id = input.room_id.trim();
        let bot_id = input.bot_id.trim();
        let bot_name_clean = input
            .bot_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        if dispatch_id.is_empty()
            || !is_valid_path_id(room_id)
            || input.seq == 0
            || !is_valid_bot_id(bot_id)
        {
            return false;
        }
        if is_company_bot_or_context(bot_id, bot_name_clean.as_deref(), None, None) {
            return false;
        }

        let conv_id_clean = input
            .conversion_id
            .as_deref()
            .map(str::trim)
            .filter(|s| is_valid_path_id(s))
            .unwrap_or("")
            .to_owned();
        let env_clean = normalize_env(&input.environment);
        let target_clean = input
            .target_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);

        self.prune(now_ms);

        let existing_idx = self.items.iter().position(|item| {
            (!conv_id_clean.is_empty() && item.conversion_id == conv_id_clean)
                || item.dispatch_id == dispatch_id
                || (target_clean.is_some()
                    && item.target_id == target_clean
                    && item.room_id == room_id
                    && item.seq == input.seq
                    && item.bot_id == bot_id
                    && item.environment == env_clean)
        });

        if let Some(idx) = existing_idx {
            let item = &mut self.items[idx];
            let mut changed = false;
            if item.conversion_id.is_empty() && !conv_id_clean.is_empty() {
                item.conversion_id = conv_id_clean;
                changed = true;
            }
            if item.item_number.is_none() && input.item_number.is_some_and(is_valid_bot_item) {
                item.item_number = input.item_number;
                changed = true;
            }
            if item.chat_id.is_none() {
                if let Some(cid) = input.chat_id.filter(|s| !s.trim().is_empty()) {
                    item.chat_id = Some(cid.trim().to_owned());
                    changed = true;
                }
            }
            if item.bot_name.is_none() && bot_name_clean.is_some() {
                item.bot_name = bot_name_clean;
                changed = true;
            }
            if item.subject.is_none() {
                if let Some(subj) = input.subject.filter(|s| !s.trim().is_empty()) {
                    item.subject = Some(subj.trim().chars().take(120).collect());
                    changed = true;
                }
            }
            if item.profile.is_none() {
                if let Some(prof) = input.profile.filter(|s| !s.trim().is_empty()) {
                    item.profile = Some(prof);
                    changed = true;
                }
            }
            if changed {
                item.updated_at = now_ms;
                let _ = self.save();
            }
            return true;
        }

        let record = TrackedHandoff {
            conversion_id: conv_id_clean,
            dispatch_id: dispatch_id.to_owned(),
            room_id: room_id.to_owned(),
            seq: input.seq,
            bot_id: bot_id.to_owned(),
            environment: env_clean,
            item_number: input.item_number.filter(|&n| is_valid_bot_item(n)),
            created_at: now_ms,
            last_status: TrackedTaskStatus::Delivered,
            bot_name: bot_name_clean,
            chat_id: input
                .chat_id
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty()),
            subject: input
                .subject
                .map(|s| s.trim().chars().take(120).collect::<String>())
                .filter(|s| !s.is_empty()),
            target_id: target_clean,
            profile: input.profile.filter(|s| !s.trim().is_empty()),
            last_reported_status: None,
            last_summary: None,
            last_error_code: None,
            last_pr_url: None,
            last_question_dedupe: None,
            pending_receipt: None,
            updated_at: now_ms,
        };
        self.items.push(record);
        self.prune(now_ms);
        let _ = self.save();
        true
    }

    pub(crate) fn has_in_flight(&self) -> bool {
        self.items.iter().any(|item| !item.last_status.is_terminal())
    }

    pub(crate) fn has_pending_callbacks(&self) -> bool {
        self.items.iter().any(|item| item.pending_receipt.is_some())
    }

    pub(crate) fn has_work(&self) -> bool {
        self.has_in_flight() || self.has_pending_callbacks()
    }

    pub(crate) fn apply_observation(
        &mut self,
        dispatch_id: &str,
        obs: ObservedStatusUpdate,
        now_ms: i64,
    ) -> bool {
        let Some(idx) = self
            .items
            .iter()
            .position(|item| item.dispatch_id == dispatch_id)
        else {
            return false;
        };
        let rec = &mut self.items[idx];
        if obs.is_company_context
            || is_company_bot_or_context(
                &rec.bot_id,
                rec.bot_name.as_deref(),
                obs.repo_hint.as_deref(),
                obs.pr_url.as_deref(),
            )
        {
            return false;
        }
        if rec.last_status.is_terminal() {
            return false;
        }
        if !obs.status.is_reportable() {
            return false;
        }
        if rec.item_number.is_none() && obs.bot_item.is_some_and(is_valid_bot_item) {
            rec.item_number = obs.bot_item;
        }

        let state_changed = obs.status != rec.last_status
            || (obs.status == TrackedTaskStatus::NeedsYou
                && rec.last_status == TrackedTaskStatus::NeedsYou
                && obs.question_dedupe.is_some()
                && obs.question_dedupe != rec.last_question_dedupe);
        if !state_changed {
            return false;
        }

        let clean_summary = obs.summary.as_deref().and_then(sanitize_summary);
        let clean_pr_url = sanitize_receipt_pr_url(obs.pr_url.as_deref(), obs.repo_hint.as_deref());
        let clean_error_code = if obs.status == TrackedTaskStatus::Failed {
            Some(
                sanitize_error_code(obs.error_code.as_deref())
                    .unwrap_or_else(|| "FAILED".to_owned()),
            )
        } else {
            None
        };

        rec.last_status = obs.status;
        rec.updated_at = now_ms;
        rec.last_question_dedupe = if obs.status == TrackedTaskStatus::NeedsYou {
            obs.question_dedupe
        } else {
            None
        };
        if clean_summary.is_some() {
            rec.last_summary = clean_summary.clone();
        }
        rec.last_error_code = clean_error_code.clone();
        if clean_pr_url.is_some() {
            rec.last_pr_url = clean_pr_url.clone();
        }

        let payload = ReceiptCallbackPayload::new(
            obs.status,
            clean_summary,
            clean_error_code,
            clean_pr_url,
            rec.item_number,
        );
        rec.pending_receipt = Some(PendingReceiptCallback {
            payload,
            attempts: 0,
            next_retry_at_ms: now_ms,
            last_error: None,
        });
        let _ = self.save();
        true
    }

    pub(crate) fn set_resolved_conversion_id(&mut self, dispatch_id: &str, conversion_id: String) {
        if !is_valid_path_id(&conversion_id) {
            return;
        }
        if let Some(rec) = self
            .items
            .iter_mut()
            .find(|item| item.dispatch_id == dispatch_id)
        {
            if rec.conversion_id != conversion_id {
                rec.conversion_id = conversion_id;
                let _ = self.save();
            }
        }
    }

    pub(crate) fn mark_callback_delivered(
        &mut self,
        dispatch_id: &str,
        reported_status: TrackedTaskStatus,
        now_ms: i64,
    ) {
        if let Some(rec) = self
            .items
            .iter_mut()
            .find(|item| item.dispatch_id == dispatch_id)
        {
            rec.pending_receipt = None;
            rec.last_reported_status = Some(reported_status);
            rec.updated_at = now_ms;
            let _ = self.save();
        }
    }

    pub(crate) fn mark_callback_retryable(
        &mut self,
        dispatch_id: &str,
        now_ms: i64,
        error: String,
    ) {
        let Some(rec) = self
            .items
            .iter_mut()
            .find(|item| item.dispatch_id == dispatch_id)
        else {
            return;
        };
        let Some(pending) = rec.pending_receipt.as_mut() else {
            return;
        };
        pending.attempts = pending.attempts.saturating_add(1);
        if pending.attempts >= MAX_RECEIPT_RETRY_ATTEMPTS {
            rec.pending_receipt = None;
        } else {
            let delay_secs = retry_backoff_secs(pending.attempts);
            pending.next_retry_at_ms = now_ms.saturating_add((delay_secs as i64) * 1000);
            pending.last_error = Some(error.chars().take(120).collect());
        }
        rec.updated_at = now_ms;
        let _ = self.save();
    }

    pub(crate) fn mark_callback_permanent_drop(
        &mut self,
        dispatch_id: &str,
        mark_terminal_failed: bool,
        now_ms: i64,
    ) {
        if let Some(rec) = self
            .items
            .iter_mut()
            .find(|item| item.dispatch_id == dispatch_id)
        {
            rec.pending_receipt = None;
            if mark_terminal_failed && !rec.last_status.is_terminal() {
                rec.last_status = TrackedTaskStatus::Failed;
            }
            rec.updated_at = now_ms;
            let _ = self.save();
        }
    }

    pub(crate) fn expedite_callbacks(&mut self, now_ms: i64) -> bool {
        let mut changed = false;
        for item in &mut self.items {
            if let Some(pending) = item.pending_receipt.as_mut() {
                if pending.next_retry_at_ms > now_ms {
                    pending.next_retry_at_ms = now_ms;
                    changed = true;
                }
            }
        }
        if changed {
            let _ = self.save();
        }
        changed
    }

    pub(crate) fn due_callbacks(&self, now_ms: i64) -> Vec<TrackedHandoff> {
        self.items
            .iter()
            .filter(|item| {
                item.pending_receipt
                    .as_ref()
                    .is_some_and(|p| p.next_retry_at_ms <= now_ms)
            })
            .cloned()
            .collect()
    }
}

struct TrackerInner {
    loaded: bool,
    path: Option<PathBuf>,
    store: Option<HandoffTrackerStore>,
    app: Option<tauri::AppHandle>,
    home: Option<PathBuf>,
    last_focus_check: Option<Instant>,
    last_online_flush: Option<Instant>,
    last_probe_by_bot: HashMap<(String, String), Instant>,
}

impl Default for TrackerInner {
    fn default() -> Self {
        Self {
            loaded: false,
            path: None,
            store: None,
            app: None,
            home: None,
            last_focus_check: None,
            last_online_flush: None,
            last_probe_by_bot: HashMap::new(),
        }
    }
}

struct CheckGuard {
    flag: Arc<AtomicBool>,
}

impl Drop for CheckGuard {
    fn drop(&mut self) {
        self.flag.store(false, Ordering::Release);
    }
}

#[derive(Clone, Default)]
pub(crate) struct OrcaHandoffTrackerState {
    has_work: Arc<AtomicBool>,
    in_flight_check: Arc<AtomicBool>,
    wake_count: Arc<AtomicUsize>,
    inner: Arc<Mutex<TrackerInner>>,
}

impl OrcaHandoffTrackerState {
    pub(crate) fn has_work(&self) -> bool {
        self.has_work.load(Ordering::Acquire)
    }

    #[cfg(test)]
    pub(crate) fn wake_count(&self) -> usize {
        self.wake_count.load(Ordering::Acquire)
    }

    fn ensure_loaded_locked(&self, inner: &mut TrackerInner, path: &Path, now_ms: i64) {
        if inner.loaded {
            return;
        }
        let store = HandoffTrackerStore::load_or_default(path.to_path_buf(), now_ms);
        self.has_work.store(store.has_work(), Ordering::Release);
        inner.path = Some(path.to_path_buf());
        inner.store = Some(store);
        inner.loaded = true;
    }

    pub(crate) fn init_lazy(&self, app: tauri::AppHandle, home: PathBuf) {
        let path = tracker_file_path_for_app(&app);
        let Ok(mut inner) = self.inner.lock() else {
            return;
        };
        inner.app = Some(app);
        inner.home = Some(home);
        let Some(path) = path else {
            self.has_work.store(false, Ordering::Release);
            return;
        };
        inner.path = Some(path.clone());
        if !path.is_file() {
            // Fast path: no tracker file means zero disk reads, zero threads, zero timers.
            self.has_work.store(false, Ordering::Release);
            return;
        }
        self.ensure_loaded_locked(&mut inner, &path, now_millis());
    }

    pub(crate) fn record_for_path(
        &self,
        path: &Path,
        input: NewTrackedHandoff,
        now_ms: i64,
    ) -> bool {
        let Ok(mut inner) = self.inner.lock() else {
            return false;
        };
        self.ensure_loaded_locked(&mut inner, path, now_ms);
        let Some(store) = inner.store.as_mut() else {
            return false;
        };
        let ok = store.track(input, now_ms);
        self.has_work.store(store.has_work(), Ordering::Release);
        ok
    }

    fn try_acquire_check(&self) -> Option<CheckGuard> {
        self.in_flight_check
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .ok()
            .map(|_| CheckGuard {
                flag: Arc::clone(&self.in_flight_check),
            })
    }

    pub(crate) fn notify_window_focus_at(&self, now: Instant) -> bool {
        if !self.has_work.load(Ordering::Acquire) {
            return false;
        }
        let Ok(mut inner) = self.inner.lock() else {
            return false;
        };
        if !inner
            .store
            .as_ref()
            .is_some_and(HandoffTrackerStore::has_work)
        {
            self.has_work.store(false, Ordering::Release);
            return false;
        }
        if inner
            .last_focus_check
            .is_some_and(|prev| now.saturating_duration_since(prev) < FOCUS_CHECK_COOLDOWN)
        {
            return false;
        }
        inner.last_focus_check = Some(now);
        self.wake_count.fetch_add(1, Ordering::AcqRel);
        true
    }

    pub(crate) fn notify_online_at(&self, now: Instant, now_ms: i64) -> bool {
        if !self.has_work.load(Ordering::Acquire) {
            return false;
        }
        let Ok(mut inner) = self.inner.lock() else {
            return false;
        };
        let has_work = inner
            .store
            .as_ref()
            .is_some_and(HandoffTrackerStore::has_work);
        if !has_work {
            self.has_work.store(false, Ordering::Release);
            return false;
        }
        if inner
            .last_online_flush
            .is_some_and(|prev| now.saturating_duration_since(prev) < ONLINE_FLUSH_COOLDOWN)
        {
            return false;
        }
        inner.last_online_flush = Some(now);
        if let Some(store) = inner.store.as_mut() {
            store.expedite_callbacks(now_ms);
        }
        self.wake_count.fetch_add(1, Ordering::AcqRel);
        true
    }

    /// Reconciles active tasks and flushes due callbacks via injected runners (zero real I/O).
    /// Returns immediately with zero runner calls when no active task or pending callback exists.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn reconcile_with_runners<FList, FShow, FPost>(
        &self,
        path: &Path,
        snapshot: Option<&OrcaNeedsYouSnapshot>,
        now_inst: Instant,
        now_ms: i64,
        probe_cooldown: Duration,
        mut list_items: FList,
        mut show_item: FShow,
        mut post_receipt: FPost,
    ) where
        FList: FnMut(&str, &str) -> std::result::Result<Vec<ObservedOrcaItem>, String>,
        FShow: FnMut(&str, &str) -> Option<ItemDetailConclusion>,
        FPost: FnMut(&TrackedHandoff, &ReceiptCallbackPayload) -> CallbackDeliveryOutcome,
    {
        if !self.has_work.load(Ordering::Acquire) {
            let has_file = path.is_file();
            if !has_file {
                return;
            }
            let Ok(mut inner) = self.inner.lock() else {
                return;
            };
            self.ensure_loaded_locked(&mut inner, path, now_ms);
            if !inner
                .store
                .as_ref()
                .is_some_and(HandoffTrackerStore::has_work)
            {
                self.has_work.store(false, Ordering::Release);
                return;
            }
        }
        let Some(_guard) = self.try_acquire_check() else {
            return;
        };
        self.wake_count.fetch_add(1, Ordering::AcqRel);

        let (active_tasks, bots_to_probe) = {
            let Ok(mut inner) = self.inner.lock() else {
                return;
            };
            self.ensure_loaded_locked(&mut inner, path, now_ms);
            let TrackerInner {
                store,
                last_probe_by_bot,
                ..
            } = &mut *inner;
            let Some(store) = store.as_mut() else {
                return;
            };
            store.prune(now_ms);
            if let Some(snap) = snapshot {
                apply_free_monitor_observations(store, snap, now_ms);
            }
            let active: Vec<TrackedHandoff> = store
                .items()
                .iter()
                .filter(|t| !t.last_status.is_terminal())
                .cloned()
                .collect();
            let mut seen_bots = HashSet::new();
            let mut to_probe = Vec::new();
            for task in &active {
                let bot_key = (task.environment.clone(), task.bot_id.clone());
                if !seen_bots.insert(bot_key.clone()) {
                    continue;
                }
                let due = last_probe_by_bot
                    .get(&bot_key)
                    .is_none_or(|prev| now_inst.saturating_duration_since(*prev) >= probe_cooldown);
                if due {
                    last_probe_by_bot.insert(bot_key.clone(), now_inst);
                    let selector = task
                        .bot_name
                        .as_deref()
                        .filter(|s| is_valid_bot_name(s))
                        .unwrap_or(&task.bot_id)
                        .to_owned();
                    to_probe.push((bot_key.0, bot_key.1, selector));
                }
            }
            self.has_work.store(store.has_work(), Ordering::Release);
            (active, to_probe)
        };

        let mut fetched_by_bot: HashMap<(String, String), Vec<ObservedOrcaItem>> = HashMap::new();
        for (env, bot_id, selector) in bots_to_probe {
            if let Ok(items) = list_items(&env, &selector) {
                fetched_by_bot.insert((env, bot_id), items);
            }
        }

        let mut updates: Vec<(String, ObservedStatusUpdate)> = Vec::new();
        for task in &active_tasks {
            let key = (task.environment.clone(), task.bot_id.clone());
            let Some(items) = fetched_by_bot.get(&key) else {
                continue;
            };
            let Some(matched) = match_item_for_task(task, items) else {
                continue;
            };
            if matched.is_company_context {
                continue;
            }
            let mut summary = matched.summary.clone();
            let mut pr_url = matched.pr_url.clone();
            let mut error_code = matched.error_code.clone();
            let mut repo_hint = matched.repo_hint.clone();
            let mut is_company = matched.is_company_context;
            let needs_detail = matched.status.is_terminal()
                && (summary.is_none() || summary.as_deref() == Some(matched.title.as_str()));
            if needs_detail {
                if let Some(detail) = show_item(&task.environment, &matched.uid) {
                    if detail.is_company_context {
                        is_company = true;
                        summary = None;
                        pr_url = None;
                    } else {
                        if detail.summary.is_some() {
                            summary = detail.summary;
                        }
                        if pr_url.is_none() {
                            pr_url = detail.pr_url;
                        }
                        if error_code.is_none() {
                            error_code = detail.error_code;
                        }
                        if repo_hint.is_none() {
                            repo_hint = detail.repo_hint;
                        }
                    }
                }
            }
            updates.push((
                task.dispatch_id.clone(),
                ObservedStatusUpdate {
                    status: matched.status,
                    summary,
                    error_code,
                    pr_url,
                    bot_item: Some(matched.number),
                    repo_hint,
                    question_dedupe: matched.question_dedupe.clone(),
                    is_company_context: is_company,
                },
            ));
        }

        let due_callbacks = {
            let Ok(mut inner) = self.inner.lock() else {
                return;
            };
            let Some(store) = inner.store.as_mut() else {
                return;
            };
            for (dispatch_id, obs) in updates {
                store.apply_observation(&dispatch_id, obs, now_ms);
            }
            store.due_callbacks(now_ms)
        };

        let mut outcomes = Vec::with_capacity(due_callbacks.len());
        for task in due_callbacks {
            let Some(pending) = task.pending_receipt.as_ref() else {
                continue;
            };
            let outcome = if is_company_bot_or_context(
                &task.bot_id,
                task.bot_name.as_deref(),
                None,
                pending.payload.pr_url.as_deref(),
            ) {
                CallbackDeliveryOutcome::PermanentDrop {
                    mark_terminal_failed: true,
                }
            } else {
                post_receipt(&task, &pending.payload)
            };
            outcomes.push((task.dispatch_id, pending.payload.status, outcome));
        }

        if let Ok(mut inner) = self.inner.lock() {
            if let Some(store) = inner.store.as_mut() {
                for (dispatch_id, status, outcome) in outcomes {
                    match outcome {
                        CallbackDeliveryOutcome::Delivered => {
                            store.mark_callback_delivered(&dispatch_id, status, now_ms);
                        }
                        CallbackDeliveryOutcome::PermanentDrop {
                            mark_terminal_failed,
                        } => {
                            store.mark_callback_permanent_drop(
                                &dispatch_id,
                                mark_terminal_failed,
                                now_ms,
                            );
                        }
                        CallbackDeliveryOutcome::Retryable { error } => {
                            store.mark_callback_retryable(&dispatch_id, now_ms, error);
                        }
                    }
                }
                self.has_work.store(store.has_work(), Ordering::Release);
            }
        }
    }
}

fn apply_free_monitor_observations(
    store: &mut HandoffTrackerStore,
    snapshot: &OrcaNeedsYouSnapshot,
    now_ms: i64,
) {
    let active: Vec<TrackedHandoff> = store
        .items()
        .iter()
        .filter(|item| !item.last_status.is_terminal())
        .cloned()
        .collect();
    for task in active {
        let task_env = RemoteEnvBackoffTracker::normalize_env_key(&task.environment);
        if let Some(item) = snapshot.items.iter().find(|it| {
            let item_env = it
                .environment
                .as_deref()
                .map(RemoteEnvBackoffTracker::normalize_env_key)
                .unwrap_or("local");
            item_env.eq_ignore_ascii_case(task_env)
                && it.bot_id == task.bot_id
                && task.item_number.is_some_and(|n| n == it.number)
        }) {
            let summary = if !item.question_gist.is_empty() {
                Some(item.question_gist.clone())
            } else {
                Some(item.title.clone())
            };
            let is_company = is_company_bot_or_context(
                &item.bot_id,
                Some(&item.bot_name),
                None,
                None,
            ) || auto_evolve_relay::is_company_repo_or_url(Some(&item.title), None);
            store.apply_observation(
                &task.dispatch_id,
                ObservedStatusUpdate {
                    status: TrackedTaskStatus::NeedsYou,
                    summary,
                    error_code: None,
                    pr_url: None,
                    bot_item: Some(item.number),
                    repo_hint: None,
                    question_dedupe: (!item.dedupe_key.is_empty())
                        .then(|| item.dedupe_key.clone()),
                    is_company_context: is_company,
                },
                now_ms,
            );
            continue;
        }
        if task.last_status == TrackedTaskStatus::Delivered {
            let bot_working = snapshot.bots.iter().any(|b| {
                let bot_env = b
                    .environment
                    .as_deref()
                    .map(RemoteEnvBackoffTracker::normalize_env_key)
                    .unwrap_or("local");
                bot_env.eq_ignore_ascii_case(task_env) && b.id == task.bot_id && b.working
            });
            if bot_working {
                store.apply_observation(
                    &task.dispatch_id,
                    ObservedStatusUpdate {
                        status: TrackedTaskStatus::Running,
                        summary: task.subject.clone(),
                        error_code: None,
                        pr_url: None,
                        bot_item: task.item_number,
                        repo_hint: None,
                        question_dedupe: None,
                        is_company_context: false,
                    },
                    now_ms,
                );
            }
        }
    }
}

fn fetch_bot_items_all_cli(
    exe: &Path,
    home: &Path,
    env: &str,
    bot_id: &str,
    selector: &str,
    fallback_bot_name: &str,
) -> std::result::Result<Vec<ObservedOrcaItem>, RunError> {
    let norm_env = RemoteEnvBackoffTracker::normalize_env_key(env);
    let args = vec![
        "bot".to_owned(),
        "item".to_owned(),
        "list".to_owned(),
        "--environment".to_owned(),
        norm_env.to_owned(),
        "--bot".to_owned(),
        selector.to_owned(),
        "--all".to_owned(),
        "--limit".to_owned(),
        ITEM_LIST_LIMIT.to_string(),
        "--json".to_owned(),
    ];
    let timeout = if norm_env == "local" {
        CLI_TIMEOUT
    } else {
        REMOTE_CLI_TIMEOUT
    };
    let out: CommandOutput = run_orca_command(exe, home, &args, timeout)?;
    if !out.success {
        return Err(RunError::Spawn("读取 Orca 任务状态失败".to_owned()));
    }
    parse_bot_items_all(&out.stdout, bot_id, fallback_bot_name)
        .map_err(|_| RunError::Spawn("解析 Orca 任务状态失败".to_owned()))
}

fn fetch_item_show_detail_cli(
    exe: &Path,
    home: &Path,
    env: &str,
    uid: &str,
) -> Option<ItemDetailConclusion> {
    let norm_env = RemoteEnvBackoffTracker::normalize_env_key(env);
    let args = vec![
        "bot".to_owned(),
        "item".to_owned(),
        "show".to_owned(),
        uid.to_owned(),
        "--environment".to_owned(),
        norm_env.to_owned(),
        "--json".to_owned(),
    ];
    let timeout = if norm_env == "local" {
        CLI_TIMEOUT
    } else {
        REMOTE_CLI_TIMEOUT
    };
    let out = run_orca_command(exe, home, &args, timeout).ok()?;
    if !out.success {
        return None;
    }
    parse_item_show_detail(&out.stdout)
}

fn resolve_conversion_id_via_http(
    client: &Client,
    room_id: &str,
    seq: u64,
    bot_name: Option<&str>,
    created_at_ms: i64,
) -> std::result::Result<String, String> {
    if !is_valid_path_id(room_id) || seq == 0 {
        return Err("invalid_room_or_seq".to_owned());
    }
    let url = format!("{HOST}/conversations/{}/conversions?seqs={seq}", room_id.trim());
    let resp = client
        .get(url)
        .timeout(RECEIPT_HTTP_TIMEOUT)
        .send()
        .map_err(|e| e.to_string())?;
    let status = resp.status().as_u16();
    if status == 401 || status == 408 || status == 429 || status >= 500 {
        return Err(format!("http_{status}"));
    }
    if !resp.status().is_success() {
        return Err(format!("http_{status}"));
    }
    let body: Value = resp.json().map_err(|e| e.to_string())?;
    resolve_conversion_id_from_list(&body, seq, bot_name, created_at_ms)
        .ok_or_else(|| "conversion_not_found".to_owned())
}

fn dispatch_receipt_via_session(
    state: &State,
    task: &TrackedHandoff,
    payload: &ReceiptCallbackPayload,
) -> (Option<String>, CallbackDeliveryOutcome) {
    let Some(session) = state.http_session() else {
        return (
            None,
            CallbackDeliveryOutcome::Retryable {
                error: "no_session".to_owned(),
            },
        );
    };
    let Some(client) = session.client else {
        return (
            None,
            CallbackDeliveryOutcome::Retryable {
                error: "offline".to_owned(),
            },
        );
    };
    if let Some(expected_profile) = task.profile.as_deref() {
        if expected_profile != session.profile {
            return (
                None,
                CallbackDeliveryOutcome::PermanentDrop {
                    mark_terminal_failed: false,
                },
            );
        }
    }

    let mut resolved_conv_id = (!task.conversion_id.trim().is_empty())
        .then(|| task.conversion_id.trim().to_owned());
    let newly_resolved = if resolved_conv_id.is_none() {
        match resolve_conversion_id_via_http(
            &client,
            &task.room_id,
            task.seq,
            task.bot_name.as_deref(),
            task.created_at,
        ) {
            Ok(id) => {
                resolved_conv_id = Some(id.clone());
                Some(id)
            }
            Err(err) => {
                return (None, CallbackDeliveryOutcome::Retryable { error: err });
            }
        }
    } else {
        None
    };

    let Some(conv_id) = resolved_conv_id.as_deref() else {
        return (
            None,
            CallbackDeliveryOutcome::Retryable {
                error: "missing_conversion_id".to_owned(),
            },
        );
    };

    let Some(req) =
        build_receipt_request(&client, HOST, &task.room_id, task.seq, conv_id, payload)
    else {
        return (
            newly_resolved,
            CallbackDeliveryOutcome::PermanentDrop {
                mark_terminal_failed: true,
            },
        );
    };

    let resp = match req.send() {
        Ok(r) => r,
        Err(err) => {
            return (
                newly_resolved,
                CallbackDeliveryOutcome::Retryable {
                    error: err.to_string(),
                },
            );
        }
    };
    let status_code = resp.status().as_u16();
    if resp.status().is_success() {
        if let Ok(body) = resp.json::<Value>() {
            if let Some(code) = body.get("code").and_then(Value::as_i64) {
                if code != 0 {
                    return (
                        newly_resolved,
                        CallbackDeliveryOutcome::Retryable {
                            error: format!("api_code_{code}"),
                        },
                    );
                }
            }
        }
        return (newly_resolved, CallbackDeliveryOutcome::Delivered);
    }
    (
        newly_resolved,
        classify_receipt_http_error(status_code, payload.status),
    )
}

pub(crate) fn classify_receipt_http_error(
    status_code: u16,
    payload_status: TrackedTaskStatus,
) -> CallbackDeliveryOutcome {
    if status_code == 400 && payload_status == TrackedTaskStatus::Running {
        // Backward-compat: server receipt endpoint may only accept needs_you/done/failed today.
        return CallbackDeliveryOutcome::PermanentDrop {
            mark_terminal_failed: false,
        };
    }
    if matches!(status_code, 403 | 404 | 409) {
        return CallbackDeliveryOutcome::PermanentDrop {
            mark_terminal_failed: true,
        };
    }
    CallbackDeliveryOutcome::Retryable {
        error: format!("http_{status_code}"),
    }
}

fn run_live_reconcile(
    app: &tauri::AppHandle,
    home: &Path,
    snapshot: Option<&OrcaNeedsYouSnapshot>,
    allow_cli_probe: bool,
) {
    let Some(tracker) = app.try_state::<OrcaHandoffTrackerState>() else {
        return;
    };
    if !tracker.has_work() {
        return;
    }
    let Some(_guard) = tracker.try_acquire_check() else {
        return;
    };
    let Some(path) = tracker_file_path_for_app(app) else {
        return;
    };
    let now_inst = Instant::now();
    let now_ms = now_millis();

    let (active_tasks, bots_to_probe) = {
        let Ok(mut inner) = tracker.inner.lock() else {
            return;
        };
        tracker.ensure_loaded_locked(&mut inner, &path, now_ms);
        let TrackerInner {
            store,
            last_probe_by_bot,
            ..
        } = &mut *inner;
        let Some(store) = store.as_mut() else {
            return;
        };
        store.prune(now_ms);
        if let Some(snap) = snapshot {
            apply_free_monitor_observations(store, snap, now_ms);
        }
        let active: Vec<TrackedHandoff> = store
            .items()
            .iter()
            .filter(|t| !t.last_status.is_terminal())
            .cloned()
            .collect();
        let mut to_probe = Vec::new();
        if allow_cli_probe {
            let mut seen_bots = HashSet::new();
            for task in &active {
                let key = (task.environment.clone(), task.bot_id.clone());
                if !seen_bots.insert(key.clone()) {
                    continue;
                }
                if key.0 != "local" && should_skip_remote_env(app, &key.0) {
                    continue;
                }
                let due = last_probe_by_bot
                    .get(&key)
                    .is_none_or(|prev| now_inst.saturating_duration_since(*prev) >= ITEM_PROBE_COOLDOWN);
                if due {
                    last_probe_by_bot.insert(key.clone(), now_inst);
                    let fallback_name = task.bot_name.clone().unwrap_or_default();
                    let selector = task
                        .bot_name
                        .as_deref()
                        .filter(|s| is_valid_bot_name(s))
                        .unwrap_or(&task.bot_id)
                        .to_owned();
                    to_probe.push((key.0, key.1, selector, fallback_name));
                }
            }
        }
        tracker.has_work.store(store.has_work(), Ordering::Release);
        (active, to_probe)
    };

    let mut updates: Vec<(String, ObservedStatusUpdate)> = Vec::new();
    if !bots_to_probe.is_empty() {
        if let Some(exe) = resolve_orca_executable(home) {
            let results = run_bounded_pool(&bots_to_probe, MAX_CONCURRENT_ITEM_LISTS, |target| {
                let (env, bot_id, selector, fallback_name) = target;
                let res = fetch_bot_items_all_cli(&exe, home, env, bot_id, selector, fallback_name);
                (env.clone(), bot_id.clone(), res)
            });
            let mut fetched_by_bot: HashMap<(String, String), Vec<ObservedOrcaItem>> =
                HashMap::new();
            for (env, bot_id, res) in results {
                match res {
                    Ok(items) => {
                        if env != "local" {
                            record_remote_env_success(app, &env);
                        }
                        fetched_by_bot.insert((env, bot_id), items);
                    }
                    Err(_) => {
                        if env != "local" {
                            record_remote_env_failure(app, &env);
                        }
                    }
                }
            }
            for task in &active_tasks {
                let key = (task.environment.clone(), task.bot_id.clone());
                let Some(items) = fetched_by_bot.get(&key) else {
                    continue;
                };
                let Some(matched) = match_item_for_task(task, items) else {
                    continue;
                };
                if matched.is_company_context {
                    continue;
                }
                let mut summary = matched.summary.clone();
                let mut pr_url = matched.pr_url.clone();
                let mut error_code = matched.error_code.clone();
                let mut repo_hint = matched.repo_hint.clone();
                let mut is_company = matched.is_company_context;
                let needs_detail = matched.status.is_terminal()
                    && (summary.is_none() || summary.as_deref() == Some(matched.title.as_str()));
                if needs_detail {
                    if let Some(detail) =
                        fetch_item_show_detail_cli(&exe, home, &task.environment, &matched.uid)
                    {
                        if detail.is_company_context {
                            is_company = true;
                            summary = None;
                            pr_url = None;
                        } else {
                            if detail.summary.is_some() {
                                summary = detail.summary;
                            }
                            if pr_url.is_none() {
                                pr_url = detail.pr_url;
                            }
                            if error_code.is_none() {
                                error_code = detail.error_code;
                            }
                            if repo_hint.is_none() {
                                repo_hint = detail.repo_hint;
                            }
                        }
                    }
                }
                updates.push((
                    task.dispatch_id.clone(),
                    ObservedStatusUpdate {
                        status: matched.status,
                        summary,
                        error_code,
                        pr_url,
                        bot_item: Some(matched.number),
                        repo_hint,
                        question_dedupe: matched.question_dedupe.clone(),
                        is_company_context: is_company,
                    },
                ));
            }
        }
    }

    let due_callbacks = {
        let Ok(mut inner) = tracker.inner.lock() else {
            return;
        };
        let Some(store) = inner.store.as_mut() else {
            return;
        };
        for (dispatch_id, obs) in updates {
            store.apply_observation(&dispatch_id, obs, now_ms);
        }
        store.due_callbacks(now_ms)
    };

    if due_callbacks.is_empty() {
        if let Ok(inner) = tracker.inner.lock() {
            if let Some(store) = inner.store.as_ref() {
                tracker.has_work.store(store.has_work(), Ordering::Release);
            }
        }
        return;
    }

    let Some(app_state) = app.try_state::<State>() else {
        return;
    };
    let mut outcomes = Vec::with_capacity(due_callbacks.len());
    for task in due_callbacks {
        let Some(pending) = task.pending_receipt.as_ref() else {
            continue;
        };
        if is_company_bot_or_context(
            &task.bot_id,
            task.bot_name.as_deref(),
            None,
            pending.payload.pr_url.as_deref(),
        ) {
            outcomes.push((
                task.dispatch_id,
                None,
                pending.payload.status,
                CallbackDeliveryOutcome::PermanentDrop {
                    mark_terminal_failed: true,
                },
            ));
            continue;
        }
        let (newly_resolved, outcome) =
            dispatch_receipt_via_session(&app_state, &task, &pending.payload);
        outcomes.push((task.dispatch_id, newly_resolved, pending.payload.status, outcome));
    }

    if let Ok(mut inner) = tracker.inner.lock() {
        if let Some(store) = inner.store.as_mut() {
            for (dispatch_id, newly_resolved, status, outcome) in outcomes {
                if let Some(conv_id) = newly_resolved {
                    store.set_resolved_conversion_id(&dispatch_id, conv_id);
                }
                match outcome {
                    CallbackDeliveryOutcome::Delivered => {
                        store.mark_callback_delivered(&dispatch_id, status, now_ms);
                    }
                    CallbackDeliveryOutcome::PermanentDrop {
                        mark_terminal_failed,
                    } => {
                        store.mark_callback_permanent_drop(
                            &dispatch_id,
                            mark_terminal_failed,
                            now_ms,
                        );
                    }
                    CallbackDeliveryOutcome::Retryable { error } => {
                        store.mark_callback_retryable(&dispatch_id, now_ms, error);
                    }
                }
            }
            tracker.has_work.store(store.has_work(), Ordering::Release);
        }
    };
}

pub(crate) fn init(app: tauri::AppHandle, home: PathBuf) {
    if let Some(tracker) = app.try_state::<OrcaHandoffTrackerState>() {
        tracker.init_lazy(app.clone(), home);
    }
}

pub(crate) fn record_handoff(app: &tauri::AppHandle, _home: &Path, input: NewTrackedHandoff) -> bool {
    let Some(tracker) = app.try_state::<OrcaHandoffTrackerState>() else {
        return false;
    };
    let Some(path) = tracker_file_path_for_app(app) else {
        return false;
    };
    tracker.record_for_path(&path, input, now_millis())
}

pub(crate) fn on_monitor_snapshot(
    app: &tauri::AppHandle,
    home: &Path,
    snapshot: &OrcaNeedsYouSnapshot,
) {
    let Some(tracker) = app.try_state::<OrcaHandoffTrackerState>() else {
        return;
    };
    if !tracker.has_work() {
        return;
    }
    run_live_reconcile(app, home, Some(snapshot), true);
}

pub(crate) fn on_window_focus(app: &tauri::AppHandle) {
    let Some(tracker) = app.try_state::<OrcaHandoffTrackerState>() else {
        return;
    };
    if !tracker.notify_window_focus_at(Instant::now()) {
        return;
    }
    let app_clone = app.clone();
    let Ok(home) = app.path().home_dir() else {
        return;
    };
    tauri::async_runtime::spawn_blocking(move || {
        let snap = cached_snapshot(&app_clone);
        run_live_reconcile(&app_clone, &home, Some(&snap), true);
    });
}

pub(crate) fn on_online(app: &tauri::AppHandle) {
    let Some(tracker) = app.try_state::<OrcaHandoffTrackerState>() else {
        return;
    };
    if !tracker.notify_online_at(Instant::now(), now_millis()) {
        return;
    }
    let app_clone = app.clone();
    let Ok(home) = app.path().home_dir() else {
        return;
    };
    tauri::async_runtime::spawn_blocking(move || {
        run_live_reconcile(&app_clone, &home, None, false);
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::os::unix::fs::PermissionsExt;
    use std::thread;

    fn sample_new_task(dispatch_id: &str, bot_id: &str, bot_name: &str) -> NewTrackedHandoff {
        NewTrackedHandoff {
            conversion_id: Some(format!("conv_{dispatch_id}")),
            dispatch_id: dispatch_id.to_owned(),
            room_id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_owned(),
            seq: 101,
            bot_id: bot_id.to_owned(),
            bot_name: Some(bot_name.to_owned()),
            environment: "local".to_owned(),
            item_number: Some(190),
            chat_id: Some("chat-190".to_owned()),
            subject: Some("优化消息回执追踪".to_owned()),
            target_id: Some(format!("orca_{dispatch_id}")),
            profile: Some("prof_1".to_owned()),
        }
    }

    #[test]
    fn persists_contract_keys_enforces_50_cap_7day_ttl_and_dedups() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(TRACKER_FILE_NAME);
        let t0 = 1_767_150_000_000i64;

        let mut store = HandoffTrackerStore::load_or_default(path.clone(), t0);
        assert!(store.track(
            sample_new_task("d1", "bot_pd", "产品经理-乔布斯（24h）"),
            t0
        ));
        // Duplicate by dispatchId merges missing fields without duplicating.
        let mut dup = sample_new_task("d1", "bot_pd", "产品经理-乔布斯（24h）");
        dup.conversion_id = None;
        dup.item_number = Some(191);
        assert!(store.track(dup, t0 + 1_000));
        assert_eq!(store.items().len(), 1);
        assert_eq!(store.items()[0].conversion_id, "conv_d1");

        // Private permissions (0o600) and exact camelCase JSON keys.
        let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        let raw: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        let first = &raw["items"][0];
        assert_eq!(first["conversionId"], "conv_d1");
        assert_eq!(first["dispatchId"], "d1");
        assert_eq!(first["roomId"], "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
        assert_eq!(first["seq"], 101);
        assert_eq!(first["botId"], "bot_pd");
        assert_eq!(first["environment"], "local");
        assert_eq!(first["itemNumber"], 190);
        assert_eq!(first["createdAt"], t0);
        assert_eq!(first["lastStatus"], "delivered");

        // Insert 59 more items (total 60) -> hard cap keeps at most 50.
        // Mark d1 terminal and settled so it gets evicted preferentially.
        assert!(store.apply_observation(
            "d1",
            ObservedStatusUpdate {
                status: TrackedTaskStatus::Done,
                summary: Some("已闭环".to_owned()),
                bot_item: Some(190),
                ..Default::default()
            },
            t0 + 500
        ));
        store.mark_callback_delivered("d1", TrackedTaskStatus::Done, t0 + 600);
        for i in 2..=60 {
            let mut task = sample_new_task(&format!("d{i}"), "bot_dev", "Mac研发");
            task.seq = 100 + i;
            assert!(store.track(task, t0 + (i as i64) * 1_000));
        }
        assert_eq!(store.items().len(), MAX_TRACKED_TASKS);
        assert!(store.get("d1").is_none());
        assert!(store.get("d60").is_some());

        // Reload just before 7d retains items; at exactly 7d evicts expired items.
        let before_expiry = HandoffTrackerStore::load_or_default(
            path.clone(),
            t0 + (60 * 1_000) + TASK_TTL_MS - 1,
        );
        assert_eq!(before_expiry.items().len(), 1);
        assert_eq!(before_expiry.items()[0].dispatch_id, "d60");

        let at_expiry = HandoffTrackerStore::load_or_default(
            path,
            t0 + (60 * 1_000) + TASK_TTL_MS,
        );
        assert!(at_expiry.items().is_empty());
        assert!(!at_expiry.has_work());
    }

    #[test]
    fn empty_and_settled_tracker_triggers_zero_polling_and_zero_wake() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(TRACKER_FILE_NAME);
        let state = OrcaHandoffTrackerState::default();
        let t0 = Instant::now();
        let now_ms = 1_767_150_000_000i64;

        assert!(!state.has_work());
        assert!(!state.notify_window_focus_at(t0));
        assert!(!state.notify_online_at(t0, now_ms));
        state.reconcile_with_runners(
            &path,
            None,
            t0,
            now_ms,
            ITEM_PROBE_COOLDOWN,
            |_, _| panic!("must not list items when empty"),
            |_, _| panic!("must not show item when empty"),
            |_, _| panic!("must not post receipt when empty"),
        );
        assert_eq!(state.wake_count(), 0);

        // Track 1 task, transition to Done and deliver callback -> drops back to zero-work.
        assert!(state.record_for_path(
            &path,
            sample_new_task("d_done", "bot_pd", "产品经理-乔布斯（24h）"),
            now_ms
        ));
        assert!(state.has_work());

        let mut list_calls = 0usize;
        let mut post_calls = 0usize;
        state.reconcile_with_runners(
            &path,
            None,
            t0,
            now_ms + 1_000,
            ITEM_PROBE_COOLDOWN,
            |_, _| {
                list_calls += 1;
                Ok(vec![ObservedOrcaItem {
                    uid: "u190".to_owned(),
                    number: 190,
                    bot_id: "bot_pd".to_owned(),
                    bot_name: "产品经理-乔布斯（24h）".to_owned(),
                    title: "优化消息回执追踪".to_owned(),
                    status: TrackedTaskStatus::Done,
                    summary: Some("已合入 main".to_owned()),
                    error_code: None,
                    pr_url: Some("https://github.com/wayuwadi/wao/pull/492".to_owned()),
                    repo_hint: Some("wayuwadi/wao".to_owned()),
                    is_company_context: false,
                    chat_id: Some("chat-190".to_owned()),
                    dispatch_id: Some("d_done".to_owned()),
                    question_dedupe: None,
                    created_at: now_ms,
                    updated_at: now_ms + 500,
                }])
            },
            |_, _| None,
            |_, payload| {
                post_calls += 1;
                assert_eq!(payload.status, TrackedTaskStatus::Done);
                assert_eq!(payload.auto_notify, true);
                assert_eq!(payload.source, "auto");
                assert_eq!(payload.bot_item, Some(190));
                CallbackDeliveryOutcome::Delivered
            },
        );
        assert_eq!(list_calls, 1);
        assert_eq!(post_calls, 1);
        assert!(!state.has_work());

        let wakes_before = state.wake_count();
        assert!(!state.notify_window_focus_at(t0 + Duration::from_secs(60)));
        assert!(!state.notify_online_at(t0 + Duration::from_secs(60), now_ms + 60_000));
        state.reconcile_with_runners(
            &path,
            None,
            t0 + Duration::from_secs(60),
            now_ms + 60_000,
            ITEM_PROBE_COOLDOWN,
            |_, _| panic!("must not poll after all tasks settled"),
            |_, _| panic!("must not show after all tasks settled"),
            |_, _| panic!("must not post after all tasks settled"),
        );
        assert_eq!(state.wake_count(), wakes_before);
    }

    #[test]
    fn deduplicates_state_transitions_and_locks_terminal_states() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(TRACKER_FILE_NAME);
        let t0 = 1_767_150_000_000i64;
        let mut store = HandoffTrackerStore::load_or_default(path, t0);
        assert!(store.track(sample_new_task("d_sm", "bot_pd", "WAO助手"), t0));

        // Delivered -> Running
        assert!(store.apply_observation(
            "d_sm",
            ObservedStatusUpdate {
                status: TrackedTaskStatus::Running,
                summary: Some("开始分析".to_owned()),
                ..Default::default()
            },
            t0 + 1
        ));
        store.mark_callback_delivered("d_sm", TrackedTaskStatus::Running, t0 + 2);

        // Running -> Running (deduped)
        assert!(!store.apply_observation(
            "d_sm",
            ObservedStatusUpdate {
                status: TrackedTaskStatus::Running,
                summary: Some("仍在分析".to_owned()),
                ..Default::default()
            },
            t0 + 3
        ));

        // Running -> NeedsYou (q1)
        assert!(store.apply_observation(
            "d_sm",
            ObservedStatusUpdate {
                status: TrackedTaskStatus::NeedsYou,
                summary: Some("请拍板方案".to_owned()),
                question_dedupe: Some("u190:e1".to_owned()),
                ..Default::default()
            },
            t0 + 4
        ));
        store.mark_callback_delivered("d_sm", TrackedTaskStatus::NeedsYou, t0 + 5);

        // Same NeedsYou question dedupe key -> ignored
        assert!(!store.apply_observation(
            "d_sm",
            ObservedStatusUpdate {
                status: TrackedTaskStatus::NeedsYou,
                summary: Some("请拍板方案".to_owned()),
                question_dedupe: Some("u190:e1".to_owned()),
                ..Default::default()
            },
            t0 + 6
        ));

        // New NeedsYou question event -> emits again
        assert!(store.apply_observation(
            "d_sm",
            ObservedStatusUpdate {
                status: TrackedTaskStatus::NeedsYou,
                summary: Some("补充确认".to_owned()),
                question_dedupe: Some("u190:e2".to_owned()),
                ..Default::default()
            },
            t0 + 7
        ));
        store.mark_callback_delivered("d_sm", TrackedTaskStatus::NeedsYou, t0 + 8);

        // NeedsYou -> Done
        assert!(store.apply_observation(
            "d_sm",
            ObservedStatusUpdate {
                status: TrackedTaskStatus::Done,
                summary: Some("完成交付".to_owned()),
                ..Default::default()
            },
            t0 + 9
        ));
        store.mark_callback_delivered("d_sm", TrackedTaskStatus::Done, t0 + 10);

        // Same terminal Done and cross-terminal Failed are both locked out.
        assert!(!store.apply_observation(
            "d_sm",
            ObservedStatusUpdate {
                status: TrackedTaskStatus::Done,
                summary: Some("重复完成".to_owned()),
                ..Default::default()
            },
            t0 + 11
        ));
        assert!(!store.apply_observation(
            "d_sm",
            ObservedStatusUpdate {
                status: TrackedTaskStatus::Failed,
                summary: Some("迟到失败".to_owned()),
                error_code: Some("LATE".to_owned()),
                ..Default::default()
            },
            t0 + 12
        ));
        assert_eq!(store.get("d_sm").unwrap().last_status, TrackedTaskStatus::Done);
        assert!(!store.has_work());
    }

    #[test]
    fn persists_weak_network_retries_with_exponential_backoff_and_drops_after_cap() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(TRACKER_FILE_NAME);
        let t0 = 1_767_150_000_000i64;
        let mut store = HandoffTrackerStore::load_or_default(path.clone(), t0);
        assert!(store.track(sample_new_task("d_retry", "bot_pd", "WAO助手"), t0));
        assert!(store.apply_observation(
            "d_retry",
            ObservedStatusUpdate {
                status: TrackedTaskStatus::Done,
                summary: Some("待补发结论".to_owned()),
                ..Default::default()
            },
            t0 + 100
        ));

        let expected = [15_000i64, 30_000, 60_000, 120_000, 300_000, 600_000, 600_000];
        for (idx, delay) in expected.iter().enumerate() {
            store.mark_callback_retryable("d_retry", t0 + 1_000, "offline".to_owned());
            let pending = store.get("d_retry").unwrap().pending_receipt.as_ref().unwrap();
            assert_eq!(pending.attempts, (idx + 1) as u32);
            assert_eq!(pending.next_retry_at_ms, t0 + 1_000 + delay);
        }

        // Reload from disk preserves pending callback; expedite makes it immediately due.
        let mut reloaded = HandoffTrackerStore::load_or_default(path.clone(), t0 + 2_000);
        assert!(reloaded.due_callbacks(t0 + 2_000).is_empty());
        assert!(reloaded.expedite_callbacks(t0 + 2_000));
        assert_eq!(reloaded.due_callbacks(t0 + 2_000).len(), 1);

        // 8th failure silently clears pending callback without UI error.
        reloaded.mark_callback_retryable("d_retry", t0 + 2_000, "still_offline".to_owned());
        assert!(reloaded.get("d_retry").unwrap().pending_receipt.is_none());
        assert!(!reloaded.has_work());

        // Backward-compat: HTTP 400 on Running drops only the Running callback, keeping task in-flight.
        assert_eq!(
            classify_receipt_http_error(400, TrackedTaskStatus::Running),
            CallbackDeliveryOutcome::PermanentDrop {
                mark_terminal_failed: false
            }
        );
        assert_eq!(
            classify_receipt_http_error(404, TrackedTaskStatus::Done),
            CallbackDeliveryOutcome::PermanentDrop {
                mark_terminal_failed: true
            }
        );
        assert_eq!(
            classify_receipt_http_error(503, TrackedTaskStatus::Done),
            CallbackDeliveryOutcome::Retryable {
                error: "http_503".to_owned()
            }
        );
        assert_eq!(
            classify_receipt_http_error(401, TrackedTaskStatus::Done),
            CallbackDeliveryOutcome::Retryable {
                error: "http_401".to_owned()
            }
        );
        assert!(reloaded.track(sample_new_task("d_compat", "bot_pd", "WAO助手"), t0 + 3_000));
        assert!(reloaded.apply_observation(
            "d_compat",
            ObservedStatusUpdate {
                status: TrackedTaskStatus::Running,
                summary: Some("运行中".to_owned()),
                ..Default::default()
            },
            t0 + 3_100
        ));
        reloaded.mark_callback_permanent_drop("d_compat", false, t0 + 3_200);
        assert_eq!(
            reloaded.get("d_compat").unwrap().last_status,
            TrackedTaskStatus::Running
        );
        assert!(reloaded.apply_observation(
            "d_compat",
            ObservedStatusUpdate {
                status: TrackedTaskStatus::Done,
                summary: Some("后续完成仍正常回传".to_owned()),
                ..Default::default()
            },
            t0 + 3_300
        ));
        assert!(reloaded.get("d_compat").unwrap().pending_receipt.is_some());

        // Loopback HTTP check: verifies exact URL, session cookie reuse, and JSON payload.
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut data = Vec::new();
            let mut buf = [0u8; 4096];
            loop {
                let n = stream.read(&mut buf).unwrap();
                if n == 0 {
                    break;
                }
                data.extend_from_slice(&buf[..n]);
                if let Some(hdr_end) = data.windows(4).position(|w| w == b"\r\n\r\n") {
                    let hdr_str = String::from_utf8_lossy(&data[..hdr_end]);
                    let content_len = hdr_str
                        .lines()
                        .find_map(|l| {
                            let (k, v) = l.split_once(':')?;
                            k.trim().eq_ignore_ascii_case("content-length").then(|| v.trim().parse::<usize>().ok()).flatten()
                        })
                        .unwrap_or(0);
                    if data.len() >= hdr_end + 4 + content_len {
                        break;
                    }
                }
            }
            let req_text = String::from_utf8_lossy(&data).into_owned();
            let body = r#"{"code":0,"data":{}}"#;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            stream.write_all(resp.as_bytes()).unwrap();
            req_text
        });

        let jar = Arc::new(reqwest::cookie::Jar::default());
        let origin = format!("http://{addr}");
        jar.add_cookie_str("wao_session=sess_abc123; Path=/", &origin.parse().unwrap());
        let client = Client::builder()
            .no_proxy()
            .cookie_provider(jar)
            .build()
            .unwrap();
        let payload = ReceiptCallbackPayload::new(
            TrackedTaskStatus::Done,
            Some("自动化回传成功".to_owned()),
            None,
            Some("https://github.com/wayuwadi/wao/pull/492".to_owned()),
            Some(190),
        );
        let resp = build_receipt_request(
            &client,
            &format!("{origin}/api"),
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            101,
            "conv_1",
            &payload,
        )
        .unwrap()
        .send()
        .unwrap();
        assert_eq!(resp.status().as_u16(), 200);

        let raw_req = server.join().unwrap();
        assert!(raw_req.starts_with(
            "POST /api/conversations/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/messages/101/conversions/conv_1/receipt HTTP/1.1"
        ));
        assert!(raw_req.to_ascii_lowercase().contains("cookie: wao_session=sess_abc123"));
        let body_part = raw_req.split("\r\n\r\n").nth(1).unwrap();
        let body_json: Value = serde_json::from_str(body_part).unwrap();
        assert_eq!(body_json["status"], "done");
        assert_eq!(body_json["summary"], "自动化回传成功");
        assert_eq!(body_json["autoNotify"], true);
        assert_eq!(body_json["prUrl"], "https://github.com/wayuwadi/wao/pull/492");
        assert_eq!(body_json["botItem"], 190);
        assert_eq!(body_json["source"], "auto");
        assert!(body_json.get("errorCode").is_none());
    }

    #[test]
    fn truncates_summary_to_280_chars_and_redacts_secrets_and_paths() {
        let long_cjk = format!(
            "完成{}收尾",
            "测".repeat(350)
        );
        let truncated = sanitize_summary(&long_cjk).unwrap();
        assert_eq!(truncated.chars().count(), MAX_SUMMARY_CHARS);
        assert!(truncated.ends_with('…'));

        let dirty = "已处理 /Users/wage/secret.txt Bearer tok_secret wao_orca_relay_abc sk-123456 https://codeup.aliyun.com/xingshi/xswc/change/12 正常结论";
        let cleaned = sanitize_summary(dirty).unwrap();
        assert_eq!(cleaned, "已处理 正常结论");
    }

    #[test]
    fn enforces_company_bot_and_codeup_repo_isolation() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(TRACKER_FILE_NAME);
        let t0 = 1_767_150_000_000i64;
        let mut store = HandoffTrackerStore::load_or_default(path.clone(), t0);

        for (id, name) in [
            ("bot_pos", "银豹POS助手"),
            ("bot_xsd", "小士达跟进"),
            ("bot_tms", "xswc-tms研发"),
            ("bot_codeup_1", "普通名称"),
        ] {
            assert!(!store.track(sample_new_task("d_bad", id, name), t0));
        }
        assert!(store.items().is_empty());
        assert!(!path.exists());

        // Personal bot works, but company repo/PR observation is blocked.
        assert!(store.track(sample_new_task("d_ok", "bot_pd", "产品经理-乔布斯（24h）"), t0));
        assert!(!store.apply_observation(
            "d_ok",
            ObservedStatusUpdate {
                status: TrackedTaskStatus::Done,
                summary: Some("done".to_owned()),
                repo_hint: Some("xingshi/xswc-tms".to_owned()),
                pr_url: Some("https://codeup.aliyun.com/xingshi/xswc/change/12".to_owned()),
                ..Default::default()
            },
            t0 + 1_000
        ));
        assert_eq!(
            store.get("d_ok").unwrap().last_status,
            TrackedTaskStatus::Delivered
        );
        assert!(sanitize_receipt_pr_url(
            Some("https://codeup.aliyun.com/xingshi/xswc/change/12"),
            None
        )
        .is_none());
        assert!(sanitize_receipt_pr_url(
            Some("https://github.com/xingshi/pos/pull/9"),
            None
        )
        .is_none());
        assert_eq!(
            sanitize_receipt_pr_url(Some("https://github.com/wayuwadi/wao/pull/492/"), None)
                .as_deref(),
            Some("https://github.com/wayuwadi/wao/pull/492")
        );
    }

    #[test]
    fn parses_handoff_body_orca_items_and_resolves_conversion_id() {
        let body = "【来自 WAO 聊天需求转交】\n- 会话：研发群（群聊，roomId: abcdef1234567890abcdef1234567890，seq: 205, 206）\n";
        let (room, seq) = extract_room_and_seq_from_handoff_body(body);
        assert_eq!(room.as_deref(), Some("abcdef1234567890abcdef1234567890"));
        assert_eq!(seq, Some(205));

        let items_raw = json!({
            "ok": true,
            "result": {
                "botId": "bot_pd",
                "botName": "产品经理-乔布斯（24h）",
                "items": [
                    {
                        "uid": "u1",
                        "number": 190,
                        "title": "自动回执追踪器",
                        "status": "done",
                        "resolution": "已合入 https://github.com/wayuwadi/wao/pull/492",
                        "createdAt": 1767150000000i64,
                        "updatedAt": 1767150005000i64
                    },
                    {
                        "uid": "u2",
                        "number": 191,
                        "title": "失败任务",
                        "status": "closed",
                        "closedReason": "build_failed",
                        "createdAt": 1767150000000i64,
                        "updatedAt": 1767150006000i64
                    }
                ]
            }
        })
        .to_string();
        let parsed = parse_bot_items_all(&items_raw, "bot_pd", "产品经理-乔布斯（24h）").unwrap();
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].status, TrackedTaskStatus::Done);
        assert_eq!(
            parsed[0].pr_url.as_deref(),
            Some("https://github.com/wayuwadi/wao/pull/492")
        );
        assert_eq!(parsed[1].status, TrackedTaskStatus::Failed);
        assert_eq!(parsed[1].error_code.as_deref(), Some("BUILD_FAILED"));

        let conv_list = json!({
            "code": 0,
            "data": [
                { "id": "conv_other", "seq": 101, "kind": "orca", "mine": false, "status": "succeeded", "meta": { "label": "Mac研发" } },
                { "id": "conv_wrong_label", "seq": 101, "kind": "orca", "mine": true, "status": "succeeded", "meta": { "label": "其他Bot" }, "createdAt": "2026-12-31T08:00:00Z" },
                { "id": "conv_match", "seq": 101, "kind": "orca", "mine": true, "status": "succeeded", "meta": { "label": "Mac研发" }, "createdAt": "2026-12-31T08:00:05Z" }
            ]
        });
        let resolved = resolve_conversion_id_from_list(
            &conv_list,
            101,
            Some("Mac研发"),
            1_767_168_005_000,
        );
        assert_eq!(resolved.as_deref(), Some("conv_match"));
    }
}
