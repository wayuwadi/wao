use chrono::{DateTime, FixedOffset, NaiveDateTime};
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{HashSet, VecDeque},
    path::Path,
    sync::{Arc, Mutex},
    time::Duration,
};

use super::{
    orca_bridge::{self, DeliverRequest},
    orca_relay::{
        self, build_handoff_complete_payload, format_relay_bearer_header, ClaimedDispatch,
        CompleteDispatchPayload, RelayWakeup,
    },
    tray_hub::{AutoEvolveTraySnapshot, AutoEvolveTrayStatus},
    HOST,
};

pub(crate) const DISPATCH_KIND_AUTO_EVOLVE: &str = "auto_evolve";
pub(crate) const DISPATCH_KIND_AUTO_EVOLVE_STOP: &str = "auto_evolve_stop";
pub(crate) const SSE_EVENT_AUTO_EVOLVE_UPDATED: &str = "auto_evolve_updated";
pub(crate) const SSE_EVENT_ORCA_DISPATCH_QUEUED: &str = "orca_dispatch_queued";

pub(crate) const STATUS_RUNNING: &str = "RUNNING";
pub(crate) const STATUS_STOPPING: &str = "STOPPING";
pub(crate) const STATUS_STOPPED: &str = "STOPPED";
pub(crate) const STATUS_COMPLETED: &str = "COMPLETED";
pub(crate) const STATUS_FAILED: &str = "FAILED";

const HEARTBEAT_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_DEDUPE_ENTRIES: usize = 256;
const MAX_TRACKED_RUNS: usize = 128;
const MAX_SSE_DATA_LINES: usize = 64;
const MAX_SSE_DATA_BYTES: usize = 64 * 1024;

/// 有界 FIFO 去重集合：严格限制内存占用，防止桌面端长时运行（休眠/断网重连）导致集合无界增长。
#[derive(Debug, Clone)]
pub(crate) struct BoundedDedupeSet<T> {
    set: HashSet<T>,
    order: VecDeque<T>,
    max_entries: usize,
}

impl<T: Eq + std::hash::Hash + Clone> BoundedDedupeSet<T> {
    pub(crate) fn new(max_entries: usize) -> Self {
        let cap = max_entries.max(1);
        Self {
            set: HashSet::with_capacity(cap.min(64)),
            order: VecDeque::with_capacity(cap.min(64)),
            max_entries: cap,
        }
    }

    /// 插入元素；若已存在返回 `false`，若为新元素则插入并在超容时淘汰最早元素，返回 `true`。
    pub(crate) fn insert(&mut self, item: T) -> bool {
        if !self.set.insert(item.clone()) {
            return false;
        }
        self.order.push_back(item);
        while self.set.len() > self.max_entries {
            if let Some(oldest) = self.order.pop_front() {
                self.set.remove(&oldest);
            } else {
                break;
            }
        }
        true
    }

    pub(crate) fn contains(&self, item: &T) -> bool {
        self.set.contains(item)
    }

    pub(crate) fn remove(&mut self, item: &T) -> bool {
        if !self.set.remove(item) {
            return false;
        }
        if let Some(pos) = self.order.iter().position(|existing| existing == item) {
            self.order.remove(pos);
        }
        true
    }

    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.set.len()
    }
}

/// 公司项目 / 非个人域关键词黑名单（命中即硬拦截，即使名称同时包含个人关键词）。
const COMPANY_BOT_DENY_KEYWORDS: &[&str] = &[
    "xswc",
    "xiaoshida",
    "小士达",
    "tms",
    "银豹",
    "pos",
    "xingshi",
    "行仕",
    "公司",
    "企业",
    "company",
    "corp",
    "warehouse",
    "仓储",
    "供应链",
    "supply",
    "erp",
    "crm",
    "agileflow",
    "云效",
    "codeup",
];

/// 个人域 WAO 协调 Bot 白名单关键词（与服务端 `MemberOrcaRelayService.dispatchAutoEvolve` 对齐）。
const PERSONAL_WAO_ALLOW_NAME_KEYWORDS: &[&str] = &["娃哥", "wao"];
const PERSONAL_WAO_ALLOW_ID_KEYWORDS: &[&str] = &["wao", "wage"];

pub(crate) fn is_auto_evolve_dispatch(claimed: &ClaimedDispatch) -> bool {
    matches!(
        claimed.dispatch.dispatch_kind.as_str(),
        DISPATCH_KIND_AUTO_EVOLVE | DISPATCH_KIND_AUTO_EVOLVE_STOP
    )
}

pub(crate) fn is_brake_status(status: &str) -> bool {
    matches!(
        status.trim().to_ascii_uppercase().as_str(),
        STATUS_STOPPING | STATUS_STOPPED | STATUS_COMPLETED | STATUS_FAILED
    )
}

pub(crate) fn is_valid_run_id(run_id: &str) -> bool {
    let trimmed = run_id.trim();
    !trimmed.is_empty()
        && trimmed.len() <= 64
        && trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum WhitelistError {
    InvalidBotId,
    CompanyBotBlocked(String),
    NotWhitelisted,
}

impl WhitelistError {
    pub(crate) fn code(&self) -> &'static str {
        match self {
            Self::InvalidBotId => "AUTO_EVOLVE_BOT_INVALID",
            Self::CompanyBotBlocked(_) => "AUTO_EVOLVE_COMPANY_BOT_BLOCKED",
            Self::NotWhitelisted => "AUTO_EVOLVE_BOT_NOT_WHITELISTED",
        }
    }

    pub(crate) fn message(&self) -> String {
        match self {
            Self::InvalidBotId => "目标 Orca Bot 标识无效，拒绝自进化投递".to_owned(),
            Self::CompanyBotBlocked(kw) => {
                format!("个人域护栏拦截：目标 Bot 命中公司/非个人项目关键词（{kw}），禁止投递自进化指令")
            }
            Self::NotWhitelisted => {
                "个人域护栏拦截：目标 Bot 不在个人 WAO 协调 Bot 白名单内，禁止投递自进化指令"
                    .to_owned()
            }
        }
    }
}

/// 个人域白名单守卫：仅放行白名单内的个人 WAO 协调 Bot（如 `娃哥` / 个人 WAO Bot），
/// 严禁投递至非白名单或任何公司项目 Bot。
pub(crate) fn validate_personal_wao_bot(
    bot_id: &str,
    bot_name: &str,
) -> std::result::Result<(), WhitelistError> {
    let clean_id = bot_id.trim();
    if !orca_bridge::is_valid_bot_id(clean_id) {
        return Err(WhitelistError::InvalidBotId);
    }
    let clean_name = bot_name.trim();
    let lower_id = clean_id.to_ascii_lowercase();
    let lower_name = clean_name.to_ascii_lowercase();

    for deny in COMPANY_BOT_DENY_KEYWORDS {
        if contains_ascii_token_or_cjk(&lower_name, deny)
            || contains_ascii_token_or_cjk(&lower_id, deny)
        {
            return Err(WhitelistError::CompanyBotBlocked((*deny).to_owned()));
        }
    }

    let name_allowed = PERSONAL_WAO_ALLOW_NAME_KEYWORDS
        .iter()
        .any(|kw| lower_name.contains(kw));
    let id_allowed = PERSONAL_WAO_ALLOW_ID_KEYWORDS
        .iter()
        .any(|kw| lower_id.contains(kw));

    if name_allowed || id_allowed {
        Ok(())
    } else {
        Err(WhitelistError::NotWhitelisted)
    }
}

fn contains_ascii_token_or_cjk(haystack_lower: &str, needle: &str) -> bool {
    if !needle.is_ascii() {
        return haystack_lower.contains(needle);
    }
    if needle.len() >= 4 {
        return haystack_lower.contains(needle);
    }
    // 短英文缩写（如 tms / pos / erp / crm）按词边界匹配，避免误伤普通英文单词
    let bytes = haystack_lower.as_bytes();
    let nbytes = needle.as_bytes();
    let mut start = 0usize;
    while let Some(rel) = haystack_lower[start..].find(needle) {
        let idx = start + rel;
        let end = idx + nbytes.len();
        let left_ok = idx == 0 || !bytes[idx - 1].is_ascii_alphanumeric();
        let right_ok = end == bytes.len() || !bytes[end].is_ascii_alphanumeric();
        if left_ok && right_ok {
            return true;
        }
        start = idx + 1;
    }
    false
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SseFrame {
    pub(crate) event: String,
    pub(crate) data: String,
}

#[derive(Debug, Default)]
pub(crate) struct SseEventParser {
    current_event: String,
    data_lines: Vec<String>,
    data_bytes: usize,
    overflowed: bool,
}

impl SseEventParser {
    pub(crate) fn reset(&mut self) {
        self.current_event.clear();
        self.data_lines.clear();
        self.data_bytes = 0;
        self.overflowed = false;
    }

    pub(crate) fn push_line(&mut self, raw_line: &str) -> Option<SseFrame> {
        let line = raw_line.trim_end_matches(&['\r', '\n'][..]);
        if line.is_empty() {
            return self.flush();
        }
        if line.starts_with(':') {
            return None;
        }
        if let Some(rest) = line.strip_prefix("event:") {
            self.current_event = rest.trim().chars().take(128).collect();
        } else if let Some(rest) = line.strip_prefix("data:") {
            if self.overflowed {
                return None;
            }
            let value = rest.strip_prefix(' ').unwrap_or(rest);
            let next_bytes = self.data_bytes.saturating_add(value.len());
            if self.data_lines.len() >= MAX_SSE_DATA_LINES || next_bytes > MAX_SSE_DATA_BYTES {
                self.overflowed = true;
                self.data_lines.clear();
                self.data_bytes = 0;
                return None;
            }
            self.data_bytes = next_bytes;
            self.data_lines.push(value.to_owned());
        }
        None
    }

    pub(crate) fn flush(&mut self) -> Option<SseFrame> {
        if self.overflowed {
            self.reset();
            return None;
        }
        if self.current_event.is_empty() && self.data_lines.is_empty() {
            return None;
        }
        let event = std::mem::take(&mut self.current_event);
        let data = std::mem::take(&mut self.data_lines).join("\n");
        self.data_bytes = 0;
        Some(SseFrame { event, data })
    }
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AutoEvolveUpdatedEvent {
    pub(crate) run_id: String,
    pub(crate) status: String,
    #[serde(default)]
    pub(crate) stop_reason: Option<String>,
    #[serde(default)]
    pub(crate) current_round: i32,
    #[serde(default)]
    pub(crate) max_rounds: Option<i32>,
    #[serde(default)]
    pub(crate) delivered_pr_count: Option<i32>,
    #[serde(default)]
    pub(crate) ts: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum SseHandleOutcome {
    Duplicate,
    AcceptedRunning {
        run_id: String,
        current_round: i32,
    },
    KillSwitchBraked {
        run_id: String,
        status: String,
        cleared_pending: bool,
    },
    InvalidPayload(String),
}

#[derive(Debug, Clone, Default)]
pub(crate) struct SharedAutoEvolveState(pub(crate) Arc<Mutex<AutoEvolveRelayState>>);

impl SharedAutoEvolveState {
    pub(crate) fn snapshot(&self) -> AutoEvolveTraySnapshot {
        match self.0.lock() {
            Ok(guard) => guard.snapshot(),
            Err(poisoned) => poisoned.into_inner().snapshot(),
        }
    }
}

#[derive(Debug)]
pub(crate) struct AutoEvolveRelayState {
    seen_events: BoundedDedupeSet<(String, String, i32)>,
    dispatched_rounds: BoundedDedupeSet<(String, i32)>,
    pending_runs: BoundedDedupeSet<String>,
    braked_runs: BoundedDedupeSet<String>,
    active_snapshot: AutoEvolveTraySnapshot,
}

impl Default for AutoEvolveRelayState {
    fn default() -> Self {
        Self {
            seen_events: BoundedDedupeSet::new(MAX_DEDUPE_ENTRIES),
            dispatched_rounds: BoundedDedupeSet::new(MAX_DEDUPE_ENTRIES),
            pending_runs: BoundedDedupeSet::new(MAX_TRACKED_RUNS),
            braked_runs: BoundedDedupeSet::new(MAX_TRACKED_RUNS),
            active_snapshot: AutoEvolveTraySnapshot::default(),
        }
    }
}

impl AutoEvolveRelayState {
    pub(crate) fn snapshot(&self) -> AutoEvolveTraySnapshot {
        self.active_snapshot.clone()
    }

    pub(crate) fn sync_from_current_run(&mut self, active: Option<&AutoEvolveCurrentRun>) -> bool {
        let next = match active {
            Some(run) => {
                let run_id = run.id.trim().to_owned();
                let status_upper = run.status.trim().to_ascii_uppercase();
                let tray_status = match status_upper.as_str() {
                    STATUS_RUNNING => AutoEvolveTrayStatus::Running,
                    STATUS_STOPPING => AutoEvolveTrayStatus::Stopping,
                    _ => AutoEvolveTrayStatus::Idle,
                };
                if tray_status == AutoEvolveTrayStatus::Idle || !is_valid_run_id(&run_id) {
                    AutoEvolveTraySnapshot::default()
                } else {
                    if tray_status == AutoEvolveTrayStatus::Stopping {
                        self.braked_runs.insert(run_id.clone());
                        self.pending_runs.remove(&run_id);
                    }
                    let stop_at_epoch_secs = run
                        .stop_at
                        .as_deref()
                        .and_then(parse_stop_at_epoch_secs)
                        .or_else(|| {
                            (self.active_snapshot.run_id.as_deref() == Some(run_id.as_str()))
                                .then_some(self.active_snapshot.stop_at_epoch_secs)
                                .flatten()
                        });
                    AutoEvolveTraySnapshot {
                        run_id: Some(run_id),
                        status: tray_status,
                        current_round: run.current_round.max(0),
                        max_rounds: (run.max_rounds > 0).then_some(run.max_rounds),
                        stop_at_epoch_secs,
                        last_notice: None,
                    }
                }
            }
            None => AutoEvolveTraySnapshot::default(),
        };
        let changed = self.active_snapshot != next;
        self.active_snapshot = next;
        changed
    }

    pub(crate) fn mark_offline(&mut self) -> bool {
        if self.active_snapshot.status == AutoEvolveTrayStatus::Offline {
            return false;
        }
        if !self.active_snapshot.is_active() {
            self.active_snapshot = AutoEvolveTraySnapshot {
                status: AutoEvolveTrayStatus::Offline,
                ..Default::default()
            };
            return true;
        }
        false
    }

    pub(crate) fn handle_sse_updated_json(&mut self, raw_data: &str) -> SseHandleOutcome {
        let trimmed = raw_data.trim();
        if trimmed.is_empty() {
            return SseHandleOutcome::InvalidPayload("SSE auto_evolve_updated 载荷为空".to_owned());
        }
        let parsed: AutoEvolveUpdatedEvent = match serde_json::from_str(trimmed) {
            Ok(ev) => ev,
            Err(err) => {
                return SseHandleOutcome::InvalidPayload(format!(
                    "SSE auto_evolve_updated JSON 解析失败: {err}"
                ));
            }
        };
        let run_id = parsed.run_id.trim().to_owned();
        if !is_valid_run_id(&run_id) {
            return SseHandleOutcome::InvalidPayload(
                "SSE auto_evolve_updated 缺少合法 runId".to_owned(),
            );
        }
        let status = parsed.status.trim().to_ascii_uppercase();
        if status.is_empty() {
            return SseHandleOutcome::InvalidPayload(
                "SSE auto_evolve_updated 缺少 status".to_owned(),
            );
        }
        let dedupe_key = (run_id.clone(), status.clone(), parsed.current_round);
        if !self.insert_seen_event(dedupe_key) {
            return SseHandleOutcome::Duplicate;
        }
        let same_run = self.active_snapshot.run_id.as_deref() == Some(run_id.as_str());
        let preserved_stop_at = if same_run {
            self.active_snapshot.stop_at_epoch_secs
        } else {
            None
        };
        let preserved_max_rounds = parsed
            .max_rounds
            .filter(|&m| m > 0)
            .or_else(|| if same_run { self.active_snapshot.max_rounds } else { None });

        if is_brake_status(&status) {
            let cleared_pending = self.brake_run(&run_id);
            if status == STATUS_STOPPING {
                self.active_snapshot = AutoEvolveTraySnapshot {
                    run_id: Some(run_id.clone()),
                    status: AutoEvolveTrayStatus::Stopping,
                    current_round: parsed.current_round.max(0),
                    max_rounds: preserved_max_rounds,
                    stop_at_epoch_secs: preserved_stop_at,
                    last_notice: parsed.stop_reason.clone(),
                };
            } else if same_run || self.active_snapshot.run_id.is_none() {
                self.active_snapshot = AutoEvolveTraySnapshot::default();
            }
            return SseHandleOutcome::KillSwitchBraked {
                run_id,
                status,
                cleared_pending,
            };
        }
        if status == STATUS_RUNNING {
            self.active_snapshot = AutoEvolveTraySnapshot {
                run_id: Some(run_id.clone()),
                status: AutoEvolveTrayStatus::Running,
                current_round: parsed.current_round.max(0),
                max_rounds: preserved_max_rounds,
                stop_at_epoch_secs: preserved_stop_at,
                last_notice: None,
            };
        }
        SseHandleOutcome::AcceptedRunning {
            run_id,
            current_round: parsed.current_round,
        }
    }

    fn insert_seen_event(&mut self, key: (String, String, i32)) -> bool {
        self.seen_events.insert(key)
    }

    pub(crate) fn mark_round_dispatched(&mut self, run_id: &str, round: i32) -> bool {
        self.dispatched_rounds
            .insert((run_id.trim().to_owned(), round))
    }

    pub(crate) fn record_pending_run(&mut self, run_id: &str) {
        let clean = run_id.trim();
        if !clean.is_empty() {
            self.pending_runs.insert(clean.to_owned());
        }
    }

    pub(crate) fn clear_pending_run(&mut self, run_id: &str) -> bool {
        self.pending_runs.remove(&run_id.trim().to_owned())
    }

    pub(crate) fn brake_run(&mut self, run_id: &str) -> bool {
        let clean = run_id.trim().to_owned();
        if !clean.is_empty() {
            self.braked_runs.insert(clean.clone());
            if self.active_snapshot.run_id.as_deref() == Some(clean.as_str())
                && self.active_snapshot.status == AutoEvolveTrayStatus::Running
            {
                self.active_snapshot.status = AutoEvolveTrayStatus::Stopping;
            }
            self.pending_runs.remove(&clean)
        } else {
            false
        }
    }

    pub(crate) fn is_run_braked(&self, run_id: &str) -> bool {
        self.braked_runs.contains(&run_id.trim().to_owned())
    }

    #[cfg(test)]
    pub(crate) fn has_pending_run(&self, run_id: &str) -> bool {
        self.pending_runs.contains(&run_id.trim().to_owned())
    }
}

pub(crate) fn handle_sse_frame(
    frame: &SseFrame,
    state: &Arc<Mutex<AutoEvolveRelayState>>,
    wakeup: &RelayWakeup,
) -> bool {
    if frame.event == SSE_EVENT_ORCA_DISPATCH_QUEUED {
        wakeup.notify();
        return false;
    }
    if frame.event != SSE_EVENT_AUTO_EVOLVE_UPDATED {
        return false;
    }
    let outcome = match state.lock() {
        Ok(mut guard) => guard.handle_sse_updated_json(&frame.data),
        Err(poisoned) => poisoned.into_inner().handle_sse_updated_json(&frame.data),
    };
    match outcome {
        SseHandleOutcome::Duplicate => false,
        SseHandleOutcome::AcceptedRunning {
            run_id,
            current_round,
        } => {
            eprintln!(
                "[auto-evolve-relay] sse=auto_evolve_updated action=wakeup runId={run_id} status=RUNNING round={current_round}"
            );
            wakeup.notify();
            true
        }
        SseHandleOutcome::KillSwitchBraked {
            run_id,
            status,
            cleared_pending,
        } => {
            eprintln!(
                "[auto-evolve-relay] sse=auto_evolve_updated action=kill_switch_brake runId={run_id} status={status} clearedPending={cleared_pending}"
            );
            if status == STATUS_STOPPING {
                wakeup.notify();
            }
            true
        }
        SseHandleOutcome::InvalidPayload(reason) => {
            eprintln!("[auto-evolve-relay] sse=auto_evolve_updated action=degrade reason={reason}");
            false
        }
    }
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AutoEvolveCurrentRun {
    pub(crate) id: String,
    pub(crate) status: String,
    #[serde(default)]
    pub(crate) current_round: i32,
    #[serde(default)]
    pub(crate) max_rounds: i32,
    #[serde(default)]
    pub(crate) stop_at: Option<String>,
    #[serde(default)]
    pub(crate) stop_reason: Option<String>,
}

/// Parses server `stopAt` timestamp (`ISO_LOCAL_DATE_TIME` in Asia/Shanghai `+08:00`,
/// or RFC3339 with explicit offset / `Z`) into Unix epoch seconds.
pub(crate) fn parse_stop_at_epoch_secs(raw: &str) -> Option<i64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(trimmed) {
        return Some(dt.timestamp());
    }
    let shanghai = FixedOffset::east_opt(8 * 3600)?;
    for fmt in [
        "%Y-%m-%dT%H:%M:%S%.f",
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%d %H:%M:%S%.f",
        "%Y-%m-%d %H:%M:%S",
    ] {
        if let Ok(naive) = NaiveDateTime::parse_from_str(trimmed, fmt) {
            if let Some(dt) = naive.and_local_timezone(shanghai).single() {
                return Some(dt.timestamp());
            }
        }
    }
    None
}

pub(crate) fn current_url(base_api_url: &str) -> String {
    format!("{}/auto-evolve/current", base_api_url.trim_end_matches('/'))
}

pub(crate) fn stop_url(base_api_url: &str, run_id: &str) -> String {
    format!(
        "{}/auto-evolve/runs/{}/stop",
        base_api_url.trim_end_matches('/'),
        run_id.trim()
    )
}

pub(crate) fn parse_current_api_response(
    body: &Value,
) -> std::result::Result<Option<AutoEvolveCurrentRun>, String> {
    let code = body["code"]
        .as_i64()
        .ok_or_else(|| "自进化状态接口响应缺少 code 字段".to_owned())?;
    if code != 0 {
        let msg = body["message"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("自进化状态接口返回业务错误");
        return Err(format!("自进化状态接口失败(code={code}): {msg}"));
    }
    let active_val = &body["data"]["active"];
    if active_val.is_null() {
        return Ok(None);
    }
    serde_json::from_value::<AutoEvolveCurrentRun>(active_val.clone())
        .map(Some)
        .map_err(|err| format!("自进化状态响应载荷畸形: {err}"))
}

pub(crate) fn parse_stop_api_response(
    body: &Value,
) -> std::result::Result<AutoEvolveCurrentRun, String> {
    let code = body["code"]
        .as_i64()
        .ok_or_else(|| "自进化急停接口响应缺少 code 字段".to_owned())?;
    if code != 0 {
        let msg = body["message"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("自进化急停接口返回业务错误");
        return Err(format!("自进化急停接口失败(code={code}): {msg}"));
    }
    if body["data"].is_null() {
        return Err("自进化急停接口响应 data 为空".to_owned());
    }
    serde_json::from_value::<AutoEvolveCurrentRun>(body["data"].clone())
        .map_err(|err| format!("自进化急停响应载荷畸形: {err}"))
}

pub(crate) fn request_current_auto_evolve(
    client: &Client,
    base_api_url: &str,
) -> std::result::Result<Option<AutoEvolveCurrentRun>, String> {
    let resp = client
        .get(current_url(base_api_url))
        .timeout(HEARTBEAT_TIMEOUT)
        .send()
        .map_err(|err| format!("拉取自进化状态网络异常（已降级）: {err}"))?;
    let status = resp.status();
    if !status.is_success() {
        return Err(format!("拉取自进化状态返回 HTTP {}", status.as_u16()));
    }
    let body: Value = resp
        .json()
        .map_err(|err| format!("拉取自进化状态 JSON 解析失败: {err}"))?;
    parse_current_api_response(&body)
}

pub(crate) fn request_emergency_stop(
    client: &Client,
    base_api_url: &str,
    run_id: &str,
) -> std::result::Result<AutoEvolveCurrentRun, String> {
    if !is_valid_run_id(run_id) {
        return Err("runId 非法，取消急停请求".to_owned());
    }
    let resp = client
        .post(stop_url(base_api_url, run_id))
        .timeout(HEARTBEAT_TIMEOUT)
        .send()
        .map_err(|err| format!("自进化急停请求网络异常（已触发本机刹车）: {err}"))?;
    let status = resp.status();
    if !status.is_success() {
        return Err(format!("自进化急停接口返回 HTTP {}", status.as_u16()));
    }
    let body: Value = resp
        .json()
        .map_err(|err| format!("自进化急停响应 JSON 解析失败: {err}"))?;
    parse_stop_api_response(&body)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum EmergencyStopOutcome {
    NoActiveRun,
    Stopped {
        run_id: String,
        status: String,
    },
    LocalBrakedOffline {
        run_id: String,
    },
    LocalBrakedRemoteFailed {
        run_id: String,
        reason: String,
    },
}

pub(crate) fn trigger_emergency_stop_with_deps<FS>(
    state: &Arc<Mutex<AutoEvolveRelayState>>,
    online: bool,
    mut stop_fn: FS,
) -> EmergencyStopOutcome
where
    FS: FnMut(&str) -> std::result::Result<AutoEvolveCurrentRun, String>,
{
    let run_id = {
        let mut guard = match state.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        let Some(id) = guard
            .active_snapshot
            .run_id
            .clone()
            .filter(|id| is_valid_run_id(id) && guard.active_snapshot.is_active())
        else {
            return EmergencyStopOutcome::NoActiveRun;
        };
        // 无论远端是否可达，第一时间触发本机急停刹车，防止继续派发新一轮。
        guard.brake_run(&id);
        id
    };

    if !online {
        eprintln!(
            "[auto-evolve-relay] tray_emergency_stop runId={run_id} action=local_braked_offline"
        );
        return EmergencyStopOutcome::LocalBrakedOffline { run_id };
    }

    match stop_fn(&run_id) {
        Ok(run) => {
            let status = run.status.trim().to_ascii_uppercase();
            match state.lock() {
                Ok(mut guard) => {
                    guard.sync_from_current_run(Some(&run));
                }
                Err(poisoned) => {
                    poisoned.into_inner().sync_from_current_run(Some(&run));
                }
            }
            eprintln!(
                "[auto-evolve-relay] tray_emergency_stop runId={run_id} action=stopped status={status}"
            );
            EmergencyStopOutcome::Stopped { run_id, status }
        }
        Err(reason) => {
            eprintln!(
                "[auto-evolve-relay] tray_emergency_stop runId={run_id} action=local_braked_remote_failed reason={reason}"
            );
            EmergencyStopOutcome::LocalBrakedRemoteFailed { run_id, reason }
        }
    }
}

pub(crate) fn trigger_emergency_stop(
    state: &Arc<Mutex<AutoEvolveRelayState>>,
    client: Option<&Client>,
) -> EmergencyStopOutcome {
    match client {
        Some(http) => {
            trigger_emergency_stop_with_deps(state, true, |run_id| {
                request_emergency_stop(http, HOST, run_id)
            })
        }
        None => trigger_emergency_stop_with_deps(state, false, |_| {
            Err("当前未联网".to_owned())
        }),
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ParsedAutoEvolveInstruction {
    pub(crate) run_id: String,
    pub(crate) origin_dispatch_id: Option<String>,
    pub(crate) scope: Option<String>,
    pub(crate) action: Option<String>,
}

pub(crate) fn parse_auto_evolve_instruction(
    instruction: Option<&str>,
) -> std::result::Result<ParsedAutoEvolveInstruction, String> {
    let raw = instruction
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "自进化中继指令为空".to_owned())?;

    let mut run_id: Option<String> = None;
    let mut origin_dispatch_id: Option<String> = None;
    let mut scope: Option<String> = None;
    let mut action: Option<String> = None;

    for line in raw.lines() {
        let trimmed = line.trim();
        if let Some(val) = trimmed.strip_prefix("runId=") {
            let clean = val.trim();
            if is_valid_run_id(clean) {
                run_id = Some(clean.to_owned());
            }
        } else if let Some(val) = trimmed.strip_prefix("originDispatchId=") {
            let clean = val.trim();
            if !clean.is_empty() {
                origin_dispatch_id = Some(clean.to_owned());
            }
        } else if let Some(val) = trimmed.strip_prefix("scope=") {
            let clean = val.trim();
            if !clean.is_empty() {
                scope = Some(clean.to_owned());
            }
        } else if let Some(val) = trimmed.strip_prefix("action=") {
            let clean = val.trim();
            if !clean.is_empty() {
                action = Some(clean.to_owned());
            }
        }
    }

    let run_id = run_id.ok_or_else(|| "自进化中继指令缺少合法 runId".to_owned())?;
    Ok(ParsedAutoEvolveInstruction {
        run_id,
        origin_dispatch_id,
        scope,
        action,
    })
}

#[derive(Debug, Clone, Serialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HeartbeatRequestPayload {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) current_round: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) stage: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) summary: Option<String>,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HeartbeatRunStatus {
    #[serde(default)]
    pub(crate) id: String,
    #[serde(default)]
    pub(crate) status: String,
    #[serde(default)]
    pub(crate) current_round: i32,
    #[serde(default)]
    pub(crate) stop_reason: Option<String>,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HeartbeatGateResponse {
    pub(crate) should_continue: bool,
    #[serde(default)]
    pub(crate) stop_reason: Option<String>,
    #[serde(default)]
    pub(crate) run: Option<HeartbeatRunStatus>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum HeartbeatGateDecision {
    Continue {
        current_round: i32,
    },
    Brake {
        status: String,
        stop_reason: Option<String>,
    },
}

pub(crate) fn heartbeat_url(base_api_url: &str, run_id: &str) -> String {
    format!(
        "{}/auto-evolve/runs/{}/heartbeat",
        base_api_url.trim_end_matches('/'),
        run_id.trim()
    )
}

pub(crate) fn parse_heartbeat_api_response(
    body: &Value,
) -> std::result::Result<HeartbeatGateResponse, String> {
    let code = body["code"]
        .as_i64()
        .ok_or_else(|| "心跳接口响应缺少 code 字段".to_owned())?;
    if code != 0 {
        let msg = body["message"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("心跳接口返回业务错误");
        return Err(format!("心跳接口失败(code={code}): {msg}"));
    }
    if body["data"].is_null() {
        return Err("心跳接口响应 data 为空".to_owned());
    }
    serde_json::from_value::<HeartbeatGateResponse>(body["data"].clone())
        .map_err(|err| format!("心跳接口响应载荷畸形: {err}"))
}

pub(crate) fn evaluate_heartbeat_gate(resp: &HeartbeatGateResponse) -> HeartbeatGateDecision {
    let status = resp
        .run
        .as_ref()
        .map(|r| r.status.trim().to_ascii_uppercase())
        .unwrap_or_default();
    let stop_reason = resp
        .stop_reason
        .clone()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            resp.run
                .as_ref()
                .and_then(|r| r.stop_reason.clone())
                .filter(|s| !s.trim().is_empty())
        });

    if !resp.should_continue || is_brake_status(&status) || (!status.is_empty() && status != STATUS_RUNNING) {
        let effective_status = if status.is_empty() {
            STATUS_STOPPED.to_owned()
        } else {
            status
        };
        return HeartbeatGateDecision::Brake {
            status: effective_status,
            stop_reason,
        };
    }

    let current_round = resp.run.as_ref().map(|r| r.current_round).unwrap_or(0);
    HeartbeatGateDecision::Continue { current_round }
}

pub(crate) fn request_heartbeat_gate(
    client: &Client,
    base_api_url: &str,
    run_id: &str,
    payload: &HeartbeatRequestPayload,
    relay_token: Option<&str>,
) -> std::result::Result<HeartbeatGateResponse, String> {
    if !is_valid_run_id(run_id) {
        return Err("runId 非法，取消心跳请求".to_owned());
    }
    let url = heartbeat_url(base_api_url, run_id);
    let mut builder = client.post(url).json(payload).timeout(HEARTBEAT_TIMEOUT);
    if let Some(bearer) = relay_token.and_then(format_relay_bearer_header) {
        builder = builder.header("Authorization", bearer);
    }
    let resp = builder
        .send()
        .map_err(|err| format!("自进化心跳请求网络异常（已安全降级）: {err}"))?;
    let status = resp.status();
    if !status.is_success() {
        return Err(format!("自进化心跳接口返回 HTTP {}", status.as_u16()));
    }
    let body: Value = resp
        .json()
        .map_err(|err| format!("自进化心跳响应 JSON 解析失败: {err}"))?;
    parse_heartbeat_api_response(&body)
}

pub(crate) fn build_auto_evolve_prompt(
    claimed: &ClaimedDispatch,
    parsed: &ParsedAutoEvolveInstruction,
    is_stop: bool,
) -> (String, String) {
    let raw_instruction = claimed.instruction.as_deref().unwrap_or("").trim();
    let subject = if is_stop {
        format!("WAO 自进化一键急停（{}）", &parsed.run_id[..parsed.run_id.len().min(8)])
    } else {
        format!("WAO 自进化启动（{}）", &parsed.run_id[..parsed.run_id.len().min(8)])
    };
    let mut body = raw_instruction.to_owned();
    if !is_stop {
        let dispatch_id = claimed.dispatch.id.trim();
        if !dispatch_id.is_empty() && !body.contains("dispatchId=") {
            body.push('\n');
            body.push_str(&orca_relay::format_dispatch_receipt_line(dispatch_id));
        }
    }
    (subject, body)
}

pub(crate) fn execute_auto_evolve_dispatch_with_deps<FH, FD>(
    state: &Arc<Mutex<AutoEvolveRelayState>>,
    device_id: &str,
    claimed: &ClaimedDispatch,
    mut heartbeat_fn: FH,
    mut deliver_fn: FD,
) -> CompleteDispatchPayload
where
    FH: FnMut(&str, &HeartbeatRequestPayload) -> std::result::Result<HeartbeatGateResponse, String>,
    FD: FnMut(&DeliverRequest) -> std::result::Result<Value, String>,
{
    let lease_token = &claimed.lease_token;
    let is_stop = claimed.dispatch.dispatch_kind == DISPATCH_KIND_AUTO_EVOLVE_STOP;

    let parsed = match parse_auto_evolve_instruction(claimed.instruction.as_deref()) {
        Ok(p) => p,
        Err(err) => {
            eprintln!(
                "[auto-evolve-relay] dispatch={} kind={} action=degrade reason={err}",
                claimed.dispatch.id, claimed.dispatch.dispatch_kind
            );
            return CompleteDispatchPayload::failure(
                device_id,
                lease_token,
                Some("INVALID_AUTO_EVOLVE_PAYLOAD"),
                Some(&err),
            );
        }
    };

    if is_stop {
        let cleared_pending = match state.lock() {
            Ok(mut guard) => guard.brake_run(&parsed.run_id),
            Err(poisoned) => poisoned.into_inner().brake_run(&parsed.run_id),
        };
        eprintln!(
            "[auto-evolve-relay] dispatch={} kind=auto_evolve_stop runId={} action=kill_switch_local_clear clearedPending={cleared_pending}",
            claimed.dispatch.id, parsed.run_id
        );
    }

    if let Err(wl_err) =
        validate_personal_wao_bot(&claimed.dispatch.bot_id, &claimed.dispatch.bot_name)
    {
        let msg = wl_err.message();
        eprintln!(
            "[auto-evolve-relay] dispatch={} runId={} botId={} botName={} action=block code={}",
            claimed.dispatch.id,
            parsed.run_id,
            claimed.dispatch.bot_id,
            claimed.dispatch.bot_name,
            wl_err.code()
        );
        return CompleteDispatchPayload::failure(
            device_id,
            lease_token,
            Some(wl_err.code()),
            Some(&msg),
        );
    }

    if is_stop {
        let (subject, prompt) = build_auto_evolve_prompt(claimed, &parsed, true);
        let req = DeliverRequest {
            bot_id: claimed.dispatch.bot_id.clone(),
            bot_name: claimed.dispatch.bot_name.clone(),
            mode: if claimed.dispatch.mode.trim().is_empty() {
                "home".to_owned()
            } else {
                claimed.dispatch.mode.clone()
            },
            subject,
            prompt,
            retry_request_id: None,
        };
        let deliver_res = deliver_fn(&req);
        // 急停后顺带上报心跳，协助服务端从 STOPPING 收敛至 STOPPED；网络失败仅记日志不阻断。
        let hb_payload = HeartbeatRequestPayload {
            current_round: None,
            stage: Some("KILL_SWITCH_RELAYED".to_owned()),
            summary: Some("桌面中继已清理本地挂起态并向协调 Bot 转发急停指令".to_owned()),
        };
        if let Err(err) = heartbeat_fn(&parsed.run_id, &hb_payload) {
            eprintln!(
                "[auto-evolve-relay] dispatch={} runId={} action=kill_switch_heartbeat_degrade reason={err}",
                claimed.dispatch.id, parsed.run_id
            );
        }
        return match &deliver_res {
            Ok(resp) => build_handoff_complete_payload(device_id, lease_token, Ok(resp)),
            Err(err) => build_handoff_complete_payload(device_id, lease_token, Err(err)),
        };
    }

    // 派发前先检查本地是否已收到急停刹车信号
    let already_braked = match state.lock() {
        Ok(guard) => guard.is_run_braked(&parsed.run_id),
        Err(poisoned) => poisoned.into_inner().is_run_braked(&parsed.run_id),
    };
    if already_braked {
        eprintln!(
            "[auto-evolve-relay] dispatch={} runId={} action=skip_braked",
            claimed.dispatch.id, parsed.run_id
        );
        return CompleteDispatchPayload::failure(
            device_id,
            lease_token,
            Some("AUTO_EVOLVE_BRAKED"),
            Some("自进化会话已触发急停刹车，停止派发新一轮"),
        );
    }

    // 每轮派发前强制调用 POST /api/auto-evolve/runs/{id}/heartbeat 核验闸门
    let gate_payload = HeartbeatRequestPayload {
        current_round: None,
        stage: Some("RELAY_GATE".to_owned()),
        summary: Some("桌面中继派发前心跳闸门核验".to_owned()),
    };
    let gate_resp = match heartbeat_fn(&parsed.run_id, &gate_payload) {
        Ok(resp) => resp,
        Err(err) => {
            eprintln!(
                "[auto-evolve-relay] dispatch={} runId={} action=heartbeat_gate_degrade reason={err}",
                claimed.dispatch.id, parsed.run_id
            );
            return CompleteDispatchPayload::failure(
                device_id,
                lease_token,
                Some("HEARTBEAT_GATE_ERROR"),
                Some(&err),
            );
        }
    };

    let current_round = match evaluate_heartbeat_gate(&gate_resp) {
        HeartbeatGateDecision::Continue { current_round } => current_round,
        HeartbeatGateDecision::Brake {
            status,
            stop_reason,
        } => {
            let _ = match state.lock() {
                Ok(mut guard) => guard.brake_run(&parsed.run_id),
                Err(poisoned) => poisoned.into_inner().brake_run(&parsed.run_id),
            };
            let reason_label = stop_reason.as_deref().unwrap_or(&status);
            eprintln!(
                "[auto-evolve-relay] dispatch={} runId={} action=heartbeat_gate_brake status={status} stopReason={reason_label}",
                claimed.dispatch.id, parsed.run_id
            );
            return CompleteDispatchPayload::failure(
                device_id,
                lease_token,
                Some("AUTO_EVOLVE_BRAKED"),
                Some(&format!("心跳闸门刹车（{reason_label}），停止派发新一轮")),
            );
        }
    };

    // 幂等去重：避免重连/重复拉单导致同轮次双派
    let first_dispatch = match state.lock() {
        Ok(mut guard) => {
            if guard.is_run_braked(&parsed.run_id) {
                return CompleteDispatchPayload::failure(
                    device_id,
                    lease_token,
                    Some("AUTO_EVOLVE_BRAKED"),
                    Some("自进化会话已触发急停刹车，停止派发新一轮"),
                );
            }
            if !guard.mark_round_dispatched(&parsed.run_id, current_round) {
                false
            } else {
                guard.record_pending_run(&parsed.run_id);
                true
            }
        }
        Err(poisoned) => {
            let mut guard = poisoned.into_inner();
            if guard.is_run_braked(&parsed.run_id) {
                return CompleteDispatchPayload::failure(
                    device_id,
                    lease_token,
                    Some("AUTO_EVOLVE_BRAKED"),
                    Some("自进化会话已触发急停刹车，停止派发新一轮"),
                );
            }
            if !guard.mark_round_dispatched(&parsed.run_id, current_round) {
                false
            } else {
                guard.record_pending_run(&parsed.run_id);
                true
            }
        }
    };
    if !first_dispatch {
        eprintln!(
            "[auto-evolve-relay] dispatch={} runId={} round={current_round} action=dedupe_skip",
            claimed.dispatch.id, parsed.run_id
        );
        return CompleteDispatchPayload::delivered(device_id, lease_token, None);
    }

    let (subject, prompt) = build_auto_evolve_prompt(claimed, &parsed, false);
    let req = DeliverRequest {
        bot_id: claimed.dispatch.bot_id.clone(),
        bot_name: claimed.dispatch.bot_name.clone(),
        mode: if claimed.dispatch.mode.trim().is_empty() {
            "home".to_owned()
        } else {
            claimed.dispatch.mode.clone()
        },
        subject,
        prompt,
        retry_request_id: None,
    };
    let deliver_res = deliver_fn(&req);
    let _ = match state.lock() {
        Ok(mut guard) => guard.clear_pending_run(&parsed.run_id),
        Err(poisoned) => poisoned.into_inner().clear_pending_run(&parsed.run_id),
    };
    match &deliver_res {
        Ok(resp) => build_handoff_complete_payload(device_id, lease_token, Ok(resp)),
        Err(err) => build_handoff_complete_payload(device_id, lease_token, Err(err)),
    }
}

pub(crate) fn execute_auto_evolve_dispatch(
    home: &Path,
    client: &Client,
    state: &Arc<Mutex<AutoEvolveRelayState>>,
    device_id: &str,
    claimed: &ClaimedDispatch,
) -> CompleteDispatchPayload {
    let exe_opt = orca_bridge::resolve_orca_executable(home);
    execute_auto_evolve_dispatch_with_deps(
        state,
        device_id,
        claimed,
        |run_id, payload| request_heartbeat_gate(client, HOST, run_id, payload, None),
        |req| {
            let Some(exe) = exe_opt.as_deref() else {
                return Err("未检测到本机 Orca CLI".to_owned());
            };
            orca_bridge::deliver_to_orca(exe, home, req).map_err(|err| err.to_string())
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mac::orca_relay::ClaimedDispatchMeta;
    use serde_json::json;

    fn make_ae_dispatch(
        kind: &str,
        bot_id: &str,
        bot_name: &str,
        instruction: Option<&str>,
    ) -> ClaimedDispatch {
        ClaimedDispatch {
            dispatch: ClaimedDispatchMeta {
                id: "ae_dispatch_001".to_owned(),
                bot_id: bot_id.to_owned(),
                bot_name: bot_name.to_owned(),
                mode: "home".to_owned(),
                room_id: "00000000000000000000000000000000".to_owned(),
                include_quotes: false,
                selected_attachments: None,
                dispatch_kind: kind.to_owned(),
                target_chat_id: None,
                group_bot_id: None,
                status_message_seq: None,
            },
            lease_token: "lease_token_001".to_owned(),
            instruction: instruction.map(str::to_owned),
            room_title: "WAO 自进化".to_owned(),
            direct: false,
            messages: Vec::new(),
            attachments: Vec::new(),
            quoted_messages: Vec::new(),
            group_mention: None,
        }
    }

    #[test]
    fn sse_parser_and_dedupe_on_run_status_round() {
        let mut parser = SseEventParser::default();
        let mut state = AutoEvolveRelayState::default();

        assert!(parser.push_line("event: auto_evolve_updated\n").is_none());
        assert!(parser
            .push_line(
                "data: {\"runId\":\"run-1\",\"status\":\"RUNNING\",\"currentRound\":1,\"maxRounds\":5}\n"
            )
            .is_none());
        let frame = parser.push_line("\n").expect("empty line flushes SSE frame");
        assert_eq!(frame.event, SSE_EVENT_AUTO_EVOLVE_UPDATED);

        let first = state.handle_sse_updated_json(&frame.data);
        assert_eq!(
            first,
            SseHandleOutcome::AcceptedRunning {
                run_id: "run-1".to_owned(),
                current_round: 1
            }
        );

        // 相同 (runId, status, currentRound) 重连重复到达必须去重
        let dup = state.handle_sse_updated_json(&frame.data);
        assert_eq!(dup, SseHandleOutcome::Duplicate);

        // 轮次推进到 round 2 应放行
        let round2 = state.handle_sse_updated_json(
            r#"{"runId":"run-1","status":"RUNNING","currentRound":2,"maxRounds":5}"#,
        );
        assert_eq!(
            round2,
            SseHandleOutcome::AcceptedRunning {
                run_id: "run-1".to_owned(),
                current_round: 2
            }
        );
    }

    #[test]
    fn whitelist_allows_personal_wao_bots_and_blocks_company_or_unknown_bots() {
        assert!(validate_personal_wao_bot("bot_wage_01", "娃哥").is_ok());
        assert!(validate_personal_wao_bot("bot_wao_coord", "个人 WAO 协调 Bot").is_ok());
        assert!(validate_personal_wao_bot("bot_personal_1", "WAO 管家").is_ok());
        assert!(validate_personal_wao_bot("bot_personal_2", "娃哥·分身").is_ok());

        // 非白名单 Bot 拦截
        assert_eq!(
            validate_personal_wao_bot("bot_dev_1", "研发负责人"),
            Err(WhitelistError::NotWhitelisted)
        );
        assert_eq!(
            validate_personal_wao_bot("access-request", "娃哥"),
            Err(WhitelistError::InvalidBotId)
        );

        // 公司项目 Bot 即使名字带娃哥/WAO 也一律硬拦截
        assert!(matches!(
            validate_personal_wao_bot("bot_tms_01", "小士达 TMS 助手"),
            Err(WhitelistError::CompanyBotBlocked(_))
        ));
        assert!(matches!(
            validate_personal_wao_bot("bot_pos_01", "银豹 POS 研发"),
            Err(WhitelistError::CompanyBotBlocked(_))
        ));
        assert!(matches!(
            validate_personal_wao_bot("bot_wage_corp", "娃哥-公司项目"),
            Err(WhitelistError::CompanyBotBlocked(_))
        ));
        assert!(matches!(
            validate_personal_wao_bot("bot_xswc_wao", "WAO-xswc"),
            Err(WhitelistError::CompanyBotBlocked(_))
        ));
    }

    #[test]
    fn heartbeat_gate_allows_continue_and_blocks_false_or_terminal_status() {
        let ok_resp = HeartbeatGateResponse {
            should_continue: true,
            stop_reason: None,
            run: Some(HeartbeatRunStatus {
                id: "run-1".to_owned(),
                status: "RUNNING".to_owned(),
                current_round: 2,
                stop_reason: None,
            }),
        };
        assert_eq!(
            evaluate_heartbeat_gate(&ok_resp),
            HeartbeatGateDecision::Continue { current_round: 2 }
        );

        let false_resp = HeartbeatGateResponse {
            should_continue: false,
            stop_reason: Some("QUOTA_FLOOR_REACHED".to_owned()),
            run: Some(HeartbeatRunStatus {
                id: "run-1".to_owned(),
                status: "STOPPED".to_owned(),
                current_round: 2,
                stop_reason: Some("QUOTA_FLOOR_REACHED".to_owned()),
            }),
        };
        assert_eq!(
            evaluate_heartbeat_gate(&false_resp),
            HeartbeatGateDecision::Brake {
                status: "STOPPED".to_owned(),
                stop_reason: Some("QUOTA_FLOOR_REACHED".to_owned()),
            }
        );

        for terminal in [STATUS_STOPPING, STATUS_STOPPED, STATUS_COMPLETED, STATUS_FAILED] {
            let term_resp = HeartbeatGateResponse {
                should_continue: true,
                stop_reason: None,
                run: Some(HeartbeatRunStatus {
                    id: "run-1".to_owned(),
                    status: terminal.to_owned(),
                    current_round: 1,
                    stop_reason: None,
                }),
            };
            assert!(matches!(
                evaluate_heartbeat_gate(&term_resp),
                HeartbeatGateDecision::Brake { .. }
            ));
        }

        // 完整派发链路：shouldContinue=true 放行并调用 deliver；同轮次重派去重跳过；shouldContinue=false 阻断且不调用 deliver
        let state = Arc::new(Mutex::new(AutoEvolveRelayState::default()));
        let start_inst = "[WAO Auto-Evolve v1 | START]\nrunId=run-gate-1\nscope=all";
        let claimed = make_ae_dispatch(DISPATCH_KIND_AUTO_EVOLVE, "bot_wage_01", "娃哥", Some(start_inst));

        let mut deliver_calls = 0usize;
        let res_ok = execute_auto_evolve_dispatch_with_deps(
            &state,
            "mac_dev_1",
            &claimed,
            |run_id, payload| {
                assert_eq!(run_id, "run-gate-1");
                assert_eq!(payload.stage.as_deref(), Some("RELAY_GATE"));
                Ok(ok_resp.clone())
            },
            |req| {
                deliver_calls += 1;
                assert_eq!(req.bot_id, "bot_wage_01");
                assert!(req.prompt.contains("runId=run-gate-1"));
                Ok(json!({ "ok": true, "chatId": "chat_ae_1" }))
            },
        );
        assert!(res_ok.succeeded);
        assert_eq!(deliver_calls, 1);

        // 同轮次重派自动去重，不再二次调用 deliver
        let res_dup = execute_auto_evolve_dispatch_with_deps(
            &state,
            "mac_dev_1",
            &claimed,
            |_, _| Ok(ok_resp.clone()),
            |_| {
                deliver_calls += 1;
                Ok(json!({ "ok": true }))
            },
        );
        assert!(res_dup.succeeded);
        assert_eq!(deliver_calls, 1);

        // shouldContinue=false 立即刹车阻断，不调用 deliver
        let claimed2 = make_ae_dispatch(
            DISPATCH_KIND_AUTO_EVOLVE,
            "bot_wage_01",
            "娃哥",
            Some("[WAO Auto-Evolve v1 | START]\nrunId=run-gate-2\nscope=pc"),
        );
        let mut deliver_calls2 = 0usize;
        let res_braked = execute_auto_evolve_dispatch_with_deps(
            &state,
            "mac_dev_1",
            &claimed2,
            |_, _| Ok(false_resp.clone()),
            |_| {
                deliver_calls2 += 1;
                Ok(json!({ "ok": true }))
            },
        );
        assert!(!res_braked.succeeded);
        assert_eq!(res_braked.error_code.as_deref(), Some("AUTO_EVOLVE_BRAKED"));
        assert_eq!(deliver_calls2, 0);
        assert!(state.lock().unwrap().is_run_braked("run-gate-2"));
    }

    #[test]
    fn kill_switch_clears_pending_state_and_stops_new_dispatches() {
        let state = Arc::new(Mutex::new(AutoEvolveRelayState::default()));
        state.lock().unwrap().record_pending_run("run-kill-1");
        assert!(state.lock().unwrap().has_pending_run("run-kill-1"));

        // 1. SSE 收到 STOPPING 立即清理挂起态并标为已刹车
        let outcome = state.lock().unwrap().handle_sse_updated_json(
            r#"{"runId":"run-kill-1","status":"STOPPING","stopReason":"MANUAL_STOP","currentRound":1}"#,
        );
        assert_eq!(
            outcome,
            SseHandleOutcome::KillSwitchBraked {
                run_id: "run-kill-1".to_owned(),
                status: "STOPPING".to_owned(),
                cleared_pending: true,
            }
        );
        assert!(!state.lock().unwrap().has_pending_run("run-kill-1"));
        assert!(state.lock().unwrap().is_run_braked("run-kill-1"));

        // 2. 后续再收到同 runId 的 START 派发直接拦截（不调用 heartbeat 也不调用 deliver）
        let start_claimed = make_ae_dispatch(
            DISPATCH_KIND_AUTO_EVOLVE,
            "bot_wage_01",
            "娃哥",
            Some("[WAO Auto-Evolve v1 | START]\nrunId=run-kill-1"),
        );
        let mut called_hb = false;
        let mut called_deliver = false;
        let blocked = execute_auto_evolve_dispatch_with_deps(
            &state,
            "mac_dev_1",
            &start_claimed,
            |_, _| {
                called_hb = true;
                Err("should not call heartbeat".to_owned())
            },
            |_| {
                called_deliver = true;
                Ok(json!({ "ok": true }))
            },
        );
        assert!(!blocked.succeeded);
        assert_eq!(blocked.error_code.as_deref(), Some("AUTO_EVOLVE_BRAKED"));
        assert!(!called_hb);
        assert!(!called_deliver);

        // 3. 收到 auto_evolve_stop 中继指令：清理本地挂起态 + 优雅通知协调 Bot + 上报心跳收敛
        state.lock().unwrap().record_pending_run("run-kill-2");
        let stop_claimed = make_ae_dispatch(
            DISPATCH_KIND_AUTO_EVOLVE_STOP,
            "bot_wao_coord",
            "个人 WAO 协调 Bot",
            Some("[WAO Auto-Evolve v1 | KILL_SWITCH]\nrunId=run-kill-2\naction=MANUAL_STOP"),
        );
        let mut notified_bot = false;
        let mut reported_hb = false;
        let stop_res = execute_auto_evolve_dispatch_with_deps(
            &state,
            "mac_dev_1",
            &stop_claimed,
            |run_id, payload| {
                reported_hb = run_id == "run-kill-2"
                    && payload.stage.as_deref() == Some("KILL_SWITCH_RELAYED");
                Ok(HeartbeatGateResponse {
                    should_continue: false,
                    stop_reason: Some("MANUAL_STOP".to_owned()),
                    run: Some(HeartbeatRunStatus {
                        id: "run-kill-2".to_owned(),
                        status: "STOPPED".to_owned(),
                        current_round: 1,
                        stop_reason: Some("MANUAL_STOP".to_owned()),
                    }),
                })
            },
            |req| {
                notified_bot = req.prompt.contains("KILL_SWITCH");
                Ok(json!({ "ok": true, "chatId": "chat_stop_2" }))
            },
        );
        assert!(stop_res.succeeded);
        assert!(notified_bot);
        assert!(reported_hb);
        assert!(!state.lock().unwrap().has_pending_run("run-kill-2"));
        assert!(state.lock().unwrap().is_run_braked("run-kill-2"));
    }

    #[test]
    fn degrades_gracefully_on_offline_http_error_and_malformed_payloads() {
        let state = Arc::new(Mutex::new(AutoEvolveRelayState::default()));

        // 1. SSE 畸形 JSON / 缺 runId / 空载荷：安全降级，零 panic
        assert!(matches!(
            state.lock().unwrap().handle_sse_updated_json(""),
            SseHandleOutcome::InvalidPayload(_)
        ));
        assert!(matches!(
            state.lock().unwrap().handle_sse_updated_json("{bad-json"),
            SseHandleOutcome::InvalidPayload(_)
        ));
        assert!(matches!(
            state
                .lock()
                .unwrap()
                .handle_sse_updated_json(r#"{"runId":"../evil","status":"RUNNING"}"#),
            SseHandleOutcome::InvalidPayload(_)
        ));

        // 2. 心跳 API 响应解析容错
        assert!(parse_heartbeat_api_response(&json!({ "code": 500, "message": "server error" })).is_err());
        assert!(parse_heartbeat_api_response(&json!({ "code": 0, "data": null })).is_err());
        assert!(parse_heartbeat_api_response(&json!({ "code": 0, "data": { "oops": 1 } })).is_err());

        // 3. 网络离线 / 心跳 HTTP 异常：安全降级（fail-closed，不盲派）
        let claimed = make_ae_dispatch(
            DISPATCH_KIND_AUTO_EVOLVE,
            "bot_wage_01",
            "娃哥",
            Some("[WAO Auto-Evolve v1 | START]\nrunId=run-offline-1"),
        );
        let mut delivered = false;
        let offline_res = execute_auto_evolve_dispatch_with_deps(
            &state,
            "mac_dev_1",
            &claimed,
            |_, _| Err("自进化心跳请求网络异常（已安全降级）: connection refused".to_owned()),
            |_| {
                delivered = true;
                Ok(json!({ "ok": true }))
            },
        );
        assert!(!offline_res.succeeded);
        assert_eq!(offline_res.error_code.as_deref(), Some("HEARTBEAT_GATE_ERROR"));
        assert!(!delivered);

        // 4. 指令缺 runId：安全降级
        let bad_inst = make_ae_dispatch(
            DISPATCH_KIND_AUTO_EVOLVE,
            "bot_wage_01",
            "娃哥",
            Some("broken instruction without run id"),
        );
        let bad_res = execute_auto_evolve_dispatch_with_deps(
            &state,
            "mac_dev_1",
            &bad_inst,
            |_, _| Err("unreachable".to_owned()),
            |_| Ok(json!({ "ok": true })),
        );
        assert!(!bad_res.succeeded);
        assert_eq!(
            bad_res.error_code.as_deref(),
            Some("INVALID_AUTO_EVOLVE_PAYLOAD")
        );

        // 5. 公司项目 Bot 拦截在派发链路生效，不调用 heartbeat 和 deliver
        let corp_claimed = make_ae_dispatch(
            DISPATCH_KIND_AUTO_EVOLVE,
            "bot_tms_prod",
            "小士达 TMS Bot",
            Some("[WAO Auto-Evolve v1 | START]\nrunId=run-corp-1"),
        );
        let mut touched_hb = false;
        let mut touched_deliver = false;
        let corp_res = execute_auto_evolve_dispatch_with_deps(
            &state,
            "mac_dev_1",
            &corp_claimed,
            |_, _| {
                touched_hb = true;
                Err("unreachable".to_owned())
            },
            |_| {
                touched_deliver = true;
                Ok(json!({ "ok": true }))
            },
        );
        assert!(!corp_res.succeeded);
        assert_eq!(
            corp_res.error_code.as_deref(),
            Some("AUTO_EVOLVE_COMPANY_BOT_BLOCKED")
        );
        assert!(!touched_hb);
        assert!(!touched_deliver);
    }

    #[test]
    fn parses_stop_at_formats_and_syncs_tray_snapshot() {
        // Asia/Shanghai ISO_LOCAL_DATE_TIME 与 RFC3339 均正确解析为同一 Unix 秒
        let shanghai_local = parse_stop_at_epoch_secs("2026-12-30T23:30:00").unwrap();
        let shanghai_rfc = parse_stop_at_epoch_secs("2026-12-30T23:30:00+08:00").unwrap();
        let utc_rfc = parse_stop_at_epoch_secs("2026-12-30T15:30:00Z").unwrap();
        let space_fmt = parse_stop_at_epoch_secs("2026-12-30 23:30:00").unwrap();
        assert_eq!(shanghai_local, shanghai_rfc);
        assert_eq!(shanghai_local, utc_rfc);
        assert_eq!(shanghai_local, space_fmt);
        assert_eq!(parse_stop_at_epoch_secs("invalid"), None);
        assert_eq!(parse_stop_at_epoch_secs(""), None);

        let mut state = AutoEvolveRelayState::default();
        assert_eq!(state.snapshot().status, AutoEvolveTrayStatus::Idle);

        // 从 current API 同步运行态（含 stopAt 与 maxRounds）
        let run = AutoEvolveCurrentRun {
            id: "run-tray-1".to_owned(),
            status: "RUNNING".to_owned(),
            current_round: 1,
            max_rounds: 4,
            stop_at: Some("2026-12-30T23:30:00".to_owned()),
            stop_reason: None,
        };
        assert!(state.sync_from_current_run(Some(&run)));
        let snap = state.snapshot();
        assert_eq!(snap.run_id.as_deref(), Some("run-tray-1"));
        assert_eq!(snap.status, AutoEvolveTrayStatus::Running);
        assert_eq!(snap.current_round, 1);
        assert_eq!(snap.max_rounds, Some(4));
        assert_eq!(snap.stop_at_epoch_secs, Some(shanghai_local));

        // SSE 推送轮次推进时保留既有 stopAt
        let _ = state.handle_sse_updated_json(
            r#"{"runId":"run-tray-1","status":"RUNNING","currentRound":2,"maxRounds":4}"#,
        );
        let snap2 = state.snapshot();
        assert_eq!(snap2.current_round, 2);
        assert_eq!(snap2.stop_at_epoch_secs, Some(shanghai_local));

        // SSE 推送 STOPPED 后回到空闲态
        let _ = state.handle_sse_updated_json(
            r#"{"runId":"run-tray-1","status":"STOPPED","currentRound":2}"#,
        );
        assert_eq!(state.snapshot().status, AutoEvolveTrayStatus::Idle);
        assert_eq!(state.snapshot().run_id, None);
    }

    #[test]
    fn tray_emergency_stop_triggers_remote_stop_and_degrades_gracefully_offline() {
        let state = Arc::new(Mutex::new(AutoEvolveRelayState::default()));

        // 空闲态点击急停 -> NoActiveRun
        assert_eq!(
            trigger_emergency_stop_with_deps(&state, true, |_| Err("unreachable".to_owned())),
            EmergencyStopOutcome::NoActiveRun
        );

        // 1. 正常在线急停：先本地刹车，再调用 POST /api/auto-evolve/runs/{id}/stop 并更新状态
        state
            .lock()
            .unwrap()
            .sync_from_current_run(Some(&AutoEvolveCurrentRun {
                id: "run-stop-ok".to_owned(),
                status: "RUNNING".to_owned(),
                current_round: 2,
                max_rounds: 5,
                stop_at: Some("2026-12-30T23:30:00".to_owned()),
                stop_reason: None,
            }));
        assert_eq!(
            stop_url("https://wao.wayuwa.cn/api", "run-stop-ok"),
            "https://wao.wayuwa.cn/api/auto-evolve/runs/run-stop-ok/stop"
        );
        let mut called_id = String::new();
        let outcome = trigger_emergency_stop_with_deps(&state, true, |id| {
            called_id = id.to_owned();
            Ok(AutoEvolveCurrentRun {
                id: id.to_owned(),
                status: "STOPPING".to_owned(),
                current_round: 2,
                max_rounds: 5,
                stop_at: Some("2026-12-30T23:30:00".to_owned()),
                stop_reason: Some("MANUAL_STOP".to_owned()),
            })
        });
        assert_eq!(called_id, "run-stop-ok");
        assert_eq!(
            outcome,
            EmergencyStopOutcome::Stopped {
                run_id: "run-stop-ok".to_owned(),
                status: "STOPPING".to_owned(),
            }
        );
        assert!(state.lock().unwrap().is_run_braked("run-stop-ok"));
        assert_eq!(
            state.lock().unwrap().snapshot().status,
            AutoEvolveTrayStatus::Stopping
        );

        // 2. 远端网络失败：本机仍保持刹车态，安全降级返回 LocalBrakedRemoteFailed
        state
            .lock()
            .unwrap()
            .sync_from_current_run(Some(&AutoEvolveCurrentRun {
                id: "run-stop-net-err".to_owned(),
                status: "RUNNING".to_owned(),
                current_round: 1,
                max_rounds: 3,
                stop_at: None,
                stop_reason: None,
            }));
        let err_outcome = trigger_emergency_stop_with_deps(&state, true, |_| {
            Err("connection timed out".to_owned())
        });
        assert_eq!(
            err_outcome,
            EmergencyStopOutcome::LocalBrakedRemoteFailed {
                run_id: "run-stop-net-err".to_owned(),
                reason: "connection timed out".to_owned(),
            }
        );
        assert!(state.lock().unwrap().is_run_braked("run-stop-net-err"));
        assert_eq!(
            state.lock().unwrap().snapshot().status,
            AutoEvolveTrayStatus::Stopping
        );

        // 3. 完全离线：仍立即触发本机急停刹车，不调用网络，返回 LocalBrakedOffline
        state
            .lock()
            .unwrap()
            .sync_from_current_run(Some(&AutoEvolveCurrentRun {
                id: "run-stop-offline".to_owned(),
                status: "RUNNING".to_owned(),
                current_round: 1,
                max_rounds: 3,
                stop_at: None,
                stop_reason: None,
            }));
        let mut called_offline = false;
        let off_outcome = trigger_emergency_stop_with_deps(&state, false, |_| {
            called_offline = true;
            Err("unreachable".to_owned())
        });
        assert!(!called_offline);
        assert_eq!(
            off_outcome,
            EmergencyStopOutcome::LocalBrakedOffline {
                run_id: "run-stop-offline".to_owned(),
            }
        );
        assert!(state.lock().unwrap().is_run_braked("run-stop-offline"));
    }

    #[test]
    fn bounded_dedupe_sets_evict_oldest_entries_and_cap_memory_across_long_uptime() {
        let mut state = AutoEvolveRelayState::default();

        // 1. seen_events 超过 MAX_DEDUPE_ENTRIES 时按 FIFO 淘汰最早条目
        for i in 0..(MAX_DEDUPE_ENTRIES + 40) {
            let payload = format!(
                r#"{{"runId":"run-evict-{i}","status":"RUNNING","currentRound":1,"maxRounds":5}}"#
            );
            let outcome = state.handle_sse_updated_json(&payload);
            assert!(matches!(outcome, SseHandleOutcome::AcceptedRunning { .. }));
        }
        assert_eq!(state.seen_events.len(), MAX_DEDUPE_ENTRIES);
        // 最早的 run-evict-0 已被淘汰，重放不会误判为重复；最新的仍在集合中去重
        assert!(matches!(
            state.handle_sse_updated_json(
                r#"{"runId":"run-evict-0","status":"RUNNING","currentRound":1}"#
            ),
            SseHandleOutcome::AcceptedRunning { .. }
        ));
        let newest_idx = MAX_DEDUPE_ENTRIES + 39;
        let newest_payload = format!(
            r#"{{"runId":"run-evict-{newest_idx}","status":"RUNNING","currentRound":1}}"#
        );
        assert_eq!(
            state.handle_sse_updated_json(&newest_payload),
            SseHandleOutcome::Duplicate
        );

        // 2. braked_runs 与 pending_runs 同样受 MAX_TRACKED_RUNS 有界约束
        for i in 0..(MAX_TRACKED_RUNS + 25) {
            let id = format!("run-cap-{i}");
            state.record_pending_run(&id);
            state.brake_run(&id);
        }
        assert_eq!(state.braked_runs.len(), MAX_TRACKED_RUNS);
        assert_eq!(state.pending_runs.len(), 0);
        assert!(!state.is_run_braked("run-cap-0"));
        assert!(state.is_run_braked(&format!("run-cap-{}", MAX_TRACKED_RUNS + 24)));

        // 3. dispatched_rounds 超过上限时严格有界淘汰
        for round in 0..(MAX_DEDUPE_ENTRIES as i32 + 10) {
            assert!(state.mark_round_dispatched("run-rounds", round));
        }
        assert_eq!(state.dispatched_rounds.len(), MAX_DEDUPE_ENTRIES);
    }

    #[test]
    fn sse_parser_drops_oversized_malformed_frame_and_recovers_for_next_frame() {
        let mut parser = SseEventParser::default();
        assert!(parser.push_line("event: auto_evolve_updated\n").is_none());
        let big_line = format!("data: {}\n", "x".repeat(2048));
        for _ in 0..(MAX_SSE_DATA_LINES + 5) {
            assert!(parser.push_line(&big_line).is_none());
        }
        // 超限帧在 flush 时安全丢弃，不 panic、不泄漏内存
        assert!(parser.push_line("\n").is_none());

        // 后续正常帧继续正确解析
        assert!(parser.push_line("event: auto_evolve_updated\n").is_none());
        assert!(parser
            .push_line(r#"data: {"runId":"run-recover","status":"RUNNING","currentRound":1}"#)
            .is_none());
        let recovered = parser.push_line("\n").expect("valid frame after drop");
        assert_eq!(recovered.event, SSE_EVENT_AUTO_EVOLVE_UPDATED);
        assert!(recovered.data.contains("run-recover"));
    }
}
