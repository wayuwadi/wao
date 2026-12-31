use chrono::{DateTime, FixedOffset, NaiveDateTime};
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet, VecDeque},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Arc, Mutex},
    thread,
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

pub(crate) const CONTRACT_VERSION_V2_CONCURRENCY: &str = "auto-evolve-v2-concurrency";
pub(crate) const LANE_MODE_AUTO: &str = "auto";
pub(crate) const LANE_MODE_CUSTOM: &str = "custom";
pub(crate) const DEFAULT_FALLBACK_CONCURRENCY: usize = 1;
pub(crate) const MAX_ALLOWED_CONCURRENCY: usize = 6;

pub(crate) const LANE_WEB_UX: &str = "web_ux";
pub(crate) const LANE_PERF_STABILITY: &str = "perf_stability";
pub(crate) const LANE_IOS_NATIVE: &str = "ios_native";
pub(crate) const LANE_MAC_DESKTOP: &str = "mac_desktop";
pub(crate) const LANE_SERVER_SYNC: &str = "server_sync";
pub(crate) const LANE_KNOWLEDGE_TOOLS: &str = "knowledge_tools";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct LaneSpec {
    pub(crate) id: &'static str,
    pub(crate) label: &'static str,
    pub(crate) exclusive_paths: &'static [&'static str],
}

/// 6 条正交互斥泳道（与服务端 `AutoEvolveService.buildLaneSpecs()` 100% 精确对齐）。
pub(crate) const CANONICAL_LANE_SPECS: &[LaneSpec] = &[
    LaneSpec {
        id: LANE_WEB_UX,
        label: "Web 体验与减噪",
        exclusive_paths: &[
            "wao-web/src/components/",
            "wao-web/src/views/（排除知识库/小记/待办）",
        ],
    },
    LaneSpec {
        id: LANE_PERF_STABILITY,
        label: "性能与稳定性",
        exclusive_paths: &[
            "wao-web/src/composables/",
            "wao-web/src/utils/",
            "wao-web/src/__tests__/perf*",
        ],
    },
    LaneSpec {
        id: LANE_IOS_NATIVE,
        label: "iOS 原生端",
        exclusive_paths: &["wao-ios/"],
    },
    LaneSpec {
        id: LANE_MAC_DESKTOP,
        label: "Mac 桌面端",
        exclusive_paths: &["wao-client/"],
    },
    LaneSpec {
        id: LANE_SERVER_SYNC,
        label: "服务端与同步",
        exclusive_paths: &["wao-server/", "docs/api.md"],
    },
    LaneSpec {
        id: LANE_KNOWLEDGE_TOOLS,
        label: "知识库与效率工具",
        exclusive_paths: &[
            "wao-web/src/views/Knowledge*",
            "wao-web/src/views/Notes*",
            "wao-web/src/views/Todo*",
            "wao-web/src/components/knowledge/",
            "wao-web/src/components/notes/",
            "wao-web/src/components/todo/",
        ],
    },
];

fn deserialize_null_default<'de, D, T>(deserializer: D) -> std::result::Result<T, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Default + Deserialize<'de>,
{
    Ok(Option::<T>::deserialize(deserializer)?.unwrap_or_default())
}

pub(crate) fn lane_spec_by_id(raw: &str) -> Option<&'static LaneSpec> {
    let normalized = raw.trim().to_ascii_lowercase();
    CANONICAL_LANE_SPECS
        .iter()
        .find(|spec| spec.id == normalized)
}

pub(crate) fn sanitize_lanes<'a, I: IntoIterator<Item = &'a str>>(raw_lanes: I) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for item in raw_lanes {
        if let Some(spec) = lane_spec_by_id(item) {
            if seen.insert(spec.id) {
                out.push(spec.id.to_owned());
            }
        }
    }
    out
}

pub(crate) fn merge_lanes(primary: &[String], secondary: &[String]) -> Vec<String> {
    sanitize_lanes(
        primary
            .iter()
            .chain(secondary.iter())
            .map(String::as_str),
    )
}

pub(crate) fn normalize_max_concurrency(raw: Option<i32>) -> usize {
    match raw {
        Some(v @ (1 | 2 | 4 | 6)) => v as usize,
        _ => DEFAULT_FALLBACK_CONCURRENCY,
    }
}

pub(crate) fn normalize_lane_mode(raw: Option<&str>) -> String {
    match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some(LANE_MODE_CUSTOM) => LANE_MODE_CUSTOM.to_owned(),
        _ => LANE_MODE_AUTO.to_owned(),
    }
}

pub(crate) fn default_auto_lanes(max_concurrency: usize) -> Vec<String> {
    match max_concurrency {
        1 => vec![LANE_WEB_UX.to_owned()],
        2 => vec![LANE_WEB_UX.to_owned(), LANE_IOS_NATIVE.to_owned()],
        4 => vec![
            LANE_WEB_UX.to_owned(),
            LANE_PERF_STABILITY.to_owned(),
            LANE_IOS_NATIVE.to_owned(),
            LANE_MAC_DESKTOP.to_owned(),
        ],
        6 => CANONICAL_LANE_SPECS
            .iter()
            .map(|spec| spec.id.to_owned())
            .collect(),
        _ => vec![LANE_WEB_UX.to_owned()],
    }
}

pub(crate) fn resolve_effective_concurrency(
    raw_max_concurrency: Option<i32>,
    lane_mode: &str,
    lanes: &[String],
) -> usize {
    if lane_mode == LANE_MODE_CUSTOM {
        if lanes.is_empty() {
            return DEFAULT_FALLBACK_CONCURRENCY;
        }
        return match raw_max_concurrency {
            Some(v @ (1 | 2 | 4 | 6)) => (v as usize).min(lanes.len()),
            Some(v)
                if v > 0
                    && (v as usize) == lanes.len()
                    && lanes.len() <= MAX_ALLOWED_CONCURRENCY =>
            {
                lanes.len()
            }
            _ => DEFAULT_FALLBACK_CONCURRENCY,
        };
    }
    let tier = normalize_max_concurrency(raw_max_concurrency);
    if lanes.is_empty() {
        tier
    } else {
        tier.min(lanes.len())
    }
}

pub(crate) fn format_lane_boundaries(lanes: &[String]) -> String {
    let mut lines = Vec::new();
    for lane_id in sanitize_lanes(lanes.iter().map(String::as_str)) {
        if let Some(spec) = lane_spec_by_id(&lane_id) {
            lines.push(format!(
                "  - {} ({}): {}",
                spec.id,
                spec.label,
                spec.exclusive_paths.join(" | ")
            ));
        }
    }
    lines.join("\n")
}

pub(crate) fn is_lane_terminal_status(status: &str) -> bool {
    matches!(
        status.trim().to_ascii_uppercase().as_str(),
        STATUS_STOPPED | STATUS_COMPLETED | STATUS_FAILED
    )
}

pub(crate) fn count_active_lanes(lanes: &[String], lane_states: &[AutoEvolveLaneState]) -> usize {
    if !lane_states.is_empty() {
        let mut active = HashSet::new();
        for ls in lane_states {
            if !is_lane_terminal_status(&ls.status) {
                if let Some(spec) = lane_spec_by_id(&ls.lane) {
                    active.insert(spec.id);
                }
            }
        }
        return active.len();
    }
    sanitize_lanes(lanes.iter().map(String::as_str)).len()
}

#[derive(Debug, Clone, Deserialize, Serialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AutoEvolveLaneState {
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub(crate) lane: String,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub(crate) label: String,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub(crate) exclusive_paths: Vec<String>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub(crate) status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) current_task: Option<String>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub(crate) merged_pr_count: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) updated_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AutoEvolveLaneStatePatch {
    pub(crate) lane: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) current_task: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) merged_pr_count: Option<i32>,
}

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

/// 个人域 WAO GitHub 仓库与 PR 聚合硬上限（严守公私域物理隔离）。
pub(crate) const PERSONAL_WAO_GITHUB_REPO: &str = "wayuwadi/wao";
pub(crate) const PERSONAL_WAO_PR_URL_PREFIX: &str = "https://github.com/wayuwadi/wao/pull/";
pub(crate) const MAX_AGGREGATED_DELIVERED_PRS: usize = 20;
const COMPANY_DOMAIN_DENY_PATTERNS: &[&str] = &[
    "codeup.aliyun.com",
    "devops.aliyun.com",
    "xingshiapp.cn",
];

pub(crate) fn is_company_repo_or_url(repo: Option<&str>, url: Option<&str>) -> bool {
    for candidate in [repo, url].into_iter().flatten() {
        let lower = candidate.trim().to_ascii_lowercase();
        if lower.is_empty() {
            continue;
        }
        if COMPANY_DOMAIN_DENY_PATTERNS
            .iter()
            .any(|pat| lower.contains(pat))
        {
            return true;
        }
        if COMPANY_BOT_DENY_KEYWORDS
            .iter()
            .any(|deny| contains_ascii_token_or_cjk(&lower, deny))
        {
            return true;
        }
    }
    false
}

pub(crate) fn is_personal_wao_git_remote(remote_url: &str) -> bool {
    let trimmed = remote_url.trim();
    if trimmed.is_empty()
        || trimmed
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || c == '?' || c == '#')
    {
        return false;
    }
    let normalized = trimmed
        .trim_end_matches('/')
        .to_ascii_lowercase();
    let without_git = normalized.strip_suffix(".git").unwrap_or(&normalized);
    matches!(
        without_git,
        "https://github.com/wayuwadi/wao"
            | "git@github.com:wayuwadi/wao"
            | "ssh://git@github.com/wayuwadi/wao"
    )
}

pub(crate) fn is_personal_wao_pr_url(url: &str) -> bool {
    let trimmed = url.trim();
    if trimmed.is_empty()
        || trimmed
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || c == '?' || c == '#')
    {
        return false;
    }
    if is_company_repo_or_url(None, Some(trimmed)) {
        return false;
    }
    let Some(rest) = trimmed.strip_prefix(PERSONAL_WAO_PR_URL_PREFIX) else {
        return false;
    };
    let num_part = rest.strip_suffix('/').unwrap_or(rest);
    if num_part.is_empty() || num_part.len() > 7 || !num_part.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    num_part
        .parse::<u32>()
        .is_ok_and(|n| (1..=9_999_999).contains(&n))
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DeliveredPrDto {
    pub(crate) number: i32,
    pub(crate) title: String,
    pub(crate) url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) sha: Option<String>,
}

fn truncate_pr_title(raw: &str, max_chars: usize) -> String {
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    collapsed.chars().take(max_chars).collect()
}

pub(crate) fn sanitize_personal_wao_delivered_prs(
    raw: Vec<DeliveredPrDto>,
    limit: usize,
) -> Vec<DeliveredPrDto> {
    let cap = limit.min(MAX_AGGREGATED_DELIVERED_PRS);
    if cap == 0 {
        return Vec::new();
    }
    let mut seen = HashSet::new();
    let mut out = Vec::with_capacity(cap.min(raw.len()));
    for pr in raw {
        if out.len() >= cap {
            break;
        }
        if pr.number <= 0 || !is_personal_wao_pr_url(&pr.url) {
            continue;
        }
        if is_company_repo_or_url(None, Some(&pr.url)) {
            continue;
        }
        if !seen.insert(pr.number) {
            continue;
        }
        let title = {
            let clean = truncate_pr_title(&pr.title, 120);
            if clean.is_empty() {
                format!("PR #{}", pr.number)
            } else {
                clean
            }
        };
        let sha = pr
            .sha
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
            .map(|s| s[..s.len().min(40)].to_owned());
        out.push(DeliveredPrDto {
            number: pr.number,
            title,
            url: pr.url.trim().trim_end_matches('/').to_owned(),
            sha,
        });
    }
    out
}

pub(crate) fn parse_merged_pr_commit_line(line: &str) -> Option<DeliveredPrDto> {
    let (raw_sha, raw_subject) = line.split_once('\x1f')?;
    let sha = raw_sha.trim();
    let subject = raw_subject.trim();
    if sha.is_empty() || subject.is_empty() {
        return None;
    }
    let open_idx = subject.rfind("(#")?;
    let after = &subject[open_idx + 2..];
    let close_rel = after.find(')')?;
    if !after[close_rel + 1..].trim().is_empty() {
        return None;
    }
    let digits = after[..close_rel].trim();
    if digits.is_empty() || digits.len() > 7 || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let number = digits.parse::<i32>().ok().filter(|&n| n > 0)?;
    let title = truncate_pr_title(subject[..open_idx].trim(), 120);
    let url = format!("{PERSONAL_WAO_PR_URL_PREFIX}{number}");
    if !is_personal_wao_pr_url(&url) {
        return None;
    }
    let clean_sha = sha
        .bytes()
        .all(|b| b.is_ascii_hexdigit())
        .then(|| sha[..sha.len().min(40)].to_owned());
    Some(DeliveredPrDto {
        number,
        title: if title.is_empty() {
            format!("PR #{number}")
        } else {
            title
        },
        url,
        sha: clean_sha,
    })
}

pub(crate) fn collect_personal_wao_merged_prs_from_repo(
    repo_dir: &Path,
    since_epoch_secs: i64,
    limit: usize,
) -> Vec<DeliveredPrDto> {
    if since_epoch_secs <= 0 || limit == 0 {
        return Vec::new();
    }
    if is_company_repo_or_url(Some(&repo_dir.to_string_lossy()), None) {
        return Vec::new();
    }
    if !repo_dir.join(".git").exists() {
        return Vec::new();
    }
    let remote_out = match Command::new("/usr/bin/git")
        .arg("-C")
        .arg(repo_dir)
        .args(["remote", "get-url", "origin"])
        .stdin(Stdio::null())
        .output()
    {
        Ok(out) if out.status.success() => out,
        _ => return Vec::new(),
    };
    let remote_url = String::from_utf8_lossy(&remote_out.stdout);
    if !is_personal_wao_git_remote(&remote_url) {
        return Vec::new();
    }
    let max_count = limit
        .min(MAX_AGGREGATED_DELIVERED_PRS)
        .saturating_mul(3)
        .max(1);
    let since_arg = format!("--since=@{since_epoch_secs}");
    let count_arg = format!("--max-count={max_count}");
    let mut log_out = None;
    for git_ref in ["origin/main", "main"] {
        if let Ok(out) = Command::new("/usr/bin/git")
            .arg("-C")
            .arg(repo_dir)
            .args([
                "log",
                "--first-parent",
                &since_arg,
                &count_arg,
                "--format=%H%x1f%s",
                git_ref,
            ])
            .stdin(Stdio::null())
            .output()
        {
            if out.status.success() {
                log_out = Some(out);
                break;
            }
        }
    }
    let Some(out) = log_out else {
        return Vec::new();
    };
    let stdout = String::from_utf8_lossy(&out.stdout);
    let parsed: Vec<DeliveredPrDto> = stdout
        .lines()
        .filter_map(parse_merged_pr_commit_line)
        .collect();
    sanitize_personal_wao_delivered_prs(parsed, limit)
}

fn collect_personal_wao_merged_prs_for_home(
    home: &Path,
    since_epoch_secs: i64,
) -> Vec<DeliveredPrDto> {
    if since_epoch_secs <= 0 {
        return Vec::new();
    }
    let candidates = [
        home.join("Library/Application Support/WAO-Main-Build"),
        home.join("orca/projects/code/wao"),
        home.join("orca/projects/wao"),
    ];
    for candidate in candidates {
        let prs = collect_personal_wao_merged_prs_from_repo(
            &candidate,
            since_epoch_secs,
            MAX_AGGREGATED_DELIVERED_PRS,
        );
        if !prs.is_empty() {
            return prs;
        }
    }
    Vec::new()
}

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
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub(crate) max_concurrency: Option<i32>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub(crate) lane_mode: Option<String>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub(crate) lanes: Vec<String>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub(crate) active_lanes: Vec<String>,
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

    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn active_lane_count(&self) -> usize {
        match self.0.lock() {
            Ok(guard) => guard.active_lane_count(),
            Err(poisoned) => poisoned.into_inner().active_lane_count(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct TrackedBotTarget {
    pub(crate) bot_id: String,
    pub(crate) bot_name: String,
    pub(crate) mode: String,
    pub(crate) origin_dispatch_id: Option<String>,
    pub(crate) home_dir: Option<PathBuf>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct TrackedRunRecord {
    max_concurrency: usize,
    lane_mode: String,
    lanes: Vec<String>,
    active_lane_count: usize,
    bot_target: Option<TrackedBotTarget>,
    started_at_epoch_secs: Option<i64>,
    last_stop_reason: Option<String>,
    unified_brake_sent: bool,
}

impl Default for TrackedRunRecord {
    fn default() -> Self {
        Self {
            max_concurrency: DEFAULT_FALLBACK_CONCURRENCY,
            lane_mode: LANE_MODE_AUTO.to_owned(),
            lanes: Vec::new(),
            active_lane_count: 0,
            bot_target: None,
            started_at_epoch_secs: None,
            last_stop_reason: None,
            unified_brake_sent: false,
        }
    }
}

#[derive(Debug, Clone)]
pub(crate) struct PreparedUnifiedBrake {
    pub(crate) run_id: String,
    pub(crate) request: DeliverRequest,
    pub(crate) home_dir: Option<PathBuf>,
    pub(crate) active_lane_count: usize,
}

#[derive(Debug)]
pub(crate) struct AutoEvolveRelayState {
    seen_events: BoundedDedupeSet<(String, String, i32)>,
    dispatched_rounds: BoundedDedupeSet<(String, i32)>,
    pending_runs: BoundedDedupeSet<String>,
    braked_runs: BoundedDedupeSet<String>,
    tracked_runs: HashMap<String, TrackedRunRecord>,
    tracked_run_order: VecDeque<String>,
    active_run_id: Option<String>,
    active_snapshot: AutoEvolveTraySnapshot,
}

impl Default for AutoEvolveRelayState {
    fn default() -> Self {
        Self {
            seen_events: BoundedDedupeSet::new(MAX_DEDUPE_ENTRIES),
            dispatched_rounds: BoundedDedupeSet::new(MAX_DEDUPE_ENTRIES),
            pending_runs: BoundedDedupeSet::new(MAX_TRACKED_RUNS),
            braked_runs: BoundedDedupeSet::new(MAX_TRACKED_RUNS),
            tracked_runs: HashMap::new(),
            tracked_run_order: VecDeque::new(),
            active_run_id: None,
            active_snapshot: AutoEvolveTraySnapshot::default(),
        }
    }
}

impl AutoEvolveRelayState {
    pub(crate) fn snapshot(&self) -> AutoEvolveTraySnapshot {
        self.active_snapshot.clone()
    }

    fn ensure_tracked_run(&mut self, run_id: &str) -> &mut TrackedRunRecord {
        let key = run_id.trim().to_owned();
        if !self.tracked_runs.contains_key(&key) {
            self.tracked_runs
                .insert(key.clone(), TrackedRunRecord::default());
            self.tracked_run_order.push_back(key.clone());
            while self.tracked_runs.len() > MAX_TRACKED_RUNS {
                if let Some(oldest) = self.tracked_run_order.pop_front() {
                    self.tracked_runs.remove(&oldest);
                } else {
                    break;
                }
            }
        }
        self.tracked_runs
            .get_mut(&key)
            .expect("tracked run inserted above")
    }

    fn upsert_tracked_run(
        &mut self,
        run_id: &str,
        max_concurrency: usize,
        lane_mode: &str,
        lanes: &[String],
        active_lane_count: usize,
        stop_reason: Option<String>,
    ) {
        let clean = run_id.trim();
        if !is_valid_run_id(clean) {
            return;
        }
        let sanitized = sanitize_lanes(lanes.iter().map(String::as_str));
        let is_braked = self.is_run_braked(clean);
        let record = self.ensure_tracked_run(clean);
        if !sanitized.is_empty() {
            record.lanes = sanitized;
        }
        if max_concurrency > 0 {
            record.max_concurrency = max_concurrency;
        }
        if !lane_mode.trim().is_empty() {
            record.lane_mode = normalize_lane_mode(Some(lane_mode));
        }
        record.active_lane_count = if is_braked { 0 } else { active_lane_count };
        if let Some(reason) = stop_reason.filter(|s| !s.trim().is_empty()) {
            record.last_stop_reason = Some(reason);
        }
    }

    fn record_started_at(&mut self, run_id: &str, started_at: Option<&str>) {
        let clean = run_id.trim();
        if !is_valid_run_id(clean) {
            return;
        }
        if let Some(epoch) = started_at.and_then(parse_stop_at_epoch_secs) {
            let record = self.ensure_tracked_run(clean);
            if record.started_at_epoch_secs.is_none() {
                record.started_at_epoch_secs = Some(epoch);
            }
        }
    }

    fn started_at_for_run(&self, run_id: &str) -> Option<i64> {
        self.tracked_runs
            .get(run_id.trim())
            .and_then(|r| r.started_at_epoch_secs)
    }

    pub(crate) fn record_dispatched_run_context(
        &mut self,
        run_id: &str,
        max_concurrency: usize,
        lane_mode: &str,
        lanes: &[String],
        active_lane_count: usize,
        target: TrackedBotTarget,
    ) {
        let clean = run_id.trim();
        if !is_valid_run_id(clean) {
            return;
        }
        let sanitized = sanitize_lanes(lanes.iter().map(String::as_str));
        let is_braked = self.is_run_braked(clean);
        let record = self.ensure_tracked_run(clean);
        record.max_concurrency = max_concurrency.max(DEFAULT_FALLBACK_CONCURRENCY);
        record.lane_mode = normalize_lane_mode(Some(lane_mode));
        if !sanitized.is_empty() {
            record.lanes = sanitized;
        }
        record.active_lane_count = if is_braked { 0 } else { active_lane_count };
        record.bot_target = Some(target);
        if self.active_run_id.is_none() && !is_braked {
            self.active_run_id = Some(clean.to_owned());
        }
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn active_lane_count(&self) -> usize {
        if self.active_snapshot.status == AutoEvolveTrayStatus::Stopping
            || self.active_snapshot.status == AutoEvolveTrayStatus::Offline
        {
            return 0;
        }
        let Some(run_id) = self.active_run_id.as_deref() else {
            return 0;
        };
        if self.is_run_braked(run_id) {
            return 0;
        }
        self.tracked_runs
            .get(run_id)
            .map(|r| r.active_lane_count)
            .unwrap_or(0)
    }

    pub(crate) fn active_lanes_for_run(&self, run_id: &str) -> Vec<String> {
        self.tracked_runs
            .get(run_id.trim())
            .map(|r| r.lanes.clone())
            .unwrap_or_default()
    }

    pub(crate) fn is_unified_brake_sent(&self, run_id: &str) -> bool {
        self.tracked_runs
            .get(run_id.trim())
            .is_some_and(|r| r.unified_brake_sent)
    }

    pub(crate) fn mark_unified_brake_sent(&mut self, run_id: &str, sent: bool) {
        let clean = run_id.trim();
        if !is_valid_run_id(clean) {
            return;
        }
        if let Some(record) = self.tracked_runs.get_mut(clean) {
            record.unified_brake_sent = sent;
        } else if sent {
            let record = self.ensure_tracked_run(clean);
            record.unified_brake_sent = true;
        }
    }

    pub(crate) fn try_prepare_sse_unified_brake(
        &mut self,
        run_id: &str,
        status: &str,
        require_home: bool,
    ) -> Option<PreparedUnifiedBrake> {
        let upper = status.trim().to_ascii_uppercase();
        if upper != STATUS_STOPPING && upper != STATUS_STOPPED {
            return None;
        }
        let clean = run_id.trim();
        let record = self.tracked_runs.get_mut(clean)?;
        if record.unified_brake_sent {
            return None;
        }
        let target = record.bot_target.clone()?;
        if validate_personal_wao_bot(&target.bot_id, &target.bot_name).is_err() {
            return None;
        }
        if require_home && target.home_dir.is_none() {
            return None;
        }
        let lanes = record.lanes.clone();
        let active_lane_count = lanes.len();
        let stop_reason = record
            .last_stop_reason
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .or(Some(upper.as_str()));
        let (subject, prompt) = build_unified_stop_prompt(
            clean,
            target.origin_dispatch_id.as_deref(),
            &lanes,
            stop_reason,
            None,
        );
        record.unified_brake_sent = true;
        record.active_lane_count = 0;
        let mode = if target.mode.trim().is_empty() {
            "home".to_owned()
        } else {
            target.mode
        };
        Some(PreparedUnifiedBrake {
            run_id: clean.to_owned(),
            request: DeliverRequest {
                bot_id: target.bot_id,
                bot_name: target.bot_name,
                mode,
                subject,
                prompt,
                retry_request_id: None,
            },
            home_dir: target.home_dir,
            active_lane_count,
        })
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
                    if is_valid_run_id(&run_id) {
                        if let Some(record) = self.tracked_runs.get_mut(&run_id) {
                            record.active_lane_count = 0;
                        }
                    }
                    self.active_run_id = None;
                    AutoEvolveTraySnapshot::default()
                } else {
                    let lanes = merge_lanes(
                        &run.lanes,
                        &run.lane_states
                            .iter()
                            .map(|ls| ls.lane.clone())
                            .collect::<Vec<_>>(),
                    );
                    let lane_mode = normalize_lane_mode(run.lane_mode.as_deref());
                    let max_concurrency =
                        resolve_effective_concurrency(run.max_concurrency, &lane_mode, &lanes);
                    if tray_status == AutoEvolveTrayStatus::Stopping {
                        self.upsert_tracked_run(
                            &run_id,
                            max_concurrency,
                            &lane_mode,
                            &lanes,
                            0,
                            run.stop_reason.clone(),
                        );
                        self.brake_run(&run_id);
                    } else {
                        let lane_count = if self.is_run_braked(&run_id) {
                            0
                        } else {
                            count_active_lanes(&lanes, &run.lane_states)
                        };
                        self.upsert_tracked_run(
                            &run_id,
                            max_concurrency,
                            &lane_mode,
                            &lanes,
                            lane_count,
                            run.stop_reason.clone(),
                        );
                    }
                    self.record_started_at(&run_id, run.started_at.as_deref());
                    self.active_run_id = Some(run_id.clone());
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
            None => {
                self.active_run_id = None;
                AutoEvolveTraySnapshot::default()
            }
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
        let event_lanes = merge_lanes(&parsed.lanes, &parsed.active_lanes);
        let has_lane_meta = !event_lanes.is_empty()
            || parsed.max_concurrency.is_some()
            || parsed.lane_mode.is_some();
        if has_lane_meta {
            let lane_mode = normalize_lane_mode(parsed.lane_mode.as_deref());
            let max_concurrency =
                resolve_effective_concurrency(parsed.max_concurrency, &lane_mode, &event_lanes);
            let lane_count = if is_brake_status(&status) || self.is_run_braked(&run_id) {
                0
            } else {
                event_lanes.len()
            };
            self.upsert_tracked_run(
                &run_id,
                max_concurrency,
                &lane_mode,
                &event_lanes,
                lane_count,
                parsed.stop_reason.clone(),
            );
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
            if let Some(reason) = parsed.stop_reason.clone().filter(|s| !s.trim().is_empty()) {
                self.ensure_tracked_run(&run_id).last_stop_reason = Some(reason);
            }
            let cleared_pending = self.brake_run(&run_id);
            if status == STATUS_STOPPING {
                self.active_run_id = Some(run_id.clone());
                self.active_snapshot = AutoEvolveTraySnapshot {
                    run_id: Some(run_id.clone()),
                    status: AutoEvolveTrayStatus::Stopping,
                    current_round: parsed.current_round.max(0),
                    max_rounds: preserved_max_rounds,
                    stop_at_epoch_secs: preserved_stop_at,
                    last_notice: parsed.stop_reason.clone(),
                };
            } else if same_run || self.active_snapshot.run_id.is_none() {
                self.active_run_id = None;
                self.active_snapshot = AutoEvolveTraySnapshot::default();
            }
            return SseHandleOutcome::KillSwitchBraked {
                run_id,
                status,
                cleared_pending,
            };
        }
        if status == STATUS_RUNNING {
            self.active_run_id = Some(run_id.clone());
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
            if let Some(record) = self.tracked_runs.get_mut(&clean) {
                record.active_lane_count = 0;
            }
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

    #[cfg(test)]
    pub(crate) fn tracked_run_count(&self) -> usize {
        self.tracked_runs.len()
    }
}

pub(crate) fn handle_sse_frame_with_brake_deliver<FD>(
    frame: &SseFrame,
    state: &Arc<Mutex<AutoEvolveRelayState>>,
    wakeup: &RelayWakeup,
    mut deliver_fn: FD,
) -> bool
where
    FD: FnMut(&DeliverRequest) -> std::result::Result<Value, String>,
{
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
            if status == STATUS_STOPPING || status == STATUS_STOPPED {
                let prepared = match state.lock() {
                    Ok(mut guard) => guard.try_prepare_sse_unified_brake(&run_id, &status, false),
                    Err(poisoned) => poisoned
                        .into_inner()
                        .try_prepare_sse_unified_brake(&run_id, &status, false),
                };
                if let Some(brake) = prepared {
                    eprintln!(
                        "[auto-evolve-relay] sse=auto_evolve_updated action=unified_brake_deliver runId={} activeLaneCount={}",
                        brake.run_id, brake.active_lane_count
                    );
                    if let Err(err) = deliver_fn(&brake.request) {
                        eprintln!(
                            "[auto-evolve-relay] sse=auto_evolve_updated action=unified_brake_degrade runId={} reason={err}",
                            brake.run_id
                        );
                        match state.lock() {
                            Ok(mut guard) => guard.mark_unified_brake_sent(&brake.run_id, false),
                            Err(poisoned) => poisoned
                                .into_inner()
                                .mark_unified_brake_sent(&brake.run_id, false),
                        }
                    }
                }
            }
            true
        }
        SseHandleOutcome::InvalidPayload(reason) => {
            eprintln!("[auto-evolve-relay] sse=auto_evolve_updated action=degrade reason={reason}");
            false
        }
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
            if status == STATUS_STOPPING || status == STATUS_STOPPED {
                let prepared = match state.lock() {
                    Ok(mut guard) => guard.try_prepare_sse_unified_brake(&run_id, &status, true),
                    Err(poisoned) => poisoned
                        .into_inner()
                        .try_prepare_sse_unified_brake(&run_id, &status, true),
                };
                if let Some(brake) = prepared {
                    if let Some(home) = brake.home_dir {
                        let state_clone = Arc::clone(state);
                        let run_id_clone = brake.run_id;
                        let req = brake.request;
                        let active_lane_count = brake.active_lane_count;
                        let _ = thread::Builder::new()
                            .name("wao-ae-unified-brake".into())
                            .spawn(move || {
                                let res = match orca_bridge::resolve_orca_executable(&home) {
                                    Some(exe) => orca_bridge::deliver_to_orca(&exe, &home, &req)
                                        .map_err(|err| err.to_string()),
                                    None => Err("未检测到本机 Orca CLI".to_owned()),
                                };
                                match res {
                                    Ok(_) => {
                                        eprintln!(
                                            "[auto-evolve-relay] sse=auto_evolve_updated action=unified_brake_sent runId={run_id_clone} activeLaneCount={active_lane_count}"
                                        );
                                    }
                                    Err(err) => {
                                        eprintln!(
                                            "[auto-evolve-relay] sse=auto_evolve_updated action=unified_brake_degrade runId={run_id_clone} reason={err}"
                                        );
                                        match state_clone.lock() {
                                            Ok(mut guard) => {
                                                guard.mark_unified_brake_sent(&run_id_clone, false)
                                            }
                                            Err(poisoned) => poisoned
                                                .into_inner()
                                                .mark_unified_brake_sent(&run_id_clone, false),
                                        }
                                    }
                                }
                            });
                    }
                }
            }
            true
        }
        SseHandleOutcome::InvalidPayload(reason) => {
            eprintln!("[auto-evolve-relay] sse=auto_evolve_updated action=degrade reason={reason}");
            false
        }
    }
}

#[derive(Debug, Clone, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AutoEvolveCurrentRun {
    pub(crate) id: String,
    pub(crate) status: String,
    #[serde(default)]
    pub(crate) current_round: i32,
    #[serde(default)]
    pub(crate) max_rounds: i32,
    #[serde(default)]
    pub(crate) started_at: Option<String>,
    #[serde(default)]
    pub(crate) stop_at: Option<String>,
    #[serde(default)]
    pub(crate) stop_reason: Option<String>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub(crate) max_concurrency: Option<i32>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub(crate) lane_mode: Option<String>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub(crate) lanes: Vec<String>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub(crate) lane_states: Vec<AutoEvolveLaneState>,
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
    pub(crate) max_concurrency: usize,
    pub(crate) lane_mode: String,
    pub(crate) lanes: Vec<String>,
    pub(crate) active_lanes: Vec<String>,
    pub(crate) has_concurrency_contract: bool,
    pub(crate) needs_contract_normalization: bool,
}

fn parse_lane_csv_with_validity(raw_csv: &str) -> (Vec<String>, bool) {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    let mut had_invalid = false;
    for part in raw_csv.split(',') {
        let trimmed = part.trim();
        if trimmed.is_empty() {
            continue;
        }
        match lane_spec_by_id(trimmed) {
            Some(spec) => {
                if seen.insert(spec.id) {
                    out.push(spec.id.to_owned());
                }
            }
            None => had_invalid = true,
        }
    }
    (out, had_invalid)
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
    let mut saw_contract_header = false;
    let mut saw_max_concurrency = false;
    let mut raw_max_concurrency: Option<i32> = None;
    let mut raw_concurrency_invalid = false;
    let mut saw_lane_mode = false;
    let mut raw_lane_mode: Option<String> = None;
    let mut raw_lane_mode_invalid = false;
    let mut saw_lanes = false;
    let mut parsed_lanes: Vec<String> = Vec::new();
    let mut saw_active_lanes = false;
    let mut parsed_active_lanes: Vec<String> = Vec::new();
    let mut had_invalid_lane = false;
    let mut saw_lane_boundaries = false;

    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.contains(&format!("contract={CONTRACT_VERSION_V2_CONCURRENCY}")) {
            saw_contract_header = true;
        }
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
        } else if let Some(val) = trimmed.strip_prefix("maxConcurrency=") {
            saw_max_concurrency = true;
            let clean = val.trim();
            match clean.parse::<i32>() {
                Ok(n) => raw_max_concurrency = Some(n),
                Err(_) => {
                    raw_max_concurrency = None;
                    raw_concurrency_invalid = true;
                }
            }
        } else if let Some(val) = trimmed.strip_prefix("laneMode=") {
            saw_lane_mode = true;
            let clean = val.trim().to_ascii_lowercase();
            if clean != LANE_MODE_AUTO && clean != LANE_MODE_CUSTOM {
                raw_lane_mode_invalid = true;
            }
            raw_lane_mode = Some(clean);
        } else if let Some(val) = trimmed.strip_prefix("lanes=") {
            saw_lanes = true;
            let (lanes, invalid) = parse_lane_csv_with_validity(val);
            parsed_lanes = lanes;
            if invalid {
                had_invalid_lane = true;
            }
        } else if let Some(val) = trimmed.strip_prefix("activeLanes=") {
            saw_active_lanes = true;
            let (lanes, invalid) = parse_lane_csv_with_validity(val);
            parsed_active_lanes = lanes;
            if invalid {
                had_invalid_lane = true;
            }
        } else if trimmed.starts_with("laneBoundaries:") {
            saw_lane_boundaries = true;
        }
    }

    let run_id = run_id.ok_or_else(|| "自进化中继指令缺少合法 runId".to_owned())?;
    let has_concurrency_contract = saw_contract_header
        || saw_max_concurrency
        || saw_lane_mode
        || saw_lanes
        || saw_active_lanes;
    let lane_mode = normalize_lane_mode(raw_lane_mode.as_deref());
    let lanes_before_autofill_empty = parsed_lanes.is_empty();
    let lanes = if !parsed_lanes.is_empty() {
        parsed_lanes
    } else if lane_mode == LANE_MODE_AUTO
        && matches!(raw_max_concurrency, Some(1 | 2 | 4 | 6))
    {
        default_auto_lanes(raw_max_concurrency.unwrap_or(1) as usize)
    } else {
        Vec::new()
    };
    let active_lanes = if !parsed_active_lanes.is_empty() {
        parsed_active_lanes
    } else {
        lanes.clone()
    };
    let max_concurrency = resolve_effective_concurrency(raw_max_concurrency, &lane_mode, &lanes);
    let had_lanes_auto_filled = lanes_before_autofill_empty && !lanes.is_empty();
    let raw_concurrency_changed = match raw_max_concurrency {
        Some(v) => v <= 0 || (v as usize) != max_concurrency,
        None => has_concurrency_contract,
    };
    let needs_contract_normalization = has_concurrency_contract
        && (raw_concurrency_invalid
            || raw_concurrency_changed
            || raw_lane_mode_invalid
            || had_invalid_lane
            || had_lanes_auto_filled
            || (!lanes.is_empty() && !saw_lane_boundaries));

    Ok(ParsedAutoEvolveInstruction {
        run_id,
        origin_dispatch_id,
        scope,
        action,
        max_concurrency,
        lane_mode,
        lanes,
        active_lanes,
        has_concurrency_contract,
        needs_contract_normalization,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) delivered_prs: Option<Vec<DeliveredPrDto>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) lane_states: Option<Vec<AutoEvolveLaneStatePatch>>,
}

#[derive(Debug, Clone, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HeartbeatRunStatus {
    #[serde(default)]
    pub(crate) id: String,
    #[serde(default)]
    pub(crate) status: String,
    #[serde(default)]
    pub(crate) current_round: i32,
    #[serde(default)]
    pub(crate) started_at: Option<String>,
    #[serde(default)]
    pub(crate) stop_reason: Option<String>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub(crate) max_concurrency: Option<i32>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub(crate) lane_mode: Option<String>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub(crate) lanes: Vec<String>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub(crate) lane_states: Vec<AutoEvolveLaneState>,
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

const UNIFIED_STOP_DIRECTIVE: &str = "立即向全部激活泳道同步下发统一刹车指令，停止全部并行线程派单、取消待触发巡检并安全收口上报最终战报。";

pub(crate) fn build_unified_stop_prompt(
    run_id: &str,
    origin_dispatch_id: Option<&str>,
    active_lanes: &[String],
    stop_reason: Option<&str>,
    raw_instruction: Option<&str>,
) -> (String, String) {
    let lanes = sanitize_lanes(active_lanes.iter().map(String::as_str));
    let short_id: String = run_id.chars().take(8).collect();
    let subject = if !lanes.is_empty() {
        format!("WAO 自进化全泳道统一急停（{short_id} · {} 泳道）", lanes.len())
    } else {
        format!("WAO 自进化一键急停（{short_id}）")
    };
    let raw_trimmed = raw_instruction.map(str::trim).unwrap_or("");
    if !raw_trimmed.is_empty() {
        let mut body = raw_trimmed.to_owned();
        if !body.contains("brakeScope=ALL_LANES") {
            body.push_str("\nbrakeScope=ALL_LANES");
        }
        if !body.contains("activeLaneCount=") {
            body.push_str(&format!("\nactiveLaneCount={}", lanes.len()));
        }
        if !lanes.is_empty() {
            let csv = lanes.join(",");
            let expected_line = format!("activeLanes={csv}");
            if !body.lines().any(|line| line.trim() == expected_line) {
                body.push('\n');
                body.push_str(&expected_line);
            }
            if !body.contains("brakeLanes:") {
                body.push_str("\nbrakeLanes:\n");
                body.push_str(&format_lane_boundaries(&lanes));
            }
        }
        if !body.contains("unifiedDirective=") {
            body.push_str("\nunifiedDirective=");
            body.push_str(UNIFIED_STOP_DIRECTIVE);
        }
        return (subject, body);
    }

    let reason = stop_reason
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("MANUAL_STOP");
    let mut lines = vec![
        format!("[WAO Auto-Evolve v2 | KILL_SWITCH | contract={CONTRACT_VERSION_V2_CONCURRENCY}]"),
        format!("runId={run_id}"),
    ];
    if let Some(origin) = origin_dispatch_id.map(str::trim).filter(|s| !s.is_empty()) {
        lines.push(format!("originDispatchId={origin}"));
    }
    lines.push(format!("action={reason}"));
    lines.push("brakeScope=ALL_LANES".to_owned());
    lines.push(format!("activeLaneCount={}", lanes.len()));
    if !lanes.is_empty() {
        lines.push(format!("activeLanes={}", lanes.join(",")));
        lines.push("brakeLanes:".to_owned());
        lines.push(format_lane_boundaries(&lanes));
    }
    lines.push(format!("unifiedDirective={UNIFIED_STOP_DIRECTIVE}"));
    (subject, lines.join("\n"))
}

pub(crate) fn build_auto_evolve_prompt_with_lanes(
    claimed: &ClaimedDispatch,
    parsed: &ParsedAutoEvolveInstruction,
    tracked_lanes: &[String],
    is_stop: bool,
) -> (String, String) {
    if is_stop {
        let merged = merge_lanes(&parsed.active_lanes, tracked_lanes);
        return build_unified_stop_prompt(
            &parsed.run_id,
            parsed.origin_dispatch_id.as_deref(),
            &merged,
            parsed.action.as_deref(),
            claimed.instruction.as_deref(),
        );
    }
    let raw_instruction = claimed.instruction.as_deref().unwrap_or("").trim();
    let short_id: String = parsed.run_id.chars().take(8).collect();
    let subject = if parsed.has_concurrency_contract && !parsed.lanes.is_empty() {
        format!(
            "WAO 自进化启动（{short_id} · {} 并发 / {} 泳道）",
            parsed.max_concurrency,
            parsed.lanes.len()
        )
    } else {
        format!("WAO 自进化启动（{short_id}）")
    };
    let mut body = raw_instruction.to_owned();
    if parsed.has_concurrency_contract && parsed.needs_contract_normalization {
        body.push_str("\n[WAO Auto-Evolve Relay | Normalized Concurrency]");
        body.push_str(&format!("\ncontract={CONTRACT_VERSION_V2_CONCURRENCY}"));
        body.push_str(&format!("\neffectiveMaxConcurrency={}", parsed.max_concurrency));
        body.push_str(&format!("\neffectiveLaneMode={}", parsed.lane_mode));
        if !parsed.lanes.is_empty() {
            body.push_str(&format!("\neffectiveLanes={}", parsed.lanes.join(",")));
            body.push_str("\nlaneBoundaries:\n");
            body.push_str(&format_lane_boundaries(&parsed.lanes));
        }
        body.push_str(
            "\nguardrails=仅限个人 WAO | 严禁同批次两条线程触碰同一目录或同一文件",
        );
    }
    let dispatch_id = claimed.dispatch.id.trim();
    if !dispatch_id.is_empty() && !body.contains("dispatchId=") {
        body.push('\n');
        body.push_str(&orca_relay::format_dispatch_receipt_line(dispatch_id));
    }
    (subject, body)
}

#[cfg_attr(not(test), allow(dead_code))]
pub(crate) fn build_auto_evolve_prompt(
    claimed: &ClaimedDispatch,
    parsed: &ParsedAutoEvolveInstruction,
    is_stop: bool,
) -> (String, String) {
    build_auto_evolve_prompt_with_lanes(claimed, parsed, &[], is_stop)
}

fn execute_auto_evolve_dispatch_internal<FH, FD>(
    state: &Arc<Mutex<AutoEvolveRelayState>>,
    device_id: &str,
    claimed: &ClaimedDispatch,
    home_dir: Option<PathBuf>,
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

    let (merged_stop_lanes, unified_brake_already_sent) = if is_stop {
        let mut guard = match state.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        let cleared_pending = guard.brake_run(&parsed.run_id);
        let merged = merge_lanes(
            &parsed.active_lanes,
            &guard.active_lanes_for_run(&parsed.run_id),
        );
        let already_sent = guard.is_unified_brake_sent(&parsed.run_id);
        eprintln!(
            "[auto-evolve-relay] dispatch={} kind=auto_evolve_stop runId={} action=kill_switch_local_clear clearedPending={cleared_pending} laneCount={} alreadyBraked={already_sent}",
            claimed.dispatch.id,
            parsed.run_id,
            merged.len()
        );
        (merged, already_sent)
    } else {
        (Vec::new(), false)
    };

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
        let (subject, prompt) =
            build_auto_evolve_prompt_with_lanes(claimed, &parsed, &merged_stop_lanes, true);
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
        let deliver_res = if unified_brake_already_sent {
            eprintln!(
                "[auto-evolve-relay] dispatch={} runId={} action=kill_switch_dedupe_skip",
                claimed.dispatch.id, parsed.run_id
            );
            Ok(serde_json::json!({ "ok": true, "deduped": true }))
        } else {
            let res = deliver_fn(&req);
            if res.is_ok() {
                match state.lock() {
                    Ok(mut guard) => guard.mark_unified_brake_sent(&parsed.run_id, true),
                    Err(poisoned) => poisoned
                        .into_inner()
                        .mark_unified_brake_sent(&parsed.run_id, true),
                }
            }
            res
        };
        // 急停后顺带上报心跳，协助服务端从 STOPPING 收敛至 STOPPED；网络失败仅记日志不阻断。
        let lane_note = if merged_stop_lanes.is_empty() {
            "全泳道".to_owned()
        } else {
            format!(
                "全部 {} 条激活泳道（{}）",
                merged_stop_lanes.len(),
                merged_stop_lanes.join(",")
            )
        };
        let hb_summary = if unified_brake_already_sent {
            format!("桌面中继已先行下发{lane_note}统一刹车指令，本次急停派单已完成去重收敛")
        } else {
            format!("桌面中继已清理本地挂起态并向协调 Bot 下发{lane_note}统一刹车指令")
        };
        let tracked_started_at = match state.lock() {
            Ok(guard) => guard.started_at_for_run(&parsed.run_id),
            Err(poisoned) => poisoned.into_inner().started_at_for_run(&parsed.run_id),
        };
        let aggregated_prs = home_dir
            .as_deref()
            .zip(tracked_started_at)
            .map(|(home, since)| collect_personal_wao_merged_prs_for_home(home, since))
            .filter(|prs| !prs.is_empty());
        let hb_payload = HeartbeatRequestPayload {
            current_round: None,
            stage: Some("KILL_SWITCH_RELAYED".to_owned()),
            summary: Some(hb_summary),
            delivered_prs: aggregated_prs,
            lane_states: None,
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
    let tracked_started_at = match state.lock() {
        Ok(guard) => guard.started_at_for_run(&parsed.run_id),
        Err(poisoned) => poisoned.into_inner().started_at_for_run(&parsed.run_id),
    };
    let aggregated_prs = home_dir
        .as_deref()
        .zip(tracked_started_at)
        .map(|(home, since)| collect_personal_wao_merged_prs_for_home(home, since))
        .filter(|prs| !prs.is_empty());
    let gate_payload = HeartbeatRequestPayload {
        current_round: None,
        stage: Some("RELAY_GATE".to_owned()),
        summary: Some("桌面中继派发前心跳闸门核验".to_owned()),
        delivered_prs: aggregated_prs,
        lane_states: None,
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

    let mut effective_parsed = parsed.clone();
    if let Some(run_started) = gate_resp.run.as_ref().and_then(|r| r.started_at.as_deref()) {
        match state.lock() {
            Ok(mut guard) => guard.record_started_at(&parsed.run_id, Some(run_started)),
            Err(poisoned) => poisoned
                .into_inner()
                .record_started_at(&parsed.run_id, Some(run_started)),
        }
    }
    if effective_parsed.lanes.is_empty() {
        if let Some(run_status) = gate_resp.run.as_ref() {
            let from_run = merge_lanes(
                &run_status.lanes,
                &run_status
                    .lane_states
                    .iter()
                    .map(|ls| ls.lane.clone())
                    .collect::<Vec<_>>(),
            );
            if !from_run.is_empty() {
                let raw_mode = run_status
                    .lane_mode
                    .as_deref()
                    .or(Some(effective_parsed.lane_mode.as_str()));
                effective_parsed.lane_mode = normalize_lane_mode(raw_mode);
                effective_parsed.lanes = from_run.clone();
                effective_parsed.active_lanes = from_run;
                effective_parsed.max_concurrency = resolve_effective_concurrency(
                    run_status
                        .max_concurrency
                        .or(Some(effective_parsed.max_concurrency as i32)),
                    &effective_parsed.lane_mode,
                    &effective_parsed.lanes,
                );
                effective_parsed.has_concurrency_contract = true;
                effective_parsed.needs_contract_normalization = true;
            }
        }
    }
    let lane_states_slice = gate_resp
        .run
        .as_ref()
        .map(|r| r.lane_states.as_slice())
        .unwrap_or(&[]);
    let active_lane_count = count_active_lanes(&effective_parsed.lanes, lane_states_slice);
    let mode = if claimed.dispatch.mode.trim().is_empty() {
        "home".to_owned()
    } else {
        claimed.dispatch.mode.clone()
    };
    let target = TrackedBotTarget {
        bot_id: claimed.dispatch.bot_id.clone(),
        bot_name: claimed.dispatch.bot_name.clone(),
        mode: mode.clone(),
        origin_dispatch_id: Some(claimed.dispatch.id.clone()),
        home_dir,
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
                guard.record_dispatched_run_context(
                    &parsed.run_id,
                    effective_parsed.max_concurrency,
                    &effective_parsed.lane_mode,
                    &effective_parsed.lanes,
                    active_lane_count,
                    target,
                );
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
                guard.record_dispatched_run_context(
                    &parsed.run_id,
                    effective_parsed.max_concurrency,
                    &effective_parsed.lane_mode,
                    &effective_parsed.lanes,
                    active_lane_count,
                    target,
                );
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

    let (subject, prompt) =
        build_auto_evolve_prompt_with_lanes(claimed, &effective_parsed, &[], false);
    let req = DeliverRequest {
        bot_id: claimed.dispatch.bot_id.clone(),
        bot_name: claimed.dispatch.bot_name.clone(),
        mode,
        subject,
        prompt,
        retry_request_id: None,
    };
    let deliver_res = deliver_fn(&req);
    match state.lock() {
        Ok(mut guard) => {
            guard.clear_pending_run(&parsed.run_id);
            if deliver_res.is_err() && current_round == 0 {
                if let Some(record) = guard.tracked_runs.get_mut(&parsed.run_id) {
                    record.active_lane_count = 0;
                }
            }
        }
        Err(poisoned) => {
            let mut guard = poisoned.into_inner();
            guard.clear_pending_run(&parsed.run_id);
            if deliver_res.is_err() && current_round == 0 {
                if let Some(record) = guard.tracked_runs.get_mut(&parsed.run_id) {
                    record.active_lane_count = 0;
                }
            }
        }
    }
    match &deliver_res {
        Ok(resp) => build_handoff_complete_payload(device_id, lease_token, Ok(resp)),
        Err(err) => build_handoff_complete_payload(device_id, lease_token, Err(err)),
    }
}

pub(crate) fn execute_auto_evolve_dispatch_with_deps<FH, FD>(
    state: &Arc<Mutex<AutoEvolveRelayState>>,
    device_id: &str,
    claimed: &ClaimedDispatch,
    heartbeat_fn: FH,
    deliver_fn: FD,
) -> CompleteDispatchPayload
where
    FH: FnMut(&str, &HeartbeatRequestPayload) -> std::result::Result<HeartbeatGateResponse, String>,
    FD: FnMut(&DeliverRequest) -> std::result::Result<Value, String>,
{
    execute_auto_evolve_dispatch_internal(
        state,
        device_id,
        claimed,
        None,
        heartbeat_fn,
        deliver_fn,
    )
}

pub(crate) fn execute_auto_evolve_dispatch(
    home: &Path,
    client: &Client,
    state: &Arc<Mutex<AutoEvolveRelayState>>,
    device_id: &str,
    claimed: &ClaimedDispatch,
) -> CompleteDispatchPayload {
    let exe_opt = orca_bridge::resolve_orca_executable(home);
    execute_auto_evolve_dispatch_internal(
        state,
        device_id,
        claimed,
        Some(home.to_path_buf()),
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
                conversion_id: None,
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
                ..Default::default()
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
                ..Default::default()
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
                    ..Default::default()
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
                        ..Default::default()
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
            ..Default::default()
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
                ..Default::default()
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
                ..Default::default()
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
                ..Default::default()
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
                ..Default::default()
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

    #[test]
    fn parses_v2_concurrency_tiers_lanes_defaults_and_clamps_invalid_values() {
        // 1. auto 模式下 1 / 2 / 4 / 6 档位严格对齐服务端正交泳道顺序
        let cases: &[(i32, &[&str])] = &[
            (1, &[LANE_WEB_UX]),
            (2, &[LANE_WEB_UX, LANE_IOS_NATIVE]),
            (
                4,
                &[LANE_WEB_UX, LANE_PERF_STABILITY, LANE_IOS_NATIVE, LANE_MAC_DESKTOP],
            ),
            (
                6,
                &[
                    LANE_WEB_UX,
                    LANE_PERF_STABILITY,
                    LANE_IOS_NATIVE,
                    LANE_MAC_DESKTOP,
                    LANE_SERVER_SYNC,
                    LANE_KNOWLEDGE_TOOLS,
                ],
            ),
        ];
        for &(tier, expected) in cases {
            let inst = format!(
                "[WAO Auto-Evolve v2 | START | contract=auto-evolve-v2-concurrency]\nrunId=run-auto-{tier}\nmaxConcurrency={tier}\nlaneMode=auto"
            );
            let parsed = parse_auto_evolve_instruction(Some(&inst)).expect("valid auto instruction");
            assert_eq!(parsed.max_concurrency, tier as usize);
            assert_eq!(parsed.lane_mode, LANE_MODE_AUTO);
            assert_eq!(
                parsed.lanes,
                expected.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>()
            );
            assert!(parsed.has_concurrency_contract);
            assert!(parsed.needs_contract_normalization);
        }

        // 2. 规范 6 条泳道的 exclusivePaths 精确对齐 AutoEvolveService.java
        assert_eq!(CANONICAL_LANE_SPECS.len(), 6);
        assert_eq!(
            lane_spec_by_id(LANE_WEB_UX).unwrap().exclusive_paths,
            &[
                "wao-web/src/components/",
                "wao-web/src/views/（排除知识库/小记/待办）"
            ]
        );
        assert_eq!(
            lane_spec_by_id(LANE_PERF_STABILITY).unwrap().exclusive_paths,
            &[
                "wao-web/src/composables/",
                "wao-web/src/utils/",
                "wao-web/src/__tests__/perf*"
            ]
        );
        assert_eq!(
            lane_spec_by_id(LANE_IOS_NATIVE).unwrap().exclusive_paths,
            &["wao-ios/"]
        );
        assert_eq!(
            lane_spec_by_id(LANE_MAC_DESKTOP).unwrap().exclusive_paths,
            &["wao-client/"]
        );
        assert_eq!(
            lane_spec_by_id(LANE_SERVER_SYNC).unwrap().exclusive_paths,
            &["wao-server/", "docs/api.md"]
        );
        assert_eq!(
            lane_spec_by_id(LANE_KNOWLEDGE_TOOLS).unwrap().exclusive_paths,
            &[
                "wao-web/src/views/Knowledge*",
                "wao-web/src/views/Notes*",
                "wao-web/src/views/Todo*",
                "wao-web/src/components/knowledge/",
                "wao-web/src/components/notes/",
                "wao-web/src/components/todo/"
            ]
        );

        // 3. custom 模式去重保序 + 服务端收敛值（3 条泳道配 3）透传 + 超量夹紧（6 夹紧为 2）+ 未知泳道过滤
        let custom_exact = "[WAO Auto-Evolve v2 | START | contract=auto-evolve-v2-concurrency]\n\
runId=run-custom-3\n\
maxConcurrency=3\n\
laneMode=custom\n\
lanes=server_sync,ios_native,mac_desktop\n\
laneBoundaries:\n\
  - server_sync (服务端与同步): wao-server/ | docs/api.md\n\
  - ios_native (iOS 原生端): wao-ios/\n\
  - mac_desktop (Mac 桌面端): wao-client/";
        let parsed_exact = parse_auto_evolve_instruction(Some(custom_exact)).unwrap();
        assert_eq!(parsed_exact.max_concurrency, 3);
        assert_eq!(parsed_exact.lane_mode, LANE_MODE_CUSTOM);
        assert_eq!(
            parsed_exact.lanes,
            vec!["server_sync", "ios_native", "mac_desktop"]
        );
        assert!(!parsed_exact.needs_contract_normalization);

        let claimed_exact = make_ae_dispatch(
            DISPATCH_KIND_AUTO_EVOLVE,
            "bot_wage_01",
            "娃哥",
            Some(custom_exact),
        );
        let (subj_exact, prompt_exact) = build_auto_evolve_prompt(&claimed_exact, &parsed_exact, false);
        assert!(subj_exact.contains("3 并发 / 3 泳道"));
        assert!(!prompt_exact.contains("Normalized Concurrency"));
        assert!(prompt_exact.contains("wao-server/ | docs/api.md"));

        let custom_clamped = "[WAO Auto-Evolve v2 | START | contract=auto-evolve-v2-concurrency]\n\
runId=run-custom-clamp\n\
maxConcurrency=6\n\
laneMode=custom\n\
lanes=server_sync,unknown_lane,web_ux,server_sync";
        let parsed_clamped = parse_auto_evolve_instruction(Some(custom_clamped)).unwrap();
        assert_eq!(parsed_clamped.max_concurrency, 2);
        assert_eq!(parsed_clamped.lanes, vec!["server_sync", "web_ux"]);
        assert!(parsed_clamped.needs_contract_normalization);
        let claimed_clamped = make_ae_dispatch(
            DISPATCH_KIND_AUTO_EVOLVE,
            "bot_wage_01",
            "娃哥",
            Some(custom_clamped),
        );
        let (_, prompt_clamped) = build_auto_evolve_prompt(&claimed_clamped, &parsed_clamped, false);
        assert!(prompt_clamped.contains("[WAO Auto-Evolve Relay | Normalized Concurrency]"));
        assert!(prompt_clamped.contains("effectiveMaxConcurrency=2"));
        assert!(prompt_clamped.contains("effectiveLanes=server_sync,web_ux"));
        assert!(prompt_clamped.contains("laneBoundaries:"));
        assert!(prompt_clamped.contains("wao-web/src/components/"));

        // 4. 非法 maxConcurrency（0 / -1 / 3 / 5 / 8 / 99 / abc）安全回退为 1；非法 laneMode 回退为 auto
        for bad in ["0", "-1", "3", "5", "8", "99", "abc"] {
            let inst = format!(
                "[WAO Auto-Evolve v2 | START | contract=auto-evolve-v2-concurrency]\nrunId=run-bad-c\nmaxConcurrency={bad}\nlaneMode=bogus"
            );
            let parsed = parse_auto_evolve_instruction(Some(&inst)).unwrap();
            assert_eq!(parsed.max_concurrency, 1, "bad={bad} should clamp to 1");
            assert_eq!(parsed.lane_mode, LANE_MODE_AUTO);
            assert!(parsed.needs_contract_normalization);
        }
        assert_eq!(normalize_max_concurrency(None), 1);
        assert_eq!(normalize_max_concurrency(Some(3)), 1);
        assert_eq!(normalize_max_concurrency(Some(5)), 1);
        assert_eq!(normalize_max_concurrency(Some(4)), 4);
        assert_eq!(normalize_lane_mode(None), "auto");
        assert_eq!(normalize_lane_mode(Some("manual")), "auto");
        assert_eq!(normalize_lane_mode(Some(" CUSTOM ")), "custom");

        // 5. 向后兼容旧版 v1 单线指令：不注入 v2 归一化块
        let v1_inst = "[WAO Auto-Evolve v1 | START]\nrunId=run-legacy-v1\nscope=all";
        let parsed_v1 = parse_auto_evolve_instruction(Some(v1_inst)).unwrap();
        assert_eq!(parsed_v1.max_concurrency, 1);
        assert_eq!(parsed_v1.lane_mode, LANE_MODE_AUTO);
        assert!(parsed_v1.lanes.is_empty());
        assert!(!parsed_v1.has_concurrency_contract);
        assert!(!parsed_v1.needs_contract_normalization);
        let claimed_v1 =
            make_ae_dispatch(DISPATCH_KIND_AUTO_EVOLVE, "bot_wage_01", "娃哥", Some(v1_inst));
        let (subj_v1, prompt_v1) = build_auto_evolve_prompt(&claimed_v1, &parsed_v1, false);
        assert_eq!(subj_v1, "WAO 自进化启动（run-lega）");
        assert!(!prompt_v1.contains("Normalized Concurrency"));
        assert!(prompt_v1.contains("dispatchId=ae_dispatch_001"));

        // 6. current / heartbeat API 响应兼容 v2 字段与缺省/null 旧载荷
        let v2_current = parse_current_api_response(&json!({
            "code": 0,
            "data": {
                "active": {
                    "id": "run-v2-api",
                    "status": "RUNNING",
                    "currentRound": 1,
                    "maxRounds": 5,
                    "maxConcurrency": 4,
                    "laneMode": "custom",
                    "lanes": ["web_ux", "ios_native"],
                    "laneStates": [{
                        "lane": "web_ux",
                        "label": "Web 体验与减噪",
                        "exclusivePaths": ["wao-web/src/components/"],
                        "status": "RUNNING",
                        "currentTask": "优化输入框",
                        "mergedPrCount": 1,
                        "updatedAt": "2026-12-31T16:30:00"
                    }]
                }
            }
        }))
        .unwrap()
        .expect("active run");
        assert_eq!(v2_current.max_concurrency, Some(4));
        assert_eq!(v2_current.lane_mode.as_deref(), Some("custom"));
        assert_eq!(v2_current.lanes, vec!["web_ux", "ios_native"]);
        assert_eq!(v2_current.lane_states.len(), 1);
        assert_eq!(v2_current.lane_states[0].merged_pr_count, 1);

        let legacy_current = parse_current_api_response(&json!({
            "code": 0,
            "data": {
                "active": {
                    "id": "run-v1-api",
                    "status": "RUNNING",
                    "currentRound": 1,
                    "maxRounds": 3,
                    "maxConcurrency": null,
                    "laneMode": null,
                    "lanes": null,
                    "laneStates": null
                }
            }
        }))
        .unwrap()
        .expect("legacy active run");
        assert_eq!(legacy_current.max_concurrency, None);
        assert_eq!(legacy_current.lane_mode, None);
        assert!(legacy_current.lanes.is_empty());
        assert!(legacy_current.lane_states.is_empty());

        let legacy_hb = parse_heartbeat_api_response(&json!({
            "code": 0,
            "data": {
                "shouldContinue": true,
                "run": {
                    "id": "run-v1-api",
                    "status": "RUNNING",
                    "currentRound": 1,
                    "lanes": null,
                    "laneStates": null
                }
            }
        }))
        .unwrap();
        assert!(legacy_hb.should_continue);
        assert!(legacy_hb.run.unwrap().lanes.is_empty());
    }

    #[test]
    fn tracks_active_lane_count_locally_without_polling_and_caps_memory() {
        let mut state = AutoEvolveRelayState::default();
        assert_eq!(state.active_lane_count(), 0);

        // 1. sync_from_current_run 根据 laneStates 非终态泳道计数（COMPLETED 不计入）
        let run = AutoEvolveCurrentRun {
            id: "run-lanes-1".to_owned(),
            status: "RUNNING".to_owned(),
            current_round: 1,
            max_rounds: 5,
            max_concurrency: Some(3),
            lane_mode: Some("custom".to_owned()),
            lanes: vec![
                "server_sync".to_owned(),
                "ios_native".to_owned(),
                "mac_desktop".to_owned(),
            ],
            lane_states: vec![
                AutoEvolveLaneState {
                    lane: "server_sync".to_owned(),
                    status: "COMPLETED".to_owned(),
                    ..Default::default()
                },
                AutoEvolveLaneState {
                    lane: "ios_native".to_owned(),
                    status: "RUNNING".to_owned(),
                    ..Default::default()
                },
                AutoEvolveLaneState {
                    lane: "mac_desktop".to_owned(),
                    status: "QUEUED".to_owned(),
                    ..Default::default()
                },
            ],
            ..Default::default()
        };
        assert!(state.sync_from_current_run(Some(&run)));
        assert_eq!(state.active_lane_count(), 2);

        // 仅变更激活泳道数时，不触发无谓托盘重建（changed == false），仍准确更新本地计数
        let mut run_updated = run.clone();
        run_updated.lane_states[1].status = "COMPLETED".to_owned();
        assert!(!state.sync_from_current_run(Some(&run_updated)));
        assert_eq!(state.active_lane_count(), 1);

        // 2. brake_run 立即将 active_lane_count 归零，但保留 lanes 列表供统一急停下发
        state.brake_run("run-lanes-1");
        assert_eq!(state.active_lane_count(), 0);
        assert_eq!(
            state.active_lanes_for_run("run-lanes-1"),
            vec!["server_sync", "ios_native", "mac_desktop"]
        );

        // 3. 空闲/停止态归零
        assert!(state.sync_from_current_run(None));
        assert_eq!(state.active_lane_count(), 0);

        // 4. tracked_runs 严格按 MAX_TRACKED_RUNS 有界 FIFO 淘汰
        for i in 0..(MAX_TRACKED_RUNS + 20) {
            let id = format!("run-track-cap-{i}");
            state.record_dispatched_run_context(
                &id,
                2,
                "auto",
                &[LANE_WEB_UX.to_owned(), LANE_IOS_NATIVE.to_owned()],
                2,
                TrackedBotTarget {
                    bot_id: "bot_wage_01".to_owned(),
                    bot_name: "娃哥".to_owned(),
                    mode: "home".to_owned(),
                    origin_dispatch_id: None,
                    home_dir: None,
                },
            );
        }
        assert_eq!(state.tracked_run_count(), MAX_TRACKED_RUNS);
        assert!(state.active_lanes_for_run("run-track-cap-0").is_empty());
        assert_eq!(
            state.active_lanes_for_run(&format!("run-track-cap-{}", MAX_TRACKED_RUNS + 19)),
            vec![LANE_WEB_UX, LANE_IOS_NATIVE]
        );
    }

    #[test]
    fn unified_all_lane_stop_prompt_and_sse_stopping_stopped_brake() {
        // 1. 显式携带 activeLanes 的 auto_evolve_stop 派单生成全泳道统一刹车指令
        let state = Arc::new(Mutex::new(AutoEvolveRelayState::default()));
        let stop_inst = "[WAO Auto-Evolve v2 | KILL_SWITCH]\n\
runId=run-stop-lanes-1\n\
originDispatchId=ae_start_001\n\
activeLanes=server_sync,ios_native,mac_desktop\n\
action=MANUAL_STOP";
        let stop_claimed = make_ae_dispatch(
            DISPATCH_KIND_AUTO_EVOLVE_STOP,
            "bot_wao_coord",
            "个人 WAO 协调 Bot",
            Some(stop_inst),
        );
        let mut delivered_prompts = Vec::new();
        let mut hb_summaries = Vec::new();
        let res = execute_auto_evolve_dispatch_with_deps(
            &state,
            "mac_dev_1",
            &stop_claimed,
            |_, payload| {
                if let Some(s) = payload.summary.clone() {
                    hb_summaries.push(s);
                }
                Ok(HeartbeatGateResponse {
                    should_continue: false,
                    stop_reason: Some("MANUAL_STOP".to_owned()),
                    run: Some(HeartbeatRunStatus {
                        id: "run-stop-lanes-1".to_owned(),
                        status: "STOPPED".to_owned(),
                        ..Default::default()
                    }),
                })
            },
            |req| {
                delivered_prompts.push((req.subject.clone(), req.prompt.clone()));
                Ok(json!({ "ok": true, "chatId": "chat_stop_lanes_1" }))
            },
        );
        assert!(res.succeeded);
        assert_eq!(delivered_prompts.len(), 1);
        let (subj, body) = &delivered_prompts[0];
        assert!(subj.contains("全泳道统一急停"));
        assert!(subj.contains("3 泳道"));
        assert!(body.contains("KILL_SWITCH"));
        assert!(body.contains("brakeScope=ALL_LANES"));
        assert!(body.contains("activeLaneCount=3"));
        assert!(body.contains("activeLanes=server_sync,ios_native,mac_desktop"));
        assert!(body.contains("wao-server/ | docs/api.md"));
        assert!(body.contains("wao-ios/"));
        assert!(body.contains("wao-client/"));
        assert!(body.contains("unifiedDirective="));
        assert!(hb_summaries
            .iter()
            .any(|s| s.contains("全部 3 条激活泳道（server_sync,ios_native,mac_desktop）")));

        // 2. 先启动多泳道会话，随后 SSE 收到 STOPPING -> 立即下发统一刹车；
        //    后续 STOPPED 与 auto_evolve_stop 不重复轰炸 Bot，但仍完成心跳收敛。
        let start_inst = "[WAO Auto-Evolve v2 | START | contract=auto-evolve-v2-concurrency]\n\
runId=run-sse-brake-2\n\
maxConcurrency=4\n\
laneMode=auto\n\
lanes=web_ux,perf_stability,ios_native,mac_desktop\n\
laneBoundaries:\n\
  - web_ux (Web 体验与减噪): wao-web/src/components/";
        let start_claimed = make_ae_dispatch(
            DISPATCH_KIND_AUTO_EVOLVE,
            "bot_wage_01",
            "娃哥",
            Some(start_inst),
        );
        let start_res = execute_auto_evolve_dispatch_with_deps(
            &state,
            "mac_dev_1",
            &start_claimed,
            |_, _| {
                Ok(HeartbeatGateResponse {
                    should_continue: true,
                    stop_reason: None,
                    run: Some(HeartbeatRunStatus {
                        id: "run-sse-brake-2".to_owned(),
                        status: "RUNNING".to_owned(),
                        current_round: 1,
                        max_concurrency: Some(4),
                        lane_mode: Some("auto".to_owned()),
                        lanes: vec![
                            "web_ux".to_owned(),
                            "perf_stability".to_owned(),
                            "ios_native".to_owned(),
                            "mac_desktop".to_owned(),
                        ],
                        ..Default::default()
                    }),
                })
            },
            |_| Ok(json!({ "ok": true, "chatId": "chat_start_2" })),
        );
        assert!(start_res.succeeded);
        assert_eq!(
            SharedAutoEvolveState(Arc::clone(&state)).active_lane_count(),
            4
        );

        let wakeup = RelayWakeup::default();
        let mut sse_brakes = Vec::new();
        let stopping_frame = SseFrame {
            event: SSE_EVENT_AUTO_EVOLVE_UPDATED.to_owned(),
            data: r#"{"runId":"run-sse-brake-2","status":"STOPPING","stopReason":"MANUAL_STOP","currentRound":1}"#.to_owned(),
        };
        assert!(handle_sse_frame_with_brake_deliver(
            &stopping_frame,
            &state,
            &wakeup,
            |req| {
                sse_brakes.push((req.subject.clone(), req.prompt.clone()));
                Ok(json!({ "ok": true }))
            }
        ));
        assert_eq!(sse_brakes.len(), 1);
        assert!(sse_brakes[0].0.contains("4 泳道"));
        assert!(sse_brakes[0].1.contains("brakeScope=ALL_LANES"));
        assert!(sse_brakes[0]
            .1
            .contains("activeLanes=web_ux,perf_stability,ios_native,mac_desktop"));
        assert_eq!(state.lock().unwrap().active_lane_count(), 0);

        // 紧随其后的 STOPPED SSE 帧不再重复投递
        let stopped_frame = SseFrame {
            event: SSE_EVENT_AUTO_EVOLVE_UPDATED.to_owned(),
            data: r#"{"runId":"run-sse-brake-2","status":"STOPPED","stopReason":"MANUAL_STOP","currentRound":1}"#.to_owned(),
        };
        assert!(handle_sse_frame_with_brake_deliver(
            &stopped_frame,
            &state,
            &wakeup,
            |req| {
                sse_brakes.push((req.subject.clone(), req.prompt.clone()));
                Ok(json!({ "ok": true }))
            }
        ));
        assert_eq!(sse_brakes.len(), 1);

        // 紧随其后的 auto_evolve_stop（即使省略 activeLanes=）去重跳过重复 deliver，但上报心跳收敛
        let followup_stop = make_ae_dispatch(
            DISPATCH_KIND_AUTO_EVOLVE_STOP,
            "bot_wage_01",
            "娃哥",
            Some("[WAO Auto-Evolve v2 | KILL_SWITCH]\nrunId=run-sse-brake-2\naction=MANUAL_STOP"),
        );
        let mut followup_deliver = 0usize;
        let mut followup_hb = false;
        let followup_res = execute_auto_evolve_dispatch_with_deps(
            &state,
            "mac_dev_1",
            &followup_stop,
            |_, payload| {
                followup_hb = payload.stage.as_deref() == Some("KILL_SWITCH_RELAYED")
                    && payload
                        .summary
                        .as_deref()
                        .is_some_and(|s| s.contains("4 条激活泳道"));
                Ok(HeartbeatGateResponse {
                    should_continue: false,
                    stop_reason: Some("MANUAL_STOP".to_owned()),
                    run: None,
                })
            },
            |_| {
                followup_deliver += 1;
                Ok(json!({ "ok": true }))
            },
        );
        assert!(followup_res.succeeded);
        assert_eq!(followup_deliver, 0);
        assert!(followup_hb);

        // 3. 若 auto_evolve_stop 先于 SSE 到达且省略 activeLanes=，仍继承本地追踪的泳道生成统一急停指令
        let state2 = Arc::new(Mutex::new(AutoEvolveRelayState::default()));
        state2.lock().unwrap().record_dispatched_run_context(
            "run-inherit-lanes-3",
            2,
            "custom",
            &["web_ux".to_owned(), "knowledge_tools".to_owned()],
            2,
            TrackedBotTarget {
                bot_id: "bot_wage_01".to_owned(),
                bot_name: "娃哥".to_owned(),
                mode: "home".to_owned(),
                origin_dispatch_id: None,
                home_dir: None,
            },
        );
        let inherit_stop = make_ae_dispatch(
            DISPATCH_KIND_AUTO_EVOLVE_STOP,
            "bot_wage_01",
            "娃哥",
            Some("[WAO Auto-Evolve v2 | KILL_SWITCH]\nrunId=run-inherit-lanes-3\naction=MANUAL_STOP"),
        );
        let mut inherited_prompt = String::new();
        let inherit_res = execute_auto_evolve_dispatch_with_deps(
            &state2,
            "mac_dev_1",
            &inherit_stop,
            |_, _| {
                Ok(HeartbeatGateResponse {
                    should_continue: false,
                    stop_reason: Some("MANUAL_STOP".to_owned()),
                    run: None,
                })
            },
            |req| {
                inherited_prompt = req.prompt.clone();
                Ok(json!({ "ok": true }))
            },
        );
        assert!(inherit_res.succeeded);
        assert!(inherited_prompt.contains("activeLaneCount=2"));
        assert!(inherited_prompt.contains("activeLanes=web_ux,knowledge_tools"));
        assert!(inherited_prompt.contains("wao-web/src/components/knowledge/"));

        // 4. SSE 统一刹车投递失败时复位标记，允许后续 auto_evolve_stop 重试
        let state3 = Arc::new(Mutex::new(AutoEvolveRelayState::default()));
        state3.lock().unwrap().record_dispatched_run_context(
            "run-sse-retry-4",
            2,
            "auto",
            &["web_ux".to_owned(), "ios_native".to_owned()],
            2,
            TrackedBotTarget {
                bot_id: "bot_wage_01".to_owned(),
                bot_name: "娃哥".to_owned(),
                mode: "home".to_owned(),
                origin_dispatch_id: None,
                home_dir: None,
            },
        );
        let retry_frame = SseFrame {
            event: SSE_EVENT_AUTO_EVOLVE_UPDATED.to_owned(),
            data: r#"{"runId":"run-sse-retry-4","status":"STOPPING","stopReason":"MANUAL_STOP","currentRound":1}"#.to_owned(),
        };
        assert!(handle_sse_frame_with_brake_deliver(
            &retry_frame,
            &state3,
            &wakeup,
            |_| Err("orca cli busy".to_owned())
        ));
        assert!(!state3.lock().unwrap().is_unified_brake_sent("run-sse-retry-4"));
    }

    #[test]
    fn heartbeat_should_continue_false_hard_blocks_v2_multilane_dispatch() {
        for (reason, status) in [
            ("QUOTA_FLOOR_REACHED", STATUS_STOPPED),
            ("DEADLINE_REACHED", STATUS_COMPLETED),
            ("MANUAL_STOP", STATUS_STOPPING),
        ] {
            let state = Arc::new(Mutex::new(AutoEvolveRelayState::default()));
            let run_id = format!("run-hb-block-{}", reason.to_ascii_lowercase());
            let inst = format!(
                "[WAO Auto-Evolve v2 | START | contract=auto-evolve-v2-concurrency]\n\
runId={run_id}\n\
maxConcurrency=4\n\
laneMode=auto\n\
lanes=web_ux,perf_stability,ios_native,mac_desktop"
            );
            let claimed = make_ae_dispatch(
                DISPATCH_KIND_AUTO_EVOLVE,
                "bot_wage_01",
                "娃哥",
                Some(&inst),
            );
            let mut deliver_calls = 0usize;
            let res = execute_auto_evolve_dispatch_with_deps(
                &state,
                "mac_dev_1",
                &claimed,
                |_, payload| {
                    assert_eq!(payload.stage.as_deref(), Some("RELAY_GATE"));
                    Ok(HeartbeatGateResponse {
                        should_continue: false,
                        stop_reason: Some(reason.to_owned()),
                        run: Some(HeartbeatRunStatus {
                            id: run_id.clone(),
                            status: status.to_owned(),
                            current_round: 2,
                            stop_reason: Some(reason.to_owned()),
                            ..Default::default()
                        }),
                    })
                },
                |_| {
                    deliver_calls += 1;
                    Ok(json!({ "ok": true }))
                },
            );
            assert!(!res.succeeded);
            assert_eq!(res.error_code.as_deref(), Some("AUTO_EVOLVE_BRAKED"));
            assert_eq!(deliver_calls, 0);
            assert!(state.lock().unwrap().is_run_braked(&run_id));
            assert_eq!(state.lock().unwrap().active_lane_count(), 0);

            // 后续轮次硬拦截：既不调 heartbeat 也不调 deliver
            let mut hb_calls2 = 0usize;
            let mut deliver_calls2 = 0usize;
            let res2 = execute_auto_evolve_dispatch_with_deps(
                &state,
                "mac_dev_1",
                &claimed,
                |_, _| {
                    hb_calls2 += 1;
                    Err("unreachable".to_owned())
                },
                |_| {
                    deliver_calls2 += 1;
                    Ok(json!({ "ok": true }))
                },
            );
            assert!(!res2.succeeded);
            assert_eq!(res2.error_code.as_deref(), Some("AUTO_EVOLVE_BRAKED"));
            assert_eq!(hb_calls2, 0);
            assert_eq!(deliver_calls2, 0);
        }
    }

    #[test]
    fn company_bot_whitelist_blocks_v2_start_stop_and_sse_brake() {
        let blocked_bots = [
            ("bot_tms_01", "小士达 TMS 助手", "AUTO_EVOLVE_COMPANY_BOT_BLOCKED"),
            ("bot_pos_01", "银豹 POS 研发", "AUTO_EVOLVE_COMPANY_BOT_BLOCKED"),
            ("bot_xswc_wao", "WAO-xswc", "AUTO_EVOLVE_COMPANY_BOT_BLOCKED"),
            ("bot_wage_corp", "娃哥-公司项目", "AUTO_EVOLVE_COMPANY_BOT_BLOCKED"),
            ("bot_agileflow_1", "娃哥 agileflow", "AUTO_EVOLVE_COMPANY_BOT_BLOCKED"),
            ("bot_other_1", "随机研发 Bot", "AUTO_EVOLVE_BOT_NOT_WHITELISTED"),
        ];
        for (bot_id, bot_name, expected_code) in blocked_bots {
            let state = Arc::new(Mutex::new(AutoEvolveRelayState::default()));
            let start_claimed = make_ae_dispatch(
                DISPATCH_KIND_AUTO_EVOLVE,
                bot_id,
                bot_name,
                Some("[WAO Auto-Evolve v2 | START | contract=auto-evolve-v2-concurrency]\nrunId=run-wl-start\nmaxConcurrency=4\nlaneMode=auto"),
            );
            let mut hb_calls = 0usize;
            let mut deliver_calls = 0usize;
            let start_res = execute_auto_evolve_dispatch_with_deps(
                &state,
                "mac_dev_1",
                &start_claimed,
                |_, _| {
                    hb_calls += 1;
                    Err("unreachable".to_owned())
                },
                |_| {
                    deliver_calls += 1;
                    Ok(json!({ "ok": true }))
                },
            );
            assert!(!start_res.succeeded);
            assert_eq!(start_res.error_code.as_deref(), Some(expected_code));
            assert_eq!(hb_calls, 0);
            assert_eq!(deliver_calls, 0);

            let stop_claimed = make_ae_dispatch(
                DISPATCH_KIND_AUTO_EVOLVE_STOP,
                bot_id,
                bot_name,
                Some("[WAO Auto-Evolve v2 | KILL_SWITCH]\nrunId=run-wl-stop\nactiveLanes=web_ux,ios_native"),
            );
            let stop_res = execute_auto_evolve_dispatch_with_deps(
                &state,
                "mac_dev_1",
                &stop_claimed,
                |_, _| {
                    hb_calls += 1;
                    Err("unreachable".to_owned())
                },
                |_| {
                    deliver_calls += 1;
                    Ok(json!({ "ok": true }))
                },
            );
            assert!(!stop_res.succeeded);
            assert_eq!(stop_res.error_code.as_deref(), Some(expected_code));
            assert_eq!(hb_calls, 0);
            assert_eq!(deliver_calls, 0);

            // SSE 统一刹车同样严守白名单守卫
            state.lock().unwrap().record_dispatched_run_context(
                "run-wl-sse",
                2,
                "auto",
                &["web_ux".to_owned(), "ios_native".to_owned()],
                2,
                TrackedBotTarget {
                    bot_id: bot_id.to_owned(),
                    bot_name: bot_name.to_owned(),
                    mode: "home".to_owned(),
                    origin_dispatch_id: None,
                    home_dir: None,
                },
            );
            let wakeup = RelayWakeup::default();
            let frame = SseFrame {
                event: SSE_EVENT_AUTO_EVOLVE_UPDATED.to_owned(),
                data: r#"{"runId":"run-wl-sse","status":"STOPPING","stopReason":"MANUAL_STOP","currentRound":1}"#.to_owned(),
            };
            assert!(handle_sse_frame_with_brake_deliver(
                &frame,
                &state,
                &wakeup,
                |_| {
                    deliver_calls += 1;
                    Ok(json!({ "ok": true }))
                }
            ));
            assert_eq!(deliver_calls, 0);
        }
    }

    #[test]
    fn personal_wao_git_remote_allowlist_blocks_company_and_non_wao_repos() {
        assert!(is_personal_wao_git_remote("https://github.com/wayuwadi/wao.git"));
        assert!(is_personal_wao_git_remote("https://github.com/wayuwadi/wao/"));
        assert!(is_personal_wao_git_remote("git@github.com:wayuwadi/wao.git"));
        assert!(is_personal_wao_git_remote("ssh://git@github.com/wayuwadi/wao.git"));

        assert!(!is_personal_wao_git_remote("https://codeup.aliyun.com/xingshi/xswc-tms.git"));
        assert!(!is_personal_wao_git_remote("git@codeup.aliyun.com:xingshi/xiaoshida.git"));
        assert!(!is_personal_wao_git_remote("https://github.com/other/wao.git"));
        assert!(!is_personal_wao_git_remote("https://github.com/wayuwadi/other.git"));
        assert!(!is_personal_wao_git_remote("https://github.com/wayuwadi/wao.git?x=1"));
        assert!(!is_personal_wao_git_remote("/tmp/local-wao"));

        assert!(is_personal_wao_pr_url("https://github.com/wayuwadi/wao/pull/477"));
        assert!(is_personal_wao_pr_url("https://github.com/wayuwadi/wao/pull/485/"));
        assert!(!is_personal_wao_pr_url("http://github.com/wayuwadi/wao/pull/477"));
        assert!(!is_personal_wao_pr_url("https://codeup.aliyun.com/xingshi/xswc/change/12"));
        assert!(!is_personal_wao_pr_url("https://github.com/xingshi/pos/pull/12"));
        assert!(!is_personal_wao_pr_url("https://github.com/wayuwadi/wao/pull/abc"));
        assert!(!is_personal_wao_pr_url("https://github.com/wayuwadi/wao/pull/477?foo=1"));

        assert!(is_company_repo_or_url(Some("xingshi/xswc-tms"), None));
        assert!(is_company_repo_or_url(None, Some("https://codeup.aliyun.com/abc/def")));
        assert!(is_company_repo_or_url(Some("acme/silver-pos"), None));
        assert!(!is_company_repo_or_url(
            Some("wayuwadi/wao"),
            Some("https://github.com/wayuwadi/wao/pull/477")
        ));
        // Short token word-boundary guard: "position" / "items" must not false-positive.
        assert!(!is_company_repo_or_url(Some("wayuwadi/items-position"), None));

        assert_eq!(
            parse_merged_pr_commit_line("abcdef1234567890\x1ffeat(web): 决策中心 (#477)"),
            Some(DeliveredPrDto {
                number: 477,
                title: "feat(web): 决策中心".to_owned(),
                url: "https://github.com/wayuwadi/wao/pull/477".to_owned(),
                sha: Some("abcdef1234567890".to_owned()),
            })
        );
        assert_eq!(
            parse_merged_pr_commit_line("abcdef1234567890\x1fchore: 无编号提交"),
            None
        );
    }

    #[test]
    fn collect_personal_wao_merged_prs_from_repo_aggregates_bounded_wao_prs_and_blocks_company_repos() {
        let dir = tempfile::tempdir().unwrap();
        let wao_repo = dir.path().join("wao-personal");
        let company_repo = dir.path().join("company-codeup");
        std::fs::create_dir_all(&wao_repo).unwrap();
        std::fs::create_dir_all(&company_repo).unwrap();

        let git = |repo: &Path, args: &[&str], env: &[(&str, &str)]| {
            let mut cmd = Command::new("/usr/bin/git");
            cmd.arg("-C").arg(repo).args(args).stdin(Stdio::null());
            for (k, v) in env {
                cmd.env(k, v);
            }
            let out = cmd.output().expect("git should run");
            assert!(
                out.status.success(),
                "git {:?} failed: {}",
                args,
                String::from_utf8_lossy(&out.stderr)
            );
        };

        // 1. Personal WAO repo with 1 old PR (before since) + 25 recent PR commits -> capped at 20.
        git(&wao_repo, &["init", "-b", "main"], &[]);
        git(&wao_repo, &["config", "user.email", "test@example.com"], &[]);
        git(&wao_repo, &["config", "user.name", "Tester"], &[]);
        git(
            &wao_repo,
            &["remote", "add", "origin", "https://github.com/wayuwadi/wao.git"],
            &[],
        );
        git(
            &wao_repo,
            &["commit", "--allow-empty", "-m", "feat(web): 旧 PR (#100)"],
            &[
                ("GIT_AUTHOR_DATE", "2026-12-01T00:00:00Z"),
                ("GIT_COMMITTER_DATE", "2026-12-01T00:00:00Z"),
            ],
        );
        let since_epoch = DateTime::parse_from_rfc3339("2026-12-30T00:00:00Z")
            .unwrap()
            .timestamp();
        for i in 1..=25 {
            let ts = format!("2026-12-31T00:{:02}:00Z", i);
            let msg = format!("feat(client): 迭代 {i} (#{})", 400 + i);
            git(
                &wao_repo,
                &["commit", "--allow-empty", "-m", &msg],
                &[("GIT_AUTHOR_DATE", &ts), ("GIT_COMMITTER_DATE", &ts)],
            );
        }
        let prs = collect_personal_wao_merged_prs_from_repo(&wao_repo, since_epoch, 30);
        assert_eq!(prs.len(), MAX_AGGREGATED_DELIVERED_PRS);
        assert_eq!(prs[0].number, 425);
        assert_eq!(prs[19].number, 406);
        assert!(!prs.iter().any(|p| p.number == 100));
        assert!(prs
            .iter()
            .all(|p| p.url.starts_with(PERSONAL_WAO_PR_URL_PREFIX)));

        // 2. Company Codeup repo -> strictly returns empty (hard blocked).
        git(&company_repo, &["init", "-b", "main"], &[]);
        git(&company_repo, &["config", "user.email", "test@example.com"], &[]);
        git(&company_repo, &["config", "user.name", "Tester"], &[]);
        git(
            &company_repo,
            &[
                "remote",
                "add",
                "origin",
                "https://codeup.aliyun.com/xingshi/xswc-tms.git",
            ],
            &[],
        );
        git(
            &company_repo,
            &["commit", "--allow-empty", "-m", "feat(tms): 公司需求 (#999)"],
            &[
                ("GIT_AUTHOR_DATE", "2026-12-31T01:00:00Z"),
                ("GIT_COMMITTER_DATE", "2026-12-31T01:00:00Z"),
            ],
        );
        let blocked = collect_personal_wao_merged_prs_from_repo(&company_repo, since_epoch, 20);
        assert!(blocked.is_empty());
    }
}
