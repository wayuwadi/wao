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
        loop {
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
            guard.in_flight = true;
            guard.generation += 1;
            break;
        }

        let _reset = RegiaFlightResetGuard { state: self };
        let fresh = fetcher();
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

        out.push(RawRegiaItem {
            dto: RegiaItemDto {
                uid: uid.to_owned(),
                number,
                bot_id: item_bot_id.to_owned(),
                bot_name: item_bot_name.to_owned(),
                title,
                status: status.to_owned(),
                updated_at,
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
    last_activity_at: i64,
}

#[derive(Debug, Clone, Default)]
struct ParsedRegiaWorktrees {
    by_bot_id: HashMap<String, BotWorktreeSummary>,
    workers: Vec<RegiaWorkerDto>,
}

fn is_active_agent_state(state: Option<&str>) -> bool {
    matches!(state, Some("working" | "running" | "thinking"))
}

fn parse_regia_worktrees(
    stdout: &str,
    bot_id_by_name: &HashMap<String, String>,
) -> Option<ParsedRegiaWorktrees> {
    let root: Value = serde_json::from_str(stdout).ok()?;
    if root["ok"].as_bool() != Some(true) {
        return None;
    }
    let worktrees = root["result"]["worktrees"].as_array()?;
    let mut parsed = ParsedRegiaWorktrees::default();
    let mut seen_worker_ids: HashSet<String> = HashSet::new();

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
        let branch = wt["branch"].as_str().and_then(normalize_branch);
        let linked_pr = &wt["linkedPR"];
        let pr_number = linked_pr["number"].as_u64().filter(|&n| n > 0);
        let pr_url = linked_pr["url"]
            .as_str()
            .or_else(|| linked_pr["htmlUrl"].as_str())
            .and_then(sanitize_https_url);

        let agents = wt["agents"].as_array();
        let wt_working = wt["sidebarStatus"].as_str() == Some("working")
            || wt["status"].as_str() == Some("working")
            || agents.is_some_and(|arr| {
                arr.iter().any(|a| {
                    is_active_agent_state(a["state"].as_str())
                        || is_active_agent_state(a["mainAgent"]["state"].as_str())
                })
            });
        let last_activity_at = wt["lastActivityAt"].as_i64().unwrap_or(0);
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
        if last_activity_at >= summary_entry.last_activity_at {
            summary_entry.last_activity_at = last_activity_at;
            if raw_summary.is_some() {
                summary_entry.current_task = raw_summary;
            }
        } else if summary_entry.current_task.is_none() && raw_summary.is_some() {
            summary_entry.current_task = raw_summary;
        }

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
                parsed.workers.push(RegiaWorkerDto {
                    id: worker_id,
                    bot_id: bot_id.clone(),
                    label,
                    state: if active { "running" } else { "idle" }.to_owned(),
                    branch: branch.clone(),
                    pr_number,
                    pr_url: pr_url.clone(),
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
                parsed.workers.push(RegiaWorkerDto {
                    id: worker_id,
                    bot_id: bot_id.clone(),
                    label,
                    state: if wt_working { "running" } else { "idle" }.to_owned(),
                    branch,
                    pr_number,
                    pr_url,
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
    }

    let items: Vec<RegiaItemDto> = items_with_ts
        .into_iter()
        .take(MAX_ITEMS)
        .map(|i| i.dto)
        .collect();

    // 2. Sanitize workers, enforce per-bot cap (6) and global cap (40).
    let mut sanitized_workers: Vec<RegiaWorkerDto> = raw_workers
        .into_iter()
        .map(|mut w| {
            w.pr_url = w.pr_url.as_deref().and_then(sanitize_https_url);
            w.label = sanitize_single_line(&w.label, MAX_CURRENT_TASK_CHARS)
                .unwrap_or_else(|| w.id.clone());
            w.branch = w.branch.as_deref().and_then(normalize_branch);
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
            RegiaBotDto {
                id: bot.id.clone(),
                name: bot.name.clone(),
                state: state.to_owned(),
                current_task,
                needs_you_count,
                worker_count,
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

    // 4. Compute summary with openPrs capped at 20.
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
        open_prs: pr_keys.len().min(MAX_OPEN_PRS),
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
    parse_open_items(&out.stdout, &bot.id, &bot.name)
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
        let parsed = run_cli(&args, timeout)
            .ok()
            .filter(|out| out.success)
            .and_then(|out| name_map.and_then(|m| parse_regia_worktrees(&out.stdout, m)));
        (env_sel.clone(), parsed)
    });

    let mut worktree_summaries: HashMap<String, BotWorktreeSummary> = HashMap::new();
    let mut raw_workers: Vec<RegiaWorkerDto> = Vec::new();
    for (env_sel, parsed_opt) in wt_results {
        if let Some(parsed) = parsed_opt {
            if env_sel != "local" {
                backoff.record_success(&env_sel);
            }
            for (bot_id, st) in parsed.by_bot_id {
                let entry = worktree_summaries.entry(bot_id).or_default();
                entry.working |= st.working;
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
        } else if env_sel != "local" {
            backoff.record_failure(&env_sel, now);
        }
    }

    assemble_regia_snapshot(
        now_millis(),
        true,
        &bots,
        raw_items,
        worktree_summaries,
        raw_workers,
        None,
    )
}

fn collect_snapshot_live(app: &tauri::AppHandle, home: &Path, force: bool) -> RegiaSnapshotDto {
    let Some(exe) = resolve_orca_executable(home) else {
        return RegiaSnapshotDto::fallback(false, "未检测到本机 Orca");
    };
    let cached_bots = if force {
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
    if !force {
        for bot in &bots {
            let env_key = RemoteEnvBackoffTracker::normalize_env_key(&bot.environment);
            if env_key != "local" && orca_monitor::should_skip_remote_env(app, env_key) {
                backoff.record_failure(env_key, now);
            }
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
) -> RegiaSnapshotDto {
    let force = force.unwrap_or(false);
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
            return collect_snapshot_live(&app, &home, force);
        };
        cache.get_or_fetch_with_ttl(force, Instant::now(), ttl, || {
            collect_snapshot_live(&app, &home, force)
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
            paused,
            specialty: String::new(),
            has_home_chat: true,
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

        let snap = assemble_regia_snapshot(1767149400000, true, &bots, raw_items, wt_map, vec![], None);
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
        let offline_snap =
            assemble_regia_snapshot(1767149400000, false, &bots, vec![], HashMap::new(), vec![], Some("离线".into()));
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
                raw_workers.push(RegiaWorkerDto {
                    id: format!("w-{b:02}-{w:02}"),
                    bot_id: format!("bot-{b:02}"),
                    label: format!("Worker {b}-{w}"),
                    state: if w % 2 == 0 { "running" } else { "idle" }.to_owned(),
                    branch: Some(format!("feat/branch-{b}-{w}")),
                    pr_number: Some(pr_idx),
                    pr_url: Some(format!("https://github.com/wayuwadi/wao/pull/{pr_idx}")),
                });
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
                last_activity_at: 100,
            },
        );
        let workers = vec![
            RegiaWorkerDto {
                id: "w-good".to_owned(),
                bot_id: "bot-1".to_owned(),
                label: "Good".to_owned(),
                state: "running".to_owned(),
                branch: Some("refs/heads/feat/ok".to_owned()),
                pr_number: Some(10),
                pr_url: Some("https://github.com/wayuwadi/wao/pull/10".to_owned()),
            },
            RegiaWorkerDto {
                id: "w-bad-http".to_owned(),
                bot_id: "bot-1".to_owned(),
                label: "BadHttp".to_owned(),
                state: "idle".to_owned(),
                branch: None,
                pr_number: Some(11),
                pr_url: Some("http://github.com/wayuwadi/wao/pull/11".to_owned()),
            },
            RegiaWorkerDto {
                id: "w-bad-js".to_owned(),
                bot_id: "bot-1".to_owned(),
                label: "BadJs".to_owned(),
                state: "idle".to_owned(),
                branch: None,
                pr_number: None,
                pr_url: Some("javascript:alert(1)".to_owned()),
            },
            RegiaWorkerDto {
                id: "w-bad-file".to_owned(),
                bot_id: "bot-1".to_owned(),
                label: "BadFile".to_owned(),
                state: "idle".to_owned(),
                branch: None,
                pr_number: None,
                pr_url: Some("file:///tmp/x".to_owned()),
            },
        ];

        let snap = assemble_regia_snapshot(1767149400000, true, &bots, vec![], wt_map, workers, None);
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
}
