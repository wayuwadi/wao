use chrono::{DateTime, SecondsFormat};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    sync::{Condvar, Mutex},
    time::{Duration, Instant},
};
use tauri::Manager;

use super::orca_bridge::{
    self, is_valid_bot_id, is_valid_bot_item, resolve_orca_executable, run_orca_command,
    CommandOutput, RunError,
};
use super::orca_monitor::{
    self, discover_bots_with_runner, now_millis, run_bounded_pool, CachedBot,
    RemoteEnvBackoffTracker, CLI_TIMEOUT, MAX_CONCURRENT_ITEM_LISTS, REMOTE_CLI_TIMEOUT,
};

pub(super) const REGIA_CACHE_TTL: Duration = Duration::from_secs(5);
pub(super) const REGIA_INACTIVE_CACHE_TTL: Duration = Duration::from_secs(60);
const MAX_BOTS: usize = 20;
const MAX_WORKERS_PER_BOT: usize = 6;
const MAX_WORKERS_TOTAL: usize = 40;
const MAX_OPEN_PRS: usize = 20;
const MAX_ITEMS: usize = 30;
const MAX_CURRENT_TASK_CHARS: usize = 120;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct RegiaSummaryDto {
    pub(super) needs_you: usize,
    pub(super) working_bots: usize,
    pub(super) active_workers: usize,
    pub(super) open_prs: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct RegiaBotDto {
    pub(super) id: String,
    pub(super) name: String,
    pub(super) state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) current_task: Option<String>,
    pub(super) needs_you_count: usize,
    pub(super) worker_count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) environment: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) host_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) updated_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct RegiaWorkerDto {
    pub(super) id: String,
    pub(super) bot_id: String,
    pub(super) label: String,
    pub(super) state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) branch: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) pr_number: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) pr_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) environment: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) dispatch_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) chat_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) worktree: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) started_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) elapsed_sec: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) recent_summary: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct RegiaOpenPrDto {
    pub(super) number: u64,
    pub(super) title: String,
    pub(super) url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) repo: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) branch: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) bot_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) worker_id: Option<String>,
    pub(super) state: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct RegiaItemDto {
    pub(super) uid: String,
    pub(super) number: u64,
    pub(super) bot_id: String,
    pub(super) bot_name: String,
    pub(super) title: String,
    pub(super) status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) updated_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) environment: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) host_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct RegiaSnapshotDto {
    pub(super) fetched_at: i64,
    pub(super) installed: bool,
    pub(super) running: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) error: Option<String>,
    pub(super) summary: RegiaSummaryDto,
    pub(super) bots: Vec<RegiaBotDto>,
    pub(super) workers: Vec<RegiaWorkerDto>,
    pub(super) items: Vec<RegiaItemDto>,
    #[serde(default)]
    pub(super) open_prs: Vec<RegiaOpenPrDto>,
}

impl RegiaSnapshotDto {
    pub(super) fn fallback(installed: bool, error: impl Into<String>) -> Self {
        Self {
            fetched_at: now_millis(),
            installed,
            running: false,
            error: Some(error.into()),
            summary: RegiaSummaryDto::default(),
            bots: Vec::new(),
            workers: Vec::new(),
            items: Vec::new(),
            open_prs: Vec::new(),
        }
    }
}

#[derive(Default)]
struct RegiaCacheEntry {
    fetched_instant: Option<Instant>,
    snapshot: Option<RegiaSnapshotDto>,
    in_flight: bool,
    generation: u64,
}

#[derive(Default)]
pub(super) struct RegiaSnapshotCacheState {
    inner: Mutex<RegiaCacheEntry>,
    cv: Condvar,
}

struct RegiaFlightResetGuard<'a> {
    state: &'a RegiaSnapshotCacheState,
}

impl Drop for RegiaFlightResetGuard<'_> {
    fn drop(&mut self) {
        let mut guard = match self.state.inner.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.in_flight = false;
        self.state.cv.notify_all();
    }
}

impl RegiaSnapshotCacheState {
    #[cfg(test)]
    fn get_or_fetch_at<F>(&self, force: bool, now: Instant, fetcher: F) -> RegiaSnapshotDto
    where
        F: FnOnce() -> RegiaSnapshotDto,
    {
        self.get_or_fetch_with_ttl(force, now, REGIA_CACHE_TTL, fetcher)
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub(super) fn get_or_fetch_with_ttl<F>(
        &self,
        force: bool,
        now: Instant,
        ttl: Duration,
        fetcher: F,
    ) -> RegiaSnapshotDto
    where
        F: FnOnce() -> RegiaSnapshotDto,
    {
        self.get_or_fetch_with_base(force, now, ttl, move |_| fetcher())
    }

    pub(super) fn get_or_fetch_with_base<F>(
        &self,
        force: bool,
        now: Instant,
        ttl: Duration,
        fetcher: F,
    ) -> RegiaSnapshotDto
    where
        F: FnOnce(Option<RegiaSnapshotDto>) -> RegiaSnapshotDto,
    {
        let base_snapshot = loop {
            let mut guard = match self.inner.lock() {
                Ok(g) => g,
                Err(poisoned) => poisoned.into_inner(),
            };
            if !force {
                if let (Some(at), Some(snap)) = (guard.fetched_instant, guard.snapshot.as_ref()) {
                    if now.saturating_duration_since(at) < ttl {
                        return snap.clone();
                    }
                }
            }
            if guard.in_flight {
                let waiting_gen = guard.generation;
                while guard.in_flight && guard.generation == waiting_gen {
                    guard = match self.cv.wait(guard) {
                        Ok(g) => g,
                        Err(poisoned) => poisoned.into_inner(),
                    };
                }
                // After the in-flight leader completes, reuse its fresh snapshot (even if we waited with force=true).
                if let Some(snap) = guard.snapshot.as_ref() {
                    return snap.clone();
                }
                continue;
            }
            let prev = guard.snapshot.clone();
            guard.in_flight = true;
            guard.generation += 1;
            break prev;
        };

        let _reset = RegiaFlightResetGuard { state: self };
        let fresh = fetcher(base_snapshot);
        let mut guard = match self.inner.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.fetched_instant = Some(now);
        guard.snapshot = Some(fresh.clone());
        fresh
    }
}

pub(super) fn sanitize_single_line(raw: &str, max_chars: usize) -> Option<String> {
    let mut out = String::new();
    let mut prev_space = true;
    let mut count = 0usize;
    for ch in raw.chars() {
        let is_ws = ch.is_whitespace() || ch.is_control();
        if is_ws {
            if !prev_space && count < max_chars {
                out.push(' ');
                count += 1;
                prev_space = true;
            }
            continue;
        }
        if count >= max_chars {
            break;
        }
        out.push(ch);
        count += 1;
        prev_space = false;
    }
    let trimmed = out.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_owned())
    }
}

pub(super) fn sanitize_https_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if !trimmed.starts_with("https://") || trimmed.len() <= "https://".len() {
        return None;
    }
    if trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return None;
    }
    Some(trimmed.to_owned())
}

pub(super) fn extract_github_repo_from_pr_url(url: &str) -> Option<String> {
    let rest = url.trim().strip_prefix("https://github.com/")?;
    let mut parts = rest.split('/');
    let owner = parts.next()?.trim();
    let repo = parts.next()?.trim();
    let seg = parts.next()?.trim();
    if owner.is_empty() || repo.is_empty() || seg != "pull" {
        return None;
    }
    Some(format!("{owner}/{repo}"))
}

pub(super) fn sanitize_regia_pr(
    repo: Option<&str>,
    url: Option<&str>,
) -> Option<(String, Option<String>)> {
    let safe_url = url.and_then(sanitize_https_url)?;
    let resolved_repo = repo
        .and_then(|r| sanitize_single_line(r, 64))
        .or_else(|| extract_github_repo_from_pr_url(&safe_url));
    if super::auto_evolve_relay::is_company_repo_or_url(
        resolved_repo.as_deref(),
        Some(&safe_url),
    ) {
        return None;
    }
    Some((safe_url, resolved_repo))
}

fn normalize_timestamp_ms(val: &Value) -> Option<i64> {
    let raw = val.as_i64().filter(|&n| n > 0)?;
    if raw > 1_000_000_000_000 {
        Some(raw)
    } else {
        Some(raw.saturating_mul(1000))
    }
}

fn extract_dispatch_id_from_agent(agent: &Value, wt: &Value) -> Option<String> {
    for raw in [
        agent["dispatchId"].as_str(),
        agent["dispatch_id"].as_str(),
        agent["ctxId"].as_str(),
        wt["dispatchId"].as_str(),
    ]
    .into_iter()
    .flatten()
    {
        if let Some(clean) = sanitize_single_line(raw, 80) {
            return Some(clean);
        }
    }
    let prompt = agent["prompt"].as_str()?;
    let start = prompt.find("ctx_")?;
    let candidate: String = prompt[start..]
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .take(80)
        .collect();
    (candidate.len() > 4).then_some(candidate)
}

fn normalize_branch(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let stripped = trimmed.strip_prefix("refs/heads/").unwrap_or(trimmed).trim();
    if stripped.is_empty() {
        None
    } else {
        Some(stripped.to_owned())
    }
}

fn normalize_item_status(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "needs_you" | "needs-you" => Some("needs_you"),
        "in_progress" | "in-progress" => Some("in_progress"),
        "waiting" => Some("waiting"),
        "planned" => Some("planned"),
        _ => None,
    }
}

fn bot_state_rank(state: &str) -> u8 {
    match state {
        "needs_you" => 0,
        "working" => 1,
        "idle" => 2,
        "paused" => 3,
        _ => 4,
    }
}

fn item_status_rank(status: &str) -> u8 {
    match status {
        "needs_you" => 0,
        "in_progress" => 1,
        "waiting" => 2,
        "planned" => 3,
        _ => 4,
    }
}

fn format_iso_timestamp(val: &Value) -> (Option<String>, i64) {
    if let Some(ms) = val.as_i64().filter(|&n| n > 0) {
        let iso = DateTime::from_timestamp_millis(ms)
            .map(|dt| dt.to_rfc3339_opts(SecondsFormat::Millis, true));
        return (iso, ms);
    }
    if let Some(s) = val.as_str().map(str::trim).filter(|s| !s.is_empty()) {
        let ms = DateTime::parse_from_rfc3339(s)
            .map(|dt| dt.timestamp_millis())
            .unwrap_or(0);
        return (Some(s.to_owned()), ms);
    }
    (None, 0)
}

#[derive(Debug, Clone)]
struct RawRegiaItem {
    dto: RegiaItemDto,
    sort_ts_ms: i64,
}

fn parse_open_items(
    stdout: &str,
    fallback_bot_id: &str,
    fallback_bot_name: &str,
    environment: &str,
    host_name: Option<&str>,
) -> std::result::Result<(Vec<RawRegiaItem>, bool), ()> {
    let root: Value = serde_json::from_str(stdout).map_err(|_| ())?;
    if root["ok"].as_bool() != Some(true) {
        let code = root["error"]["code"].as_str().unwrap_or("");
        let msg = root["error"]["message"]
            .as_str()
            .unwrap_or("")
            .to_ascii_lowercase();
        return Ok((Vec::new(), code == "not_found" || msg.contains("no bot named")));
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
        return Ok((Vec::new(), false));
    };

    let mut out = Vec::with_capacity(raw_items.len());
    for entry in raw_items {
        let Some(status) = entry["status"].as_str().and_then(normalize_item_status) else {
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
        let title = sanitize_single_line(
            entry["title"].as_str().unwrap_or("未命名事项"),
            MAX_CURRENT_TASK_CHARS,
        )
        .unwrap_or_else(|| "未命名事项".to_owned());

        let (updated_at, sort_ts_ms) = {
            let primary = format_iso_timestamp(&entry["updatedAt"]);
            if primary.0.is_some() {
                primary
            } else {
                let fallback = format_iso_timestamp(&entry["lastActivityAt"]);
                if fallback.0.is_some() {
                    fallback
                } else {
                    format_iso_timestamp(&entry["createdAt"])
                }
            }
        };

        let norm_env = RemoteEnvBackoffTracker::normalize_env_key(environment);
        let item_host = host_name
            .and_then(|s| sanitize_single_line(s, 48))
            .filter(|_| norm_env != "local");
        out.push(RawRegiaItem {
            dto: RegiaItemDto {
                uid: uid.to_owned(),
                number,
                bot_id: item_bot_id.to_owned(),
                bot_name: item_bot_name.to_owned(),
                title,
                status: status.to_owned(),
                updated_at,
                environment: Some(norm_env.to_owned()),
                host_name: item_host,
            },
            sort_ts_ms,
        });
    }
    Ok((out, false))
}

#[derive(Debug, Clone, Default)]
struct BotWorktreeSummary {
    working: bool,
    current_task: Option<String>,
    model: Option<String>,
    last_activity_at: i64,
}

#[derive(Debug, Clone, Default)]
struct ParsedRegiaWorktrees {
    by_bot_id: HashMap<String, BotWorktreeSummary>,
    workers: Vec<RegiaWorkerDto>,
    open_prs: Vec<RegiaOpenPrDto>,
}

fn is_active_agent_state(state: Option<&str>) -> bool {
    matches!(state, Some("working" | "running" | "thinking"))
}

fn parse_regia_worktrees(
    stdout: &str,
    env_sel: &str,
    now_ms: i64,
    bot_id_by_name: &HashMap<String, String>,
) -> Option<ParsedRegiaWorktrees> {
    let root: Value = serde_json::from_str(stdout).ok()?;
    if root["ok"].as_bool() != Some(true) {
        return None;
    }
    let worktrees = root["result"]["worktrees"].as_array()?;
    let mut parsed = ParsedRegiaWorktrees::default();
    let mut seen_worker_ids: HashSet<String> = HashSet::new();
    let mut seen_pr_keys: HashSet<String> = HashSet::new();

    for wt in worktrees {
        let Some(bot_name) = wt["bot"].as_str().map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        let Some(bot_id) = bot_id_by_name.get(bot_name) else {
            continue;
        };
        let wt_id = wt["worktreeId"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(bot_name);
        let wt_repo_raw = wt["repo"].as_str().map(str::trim).filter(|s| !s.is_empty());
        let wt_is_company = super::auto_evolve_relay::is_company_repo_or_url(wt_repo_raw, None);
        let branch = wt["branch"].as_str().and_then(normalize_branch);
        let linked_pr = &wt["linkedPR"];
        let pr_repo_raw = linked_pr["repo"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or(wt_repo_raw);
        let raw_pr_url = linked_pr["url"]
            .as_str()
            .or_else(|| linked_pr["htmlUrl"].as_str());
        let safe_pr = if wt_is_company {
            None
        } else {
            sanitize_regia_pr(pr_repo_raw, raw_pr_url)
        };
        let pr_number = if wt_is_company
            || super::auto_evolve_relay::is_company_repo_or_url(pr_repo_raw, raw_pr_url)
            || (raw_pr_url.is_some() && safe_pr.is_none())
        {
            None
        } else {
            linked_pr["number"].as_u64().filter(|&n| n > 0)
        };
        let pr_url = safe_pr.as_ref().map(|(u, _)| u.clone());
        let pr_repo = safe_pr.as_ref().and_then(|(_, r)| r.clone());
        let pr_title = linked_pr["title"]
            .as_str()
            .and_then(|s| sanitize_single_line(s, MAX_CURRENT_TASK_CHARS));
        let pr_state = linked_pr["state"]
            .as_str()
            .and_then(|s| sanitize_single_line(s, 24))
            .map(|s| s.to_ascii_uppercase())
            .unwrap_or_else(|| "OPEN".to_owned());

        let worktree_label = {
            let display = wt["displayName"]
                .as_str()
                .and_then(|s| sanitize_single_line(s, 120));
            if let (Some(repo), Some(name)) = (wt_repo_raw.filter(|_| !wt_is_company), display.as_deref()) {
                if !name.contains('/') {
                    sanitize_single_line(&format!("{repo}/{name}"), 120)
                } else {
                    Some(name.to_owned())
                }
            } else {
                display
                    .or_else(|| {
                        wt["address"]["worktree"]
                            .as_str()
                            .and_then(|s| sanitize_single_line(s, 120))
                    })
                    .or_else(|| sanitize_single_line(wt_id, 120))
            }
        };

        let agents = wt["agents"].as_array();
        let wt_working = wt["sidebarStatus"].as_str() == Some("working")
            || wt["status"].as_str() == Some("working")
            || agents.is_some_and(|arr| {
                arr.iter().any(|a| {
                    is_active_agent_state(a["state"].as_str())
                        || is_active_agent_state(a["mainAgent"]["state"].as_str())
                })
            });
        let mut last_activity_at = wt["lastActivityAt"].as_i64().unwrap_or(0);
        let mut wt_model: Option<String> = None;
        if let Some(arr) = agents {
            for a in arr {
                if let Some(u) = normalize_timestamp_ms(&a["updatedAt"]) {
                    if u > last_activity_at {
                        last_activity_at = u;
                    }
                }
                if wt_model.is_none() {
                    wt_model = a["model"]
                        .as_str()
                        .or_else(|| a["agentType"].as_str())
                        .and_then(|s| sanitize_single_line(s, 48));
                }
            }
        }
        let raw_summary = agents
            .and_then(|arr| {
                arr.iter()
                    .filter_map(|a| {
                        a["taskTitle"]
                            .as_str()
                            .or_else(|| a["lastAssistantMessage"].as_str())
                    })
                    .find_map(|s| sanitize_single_line(s, MAX_CURRENT_TASK_CHARS))
            })
            .or_else(|| {
                wt["preview"]
                    .as_str()
                    .and_then(|s| sanitize_single_line(s, MAX_CURRENT_TASK_CHARS))
            });

        let summary_entry = parsed.by_bot_id.entry(bot_id.clone()).or_default();
        summary_entry.working |= wt_working;
        if summary_entry.model.is_none() && wt_model.is_some() {
            summary_entry.model = wt_model;
        }
        if last_activity_at >= summary_entry.last_activity_at {
            summary_entry.last_activity_at = last_activity_at;
            if raw_summary.is_some() {
                summary_entry.current_task = raw_summary;
            }
        } else if summary_entry.current_task.is_none() && raw_summary.is_some() {
            summary_entry.current_task = raw_summary;
        }

        let mut primary_worker_id: Option<String> = None;
        let mut primary_worker_label: Option<String> = None;

        if let Some(arr) = agents.filter(|a| !a.is_empty()) {
            for (idx, agent) in arr.iter().enumerate() {
                let worker_id = agent["orcaSessionId"]
                    .as_str()
                    .or_else(|| agent["paneKey"].as_str())
                    .or_else(|| agent["address"].as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
                    .unwrap_or_else(|| format!("{wt_id}:agent-{idx}"));
                if !seen_worker_ids.insert(worker_id.clone()) {
                    continue;
                }
                let label = [
                    agent["taskTitle"].as_str(),
                    agent["displayName"].as_str(),
                    agent["conversationName"].as_str(),
                    wt["displayName"].as_str(),
                    branch.as_deref(),
                    Some(bot_name),
                ]
                .into_iter()
                .flatten()
                .find_map(|s| sanitize_single_line(s, MAX_CURRENT_TASK_CHARS))
                .unwrap_or_else(|| bot_name.to_owned());
                let active = is_active_agent_state(agent["state"].as_str())
                    || is_active_agent_state(agent["mainAgent"]["state"].as_str());
                let chat_id = agent["chatId"]
                    .as_str()
                    .or_else(|| agent["orcaSessionId"].as_str())
                    .or_else(|| agent["paneKey"].as_str())
                    .and_then(|s| sanitize_single_line(s, 80));
                let dispatch_id = extract_dispatch_id_from_agent(agent, wt);
                let started_at = normalize_timestamp_ms(&agent["stateStartedAt"])
                    .or_else(|| normalize_timestamp_ms(&agent["mainAgent"]["stateStartedAt"]))
                    .or_else(|| normalize_timestamp_ms(&agent["placedAt"]))
                    .or_else(|| normalize_timestamp_ms(&wt["createdAt"]));
                let elapsed_sec = agent["elapsedSec"]
                    .as_u64()
                    .or_else(|| {
                        started_at
                            .filter(|&s| now_ms >= s)
                            .map(|s| ((now_ms - s) / 1000) as u64)
                    });
                let recent_summary = [
                    agent["lastAssistantMessage"].as_str(),
                    agent["taskTitle"].as_str(),
                    agent["botLatestRequest"]["text"].as_str(),
                    wt["preview"].as_str(),
                ]
                .into_iter()
                .flatten()
                .find_map(|s| sanitize_single_line(s, MAX_CURRENT_TASK_CHARS));

                if primary_worker_id.is_none() {
                    primary_worker_id = Some(worker_id.clone());
                    primary_worker_label = Some(label.clone());
                }
                parsed.workers.push(RegiaWorkerDto {
                    id: worker_id,
                    bot_id: bot_id.clone(),
                    label,
                    state: if active { "running" } else { "idle" }.to_owned(),
                    branch: branch.clone(),
                    pr_number,
                    pr_url: pr_url.clone(),
                    environment: Some(env_sel.to_owned()),
                    dispatch_id,
                    chat_id,
                    worktree: worktree_label.clone(),
                    started_at,
                    elapsed_sec,
                    recent_summary,
                });
            }
        } else if branch.is_some() || pr_number.is_some() || pr_url.is_some() || wt_working {
            let worker_id = wt_id.to_owned();
            if seen_worker_ids.insert(worker_id.clone()) {
                let label = [wt["displayName"].as_str(), branch.as_deref(), Some(bot_name)]
                    .into_iter()
                    .flatten()
                    .find_map(|s| sanitize_single_line(s, MAX_CURRENT_TASK_CHARS))
                    .unwrap_or_else(|| bot_name.to_owned());
                let started_at = normalize_timestamp_ms(&wt["createdAt"]);
                let elapsed_sec = started_at
                    .filter(|&s| now_ms >= s)
                    .map(|s| ((now_ms - s) / 1000) as u64);
                let recent_summary = wt["preview"]
                    .as_str()
                    .and_then(|s| sanitize_single_line(s, MAX_CURRENT_TASK_CHARS));
                primary_worker_id = Some(worker_id.clone());
                primary_worker_label = Some(label.clone());
                parsed.workers.push(RegiaWorkerDto {
                    id: worker_id,
                    bot_id: bot_id.clone(),
                    label,
                    state: if wt_working { "running" } else { "idle" }.to_owned(),
                    branch: branch.clone(),
                    pr_number,
                    pr_url: pr_url.clone(),
                    environment: Some(env_sel.to_owned()),
                    dispatch_id: wt["dispatchId"]
                        .as_str()
                        .and_then(|s| sanitize_single_line(s, 80)),
                    chat_id: None,
                    worktree: worktree_label,
                    started_at,
                    elapsed_sec,
                    recent_summary,
                });
            }
        }

        if let (Some(num), Some(url)) = (pr_number, pr_url) {
            let dedupe_key = format!("{}:{num}:{url}", pr_repo.as_deref().unwrap_or(""));
            if seen_pr_keys.insert(dedupe_key) {
                parsed.open_prs.push(RegiaOpenPrDto {
                    number: num,
                    title: pr_title
                        .or(primary_worker_label)
                        .unwrap_or_else(|| format!("PR #{num}")),
                    url,
                    repo: pr_repo,
                    branch,
                    bot_id: Some(bot_id.clone()),
                    worker_id: primary_worker_id,
                    state: pr_state,
                });
            }
        }
    }
    Some(parsed)
}

fn assemble_regia_snapshot(
    fetched_at: i64,
    running: bool,
    bots: &[CachedBot],
    raw_items: Vec<RawRegiaItem>,
    worktree_summaries: HashMap<String, BotWorktreeSummary>,
    raw_workers: Vec<RegiaWorkerDto>,
    raw_open_prs: Vec<RegiaOpenPrDto>,
    local_host: &str,
    error: Option<String>,
) -> RegiaSnapshotDto {
    // 1. Sort and cap items (needs_you > in_progress > waiting > planned, max 30).
    let mut items_with_ts = raw_items;
    items_with_ts.sort_by(|a, b| {
        item_status_rank(&a.dto.status)
            .cmp(&item_status_rank(&b.dto.status))
            .then_with(|| b.sort_ts_ms.cmp(&a.sort_ts_ms))
            .then_with(|| b.dto.number.cmp(&a.dto.number))
            .then_with(|| a.dto.uid.cmp(&b.dto.uid))
    });
    let mut seen_item_uids = HashSet::new();
    items_with_ts.retain(|item| seen_item_uids.insert(item.dto.uid.clone()));

    let mut needs_you_by_bot: HashMap<String, usize> = HashMap::new();
    let mut in_progress_by_bot: HashMap<String, bool> = HashMap::new();
    let mut fallback_task_by_bot: HashMap<String, String> = HashMap::new();
    let mut latest_ts_by_bot: HashMap<String, i64> = HashMap::new();
    for item in &items_with_ts {
        if item.dto.status == "needs_you" {
            *needs_you_by_bot.entry(item.dto.bot_id.clone()).or_insert(0) += 1;
        } else if item.dto.status == "in_progress" {
            in_progress_by_bot.insert(item.dto.bot_id.clone(), true);
        }
        if matches!(item.dto.status.as_str(), "needs_you" | "in_progress") {
            fallback_task_by_bot
                .entry(item.dto.bot_id.clone())
                .or_insert_with(|| item.dto.title.clone());
        }
        if item.sort_ts_ms > 0 {
            let entry = latest_ts_by_bot.entry(item.dto.bot_id.clone()).or_insert(0);
            if item.sort_ts_ms > *entry {
                *entry = item.sort_ts_ms;
            }
        }
    }

    let items: Vec<RegiaItemDto> = items_with_ts
        .into_iter()
        .take(MAX_ITEMS)
        .map(|i| i.dto)
        .collect();

    // 2. Sanitize workers, enforce company-repo isolation, per-bot cap (6) and global cap (40).
    let mut sanitized_workers: Vec<RegiaWorkerDto> = raw_workers
        .into_iter()
        .map(|mut w| {
            let had_url = w.pr_url.is_some();
            let raw_url_company = w
                .pr_url
                .as_deref()
                .is_some_and(|u| super::auto_evolve_relay::is_company_repo_or_url(None, Some(u)));
            w.pr_url = w
                .pr_url
                .as_deref()
                .and_then(|u| sanitize_regia_pr(None, Some(u)))
                .map(|(u, _)| u);
            if had_url && w.pr_url.is_none() && raw_url_company {
                w.pr_number = None;
            }
            w.label = sanitize_single_line(&w.label, MAX_CURRENT_TASK_CHARS)
                .unwrap_or_else(|| w.id.clone());
            w.branch = w.branch.as_deref().and_then(normalize_branch);
            w.recent_summary = w
                .recent_summary
                .as_deref()
                .and_then(|s| sanitize_single_line(s, MAX_CURRENT_TASK_CHARS));
            w.state = if w.state == "running" {
                "running".to_owned()
            } else {
                "idle".to_owned()
            };
            w
        })
        .collect();

    sanitized_workers.sort_by(|a, b| {
        (a.state != "running")
            .cmp(&(b.state != "running"))
            .then_with(|| b.pr_number.is_some().cmp(&a.pr_number.is_some()))
            .then_with(|| a.bot_id.cmp(&b.bot_id))
            .then_with(|| a.label.cmp(&b.label))
            .then_with(|| a.id.cmp(&b.id))
    });

    let mut per_bot_worker_counts: HashMap<String, usize> = HashMap::new();
    let mut running_worker_by_bot: HashMap<String, bool> = HashMap::new();
    let mut workers: Vec<RegiaWorkerDto> = Vec::with_capacity(MAX_WORKERS_TOTAL);
    for w in sanitized_workers {
        if workers.len() >= MAX_WORKERS_TOTAL {
            break;
        }
        let count = per_bot_worker_counts.entry(w.bot_id.clone()).or_insert(0);
        if *count >= MAX_WORKERS_PER_BOT {
            continue;
        }
        *count += 1;
        if w.state == "running" {
            running_worker_by_bot.insert(w.bot_id.clone(), true);
        }
        workers.push(w);
    }

    // 3. Build, sort, and cap bots (needs_you > working > idle > paused > offline, max 20).
    let local_host_clean = sanitize_single_line(local_host, 48).unwrap_or_else(|| "本机".to_owned());
    let mut bot_dtos: Vec<RegiaBotDto> = bots
        .iter()
        .map(|bot| {
            let needs_you_count = needs_you_by_bot.get(&bot.id).copied().unwrap_or(0);
            let worker_count = per_bot_worker_counts.get(&bot.id).copied().unwrap_or(0);
            let wt = worktree_summaries.get(&bot.id);
            let working = running
                && (wt.is_some_and(|w| w.working)
                    || running_worker_by_bot.get(&bot.id).copied().unwrap_or(false)
                    || in_progress_by_bot.get(&bot.id).copied().unwrap_or(false));
            let state = if !running {
                "offline"
            } else if needs_you_count > 0 {
                "needs_you"
            } else if bot.paused {
                "paused"
            } else if working {
                "working"
            } else {
                "idle"
            };
            let current_task = wt
                .and_then(|w| w.current_task.as_deref())
                .and_then(|s| sanitize_single_line(s, MAX_CURRENT_TASK_CHARS))
                .or_else(|| {
                    fallback_task_by_bot
                        .get(&bot.id)
                        .and_then(|s| sanitize_single_line(s, MAX_CURRENT_TASK_CHARS))
                });
            let env_norm = RemoteEnvBackoffTracker::normalize_env_key(&bot.environment);
            let host_name = bot
                .server_name
                .clone()
                .or_else(|| Some(local_host_clean.clone()));
            let model = bot
                .model
                .clone()
                .or_else(|| wt.and_then(|w| w.model.clone()))
                .or_else(|| (!bot.agent.is_empty()).then(|| bot.agent.clone()));
            let updated_at = {
                let wt_ts = wt.map(|w| w.last_activity_at).unwrap_or(0);
                let item_ts = latest_ts_by_bot.get(&bot.id).copied().unwrap_or(0);
                let best = wt_ts.max(item_ts);
                (best > 0).then_some(best)
            };
            RegiaBotDto {
                id: bot.id.clone(),
                name: bot.name.clone(),
                state: state.to_owned(),
                current_task,
                needs_you_count,
                worker_count,
                environment: Some(env_norm.to_owned()),
                host_name,
                model,
                updated_at,
            }
        })
        .collect();

    bot_dtos.sort_by(|a, b| {
        bot_state_rank(&a.state)
            .cmp(&bot_state_rank(&b.state))
            .then_with(|| b.needs_you_count.cmp(&a.needs_you_count))
            .then_with(|| b.worker_count.cmp(&a.worker_count))
            .then_with(|| a.name.cmp(&b.name))
            .then_with(|| a.id.cmp(&b.id))
    });
    bot_dtos.truncate(MAX_BOTS);

    // 4. Deduplicate & sanitize openPrs (strictly https:// + non-company repo, max 20).
    let mut seen_pr_keys: HashSet<String> = HashSet::new();
    let mut open_prs: Vec<RegiaOpenPrDto> = Vec::with_capacity(MAX_OPEN_PRS);
    for mut pr in raw_open_prs {
        if open_prs.len() >= MAX_OPEN_PRS {
            break;
        }
        if pr.number == 0 {
            continue;
        }
        let Some((safe_url, resolved_repo)) =
            sanitize_regia_pr(pr.repo.as_deref(), Some(&pr.url))
        else {
            continue;
        };
        let dedupe_key = format!("{}:{}:{safe_url}", resolved_repo.as_deref().unwrap_or(""), pr.number);
        if !seen_pr_keys.insert(dedupe_key) {
            continue;
        }
        pr.url = safe_url;
        pr.repo = resolved_repo;
        pr.title = sanitize_single_line(&pr.title, MAX_CURRENT_TASK_CHARS)
            .unwrap_or_else(|| format!("PR #{}", pr.number));
        pr.branch = pr.branch.as_deref().and_then(normalize_branch);
        if pr.state.trim().is_empty() {
            pr.state = "OPEN".to_owned();
        }
        open_prs.push(pr);
    }
    for w in &workers {
        if open_prs.len() >= MAX_OPEN_PRS {
            break;
        }
        let (Some(num), Some(url)) = (w.pr_number, w.pr_url.as_deref()) else {
            continue;
        };
        let Some((safe_url, resolved_repo)) = sanitize_regia_pr(None, Some(url)) else {
            continue;
        };
        let dup = open_prs.iter().any(|p| {
            p.url == safe_url || (p.number == num && (p.branch.is_none() || p.branch == w.branch))
        });
        if dup {
            continue;
        }
        open_prs.push(RegiaOpenPrDto {
            number: num,
            title: w
                .recent_summary
                .clone()
                .unwrap_or_else(|| w.label.clone()),
            url: safe_url,
            repo: resolved_repo,
            branch: w.branch.clone(),
            bot_id: Some(w.bot_id.clone()),
            worker_id: Some(w.id.clone()),
            state: "OPEN".to_owned(),
        });
    }

    let mut pr_keys: HashSet<String> = HashSet::new();
    for w in &workers {
        if let Some(url) = &w.pr_url {
            pr_keys.insert(url.clone());
        } else if let Some(num) = w.pr_number {
            pr_keys.insert(format!("{}:#{num}", w.bot_id));
        }
    }
    let summary = RegiaSummaryDto {
        needs_you: items.iter().filter(|i| i.status == "needs_you").count(),
        working_bots: bot_dtos.iter().filter(|b| b.state == "working").count(),
        active_workers: workers.iter().filter(|w| w.state == "running").count(),
        open_prs: open_prs.len().max(pr_keys.len()).min(MAX_OPEN_PRS),
    };

    RegiaSnapshotDto {
        fetched_at,
        installed: true,
        running,
        error,
        summary,
        bots: bot_dtos,
        workers,
        items,
        open_prs,
    }
}

fn entry_matches_host(entry_env: Option<&str>, entry_host: Option<&str>, target_env: &str, target_host: Option<&str>) -> bool {
    let norm_target = RemoteEnvBackoffTracker::normalize_env_key(target_env);
    let norm_entry = entry_env
        .map(RemoteEnvBackoffTracker::normalize_env_key)
        .unwrap_or("local");
    if norm_entry.eq_ignore_ascii_case(norm_target) {
        return true;
    }
    if norm_target != "local" {
        if entry_host.is_some_and(|h| h.trim().eq_ignore_ascii_case(norm_target)) {
            return true;
        }
        if let Some(th) = target_host {
            if entry_host.is_some_and(|h| h.trim().eq_ignore_ascii_case(th.trim())) {
                return true;
            }
        }
    }
    false
}

pub(super) fn merge_targeted_regia_snapshot(
    base: &RegiaSnapshotDto,
    partial: &RegiaSnapshotDto,
    target_env: &str,
    target_host_name: Option<&str>,
) -> RegiaSnapshotDto {
    let mut bots: Vec<RegiaBotDto> = base
        .bots
        .iter()
        .filter(|b| {
            !entry_matches_host(
                b.environment.as_deref(),
                b.host_name.as_deref(),
                target_env,
                target_host_name,
            )
        })
        .cloned()
        .collect();
    let mut replaced_bot_ids: HashSet<String> = base
        .bots
        .iter()
        .filter(|b| {
            entry_matches_host(
                b.environment.as_deref(),
                b.host_name.as_deref(),
                target_env,
                target_host_name,
            )
        })
        .map(|b| b.id.clone())
        .collect();
    for b in &partial.bots {
        replaced_bot_ids.insert(b.id.clone());
        bots.push(b.clone());
    }
    bots.sort_by(|a, b| {
        bot_state_rank(&a.state)
            .cmp(&bot_state_rank(&b.state))
            .then_with(|| b.needs_you_count.cmp(&a.needs_you_count))
            .then_with(|| b.worker_count.cmp(&a.worker_count))
            .then_with(|| a.name.cmp(&b.name))
            .then_with(|| a.id.cmp(&b.id))
    });
    bots.truncate(MAX_BOTS);

    let mut workers: Vec<RegiaWorkerDto> = base
        .workers
        .iter()
        .filter(|w| {
            !replaced_bot_ids.contains(&w.bot_id)
                && !entry_matches_host(w.environment.as_deref(), None, target_env, target_host_name)
        })
        .cloned()
        .collect();
    workers.extend(partial.workers.iter().cloned());
    workers.sort_by(|a, b| {
        (a.state != "running")
            .cmp(&(b.state != "running"))
            .then_with(|| b.pr_number.is_some().cmp(&a.pr_number.is_some()))
            .then_with(|| a.bot_id.cmp(&b.bot_id))
            .then_with(|| a.label.cmp(&b.label))
            .then_with(|| a.id.cmp(&b.id))
    });
    workers.truncate(MAX_WORKERS_TOTAL);

    let mut items: Vec<RegiaItemDto> = base
        .items
        .iter()
        .filter(|i| {
            !replaced_bot_ids.contains(&i.bot_id)
                && !entry_matches_host(
                    i.environment.as_deref(),
                    i.host_name.as_deref(),
                    target_env,
                    target_host_name,
                )
        })
        .cloned()
        .collect();
    items.extend(partial.items.iter().cloned());
    items.sort_by(|a, b| {
        item_status_rank(&a.status)
            .cmp(&item_status_rank(&b.status))
            .then_with(|| b.updated_at.cmp(&a.updated_at))
            .then_with(|| b.number.cmp(&a.number))
            .then_with(|| a.uid.cmp(&b.uid))
    });
    items.truncate(MAX_ITEMS);

    let mut open_prs: Vec<RegiaOpenPrDto> = base
        .open_prs
        .iter()
        .filter(|p| {
            !p.bot_id
                .as_deref()
                .is_some_and(|bid| replaced_bot_ids.contains(bid))
        })
        .cloned()
        .collect();
    let mut seen_pr_urls: HashSet<String> = open_prs.iter().map(|p| p.url.clone()).collect();
    for pr in &partial.open_prs {
        if open_prs.len() >= MAX_OPEN_PRS {
            break;
        }
        if seen_pr_urls.insert(pr.url.clone()) {
            open_prs.push(pr.clone());
        }
    }

    let mut pr_keys: HashSet<String> = HashSet::new();
    for w in &workers {
        if let Some(url) = &w.pr_url {
            pr_keys.insert(url.clone());
        } else if let Some(num) = w.pr_number {
            pr_keys.insert(format!("{}:#{num}", w.bot_id));
        }
    }
    let summary = RegiaSummaryDto {
        needs_you: items.iter().filter(|i| i.status == "needs_you").count(),
        working_bots: bots.iter().filter(|b| b.state == "working").count(),
        active_workers: workers.iter().filter(|w| w.state == "running").count(),
        open_prs: open_prs.len().max(pr_keys.len()).min(MAX_OPEN_PRS),
    };

    RegiaSnapshotDto {
        fetched_at: partial.fetched_at,
        installed: partial.installed,
        running: base.running || partial.running,
        error: partial.error.clone(),
        summary,
        bots,
        workers,
        items,
        open_prs,
    }
}

fn fetch_open_items_with_runner_timeout<F>(
    bot: &CachedBot,
    timeout: Duration,
    run_cli: F,
) -> std::result::Result<(Vec<RawRegiaItem>, bool), RunError>
where
    F: Fn(&[String], Duration) -> std::result::Result<CommandOutput, RunError>,
{
    let env_selector = RemoteEnvBackoffTracker::normalize_env_key(&bot.environment);
    let bot_selector = if orca_bridge::is_valid_bot_name(&bot.name) {
        bot.name.clone()
    } else {
        bot.id.clone()
    };
    let args = vec![
        "bot".to_owned(),
        "item".to_owned(),
        "list".to_owned(),
        "--environment".to_owned(),
        env_selector.to_owned(),
        "--bot".to_owned(),
        bot_selector,
        "--limit".to_owned(),
        MAX_ITEMS.to_string(),
        "--json".to_owned(),
    ];
    let out = run_cli(&args, timeout)?;
    if !out.success {
        let lower = format!("{} {}", out.stdout, out.stderr).to_lowercase();
        if lower.contains("not_found") || lower.contains("no bot named") {
            return Ok((Vec::new(), true));
        }
        return Err(RunError::Spawn("读取 Orca 事项列表失败".to_owned()));
    }
    parse_open_items(
        &out.stdout,
        &bot.id,
        &bot.name,
        env_selector,
        bot.server_name.as_deref(),
    )
    .map_err(|_| RunError::Spawn("解析 Orca 事项列表失败".to_owned()))
}

#[cfg(test)]
fn collect_snapshot_with_runner<F>(
    cached_bots: Option<Vec<CachedBot>>,
    local_hosted_ids: &HashSet<String>,
    run_cli: F,
) -> RegiaSnapshotDto
where
    F: Fn(&[String], Duration) -> std::result::Result<CommandOutput, RunError> + Sync,
{
    let mut backoff = RemoteEnvBackoffTracker::default();
    collect_snapshot_with_runner_and_backoff(
        cached_bots,
        local_hosted_ids,
        true,
        &mut backoff,
        Instant::now(),
        run_cli,
    )
}

fn collect_snapshot_with_runner_and_backoff<F>(
    cached_bots: Option<Vec<CachedBot>>,
    local_hosted_ids: &HashSet<String>,
    force_remote: bool,
    backoff: &mut RemoteEnvBackoffTracker,
    now: Instant,
    run_cli: F,
) -> RegiaSnapshotDto
where
    F: Fn(&[String], Duration) -> std::result::Result<CommandOutput, RunError> + Sync,
{
    let bots = match cached_bots {
        Some(list) if !list.is_empty() => list,
        _ => match discover_bots_with_runner(local_hosted_ids, &run_cli) {
            Ok((list, _)) => list,
            Err(message) => return RegiaSnapshotDto::fallback(true, message),
        },
    };

    let grouped = orca_monitor::fetch_items_grouped_by_env(
        &bots,
        true,
        force_remote,
        backoff,
        now,
        |bot, timeout| fetch_open_items_with_runner_timeout(bot, timeout, &run_cli),
    );

    let mut local_total = 0usize;
    let mut local_failed = 0usize;
    let mut any_ok = false;
    let mut raw_items = Vec::new();
    for (bot, res) in grouped.results {
        let is_local = bot.server_name.is_none();
        if is_local {
            local_total += 1;
        }
        match res {
            Ok((items, _not_found)) => {
                any_ok = true;
                raw_items.extend(items);
            }
            Err(_) => {
                if is_local {
                    local_failed += 1;
                }
            }
        }
    }

    if !bots.is_empty()
        && ((local_total > 0 && local_failed == local_total) || !any_ok)
    {
        return RegiaSnapshotDto::fallback(true, "无法连接本机 Orca");
    }

    let mut envs: Vec<String> = Vec::new();
    let mut bot_id_by_env_name: HashMap<String, HashMap<String, String>> = HashMap::new();
    for bot in &bots {
        let env_sel = RemoteEnvBackoffTracker::normalize_env_key(&bot.environment);
        if env_sel != "local"
            && (grouped.failed_remote_envs.contains(env_sel)
                || (!force_remote && backoff.should_skip(env_sel, now)))
        {
            continue;
        }
        if !envs.iter().any(|e| e == env_sel) {
            envs.push(env_sel.to_owned());
        }
        bot_id_by_env_name
            .entry(env_sel.to_owned())
            .or_default()
            .insert(bot.name.clone(), bot.id.clone());
    }
    if envs.is_empty() {
        envs.push("local".to_owned());
    }

    let wt_results = run_bounded_pool(&envs, MAX_CONCURRENT_ITEM_LISTS, |env_sel| {
        let args = vec![
            "worktree".to_owned(),
            "ps".to_owned(),
            "--environment".to_owned(),
            env_sel.clone(),
            "--json".to_owned(),
        ];
        let timeout = if env_sel == "local" {
            CLI_TIMEOUT
        } else {
            REMOTE_CLI_TIMEOUT
        };
        let name_map = bot_id_by_env_name.get(env_sel);
        let now_ms = now_millis();
        let parsed = run_cli(&args, timeout)
            .ok()
            .filter(|out| out.success)
            .and_then(|out| {
                name_map.and_then(|m| parse_regia_worktrees(&out.stdout, env_sel, now_ms, m))
            });
        (env_sel.clone(), parsed)
    });

    let mut worktree_summaries: HashMap<String, BotWorktreeSummary> = HashMap::new();
    let mut raw_workers: Vec<RegiaWorkerDto> = Vec::new();
    let mut raw_open_prs: Vec<RegiaOpenPrDto> = Vec::new();
    for (env_sel, parsed_opt) in wt_results {
        if let Some(parsed) = parsed_opt {
            if env_sel != "local" {
                backoff.record_success(&env_sel);
            }
            for (bot_id, st) in parsed.by_bot_id {
                let entry = worktree_summaries.entry(bot_id).or_default();
                entry.working |= st.working;
                if entry.model.is_none() && st.model.is_some() {
                    entry.model = st.model;
                }
                if st.last_activity_at >= entry.last_activity_at {
                    entry.last_activity_at = st.last_activity_at;
                    if st.current_task.is_some() {
                        entry.current_task = st.current_task;
                    }
                } else if entry.current_task.is_none() && st.current_task.is_some() {
                    entry.current_task = st.current_task;
                }
            }
            raw_workers.extend(parsed.workers);
            raw_open_prs.extend(parsed.open_prs);
        } else if env_sel != "local" {
            backoff.record_failure(&env_sel, now);
        }
    }

    let local_host = orca_bridge::local_host_name();
    assemble_regia_snapshot(
        now_millis(),
        true,
        &bots,
        raw_items,
        worktree_summaries,
        raw_workers,
        raw_open_prs,
        &local_host,
        None,
    )
}

fn collect_snapshot_live(
    app: &tauri::AppHandle,
    home: &Path,
    force: bool,
    target_env: Option<&str>,
    base_snapshot: Option<&RegiaSnapshotDto>,
) -> RegiaSnapshotDto {
    let Some(exe) = resolve_orca_executable(home) else {
        return RegiaSnapshotDto::fallback(false, "未检测到本机 Orca");
    };
    let cached_bots = if force && target_env.is_none() {
        None
    } else {
        orca_monitor::cached_fresh_bots(app)
    };
    let local_hosted_ids = orca_bridge::read_local_hosted_bot_ids(home);
    let bots = match cached_bots {
        Some(list) if !list.is_empty() => list,
        _ => match discover_bots_with_runner(&local_hosted_ids, |args, timeout| {
            run_orca_command(&exe, home, args, timeout)
        }) {
            Ok((list, _)) => list,
            Err(message) => return RegiaSnapshotDto::fallback(true, message),
        },
    };
    let now = Instant::now();
    let mut backoff = RemoteEnvBackoffTracker::default();
    if !force && target_env.is_none() {
        for bot in &bots {
            let env_key = RemoteEnvBackoffTracker::normalize_env_key(&bot.environment);
            if env_key != "local" && orca_monitor::should_skip_remote_env(app, env_key) {
                backoff.record_failure(env_key, now);
            }
        }
    }

    if let (Some(target), Some(base)) = (target_env, base_snapshot.filter(|b| b.running)) {
        let matched_bots: Vec<CachedBot> = bots
            .iter()
            .filter(|b| orca_monitor::bot_matches_target_env(b, target))
            .cloned()
            .collect();
        if !matched_bots.is_empty() {
            let target_host_name = matched_bots
                .iter()
                .find_map(|b| b.server_name.clone());
            let canonical_env =
                RemoteEnvBackoffTracker::normalize_env_key(&matched_bots[0].environment).to_owned();
            let partial = collect_snapshot_with_runner_and_backoff(
                Some(matched_bots),
                &local_hosted_ids,
                true,
                &mut backoff,
                now,
                |args, timeout| run_orca_command(&exe, home, args, timeout),
            );
            if canonical_env != "local" {
                if backoff.should_skip(&canonical_env, now) {
                    orca_monitor::record_remote_env_failure(app, &canonical_env);
                } else {
                    orca_monitor::record_remote_env_success(app, &canonical_env);
                }
            }
            if !partial.running {
                return base.clone();
            }
            return merge_targeted_regia_snapshot(
                base,
                &partial,
                &canonical_env,
                target_host_name.as_deref(),
            );
        }
    }

    let probed_envs: HashSet<String> = bots
        .iter()
        .map(|b| RemoteEnvBackoffTracker::normalize_env_key(&b.environment).to_owned())
        .filter(|e| e != "local" && (force || !backoff.should_skip(e, now)))
        .collect();
    let snap = collect_snapshot_with_runner_and_backoff(
        Some(bots),
        &local_hosted_ids,
        force,
        &mut backoff,
        now,
        |args, timeout| run_orca_command(&exe, home, args, timeout),
    );
    for env in probed_envs {
        if backoff.should_skip(&env, now) {
            orca_monitor::record_remote_env_failure(app, &env);
        } else {
            orca_monitor::record_remote_env_success(app, &env);
        }
    }
    snap
}

#[tauri::command]
pub(super) async fn orca_regia_snapshot(
    app: tauri::AppHandle,
    force: Option<bool>,
    target_env: Option<String>,
) -> RegiaSnapshotDto {
    let force = force.unwrap_or(false);
    let clean_target = target_env
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && orca_bridge::is_valid_environment(s))
        .map(str::to_owned);
    let effective_force = force || clean_target.is_some();
    let main_active = app
        .get_webview_window("main")
        .is_some_and(|w| {
            w.is_visible().unwrap_or(false)
                && !w.is_minimized().unwrap_or(false)
                && w.is_focused().unwrap_or(false)
        });
    let ttl = if main_active {
        REGIA_CACHE_TTL
    } else {
        REGIA_INACTIVE_CACHE_TTL
    };
    tauri::async_runtime::spawn_blocking(move || {
        let Ok(home) = app.path().home_dir() else {
            return RegiaSnapshotDto::fallback(false, "无法获取用户目录");
        };
        let Some(cache) = app.try_state::<RegiaSnapshotCacheState>() else {
            return collect_snapshot_live(&app, &home, effective_force, clean_target.as_deref(), None);
        };
        cache.get_or_fetch_with_base(effective_force, Instant::now(), ttl, |base| {
            collect_snapshot_live(
                &app,
                &home,
                effective_force,
                clean_target.as_deref(),
                base.as_ref(),
            )
        })
    })
    .await
    .unwrap_or_else(|_| RegiaSnapshotDto::fallback(false, "读取 Orca 实时快照失败"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn make_cached_bot(id: &str, name: &str, paused: bool) -> CachedBot {
        CachedBot {
            id: id.to_owned(),
            name: name.to_owned(),
            environment: "local".to_owned(),
            server_name: None,
            is_local_hosted: true,
            agent: "codex".to_owned(),
            model: None,
            paused,
            specialty: String::new(),
            has_home_chat: true,
        }
    }

    fn make_worker(
        id: &str,
        bot_id: &str,
        label: &str,
        state: &str,
        branch: Option<&str>,
        pr_number: Option<u64>,
        pr_url: Option<&str>,
    ) -> RegiaWorkerDto {
        RegiaWorkerDto {
            id: id.to_owned(),
            bot_id: bot_id.to_owned(),
            label: label.to_owned(),
            state: state.to_owned(),
            branch: branch.map(str::to_owned),
            pr_number,
            pr_url: pr_url.map(str::to_owned),
            environment: None,
            dispatch_id: None,
            chat_id: None,
            worktree: None,
            started_at: None,
            elapsed_sec: None,
            recent_summary: None,
        }
    }

    fn make_raw_item(
        uid: &str,
        number: u64,
        bot_id: &str,
        bot_name: &str,
        status: &str,
        ts_ms: i64,
    ) -> RawRegiaItem {
        RawRegiaItem {
            dto: RegiaItemDto {
                uid: uid.to_owned(),
                number,
                bot_id: bot_id.to_owned(),
                bot_name: bot_name.to_owned(),
                title: format!("Item {uid}"),
                status: status.to_owned(),
                updated_at: Some("2026-12-31T02:00:00.000Z".to_owned()),
                environment: Some("local".to_owned()),
                host_name: None,
            },
            sort_ts_ms: ts_ms,
        }
    }

    #[test]
    fn ttl_cache_hits_within_5s_and_force_bypasses_cache() {
        let cache = RegiaSnapshotCacheState::default();
        let calls = AtomicUsize::new(0);
        let t0 = Instant::now();

        let snap1 = cache.get_or_fetch_at(false, t0, || {
            let n = calls.fetch_add(1, Ordering::SeqCst) + 1;
            RegiaSnapshotDto {
                fetched_at: n as i64,
                installed: true,
                running: true,
                error: None,
                summary: RegiaSummaryDto::default(),
                bots: Vec::new(),
                workers: Vec::new(),
                items: Vec::new(),
                open_prs: Vec::new(),
            }
        });
        assert_eq!(snap1.fetched_at, 1);
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        // Within 5s TTL without force -> hits cache, does NOT invoke fetcher.
        let snap2 = cache.get_or_fetch_at(false, t0 + Duration::from_millis(4999), || {
            calls.fetch_add(1, Ordering::SeqCst);
            panic!("should not invoke fetcher while TTL is fresh");
        });
        assert_eq!(snap2.fetched_at, 1);
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        // Within 5s TTL WITH force: true -> bypasses cache and refreshes.
        let snap3 = cache.get_or_fetch_at(true, t0 + Duration::from_millis(1000), || {
            let n = calls.fetch_add(1, Ordering::SeqCst) + 1;
            RegiaSnapshotDto {
                fetched_at: n as i64,
                installed: true,
                running: true,
                error: None,
                summary: RegiaSummaryDto::default(),
                bots: Vec::new(),
                workers: Vec::new(),
                items: Vec::new(),
                open_prs: Vec::new(),
            }
        });
        assert_eq!(snap3.fetched_at, 2);
        assert_eq!(calls.load(Ordering::SeqCst), 2);

        // Past 5s TTL -> refreshes automatically.
        let snap4 = cache.get_or_fetch_at(false, t0 + Duration::from_millis(6001), || {
            let n = calls.fetch_add(1, Ordering::SeqCst) + 1;
            RegiaSnapshotDto {
                fetched_at: n as i64,
                installed: true,
                running: true,
                error: None,
                summary: RegiaSummaryDto::default(),
                bots: Vec::new(),
                workers: Vec::new(),
                items: Vec::new(),
                open_prs: Vec::new(),
            }
        });
        assert_eq!(snap4.fetched_at, 3);
        assert_eq!(calls.load(Ordering::SeqCst), 3);
    }

    #[test]
    fn bots_and_items_follow_deterministic_priority_order() {
        let bots = vec![
            make_cached_bot("bot-paused", "PausedBot", true),
            make_cached_bot("bot-idle", "IdleBot", false),
            make_cached_bot("bot-working", "WorkingBot", false),
            make_cached_bot("bot-needs", "NeedsBot", false),
        ];
        let mut wt_map = HashMap::new();
        wt_map.insert(
            "bot-working".to_owned(),
            BotWorktreeSummary {
                working: true,
                current_task: Some("Running build".to_owned()),
                model: None,
                last_activity_at: 100,
            },
        );
        let raw_items = vec![
            make_raw_item("u-planned", 1, "bot-idle", "IdleBot", "planned", 500),
            make_raw_item("u-waiting", 2, "bot-idle", "IdleBot", "waiting", 600),
            make_raw_item("u-prog", 3, "bot-working", "WorkingBot", "in_progress", 400),
            make_raw_item("u-needs-old", 4, "bot-needs", "NeedsBot", "needs_you", 100),
            make_raw_item("u-needs-new", 5, "bot-needs", "NeedsBot", "needs_you", 900),
        ];

        let snap = assemble_regia_snapshot(
            1767149400000,
            true,
            &bots,
            raw_items,
            wt_map,
            vec![],
            vec![],
            "MyMac",
            None,
        );
        let bot_states: Vec<(&str, &str)> = snap
            .bots
            .iter()
            .map(|b| (b.id.as_str(), b.state.as_str()))
            .collect();
        assert_eq!(
            bot_states,
            vec![
                ("bot-needs", "needs_you"),
                ("bot-working", "working"),
                ("bot-idle", "idle"),
                ("bot-paused", "paused"),
            ]
        );

        let item_order: Vec<(&str, &str)> = snap
            .items
            .iter()
            .map(|i| (i.uid.as_str(), i.status.as_str()))
            .collect();
        assert_eq!(
            item_order,
            vec![
                ("u-needs-new", "needs_you"),
                ("u-needs-old", "needs_you"),
                ("u-prog", "in_progress"),
                ("u-waiting", "waiting"),
                ("u-planned", "planned"),
            ]
        );
        assert_eq!(snap.summary.needs_you, 2);
        assert_eq!(snap.summary.working_bots, 1);

        // Verify offline bots sort after paused when running == false.
        let offline_snap = assemble_regia_snapshot(
            1767149400000,
            false,
            &bots,
            vec![],
            HashMap::new(),
            vec![],
            vec![],
            "MyMac",
            Some("离线".into()),
        );
        assert!(offline_snap.bots.iter().all(|b| b.state == "offline"));
        assert_eq!(bot_state_rank("needs_you"), 0);
        assert_eq!(bot_state_rank("working"), 1);
        assert_eq!(bot_state_rank("idle"), 2);
        assert_eq!(bot_state_rank("paused"), 3);
        assert_eq!(bot_state_rank("offline"), 4);
    }

    #[test]
    fn enforces_hard_caps_for_bots_workers_open_prs_and_items() {
        let bots: Vec<CachedBot> = (0..25)
            .map(|i| make_cached_bot(&format!("bot-{i:02}"), &format!("Bot {i:02}"), false))
            .collect();

        // 10 bots * 8 workers each = 80 raw workers, with 30 distinct https PRs.
        let mut raw_workers = Vec::new();
        for b in 0..10 {
            for w in 0..8 {
                let pr_idx = (b * 8 + w) as u64 + 1;
                raw_workers.push(make_worker(
                    &format!("w-{b:02}-{w:02}"),
                    &format!("bot-{b:02}"),
                    &format!("Worker {b}-{w}"),
                    if w % 2 == 0 { "running" } else { "idle" },
                    Some(&format!("feat/branch-{b}-{w}")),
                    Some(pr_idx),
                    Some(&format!("https://github.com/wayuwadi/wao/pull/{pr_idx}")),
                ));
            }
        }

        // 45 raw items.
        let raw_items: Vec<RawRegiaItem> = (0..45)
            .map(|i| {
                make_raw_item(
                    &format!("uid-{i:02}"),
                    (i + 1) as u64,
                    "bot-00",
                    "Bot 00",
                    if i < 5 { "needs_you" } else { "in_progress" },
                    1000 + i as i64,
                )
            })
            .collect();

        let snap = assemble_regia_snapshot(
            1767149400000,
            true,
            &bots,
            raw_items,
            HashMap::new(),
            raw_workers,
            vec![],
            "MyMac",
            None,
        );

        assert_eq!(snap.bots.len(), 20);
        assert_eq!(snap.items.len(), 30);
        assert_eq!(snap.workers.len(), 40);
        assert_eq!(snap.summary.open_prs, 20);

        let mut counts_by_bot: HashMap<&str, usize> = HashMap::new();
        for w in &snap.workers {
            *counts_by_bot.entry(w.bot_id.as_str()).or_insert(0) += 1;
        }
        assert!(counts_by_bot.values().all(|&c| c <= 6));
    }

    #[test]
    fn filters_non_https_pr_urls_and_truncates_current_task_to_120_unicode_chars() {
        assert_eq!(
            sanitize_https_url("https://github.com/wayuwadi/wao/pull/456").as_deref(),
            Some("https://github.com/wayuwadi/wao/pull/456")
        );
        assert_eq!(sanitize_https_url("http://github.com/wayuwadi/wao/pull/456"), None);
        assert_eq!(sanitize_https_url("javascript:alert(1)"), None);
        assert_eq!(sanitize_https_url("file:///etc/passwd"), None);
        assert_eq!(sanitize_https_url("https://"), None);
        assert_eq!(sanitize_https_url("https://example.com/a b"), None);

        // Multi-line + multi-byte Unicode (> 120 chars) collapsed to single line <= 120 chars.
        let long_cn = format!("第一行任务\n\n  第二行\t{}", "汉".repeat(130));
        let cleaned = sanitize_single_line(&long_cn, MAX_CURRENT_TASK_CHARS).unwrap();
        assert!(!cleaned.contains('\n'));
        assert!(!cleaned.contains('\r'));
        assert!(!cleaned.contains('\t'));
        assert_eq!(cleaned.chars().count(), 120);

        let bots = vec![make_cached_bot("bot-1", "Bot 1", false)];
        let mut wt_map = HashMap::new();
        wt_map.insert(
            "bot-1".to_owned(),
            BotWorktreeSummary {
                working: true,
                current_task: Some(long_cn),
                model: None,
                last_activity_at: 100,
            },
        );
        let workers = vec![
            make_worker(
                "w-good",
                "bot-1",
                "Good",
                "running",
                Some("refs/heads/feat/ok"),
                Some(10),
                Some("https://github.com/wayuwadi/wao/pull/10"),
            ),
            make_worker(
                "w-bad-http",
                "bot-1",
                "BadHttp",
                "idle",
                None,
                Some(11),
                Some("http://github.com/wayuwadi/wao/pull/11"),
            ),
            make_worker(
                "w-bad-js",
                "bot-1",
                "BadJs",
                "idle",
                None,
                None,
                Some("javascript:alert(1)"),
            ),
            make_worker(
                "w-bad-file",
                "bot-1",
                "BadFile",
                "idle",
                None,
                None,
                Some("file:///tmp/x"),
            ),
        ];

        let snap = assemble_regia_snapshot(
            1767149400000,
            true,
            &bots,
            vec![],
            wt_map,
            workers,
            vec![],
            "MyMac",
            None,
        );
        let task = snap.bots[0].current_task.as_deref().unwrap();
        assert_eq!(task.chars().count(), 120);
        assert!(!task.contains('\n'));

        let by_id: HashMap<&str, &RegiaWorkerDto> =
            snap.workers.iter().map(|w| (w.id.as_str(), w)).collect();
        assert_eq!(
            by_id["w-good"].pr_url.as_deref(),
            Some("https://github.com/wayuwadi/wao/pull/10")
        );
        assert_eq!(by_id["w-good"].branch.as_deref(), Some("feat/ok"));
        assert_eq!(by_id["w-bad-http"].pr_url, None);
        assert_eq!(by_id["w-bad-js"].pr_url, None);
        assert_eq!(by_id["w-bad-file"].pr_url, None);
    }

    #[test]
    fn fallback_and_healthy_json_serialization_match_contract() {
        let not_installed = RegiaSnapshotDto::fallback(false, "未检测到本机 Orca");
        let v_not_installed = serde_json::to_value(&not_installed).unwrap();
        assert_eq!(v_not_installed["installed"], false);
        assert_eq!(v_not_installed["running"], false);
        assert_eq!(v_not_installed["error"], "未检测到本机 Orca");
        assert_eq!(v_not_installed["summary"]["needsYou"], 0);
        assert_eq!(v_not_installed["summary"]["workingBots"], 0);
        assert_eq!(v_not_installed["summary"]["activeWorkers"], 0);
        assert_eq!(v_not_installed["summary"]["openPrs"], 0);
        assert_eq!(v_not_installed["bots"].as_array().unwrap().len(), 0);
        assert_eq!(v_not_installed["workers"].as_array().unwrap().len(), 0);
        assert_eq!(v_not_installed["items"].as_array().unwrap().len(), 0);

        let offline = collect_snapshot_with_runner(None, &HashSet::new(), |_, _| {
            Err(RunError::Timeout)
        });
        assert!(offline.installed);
        assert!(!offline.running);
        assert!(offline.error.is_some());

        // Healthy snapshot must omit `error` key completely in JSON.
        let healthy = assemble_regia_snapshot(
            1767149400000,
            true,
            &[make_cached_bot("bot-1", "Bot 1", false)],
            vec![],
            HashMap::new(),
            vec![],
            vec![],
            "MyMac",
            None,
        );
        let v_healthy = serde_json::to_value(&healthy).unwrap();
        assert_eq!(v_healthy["installed"], true);
        assert_eq!(v_healthy["running"], true);
        assert!(v_healthy.get("error").is_none());
        assert!(v_healthy["bots"][0].get("currentTask").is_none());
    }

    #[test]
    fn single_flight_coalesces_concurrent_fetches_and_respects_inactive_ttl() {
        use std::sync::Arc;
        use std::thread;

        let cache = Arc::new(RegiaSnapshotCacheState::default());
        let calls = Arc::new(AtomicUsize::new(0));
        let t0 = Instant::now();

        let mut handles = Vec::new();
        for _ in 0..4 {
            let cache = Arc::clone(&cache);
            let calls = Arc::clone(&calls);
            handles.push(thread::spawn(move || {
                cache.get_or_fetch_with_ttl(false, t0, REGIA_CACHE_TTL, || {
                    let n = calls.fetch_add(1, Ordering::SeqCst) + 1;
                    thread::sleep(Duration::from_millis(60));
                    RegiaSnapshotDto {
                        fetched_at: n as i64,
                        installed: true,
                        running: true,
                        error: None,
                        summary: RegiaSummaryDto::default(),
                        bots: Vec::new(),
                        workers: Vec::new(),
                        items: Vec::new(),
                        open_prs: Vec::new(),
                    }
                })
            }));
        }
        for h in handles {
            assert_eq!(h.join().unwrap().fetched_at, 1);
        }
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        // Inactive window uses 60s TTL: cache hit at +30s, refresh past +60s.
        let hit = cache.get_or_fetch_with_ttl(
            false,
            t0 + Duration::from_secs(30),
            REGIA_INACTIVE_CACHE_TTL,
            || panic!("inactive TTL should hit cached snapshot"),
        );
        assert_eq!(hit.fetched_at, 1);
        let refreshed = cache.get_or_fetch_with_ttl(
            false,
            t0 + Duration::from_secs(61),
            REGIA_INACTIVE_CACHE_TTL,
            || RegiaSnapshotDto {
                fetched_at: 2,
                installed: true,
                running: true,
                error: None,
                summary: RegiaSummaryDto::default(),
                bots: Vec::new(),
                workers: Vec::new(),
                items: Vec::new(),
                open_prs: Vec::new(),
            },
        );
        assert_eq!(refreshed.fetched_at, 2);
    }

    #[test]
    fn collect_snapshot_skips_backed_off_and_failed_remote_envs_for_items_and_worktrees() {
        use std::sync::Mutex;

        let local_bot = make_cached_bot("bot-local", "Local", false);
        let mut dead_bot_1 = make_cached_bot("bot-dead-1", "Dead1", false);
        dead_bot_1.environment = "env-dead".to_owned();
        dead_bot_1.server_name = Some("DeadSrv".to_owned());
        dead_bot_1.is_local_hosted = false;
        let mut dead_bot_2 = make_cached_bot("bot-dead-2", "Dead2", false);
        dead_bot_2.environment = "env-dead".to_owned();
        dead_bot_2.server_name = Some("DeadSrv".to_owned());
        dead_bot_2.is_local_hosted = false;
        let mut skipped_bot = make_cached_bot("bot-skip", "Skip", false);
        skipped_bot.environment = "env-skip".to_owned();
        skipped_bot.server_name = Some("SkipSrv".to_owned());
        skipped_bot.is_local_hosted = false;

        let mut backoff = RemoteEnvBackoffTracker::default();
        let t0 = Instant::now();
        backoff.record_failure("env-skip", t0);

        let calls = Mutex::new(Vec::<String>::new());
        let snap = collect_snapshot_with_runner_and_backoff(
            Some(vec![local_bot, dead_bot_1, dead_bot_2, skipped_bot]),
            &HashSet::new(),
            false,
            &mut backoff,
            t0 + Duration::from_secs(5),
            |args, _timeout| {
                let joined = args.join(" ");
                calls.lock().unwrap().push(joined.clone());
                if joined.contains("env-dead") {
                    return Err(RunError::Timeout);
                }
                if joined.contains("worktree ps") {
                    return Ok(CommandOutput {
                        success: true,
                        stdout: r#"{"ok":true,"result":{"worktrees":[]}}"#.to_owned(),
                        stderr: String::new(),
                    });
                }
                Ok(CommandOutput {
                    success: true,
                    stdout: r#"{"ok":true,"result":{"items":[]}}"#.to_owned(),
                    stderr: String::new(),
                })
            },
        );
        assert!(snap.installed);
        assert!(snap.running);
        let recorded = calls.into_inner().unwrap();
        assert_eq!(recorded.iter().filter(|c| c.contains("env-dead")).count(), 1);
        assert_eq!(recorded.iter().filter(|c| c.contains("env-skip")).count(), 0);
        assert_eq!(
            recorded
                .iter()
                .filter(|c| c.contains("worktree ps") && c.contains("local"))
                .count(),
            1
        );
        assert!(backoff.should_skip("env-dead", t0 + Duration::from_secs(10)));
    }

    #[test]
    fn regia_v1_and_v2_topology_fields_deserialize_and_serialize_compatibly() {
        // v1 JSON without openPrs or optional v2 fields deserializes cleanly.
        let v1_json = serde_json::json!({
            "fetchedAt": 1767149400000i64,
            "installed": true,
            "running": true,
            "summary": { "needsYou": 0, "workingBots": 1, "activeWorkers": 1, "openPrs": 0 },
            "bots": [{ "id": "b1", "name": "WAO", "state": "working", "needsYouCount": 0, "workerCount": 1 }],
            "workers": [{ "id": "w1", "botId": "b1", "label": "worker", "state": "running" }],
            "items": []
        });
        let v1_parsed: RegiaSnapshotDto = serde_json::from_value(v1_json).unwrap();
        assert!(v1_parsed.open_prs.is_empty());
        assert_eq!(v1_parsed.bots[0].host_name, None);
        assert_eq!(v1_parsed.workers[0].dispatch_id, None);

        // v2 worktree parsing extracts host/bot/worker topology fields + openPrs.
        let wt_json = serde_json::json!({
            "ok": true,
            "result": {
                "worktrees": [
                    {
                        "worktreeId": "wt-1",
                        "repo": "wayuwadi/wao",
                        "displayName": "pacu",
                        "branch": "refs/heads/feat/regia-v2",
                        "bot": "WAO研发",
                        "lastActivityAt": 1767149400000i64,
                        "linkedPR": {
                            "number": 477,
                            "title": "决策中心秒级同步",
                            "url": "https://github.com/wayuwadi/wao/pull/477",
                            "state": "open"
                        },
                        "agents": [
                            {
                                "orcaSessionId": "sess_pacu",
                                "state": "working",
                                "model": "gemini-4-neon",
                                "taskTitle": "构建 regia-deck-v2",
                                "lastAssistantMessage": "正在补齐桥接契约",
                                "prompt": "dispatch ctx_fc9851c1873f start",
                                "stateStartedAt": 1767149100000i64,
                                "updatedAt": 1767149405000i64
                            }
                        ]
                    }
                ]
            }
        })
        .to_string();
        let mut id_map = HashMap::new();
        id_map.insert("WAO研发".to_owned(), "bot-rd".to_owned());
        let parsed = parse_regia_worktrees(&wt_json, "env-home", 1767149405000, &id_map).unwrap();
        assert_eq!(parsed.workers.len(), 1);
        let w = &parsed.workers[0];
        assert_eq!(w.environment.as_deref(), Some("env-home"));
        assert_eq!(w.dispatch_id.as_deref(), Some("ctx_fc9851c1873f"));
        assert_eq!(w.chat_id.as_deref(), Some("sess_pacu"));
        assert_eq!(w.worktree.as_deref(), Some("wayuwadi/wao/pacu"));
        assert_eq!(w.elapsed_sec, Some(305));
        assert_eq!(w.recent_summary.as_deref(), Some("正在补齐桥接契约"));
        assert_eq!(parsed.open_prs.len(), 1);
        assert_eq!(parsed.open_prs[0].number, 477);
        assert_eq!(parsed.open_prs[0].repo.as_deref(), Some("wayuwadi/wao"));
        assert_eq!(parsed.open_prs[0].state, "OPEN");
    }

    #[test]
    fn regia_blocks_company_repo_and_codeup_prs_strictly() {
        let mut id_map = HashMap::new();
        id_map.insert("Bot1".to_owned(), "bot-1".to_owned());
        let wt_json = serde_json::json!({
            "ok": true,
            "result": {
                "worktrees": [
                    {
                        "worktreeId": "wt-co",
                        "repo": "xingshi/xswc-tms",
                        "displayName": "tms-fix",
                        "branch": "fix/tms",
                        "bot": "Bot1",
                        "linkedPR": {
                            "number": 99,
                            "title": "公司 PR",
                            "url": "https://codeup.aliyun.com/xingshi/xswc-tms/change/99"
                        },
                        "agents": [{ "orcaSessionId": "s-co", "state": "working" }]
                    },
                    {
                        "worktreeId": "wt-pos",
                        "repo": "acme/pos-service",
                        "displayName": "pos-fix",
                        "bot": "Bot1",
                        "linkedPR": {
                            "number": 88,
                            "url": "https://github.com/acme/pos-service/pull/88"
                        }
                    },
                    {
                        "worktreeId": "wt-wao",
                        "repo": "wayuwadi/wao",
                        "displayName": "tetra",
                        "branch": "feat/ok",
                        "bot": "Bot1",
                        "linkedPR": {
                            "number": 477,
                            "title": "决策中心",
                            "url": "https://github.com/wayuwadi/wao/pull/477"
                        }
                    }
                ]
            }
        })
        .to_string();
        let parsed = parse_regia_worktrees(&wt_json, "local", 1767149405000, &id_map).unwrap();
        assert_eq!(parsed.open_prs.len(), 1);
        assert_eq!(parsed.open_prs[0].number, 477);
        let co_worker = parsed.workers.iter().find(|w| w.id == "s-co").unwrap();
        assert_eq!(co_worker.pr_number, None);
        assert_eq!(co_worker.pr_url, None);
        assert_eq!(co_worker.worktree.as_deref(), Some("tms-fix"));

        // Defense-in-depth in assemble_regia_snapshot also strips any company openPrs/worker PRs.
        let snap = assemble_regia_snapshot(
            1767149400000,
            true,
            &[make_cached_bot("bot-1", "Bot1", false)],
            vec![],
            HashMap::new(),
            vec![make_worker(
                "w-co",
                "bot-1",
                "Co",
                "running",
                None,
                Some(77),
                Some("https://github.com/xingshi/xiaoshida/pull/77"),
            )],
            vec![
                RegiaOpenPrDto {
                    number: 77,
                    title: "xiaoshida".to_owned(),
                    url: "https://github.com/xingshi/xiaoshida/pull/77".to_owned(),
                    repo: Some("xingshi/xiaoshida".to_owned()),
                    branch: None,
                    bot_id: Some("bot-1".to_owned()),
                    worker_id: None,
                    state: "OPEN".to_owned(),
                },
                RegiaOpenPrDto {
                    number: 66,
                    title: "agileflow".to_owned(),
                    url: "https://codeup.aliyun.com/acme/agileflow/change/66".to_owned(),
                    repo: None,
                    branch: None,
                    bot_id: None,
                    worker_id: None,
                    state: "OPEN".to_owned(),
                },
                RegiaOpenPrDto {
                    number: 477,
                    title: "WAO PR".to_owned(),
                    url: "https://github.com/wayuwadi/wao/pull/477".to_owned(),
                    repo: Some("wayuwadi/wao".to_owned()),
                    branch: Some("feat/ok".to_owned()),
                    bot_id: Some("bot-1".to_owned()),
                    worker_id: None,
                    state: "OPEN".to_owned(),
                },
            ],
            "MyMac",
            None,
        );
        assert_eq!(snap.workers[0].pr_url, None);
        assert_eq!(snap.workers[0].pr_number, None);
        assert_eq!(snap.open_prs.len(), 1);
        assert_eq!(snap.open_prs[0].number, 477);
        assert_eq!(snap.summary.open_prs, 1);
    }

    #[test]
    fn merge_targeted_regia_snapshot_updates_only_affected_host_and_recomputes_summary() {
        let mut local_bot = make_cached_bot("b-local", "LocalBot", false);
        local_bot.environment = "local".to_owned();
        let mut home_bot = make_cached_bot("b-home", "HomeBot", false);
        home_bot.environment = "env-home".to_owned();
        home_bot.server_name = Some("Home-Win32G".to_owned());
        home_bot.is_local_hosted = false;

        let base = assemble_regia_snapshot(
            1000,
            true,
            &[local_bot.clone(), home_bot.clone()],
            vec![
                make_raw_item("u-local", 1, "b-local", "LocalBot", "needs_you", 100),
                RawRegiaItem {
                    dto: RegiaItemDto {
                        uid: "u-home".to_owned(),
                        number: 79,
                        bot_id: "b-home".to_owned(),
                        bot_name: "HomeBot".to_owned(),
                        title: "Home pending".to_owned(),
                        status: "needs_you".to_owned(),
                        updated_at: Some("2026-12-31T02:00:00.000Z".to_owned()),
                        environment: Some("env-home".to_owned()),
                        host_name: Some("Home-Win32G".to_owned()),
                    },
                    sort_ts_ms: 200,
                },
            ],
            HashMap::new(),
            vec![],
            vec![],
            "MyMac",
            None,
        );
        assert_eq!(base.summary.needs_you, 2);

        // HomeBot resolved item #79 -> partial refresh only contains env-home with 0 items.
        let partial = assemble_regia_snapshot(
            2000,
            true,
            &[home_bot],
            vec![],
            HashMap::new(),
            vec![],
            vec![],
            "MyMac",
            None,
        );
        let merged = merge_targeted_regia_snapshot(&base, &partial, "env-home", Some("Home-Win32G"));
        assert_eq!(merged.fetched_at, 2000);
        assert_eq!(merged.bots.len(), 2);
        assert_eq!(merged.items.len(), 1);
        assert_eq!(merged.items[0].uid, "u-local");
        assert_eq!(merged.summary.needs_you, 1);
    }
}
