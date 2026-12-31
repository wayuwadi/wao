use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicUsize, Ordering},
        Condvar, Mutex, RwLock,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{Emitter, Manager};

use super::orca_bridge::{
    self, is_valid_bot_id, is_valid_bot_item, resolve_orca_executable, run_orca_command,
    CommandOutput, RunError, SavedEnvironment,
};
use super::Result;

const BOT_LIST_TTL: Duration = Duration::from_secs(300);
const UNREACHABLE_BOT_LIST_TTL: Duration = Duration::from_secs(30);
const PAUSED_BOT_INTERVAL: Duration = Duration::from_secs(300);
const WORKTREE_INTERVAL: Duration = Duration::from_secs(30);
const WORKTREE_CACHE_TTL: Duration = Duration::from_secs(15);
const FAST_ACTIVE_INTERVAL: Duration = Duration::from_secs(10);
const FAST_BACKGROUND_INTERVAL: Duration = Duration::from_secs(15);
const FAST_IDLE_INTERVAL: Duration = Duration::from_secs(60);
const IDLE_THRESHOLD_SECS: i32 = 120;
const TRIGGER_CACHE_FRESH: Duration = Duration::from_secs(5);
const TRIGGER_WAIT_BUDGET: Duration = Duration::from_millis(1500);
const TRIGGER_COLD_WAIT_BUDGET: Duration = Duration::from_millis(2500);
pub(super) const CLI_TIMEOUT: Duration = Duration::from_secs(8);
pub(super) const MAX_CONCURRENT_ITEM_LISTS: usize = 6;
const MAX_SEEN_KEYS: usize = 200;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct OrcaMonitorPrefs {
    pub(super) enabled: bool,
    pub(super) tray_badge: bool,
    pub(super) notifications: bool,
}

impl Default for OrcaMonitorPrefs {
    fn default() -> Self {
        Self {
            enabled: true,
            tray_badge: true,
            notifications: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct OrcaDecisionOption {
    pub(super) label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) detail: Option<String>,
    pub(super) recommended: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct OrcaDecision {
    pub(super) question: String,
    pub(super) replies: Vec<OrcaDecisionOption>,
    pub(super) multi: bool,
    #[serde(default)]
    pub(super) answered: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct OrcaNeedsYouItem {
    pub(super) uid: String,
    pub(super) number: u64,
    pub(super) bot_id: String,
    pub(super) bot_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) environment: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) server_name: Option<String>,
    pub(super) title: String,
    pub(super) status: String,
    pub(super) last_event_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) question_event_id: Option<String>,
    pub(super) question_gist: String,
    pub(super) question_text: String,
    pub(super) decisions: Vec<OrcaDecision>,
    pub(super) last_activity_at: i64,
    pub(super) created_at: i64,
    pub(super) updated_at: i64,
    pub(super) dedupe_key: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct OrcaBotRuntime {
    pub(super) id: String,
    pub(super) name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) environment: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) server_name: Option<String>,
    pub(super) agent: String,
    pub(super) paused: bool,
    pub(super) specialty: String,
    pub(super) needs_you_count: usize,
    pub(super) working: bool,
    pub(super) state: String,
    pub(super) unread: bool,
    pub(super) last_summary: String,
    pub(super) last_activity_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct OrcaNeedsYouSnapshot {
    pub(super) installed: bool,
    pub(super) running: bool,
    pub(super) updated_at: i64,
    pub(super) worktrees_updated_at: i64,
    pub(super) needs_you_count: usize,
    pub(super) working_count: usize,
    pub(super) items: Vec<OrcaNeedsYouItem>,
    pub(super) bots: Vec<OrcaBotRuntime>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) error: Option<String>,
}

impl Default for OrcaNeedsYouSnapshot {
    fn default() -> Self {
        Self {
            installed: false,
            running: false,
            updated_at: 0,
            worktrees_updated_at: 0,
            needs_you_count: 0,
            working_count: 0,
            items: Vec::new(),
            bots: Vec::new(),
            error: None,
        }
    }
}

#[derive(Debug, Clone)]
pub(super) struct CachedBot {
    pub(super) id: String,
    pub(super) name: String,
    pub(super) environment: String,
    pub(super) server_name: Option<String>,
    pub(super) is_local_hosted: bool,
    pub(super) agent: String,
    pub(super) paused: bool,
    pub(super) specialty: String,
    pub(super) has_home_chat: bool,
}

#[derive(Debug, Clone)]
struct ParsedBotList {
    bots: Vec<CachedBot>,
    has_unreachable: bool,
    has_unreachable_field: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct RelayCachedBot {
    pub(super) id: String,
    pub(super) name: String,
    pub(super) agent: String,
    pub(super) paused: bool,
    pub(super) specialty: String,
    pub(super) has_home_chat: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct RelayMonitorSnapshot {
    pub(super) installed: bool,
    pub(super) running: bool,
    pub(super) bots: Vec<RelayCachedBot>,
    pub(super) updated_at: i64,
}

#[derive(Debug, Clone, Default)]
struct CachedWorktreeState {
    working: bool,
    state: String,
    unread: bool,
    last_summary: String,
    last_activity_at: i64,
}

#[derive(Debug, Clone, Default)]
struct TrayBaseState {
    title: String,
    menu_title: String,
}

#[derive(Debug, Clone, Default)]
struct SeenStore {
    bootstrapped: bool,
    order: VecDeque<String>,
    set: HashSet<String>,
}

impl SeenStore {
    fn load(path: &Path) -> Self {
        let Ok(raw) = fs::read_to_string(path) else {
            return Self::default();
        };
        let Ok(keys) = serde_json::from_str::<Vec<String>>(&raw) else {
            return Self::default();
        };
        let mut store = Self::default();
        for key in keys {
            if !key.is_empty() && store.set.insert(key.clone()) {
                store.order.push_back(key);
            }
        }
        store.trim();
        store
    }

    fn save(&self, path: &Path) {
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let data: Vec<&str> = self.order.iter().map(String::as_str).collect();
        let Ok(bytes) = serde_json::to_vec(&data) else {
            return;
        };
        let tmp = path.with_extension("json.tmp");
        if fs::write(&tmp, &bytes).is_ok() {
            let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
            let _ = fs::rename(&tmp, path);
        }
    }

    fn trim(&mut self) {
        while self.order.len() > MAX_SEEN_KEYS {
            if let Some(old) = self.order.pop_front() {
                self.set.remove(&old);
            }
        }
    }

    /// Returns items that should trigger a new notification.
    /// On the very first successful poll of this process, records baseline without alerting.
    fn record_and_filter<'a>(&mut self, items: &'a [OrcaNeedsYouItem]) -> (Vec<&'a OrcaNeedsYouItem>, bool) {
        let mut dirty = false;
        if !self.bootstrapped {
            self.bootstrapped = true;
            for item in items {
                if !item.dedupe_key.is_empty() && self.set.insert(item.dedupe_key.clone()) {
                    self.order.push_back(item.dedupe_key.clone());
                    dirty = true;
                }
            }
            self.trim();
            return (Vec::new(), dirty);
        }
        let mut notify = Vec::new();
        for item in items {
            if item.dedupe_key.is_empty() {
                continue;
            }
            if self.set.insert(item.dedupe_key.clone()) {
                self.order.push_back(item.dedupe_key.clone());
                dirty = true;
                notify.push(item);
            }
        }
        if dirty {
            self.trim();
        }
        (notify, dirty)
    }
}

#[derive(Default)]
struct FlightState {
    in_flight: bool,
    generation: u64,
}

#[derive(Default)]
struct MonitorCache {
    bots: Vec<CachedBot>,
    bots_fetched_at: Option<Instant>,
    has_unreachable_servers: bool,
    paused_fetched_at: HashMap<String, Instant>,
    items_by_bot: HashMap<String, Vec<OrcaNeedsYouItem>>,
    worktrees: HashMap<(String, String), CachedWorktreeState>,
    worktrees_fetched_at: Option<Instant>,
    worktrees_updated_at: i64,
    last_fast_at: Option<Instant>,
    offline_backoff_secs: u64,
    next_poll_at: Option<Instant>,
    last_tray_signature: String,
    last_menu_title: Option<String>,
    last_tooltip: Option<String>,
    seen: SeenStore,
    seen_path: Option<PathBuf>,
    prefs_path: Option<PathBuf>,
    tray_base: TrayBaseState,
}

pub(super) struct OrcaMonitorState {
    snapshot: RwLock<OrcaNeedsYouSnapshot>,
    prefs: RwLock<OrcaMonitorPrefs>,
    cache: Mutex<MonitorCache>,
    flight: Mutex<FlightState>,
    flight_cv: Condvar,
}

impl Default for OrcaMonitorState {
    fn default() -> Self {
        Self {
            snapshot: RwLock::new(OrcaNeedsYouSnapshot::default()),
            prefs: RwLock::new(OrcaMonitorPrefs::default()),
            cache: Mutex::new(MonitorCache::default()),
            flight: Mutex::new(FlightState::default()),
            flight_cv: Condvar::new(),
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum TriggerDecision<'a> {
    ShowTip(super::orca_picker::TipKind),
    OpenSingle(&'a OrcaNeedsYouItem),
    ShowPicker,
}

pub(crate) fn decide_trigger_action(
    running: bool,
    items: &[OrcaNeedsYouItem],
) -> TriggerDecision<'_> {
    if !running {
        return TriggerDecision::ShowTip(super::orca_picker::TipKind::Offline);
    }
    match items.len() {
        0 => TriggerDecision::ShowTip(super::orca_picker::TipKind::Empty),
        1 => TriggerDecision::OpenSingle(&items[0]),
        _ => TriggerDecision::ShowPicker,
    }
}

pub(crate) fn next_offline_backoff(current_secs: u64) -> u64 {
    match current_secs {
        0 => 30,
        1..=30 => 60,
        31..=60 => 120,
        _ => 300,
    }
}

pub(crate) fn make_dedupe_key(
    uid: &str,
    question_event_id: Option<&str>,
    last_event_id: &str,
) -> String {
    let event = question_event_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| last_event_id.trim());
    if uid.trim().is_empty() || event.is_empty() {
        return String::new();
    }
    format!("{}:{}", uid.trim(), event)
}

pub(crate) fn compose_tray_menu_title(
    base_menu_title: &str,
    needs_you_count: usize,
    show_badge: bool,
) -> String {
    let base = base_menu_title.trim();
    if !show_badge || needs_you_count == 0 {
        return base.to_owned();
    }
    let badge = format!("⚡{needs_you_count}");
    if base.split_whitespace().any(|part| part.starts_with('⚡')) {
        let kept: Vec<&str> = base
            .split_whitespace()
            .filter(|part| !part.starts_with('⚡'))
            .collect();
        if kept.is_empty() {
            return badge;
        }
        return format!("{} {badge}", kept.join(" "));
    }
    if base.is_empty() {
        badge
    } else {
        format!("{base} {badge}")
    }
}

pub(super) fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

fn load_prefs(path: &Path) -> OrcaMonitorPrefs {
    let Ok(raw) = fs::read_to_string(path) else {
        return OrcaMonitorPrefs::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

fn save_prefs(path: &Path, prefs: &OrcaMonitorPrefs) {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let Ok(bytes) = serde_json::to_vec_pretty(prefs) else {
        return;
    };
    let tmp = path.with_extension("json.tmp");
    if fs::write(&tmp, &bytes).is_ok() {
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
        let _ = fs::rename(&tmp, path);
    }
}

fn is_valid_item_uid(raw: &str) -> bool {
    !raw.is_empty()
        && !raw.starts_with('-')
        && raw.len() <= 128
        && raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub(super) fn run_bounded_pool<T, R, F>(items: &[T], max_concurrency: usize, f: F) -> Vec<R>
where
    T: Sync,
    R: Send,
    F: Fn(&T) -> R + Sync,
{
    if items.is_empty() {
        return Vec::new();
    }
    let worker_count = max_concurrency.max(1).min(items.len());
    let next_idx = AtomicUsize::new(0);
    let slots: Vec<Mutex<Option<R>>> = (0..items.len()).map(|_| Mutex::new(None)).collect();
    let worker = || loop {
        let idx = next_idx.fetch_add(1, Ordering::Relaxed);
        if idx >= items.len() {
            break;
        }
        let res = f(&items[idx]);
        if let Ok(mut slot) = slots[idx].lock() {
            *slot = Some(res);
        }
    };
    thread::scope(|scope| {
        for _ in 0..worker_count.saturating_sub(1) {
            scope.spawn(worker);
        }
        worker();
    });
    slots
        .into_iter()
        .filter_map(|slot| slot.into_inner().ok().flatten())
        .collect()
}

fn parse_bots(
    stdout: &str,
    local_hosted_ids: &HashSet<String>,
    saved_envs: &[SavedEnvironment],
) -> Option<ParsedBotList> {
    let root: Value = serde_json::from_str(stdout).ok()?;
    if root["ok"].as_bool() != Some(true) {
        return None;
    }
    let result = &root["result"];
    let list = result["bots"].as_array()?;
    let has_unreachable_field = result.get("unreachable").is_some();
    let has_unreachable = result["unreachable"]
        .as_array()
        .is_some_and(|arr| !arr.is_empty());
    let mut bots: Vec<CachedBot> = Vec::with_capacity(list.len());
    let mut index_by_id: HashMap<String, usize> = HashMap::new();
    for entry in list {
        let Some(id) = entry["id"].as_str().map(str::trim) else {
            continue;
        };
        let Some(name) = entry["name"].as_str().map(str::trim) else {
            continue;
        };
        if !is_valid_bot_id(id) || name.is_empty() {
            continue;
        }
        let (environment, server_name, is_local_hosted) =
            if let Some((raw_sel, raw_display)) = orca_bridge::extract_bot_remote_server(entry) {
                let Some((env_sel, display)) =
                    orca_bridge::resolve_environment_selector(&raw_sel, &raw_display, saved_envs)
                else {
                    continue;
                };
                (env_sel, Some(display), false)
            } else if orca_bridge::is_remote_bot_entry(entry) {
                continue;
            } else {
                ("local".to_owned(), None, local_hosted_ids.contains(id))
            };
        let candidate = CachedBot {
            id: id.to_owned(),
            name: name.to_owned(),
            environment,
            server_name,
            is_local_hosted,
            agent: entry["agent"].as_str().unwrap_or("").trim().to_owned(),
            paused: entry["paused"].as_bool() == Some(true),
            specialty: entry["specialty"].as_str().unwrap_or("").trim().to_owned(),
            has_home_chat: entry["chats"]["home"].as_bool().unwrap_or(false),
        };
        if let Some(&existing_idx) = index_by_id.get(id) {
            // 若同时出现同 ID 的远端与本机条目，优先保留本机条目以防远端伪造覆盖。
            if bots[existing_idx].server_name.is_some() && candidate.server_name.is_none() {
                bots[existing_idx] = candidate;
            }
            continue;
        }
        index_by_id.insert(id.to_owned(), bots.len());
        bots.push(candidate);
    }
    Some(ParsedBotList {
        bots,
        has_unreachable,
        has_unreachable_field,
    })
}

fn parse_environment_bots(stdout: &str, env: &SavedEnvironment) -> Option<Vec<CachedBot>> {
    let root: Value = serde_json::from_str(stdout).ok()?;
    if root["ok"].as_bool() != Some(true) {
        return None;
    }
    let list = root["result"]["bots"].as_array()?;
    let mut bots = Vec::with_capacity(list.len());
    let mut seen = HashSet::new();
    for entry in list {
        let Some(id) = entry["id"].as_str().map(str::trim) else {
            continue;
        };
        let Some(name) = entry["name"].as_str().map(str::trim) else {
            continue;
        };
        if !is_valid_bot_id(id) || name.is_empty() || !seen.insert(id.to_owned()) {
            continue;
        }
        if orca_bridge::is_remote_bot_entry(entry)
            && orca_bridge::extract_bot_remote_server(entry).is_none()
        {
            continue;
        }
        bots.push(CachedBot {
            id: id.to_owned(),
            name: name.to_owned(),
            environment: env.id.clone(),
            server_name: Some(env.name.clone()),
            is_local_hosted: false,
            agent: entry["agent"].as_str().unwrap_or("").trim().to_owned(),
            paused: entry["paused"].as_bool() == Some(true),
            specialty: entry["specialty"].as_str().unwrap_or("").trim().to_owned(),
            has_home_chat: entry["chats"]["home"].as_bool().unwrap_or(false),
        });
    }
    Some(bots)
}

pub(super) fn discover_bots_with_runner<F>(
    local_hosted_ids: &HashSet<String>,
    run_cli: F,
) -> std::result::Result<(Vec<CachedBot>, bool), String>
where
    F: Fn(&[String], Duration) -> std::result::Result<CommandOutput, RunError> + Sync,
{
    let list_args = vec![
        "bot".to_owned(),
        "list".to_owned(),
        "--environment".to_owned(),
        "local".to_owned(),
        "--json".to_owned(),
    ];
    let out = match run_cli(&list_args, CLI_TIMEOUT) {
        Ok(out) if out.success => out,
        _ => return Err("Orca 当前未运行".to_owned()),
    };
    let env_args = vec![
        "environment".to_owned(),
        "list".to_owned(),
        "--json".to_owned(),
    ];
    let saved_envs = run_cli(&env_args, CLI_TIMEOUT)
        .ok()
        .filter(|env_out| env_out.success)
        .map(|env_out| orca_bridge::parse_saved_environments(&env_out.stdout))
        .unwrap_or_default();

    let Some(mut parsed) = parse_bots(&out.stdout, local_hosted_ids, &saved_envs) else {
        return Err("Orca Bot 列表响应无效".to_owned());
    };
    let has_remote = parsed.bots.iter().any(|b| b.server_name.is_some());
    let mut has_unreachable = parsed.has_unreachable;

    // 兼容未在 local `bot list` 中自动聚合远端配对服务器的 Orca CLI。
    if !parsed.has_unreachable_field && !has_remote && !saved_envs.is_empty() {
        let mut seen_ids: HashSet<String> = parsed.bots.iter().map(|b| b.id.clone()).collect();
        let results = run_bounded_pool(&saved_envs, MAX_CONCURRENT_ITEM_LISTS, |env| {
            let args = vec![
                "bot".to_owned(),
                "list".to_owned(),
                "--environment".to_owned(),
                env.id.clone(),
                "--json".to_owned(),
            ];
            (env.clone(), run_cli(&args, CLI_TIMEOUT))
        });
        for (env, res) in results {
            match res {
                Ok(env_out) if env_out.success => {
                    if let Some(env_bots) = parse_environment_bots(&env_out.stdout, &env) {
                        for bot in env_bots {
                            if seen_ids.insert(bot.id.clone()) {
                                parsed.bots.push(bot);
                            }
                        }
                    } else {
                        has_unreachable = true;
                    }
                }
                _ => {
                    has_unreachable = true;
                }
            }
        }
    }
    Ok((parsed.bots, has_unreachable))
}

fn build_relay_cached_bots(bots: &[CachedBot]) -> Vec<RelayCachedBot> {
    bots.iter()
        .filter(|bot| bot.is_local_hosted)
        .map(|bot| RelayCachedBot {
            id: bot.id.clone(),
            name: bot.name.clone(),
            agent: bot.agent.clone(),
            paused: bot.paused,
            specialty: bot.specialty.clone(),
            has_home_chat: bot.has_home_chat,
        })
        .collect()
}

fn is_non_empty_answer(val: &Value) -> bool {
    match val {
        Value::String(s) => !s.trim().is_empty(),
        Value::Array(arr) => !arr.is_empty(),
        Value::Object(map) => !map.is_empty(),
        Value::Number(_) | Value::Bool(true) => true,
        _ => false,
    }
}

fn is_option_recommended(opt: &Value, opt_idx: usize, label: &str, decision: &Value) -> bool {
    if opt["recommended"].as_bool() == Some(true) {
        return true;
    }
    let Some(rec) = decision.get("recommended") else {
        return false;
    };
    match rec {
        Value::Number(num) => num.as_u64() == Some(opt_idx as u64),
        Value::String(s) => s.trim() == label,
        Value::Array(arr) => arr.iter().any(|item| {
            item.as_u64() == Some(opt_idx as u64)
                || item.as_str().is_some_and(|s| s.trim() == label)
        }),
        _ => false,
    }
}

fn is_decision_answered(decision: &Value, idx: usize, top_answers: Option<&Value>) -> bool {
    if decision["answered"].as_bool() == Some(true)
        || decision.get("answer").is_some_and(is_non_empty_answer)
        || decision.get("selected").is_some_and(is_non_empty_answer)
        || decision.get("response").is_some_and(is_non_empty_answer)
    {
        return true;
    }
    if decision["status"]
        .as_str()
        .is_some_and(|s| matches!(s.trim().to_ascii_lowercase().as_str(), "answered" | "done" | "resolved"))
    {
        return true;
    }
    if let Some(answers) = top_answers {
        if let Some(arr) = answers.as_array() {
            if arr.get(idx).is_some_and(is_non_empty_answer) {
                return true;
            }
        } else if let Some(map) = answers.as_object() {
            if let Some(id) = decision["id"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
                if map.get(id).is_some_and(is_non_empty_answer) {
                    return true;
                }
            }
            if map.get(&idx.to_string()).is_some_and(is_non_empty_answer) {
                return true;
            }
        }
    }
    false
}

fn parse_decisions(entry: &Value, question: &Value) -> Vec<OrcaDecision> {
    let raw_decisions = question["decisions"]
        .as_array()
        .or_else(|| question["questions"].as_array())
        .or_else(|| question["ask"]["questions"].as_array())
        .or_else(|| entry["questions"].as_array())
        .or_else(|| entry["ask"]["questions"].as_array());
    let Some(raw_decisions) = raw_decisions else {
        return Vec::new();
    };
    let top_answers = question
        .get("answers")
        .or_else(|| question.get("ask").and_then(|a| a.get("answers")))
        .or_else(|| entry.get("answers"));
    raw_decisions
        .iter()
        .enumerate()
        .filter_map(|(idx, dec)| {
            let prompt = dec["question"]
                .as_str()
                .or_else(|| dec["prompt"].as_str())
                .or_else(|| dec["text"].as_str())?
                .trim();
            if prompt.is_empty() {
                return None;
            }
            let raw_options = dec["replies"]
                .as_array()
                .or_else(|| dec["options"].as_array())
                .or_else(|| dec["choices"].as_array());
            let replies = raw_options
                .map(|arr| {
                    arr.iter()
                        .enumerate()
                        .filter_map(|(opt_idx, opt)| {
                            if let Some(label) = opt.as_str().map(str::trim).filter(|s| !s.is_empty())
                            {
                                return Some(OrcaDecisionOption {
                                    label: label.to_owned(),
                                    detail: None,
                                    recommended: is_option_recommended(opt, opt_idx, label, dec),
                                });
                            }
                            let label = opt["label"]
                                .as_str()
                                .or_else(|| opt["title"].as_str())
                                .or_else(|| opt["text"].as_str())?
                                .trim();
                            if label.is_empty() {
                                return None;
                            }
                            let detail = opt["detail"]
                                .as_str()
                                .or_else(|| opt["description"].as_str())
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .map(str::to_owned);
                            Some(OrcaDecisionOption {
                                label: label.to_owned(),
                                detail,
                                recommended: is_option_recommended(opt, opt_idx, label, dec),
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();
            let multi = dec["multi"].as_bool() == Some(true)
                || dec["multiple"].as_bool() == Some(true)
                || dec["multiSelect"].as_bool() == Some(true);
            Some(OrcaDecision {
                question: prompt.to_owned(),
                replies,
                multi,
                answered: is_decision_answered(dec, idx, top_answers),
            })
        })
        .collect()
}

pub(crate) fn parse_needs_you_items(
    stdout: &str,
    fallback_bot_id: &str,
    fallback_bot_name: &str,
    environment: &str,
    server_name: Option<&str>,
) -> std::result::Result<(Vec<OrcaNeedsYouItem>, bool), ()> {
    let root: Value = serde_json::from_str(stdout).map_err(|_| ())?;
    if root["ok"].as_bool() != Some(true) {
        let code = root["error"]["code"].as_str().unwrap_or("");
        let msg = root["error"]["message"].as_str().unwrap_or("").to_ascii_lowercase();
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
    let stored_env = (!environment.trim().is_empty() && !environment.trim().eq_ignore_ascii_case("local"))
        .then(|| environment.trim().to_owned());
    let stored_server = server_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let mut items = Vec::with_capacity(raw_items.len());
    for entry in raw_items {
        let status = entry["status"].as_str().unwrap_or("").trim();
        if !status.is_empty() && status != "needs_you" && status != "needs-you" {
            continue;
        }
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
        let last_event_id = entry["lastEventId"].as_str().unwrap_or("").trim();
        let question = if entry["question"].is_object() {
            &entry["question"]
        } else {
            &entry["ask"]
        };
        let question_event_id = if question.is_object() {
            question["eventId"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
        } else {
            None
        };
        let question_text = if question.is_object() {
            question["text"]
                .as_str()
                .or_else(|| question["context"].as_str())
                .unwrap_or("")
                .trim()
                .to_owned()
        } else {
            String::new()
        };
        let question_gist = if question.is_object() {
            question["gist"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .unwrap_or_else(|| {
                    question_text
                        .lines()
                        .map(str::trim)
                        .find(|l| !l.is_empty())
                        .unwrap_or("")
                        .chars()
                        .take(160)
                        .collect()
                })
        } else {
            String::new()
        };
        let decisions = if question.is_object() || entry["questions"].is_array() || entry["ask"].is_object() {
            parse_decisions(entry, question)
        } else {
            Vec::new()
        };
        let dedupe_key = make_dedupe_key(uid, question_event_id.as_deref(), last_event_id);
        items.push(OrcaNeedsYouItem {
            uid: uid.to_owned(),
            number,
            bot_id: item_bot_id.to_owned(),
            bot_name: item_bot_name.to_owned(),
            environment: stored_env.clone(),
            server_name: stored_server.clone(),
            title: entry["title"].as_str().unwrap_or("未命名问题").trim().to_owned(),
            status: "needs_you".to_owned(),
            last_event_id: last_event_id.to_owned(),
            question_event_id,
            question_gist,
            question_text,
            decisions,
            last_activity_at: entry["lastActivityAt"].as_i64().unwrap_or(0),
            created_at: entry["createdAt"].as_i64().unwrap_or(0),
            updated_at: entry["updatedAt"].as_i64().unwrap_or(0),
            dedupe_key,
        });
    }
    items.sort_by(|a, b| {
        b.last_activity_at
            .cmp(&a.last_activity_at)
            .then_with(|| b.updated_at.cmp(&a.updated_at))
            .then_with(|| a.uid.cmp(&b.uid))
    });
    Ok((items, false))
}

fn parse_worktrees(stdout: &str) -> Option<HashMap<String, CachedWorktreeState>> {
    let root: Value = serde_json::from_str(stdout).ok()?;
    if root["ok"].as_bool() != Some(true) {
        return None;
    }
    let worktrees = root["result"]["worktrees"].as_array()?;
    let mut by_bot: HashMap<String, CachedWorktreeState> = HashMap::new();
    for wt in worktrees {
        let Some(bot_name) = wt["bot"].as_str().map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        let is_unread = wt["unread"].as_bool() == Some(true)
            || wt["agents"]
                .as_array()
                .is_some_and(|agents| agents.iter().any(|a| a["activity"]["unread"].as_bool() == Some(true)));
        let agents = wt["agents"].as_array();
        let any_working = wt["sidebarStatus"].as_str() == Some("working")
            || wt["status"].as_str() == Some("working")
            || agents.is_some_and(|arr| {
                arr.iter().any(|a| {
                    matches!(
                        a["state"].as_str(),
                        Some("working" | "running" | "thinking")
                    ) || matches!(
                        a["mainAgent"]["state"].as_str(),
                        Some("working" | "running" | "thinking")
                    )
                })
            });
        let last_activity_at = wt["lastActivityAt"].as_i64().unwrap_or(0);
        let summary = agents
            .and_then(|arr| {
                arr.iter()
                    .filter_map(|a| a["lastAssistantMessage"].as_str())
                    .map(str::trim)
                    .find(|s| !s.is_empty())
            })
            .or_else(|| wt["preview"].as_str().map(str::trim).filter(|s| !s.is_empty()))
            .unwrap_or("")
            .lines()
            .map(str::trim)
            .find(|s| !s.is_empty())
            .unwrap_or("")
            .chars()
            .take(120)
            .collect::<String>();

        let entry = by_bot.entry(bot_name.to_owned()).or_default();
        entry.working |= any_working;
        entry.unread |= is_unread;
        if last_activity_at >= entry.last_activity_at {
            entry.last_activity_at = last_activity_at;
            if !summary.is_empty() {
                entry.last_summary = summary;
            }
        }
        entry.state = if entry.working {
            "working".to_owned()
        } else {
            "idle".to_owned()
        };
    }
    Some(by_bot)
}

fn fetch_bot_items_with_runner<F>(
    bot: &CachedBot,
    run_cli: F,
) -> std::result::Result<(Vec<OrcaNeedsYouItem>, bool), RunError>
where
    F: Fn(&[String], Duration) -> std::result::Result<CommandOutput, RunError>,
{
    let env_selector = if bot.environment.trim().is_empty() {
        "local"
    } else {
        bot.environment.trim()
    };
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
        "--status".to_owned(),
        "needs-you".to_owned(),
        "--json".to_owned(),
    ];
    let out = run_cli(&args, CLI_TIMEOUT)?;
    if !out.success {
        let lower = format!("{} {}", out.stdout, out.stderr).to_lowercase();
        if lower.contains("not_found") || lower.contains("no bot named") {
            return Ok((Vec::new(), true));
        }
        return Err(RunError::Spawn("读取 Orca 待决定列表失败".to_owned()));
    }
    parse_needs_you_items(
        &out.stdout,
        &bot.id,
        &bot.name,
        env_selector,
        bot.server_name.as_deref(),
    )
    .map_err(|_| RunError::Spawn("解析 Orca 待决定列表失败".to_owned()))
}

fn fetch_bot_items(
    exe: &Path,
    home: &Path,
    bot: &CachedBot,
) -> std::result::Result<(Vec<OrcaNeedsYouItem>, bool), RunError> {
    fetch_bot_items_with_runner(bot, |args, timeout| run_orca_command(exe, home, args, timeout))
}

fn send_native_notification(item: &OrcaNeedsYouItem) {
    extern "C" {
        fn wao_orca_needs_you_alert(
            uid: *const libc::c_char,
            bot_id: *const libc::c_char,
            bot_item: u64,
            title: *const libc::c_char,
            body: *const libc::c_char,
        ) -> i32;
    }
    let title = match item
        .server_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(server) => format!("{} · {} 需要你决定", item.bot_name, server),
        None => format!("{} 需要你决定", item.bot_name),
    };
    let answered_count = item.decisions.iter().filter(|d| d.answered).count();
    let body = if !item.question_gist.is_empty() {
        format!("#{} {}（{}）", item.number, item.title, item.question_gist)
    } else if item.decisions.len() > 1 {
        format!(
            "#{} {}（{}/{} 项待决定）",
            item.number,
            item.title,
            answered_count,
            item.decisions.len()
        )
    } else {
        format!("#{} {}", item.number, item.title)
    };
    let (Ok(c_uid), Ok(c_bot_id), Ok(c_title), Ok(c_body)) = (
        std::ffi::CString::new(item.uid.as_str()),
        std::ffi::CString::new(item.bot_id.as_str()),
        std::ffi::CString::new(title),
        std::ffi::CString::new(body),
    ) else {
        return;
    };
    unsafe {
        let _ = wao_orca_needs_you_alert(
            c_uid.as_ptr(),
            c_bot_id.as_ptr(),
            item.number,
            c_title.as_ptr(),
            c_body.as_ptr(),
        );
    }
}

pub(super) fn desktop_idle_seconds() -> i32 {
    extern "C" {
        fn wao_desktop_idle_seconds() -> i32;
    }
    unsafe { wao_desktop_idle_seconds() }
}

fn build_snapshot(
    installed: bool,
    running: bool,
    cache: &MonitorCache,
    error: Option<String>,
) -> OrcaNeedsYouSnapshot {
    let mut items: Vec<OrcaNeedsYouItem> = cache
        .bots
        .iter()
        .flat_map(|bot| cache.items_by_bot.get(&bot.id).into_iter().flatten().cloned())
        .collect();
    items.sort_by(|a, b| {
        b.last_activity_at
            .cmp(&a.last_activity_at)
            .then_with(|| b.updated_at.cmp(&a.updated_at))
            .then_with(|| a.uid.cmp(&b.uid))
    });

    let mut counts: HashMap<&str, usize> = HashMap::new();
    for item in &items {
        *counts.entry(item.bot_id.as_str()).or_insert(0) += 1;
    }
    let bots: Vec<OrcaBotRuntime> = cache
        .bots
        .iter()
        .map(|bot| {
            let wt = cache
                .worktrees
                .get(&(bot.environment.clone(), bot.name.clone()));
            let working = running && wt.is_some_and(|w| w.working);
            let state = if !running {
                "offline".to_owned()
            } else if bot.paused {
                "paused".to_owned()
            } else if working {
                "working".to_owned()
            } else {
                "idle".to_owned()
            };
            OrcaBotRuntime {
                id: bot.id.clone(),
                name: bot.name.clone(),
                environment: (bot.environment != "local").then(|| bot.environment.clone()),
                server_name: bot.server_name.clone(),
                agent: bot.agent.clone(),
                paused: bot.paused,
                specialty: bot.specialty.clone(),
                needs_you_count: counts.get(bot.id.as_str()).copied().unwrap_or(0),
                working,
                state,
                unread: running && wt.is_some_and(|w| w.unread),
                last_summary: wt.map(|w| w.last_summary.clone()).unwrap_or_default(),
                last_activity_at: wt.map(|w| w.last_activity_at).unwrap_or(0),
            }
        })
        .collect();

    let working_count = bots.iter().filter(|b| b.working).count();
    OrcaNeedsYouSnapshot {
        installed,
        running,
        updated_at: now_millis(),
        worktrees_updated_at: cache.worktrees_updated_at,
        needs_you_count: items.len(),
        working_count,
        items,
        bots,
        error,
    }
}

pub(super) fn sync_tray(app: &tauri::AppHandle) {
    let Some(state) = app.try_state::<OrcaMonitorState>() else {
        return;
    };
    let snapshot = state.snapshot.read().map(|s| s.clone()).unwrap_or_default();
    let prefs = state.prefs.read().map(|p| p.clone()).unwrap_or_default();
    let (menu_title, tooltip, rebuild_menu, entries) = {
        let Ok(mut cache) = state.cache.lock() else {
            return;
        };
        let menu_title = compose_tray_menu_title(
            &cache.tray_base.menu_title,
            if snapshot.running {
                snapshot.needs_you_count
            } else {
                0
            },
            prefs.enabled && prefs.tray_badge,
        );
        let mut tooltip_parts = Vec::new();
        if !cache.tray_base.title.trim().is_empty() {
            tooltip_parts.push(cache.tray_base.title.trim().to_owned());
        }
        if snapshot.running && snapshot.needs_you_count > 0 {
            tooltip_parts.push(format!("Orca 待决定 {}", snapshot.needs_you_count));
        }
        let tooltip = if tooltip_parts.is_empty() {
            "WAO".to_owned()
        } else {
            tooltip_parts.join(" · ")
        };
        let entries = super::build_tray_menu_entries(app, Some(&snapshot));
        let sig = super::tray_hub::tray_menu_signature(&entries);
        let should_rebuild = cache.last_tray_signature != sig;
        if should_rebuild {
            cache.last_tray_signature = sig;
        }
        let title_out = (cache.last_menu_title.as_deref() != Some(menu_title.as_str())).then(|| {
            cache.last_menu_title = Some(menu_title.clone());
            menu_title
        });
        let tooltip_out = (cache.last_tooltip.as_deref() != Some(tooltip.as_str())).then(|| {
            cache.last_tooltip = Some(tooltip.clone());
            tooltip
        });
        (title_out, tooltip_out, should_rebuild, entries)
    };
    let Some(tray) = app.tray_by_id("mac") else {
        return;
    };
    if let Some(title) = menu_title {
        let _ = tray.set_title(Some(title));
    }
    if let Some(tip) = tooltip {
        let _ = tray.set_tooltip(Some(tip));
    }
    if rebuild_menu {
        if let Ok(menu) = super::tray_hub::materialize_tray_menu(app, &entries) {
            let _ = tray.set_menu(Some(menu));
        }
    }
}

pub(super) fn update_tray_base(app: &tauri::AppHandle, title: &str, menu_title: &str) {
    if let Some(state) = app.try_state::<OrcaMonitorState>() {
        if let Ok(mut cache) = state.cache.lock() {
            cache.tray_base = TrayBaseState {
                title: title.to_owned(),
                menu_title: menu_title.to_owned(),
            };
        }
    }
    sync_tray(app);
}

fn ensure_paths_loaded(app: &tauri::AppHandle, state: &OrcaMonitorState) {
    let Ok(root) = app.path().app_local_data_dir() else {
        return;
    };
    #[cfg(feature = "live-dev")]
    let root = root.join("dev-session-v1");
    let seen_path = root.join("orca-needs-you-seen.json");
    let prefs_path = root.join("orca-monitor-prefs.json");
    let loaded_prefs = {
        let Ok(mut cache) = state.cache.lock() else {
            return;
        };
        if cache.seen_path.is_none() {
            cache.seen = SeenStore::load(&seen_path);
            cache.seen_path = Some(seen_path);
        }
        if cache.prefs_path.is_none() {
            let p = load_prefs(&prefs_path);
            cache.prefs_path = Some(prefs_path);
            Some(p)
        } else {
            None
        }
    };
    if let Some(p) = loaded_prefs {
        if let Ok(mut prefs) = state.prefs.write() {
            *prefs = p;
        }
    }
}

fn refresh_inner(
    app: &tauri::AppHandle,
    home: &Path,
    force_bots: bool,
    include_worktrees: bool,
) -> OrcaNeedsYouSnapshot {
    let state = app.state::<OrcaMonitorState>();
    ensure_paths_loaded(app, &state);
    let prefs = state.prefs.read().map(|p| p.clone()).unwrap_or_default();

    let Some(exe) = resolve_orca_executable(home) else {
        let snap = OrcaNeedsYouSnapshot {
            installed: false,
            running: false,
            updated_at: now_millis(),
            error: Some("未检测到本机 Orca".to_owned()),
            ..Default::default()
        };
        if let Ok(mut cache) = state.cache.lock() {
            cache.last_fast_at = Some(Instant::now());
            cache.offline_backoff_secs = next_offline_backoff(cache.offline_backoff_secs);
            cache.next_poll_at = Some(Instant::now() + Duration::from_secs(cache.offline_backoff_secs));
        }
        publish_snapshot(app, &state, snap.clone());
        return snap;
    };

    let (need_bots, mut bots, mut has_unreachable_servers, paused_fetched_at, need_worktrees) = {
        let Ok(cache) = state.cache.lock() else {
            return cached_snapshot(app);
        };
        let bot_ttl = if cache.has_unreachable_servers {
            UNREACHABLE_BOT_LIST_TTL
        } else {
            BOT_LIST_TTL
        };
        let need_bots = force_bots
            || cache.bots_fetched_at.is_none_or(|t| t.elapsed() >= bot_ttl)
            || cache.offline_backoff_secs > 0;
        let need_wt = include_worktrees
            && cache
                .worktrees_fetched_at
                .is_none_or(|t| t.elapsed() >= WORKTREE_CACHE_TTL);
        (
            need_bots,
            cache.bots.clone(),
            cache.has_unreachable_servers,
            cache.paused_fetched_at.clone(),
            need_wt,
        )
    };

    if need_bots {
        let local_hosted_ids = orca_bridge::read_local_hosted_bot_ids(home);
        match discover_bots_with_runner(&local_hosted_ids, |args, timeout| {
            run_orca_command(&exe, home, args, timeout)
        }) {
            Ok((parsed, unreachable)) => {
                bots = parsed;
                has_unreachable_servers = unreachable;
                if let Ok(mut cache) = state.cache.lock() {
                    cache.bots = bots.clone();
                    cache.bots_fetched_at = Some(Instant::now());
                    cache.has_unreachable_servers = unreachable;
                    cache.offline_backoff_secs = 0;
                    let valid_ids: HashSet<&str> = bots.iter().map(|b| b.id.as_str()).collect();
                    cache
                        .items_by_bot
                        .retain(|id, _| valid_ids.contains(id.as_str()));
                }
            }
            Err(message) => {
                return mark_offline(app, &state, &message);
            }
        }
    }

    let bots_to_query: Vec<CachedBot> = bots
        .iter()
        .filter(|bot| {
            if !bot.paused || force_bots {
                return true;
            }
            paused_fetched_at
                .get(&bot.id)
                .is_none_or(|t| t.elapsed() >= PAUSED_BOT_INTERVAL)
        })
        .cloned()
        .collect();

    let fetched_results = run_bounded_pool(&bots_to_query, MAX_CONCURRENT_ITEM_LISTS, |bot| {
        let res = fetch_bot_items(&exe, home, bot);
        (bot.clone(), res)
    });

    let mut saw_not_found = false;
    let mut local_bots_total = 0usize;
    let mut local_bots_failed = 0usize;
    let mut any_ok = false;
    let mut any_failed = false;
    for (bot, res) in &fetched_results {
        let is_local = bot.server_name.is_none();
        if is_local {
            local_bots_total += 1;
        }
        if res.is_ok() {
            any_ok = true;
        } else {
            any_failed = true;
            if is_local {
                local_bots_failed += 1;
            }
        }
    }
    if !bots_to_query.is_empty()
        && ((local_bots_total > 0 && local_bots_failed == local_bots_total)
            || (!need_bots && !any_ok))
    {
        return mark_offline(app, &state, "无法连接本机 Orca");
    }
    let partial_error = if any_failed || has_unreachable_servers {
        has_unreachable_servers = true;
        Some("部分配对服务器暂时不可达".to_owned())
    } else {
        None
    };

    let fetched_worktrees = if need_worktrees {
        let mut envs: Vec<String> = Vec::new();
        for bot in &bots {
            let env_sel = if bot.environment.trim().is_empty() {
                "local"
            } else {
                bot.environment.trim()
            };
            if !envs.iter().any(|e| e == env_sel) {
                envs.push(env_sel.to_owned());
            }
        }
        if envs.is_empty() {
            envs.push("local".to_owned());
        }
        let wt_results = run_bounded_pool(&envs, MAX_CONCURRENT_ITEM_LISTS, |env_sel| {
            let wt_args = vec![
                "worktree".to_owned(),
                "ps".to_owned(),
                "--environment".to_owned(),
                env_sel.clone(),
                "--json".to_owned(),
            ];
            let parsed = run_orca_command(&exe, home, &wt_args, CLI_TIMEOUT)
                .ok()
                .filter(|out| out.success)
                .and_then(|out| parse_worktrees(&out.stdout));
            (env_sel.clone(), parsed)
        });
        let mut merged: HashMap<(String, String), CachedWorktreeState> = HashMap::new();
        for (env_sel, parsed) in wt_results {
            if let Some(map) = parsed {
                for (bot_name, st) in map {
                    merged.insert((env_sel.clone(), bot_name), st);
                }
            }
        }
        (!merged.is_empty()).then_some(merged)
    } else {
        None
    };

    let (snapshot, to_notify) = {
        let Ok(mut cache) = state.cache.lock() else {
            return cached_snapshot(app);
        };
        for (bot, res) in fetched_results {
            if let Ok((items, not_found)) = res {
                if not_found {
                    saw_not_found = true;
                    cache.items_by_bot.remove(&bot.id);
                } else {
                    cache.items_by_bot.insert(bot.id.clone(), items);
                    if bot.paused {
                        cache.paused_fetched_at.insert(bot.id, Instant::now());
                    }
                }
            }
        }
        if saw_not_found {
            cache.bots_fetched_at = None;
        }
        cache.has_unreachable_servers = has_unreachable_servers;
        if let Some(wt) = fetched_worktrees {
            for (k, v) in wt {
                cache.worktrees.insert(k, v);
            }
            cache.worktrees_fetched_at = Some(Instant::now());
            cache.worktrees_updated_at = now_millis();
        }
        cache.last_fast_at = Some(Instant::now());
        cache.offline_backoff_secs = 0;
        let snap = build_snapshot(true, true, &cache, partial_error);
        let (notify_items, dirty) = cache.seen.record_and_filter(&snap.items);
        let owned_notify: Vec<OrcaNeedsYouItem> =
            notify_items.into_iter().cloned().collect();
        if dirty {
            if let Some(path) = cache.seen_path.as_deref() {
                cache.seen.save(path);
            }
        }
        (snap, owned_notify)
    };

    publish_snapshot(app, &state, snapshot.clone());
    if prefs.enabled && prefs.notifications {
        for item in to_notify {
            send_native_notification(&item);
        }
    }
    snapshot
}

fn mark_offline(
    app: &tauri::AppHandle,
    state: &OrcaMonitorState,
    message: &str,
) -> OrcaNeedsYouSnapshot {
    let snap = {
        let Ok(mut cache) = state.cache.lock() else {
            return cached_snapshot(app);
        };
        cache.last_fast_at = Some(Instant::now());
        cache.offline_backoff_secs = next_offline_backoff(cache.offline_backoff_secs);
        cache.next_poll_at = Some(Instant::now() + Duration::from_secs(cache.offline_backoff_secs));
        build_snapshot(true, false, &cache, Some(message.to_owned()))
    };
    publish_snapshot(app, state, snap.clone());
    snap
}

fn publish_snapshot(
    app: &tauri::AppHandle,
    state: &OrcaMonitorState,
    next: OrcaNeedsYouSnapshot,
) {
    let changed = {
        let Ok(mut slot) = state.snapshot.write() else {
            return;
        };
        let mut prev_cmp = slot.clone();
        prev_cmp.updated_at = 0;
        let mut next_cmp = next.clone();
        next_cmp.updated_at = 0;
        let changed = prev_cmp != next_cmp;
        *slot = next.clone();
        changed
    };
    sync_tray(app);
    if changed {
        let _ = app.emit("orca-needs-you-updated", &next);
    }
}

/// Single-flight refresh: concurrent callers wait for the active poll instead of spawning extra CLIs.
/// When `wait_budget` is `Some`, returns cached snapshot if the active refresh exceeds the budget.
fn refresh_single_flight(
    app: &tauri::AppHandle,
    home: &Path,
    force_bots: bool,
    include_worktrees: bool,
    wait_budget: Option<Duration>,
) -> OrcaNeedsYouSnapshot {
    let state = app.state::<OrcaMonitorState>();
    let target_gen = {
        let mut flight = state.flight.lock().unwrap();
        if flight.in_flight {
            let waiting_gen = flight.generation;
            let deadline = wait_budget.map(|d| Instant::now() + d);
            while flight.in_flight && flight.generation == waiting_gen {
                match deadline {
                    Some(end) => {
                        let remain = end.saturating_duration_since(Instant::now());
                        if remain.is_zero() {
                            return cached_snapshot(app);
                        }
                        let (next_guard, _) = state.flight_cv.wait_timeout(flight, remain).unwrap();
                        flight = next_guard;
                    }
                    None => {
                        flight = state.flight_cv.wait(flight).unwrap();
                    }
                }
            }
            return cached_snapshot(app);
        }
        flight.in_flight = true;
        flight.generation += 1;
        flight.generation
    };

    if wait_budget.is_some() {
        let app_clone = app.clone();
        let home_clone = home.to_path_buf();
        let _ = thread::Builder::new()
            .name("wao-orca-refresh".into())
            .spawn(move || {
                let state = app_clone.state::<OrcaMonitorState>();
                let _ = refresh_inner(&app_clone, &home_clone, force_bots, include_worktrees);
                let mut flight = state.flight.lock().unwrap();
                flight.in_flight = false;
                state.flight_cv.notify_all();
            });
        let mut flight = state.flight.lock().unwrap();
        let end = Instant::now() + wait_budget.unwrap();
        while flight.in_flight && flight.generation == target_gen {
            let remain = end.saturating_duration_since(Instant::now());
            if remain.is_zero() {
                break;
            }
            let (next_guard, _) = state.flight_cv.wait_timeout(flight, remain).unwrap();
            flight = next_guard;
        }
        return cached_snapshot(app);
    }

    let snap = refresh_inner(app, home, force_bots, include_worktrees);
    let mut flight = state.flight.lock().unwrap();
    flight.in_flight = false;
    state.flight_cv.notify_all();
    snap
}

pub(super) fn cached_snapshot(app: &tauri::AppHandle) -> OrcaNeedsYouSnapshot {
    app.try_state::<OrcaMonitorState>()
        .and_then(|s| s.snapshot.read().ok().map(|v| v.clone()))
        .unwrap_or_default()
}

pub(super) fn cached_fresh_bots(app: &tauri::AppHandle) -> Option<Vec<CachedBot>> {
    let state = app.try_state::<OrcaMonitorState>()?;
    let cache = state.cache.lock().ok()?;
    if cache.offline_backoff_secs > 0 || cache.bots.is_empty() {
        return None;
    }
    let bot_ttl = if cache.has_unreachable_servers {
        UNREACHABLE_BOT_LIST_TTL
    } else {
        BOT_LIST_TTL
    };
    let fresh = cache.bots_fetched_at.is_some_and(|t| t.elapsed() < bot_ttl);
    fresh.then(|| cache.bots.clone())
}

pub(super) fn cached_relay_snapshot(app: &tauri::AppHandle) -> Option<RelayMonitorSnapshot> {
    let state = app.try_state::<OrcaMonitorState>()?;
    let snap = state.snapshot.read().ok()?;
    if snap.updated_at == 0 {
        return None;
    }
    let bots = state
        .cache
        .lock()
        .ok()
        .map(|cache| build_relay_cached_bots(&cache.bots))
        .unwrap_or_default();
    Some(RelayMonitorSnapshot {
        installed: snap.installed,
        running: snap.running,
        bots,
        updated_at: snap.updated_at,
    })
}

pub(super) fn snapshot(app: &tauri::AppHandle, home: &Path, args: &Value) -> Result<Value> {
    let state = app.state::<OrcaMonitorState>();
    ensure_paths_loaded(app, &state);
    let force = args["forceRefresh"].as_bool() == Some(true);
    let include_worktrees = args["includeWorktrees"].as_bool() == Some(true);
    let snap = if force || include_worktrees {
        refresh_single_flight(app, home, force, include_worktrees, None)
    } else {
        cached_snapshot(app)
    };
    Ok(serde_json::to_value(snap)?)
}

pub(super) fn trigger(app: &tauri::AppHandle, home: &Path) -> Result<Value> {
    let state = app.state::<OrcaMonitorState>();
    ensure_paths_loaded(app, &state);
    let (is_fresh, force_bots, wait_budget) = {
        let cache = state.cache.lock().map_err(|_| "监控状态不可用")?;
        let snap = state.snapshot.read().map_err(|_| "监控状态不可用")?;
        let fresh = snap.running
            && !cache.has_unreachable_servers
            && cache
                .last_fast_at
                .is_some_and(|t| t.elapsed() < TRIGGER_CACHE_FRESH);
        let stale_empty_or_unreachable = cache.has_unreachable_servers
            || (snap.items.is_empty()
                && cache
                    .bots_fetched_at
                    .is_some_and(|t| t.elapsed() >= UNREACHABLE_BOT_LIST_TTL));
        let budget = if snap.updated_at == 0 {
            TRIGGER_COLD_WAIT_BUDGET
        } else {
            TRIGGER_WAIT_BUDGET
        };
        (fresh, stale_empty_or_unreachable, budget)
    };
    let snap = if is_fresh {
        cached_snapshot(app)
    } else {
        refresh_single_flight(app, home, force_bots, false, Some(wait_budget))
    };

    match decide_trigger_action(snap.running, &snap.items) {
        TriggerDecision::ShowTip(kind) => {
            super::orca_picker::show_tip(app, kind)?;
            Ok(json!({
                "action": "tip",
                "tipKind": kind,
                "count": 0,
            }))
        }
        TriggerDecision::OpenSingle(item) => {
            super::orca_picker::hide(app);
            orca_bridge::open_bot_item(app, &item.bot_id, Some(item.number))?;
            Ok(json!({
                "action": "opened",
                "count": 1,
                "botId": item.bot_id,
                "botItem": item.number,
            }))
        }
        TriggerDecision::ShowPicker => {
            super::orca_picker::show(app)?;
            Ok(json!({
                "action": "picker",
                "count": snap.items.len(),
            }))
        }
    }
}

fn resolve_item_detail_environment(
    explicit_env: Option<&str>,
    items: &[OrcaNeedsYouItem],
    uid: &str,
) -> String {
    if let Some(env) = explicit_env
        .map(str::trim)
        .filter(|s| !s.is_empty() && orca_bridge::is_valid_environment(s))
    {
        return env.to_owned();
    }
    if let Some(env) = items
        .iter()
        .find(|item| item.uid == uid)
        .and_then(|item| item.environment.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty() && orca_bridge::is_valid_environment(s))
    {
        return env.to_owned();
    }
    "local".to_owned()
}

pub(super) fn item_detail(app: &tauri::AppHandle, home: &Path, args: &Value) -> Result<Value> {
    let uid = args["itemUid"].as_str().unwrap_or("").trim();
    if !is_valid_item_uid(uid) {
        return Err("待决定卡片标识无效".into());
    }
    let exe = resolve_orca_executable(home)
        .ok_or("未检测到本机 Orca，请先安装官方 Orca 桌面端。")?;
    let cached_items = app
        .try_state::<OrcaMonitorState>()
        .and_then(|state| state.snapshot.read().ok().map(|s| s.items.clone()))
        .unwrap_or_default();
    let env_selector =
        resolve_item_detail_environment(args["environment"].as_str(), &cached_items, uid);
    // Orca v1.4.314+ `bot item show` rejects `--bot`; query by globally unique uid within the owning environment.
    let cli_args = vec![
        "bot".to_owned(),
        "item".to_owned(),
        "show".to_owned(),
        uid.to_owned(),
        "--environment".to_owned(),
        env_selector,
        "--json".to_owned(),
    ];
    let out = match run_orca_command(&exe, home, &cli_args, CLI_TIMEOUT) {
        Ok(out) => out,
        Err(RunError::Timeout) => return Err("读取 Orca 问题详情超时".into()),
        Err(RunError::Spawn(msg)) => return Err(msg.into()),
    };
    if !out.success {
        return Err("读取 Orca 问题详情失败".into());
    }
    let parsed: Value = serde_json::from_str(&out.stdout).map_err(|_| "Orca 问题详情响应无效")?;
    if parsed["ok"].as_bool() != Some(true) {
        return Err(
            parsed["error"]["message"]
                .as_str()
                .unwrap_or("读取 Orca 问题详情失败")
                .into(),
        );
    }
    Ok(parsed["result"]["item"].clone())
}

pub(super) fn prefs(app: &tauri::AppHandle, args: &Value) -> Result<Value> {
    let state = app.state::<OrcaMonitorState>();
    ensure_paths_loaded(app, &state);
    let mut updated = false;
    let current = {
        let mut p = state.prefs.write().map_err(|_| "偏好状态不可用")?;
        if let Some(v) = args.get("enabled").and_then(Value::as_bool) {
            p.enabled = v;
            updated = true;
        }
        if let Some(v) = args.get("trayBadge").and_then(Value::as_bool) {
            p.tray_badge = v;
            updated = true;
        }
        if let Some(v) = args.get("notifications").and_then(Value::as_bool) {
            p.notifications = v;
            updated = true;
        }
        p.clone()
    };
    if updated {
        if let Ok(cache) = state.cache.lock() {
            if let Some(path) = cache.prefs_path.as_deref() {
                save_prefs(path, &current);
            }
        }
        sync_tray(app);
    }
    Ok(serde_json::to_value(current)?)
}

pub(super) fn start(app: tauri::AppHandle, home: PathBuf) {
    let _ = thread::Builder::new()
        .name("wao-orca-monitor".into())
        .spawn(move || {
            let mut was_locked = false;
            loop {
                let state = app.state::<OrcaMonitorState>();
                ensure_paths_loaded(&app, &state);
                let enabled = state.prefs.read().map(|p| p.enabled).unwrap_or(true);
                if !enabled {
                    thread::sleep(Duration::from_secs(5));
                    continue;
                }

                let idle = desktop_idle_seconds();
                if idle == -1 {
                    was_locked = true;
                    thread::sleep(Duration::from_secs(5));
                    continue;
                }
                let wake_now = was_locked;
                was_locked = false;

                let (due_fast, due_wt) = {
                    let Ok(cache) = state.cache.lock() else {
                        thread::sleep(Duration::from_secs(5));
                        continue;
                    };
                    if !wake_now && cache.offline_backoff_secs > 0 {
                        let due = cache
                            .next_poll_at
                            .is_none_or(|at| Instant::now() >= at);
                        (due, due)
                    } else {
                        let main_focused = app
                            .get_webview_window("main")
                            .and_then(|w| w.is_focused().ok())
                            .unwrap_or(false);
                        let has_needs_you = state
                            .snapshot
                            .read()
                            .is_ok_and(|s| s.needs_you_count > 0);
                        let interval = if idle >= IDLE_THRESHOLD_SECS {
                            FAST_IDLE_INTERVAL
                        } else if main_focused || has_needs_you {
                            FAST_ACTIVE_INTERVAL
                        } else {
                            FAST_BACKGROUND_INTERVAL
                        };
                        let fast = wake_now
                            || cache
                                .last_fast_at
                                .is_none_or(|at| at.elapsed() >= interval);
                        let wt = wake_now
                            || cache
                                .worktrees_fetched_at
                                .is_none_or(|at| at.elapsed() >= WORKTREE_INTERVAL);
                        (fast, wt)
                    }
                };

                if due_fast {
                    let _ = refresh_single_flight(&app, &home, wake_now, due_wt, None);
                }
                thread::sleep(Duration::from_secs(2));
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_item(uid: &str, number: u64, q_event: Option<&str>, last_event: &str) -> OrcaNeedsYouItem {
        OrcaNeedsYouItem {
            uid: uid.to_owned(),
            number,
            bot_id: "bot-1".to_owned(),
            bot_name: "WAO-研发负责人".to_owned(),
            environment: None,
            server_name: None,
            title: "确认方案".to_owned(),
            status: "needs_you".to_owned(),
            last_event_id: last_event.to_owned(),
            question_event_id: q_event.map(str::to_owned),
            question_gist: "是否继续？".to_owned(),
            question_text: "是否继续执行方案 A？".to_owned(),
            decisions: Vec::new(),
            last_activity_at: 100,
            created_at: 90,
            updated_at: 100,
            dedupe_key: make_dedupe_key(uid, q_event, last_event),
        }
    }

    #[test]
    fn dedupe_key_prefers_question_event_id_and_ignores_unrelated_metadata_updates() {
        assert_eq!(make_dedupe_key("u1", Some("e10"), "e12"), "u1:e10");
        assert_eq!(make_dedupe_key("u1", None, "e12"), "u1:e12");
        assert_eq!(make_dedupe_key("u1", Some(""), "e12"), "u1:e12");

        let mut seen = SeenStore::default();
        // Cold start records baseline silently.
        let initial = vec![sample_item("u1", 1, Some("e10"), "e10")];
        let (notify, dirty) = seen.record_and_filter(&initial);
        assert!(notify.is_empty());
        assert!(dirty);

        // Metadata edit bumps lastEventId while question.eventId stays e10 -> must NOT notify.
        let edited = vec![sample_item("u1", 1, Some("e10"), "e15")];
        let (notify, dirty) = seen.record_and_filter(&edited);
        assert!(notify.is_empty());
        assert!(!dirty);

        // Bot asks a new follow-up question (e20) -> MUST notify once.
        let followup = vec![sample_item("u1", 1, Some("e20"), "e20")];
        let (notify, dirty) = seen.record_and_filter(&followup);
        assert_eq!(notify.len(), 1);
        assert_eq!(notify[0].dedupe_key, "u1:e20");
        assert!(dirty);

        // Repeat poll with same e20 -> silent.
        let (notify, _) = seen.record_and_filter(&followup);
        assert!(notify.is_empty());
    }

    #[test]
    fn seen_store_bootstraps_silently_and_trims_to_200() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("seen.json");
        let mut seen = SeenStore::default();
        let items: Vec<OrcaNeedsYouItem> = (1..=205)
            .map(|i| sample_item(&format!("u{i}"), i, Some(&format!("e{i}")), &format!("e{i}")))
            .collect();
        let (notify, _) = seen.record_and_filter(&items);
        assert!(notify.is_empty());
        assert_eq!(seen.order.len(), MAX_SEEN_KEYS);
        assert!(!seen.set.contains("u1:e1"));
        assert!(seen.set.contains("u205:e205"));
        seen.save(&path);

        let reloaded = SeenStore::load(&path);
        assert_eq!(reloaded.order.len(), MAX_SEEN_KEYS);
        assert!(reloaded.set.contains("u205:e205"));
    }

    #[test]
    fn offline_backoff_progresses_cleanly() {
        assert_eq!(next_offline_backoff(0), 30);
        assert_eq!(next_offline_backoff(30), 60);
        assert_eq!(next_offline_backoff(60), 120);
        assert_eq!(next_offline_backoff(120), 300);
        assert_eq!(next_offline_backoff(300), 300);
    }

    #[test]
    fn decide_trigger_action_handles_offline_empty_single_and_many() {
        let one = vec![sample_item("u1", 1, Some("e1"), "e1")];
        let two = vec![
            sample_item("u1", 1, Some("e1"), "e1"),
            sample_item("u2", 2, Some("e2"), "e2"),
        ];
        // Offline always shows the offline tip even if stale cached items remain.
        assert_eq!(
            decide_trigger_action(false, &[]),
            TriggerDecision::ShowTip(super::super::orca_picker::TipKind::Offline)
        );
        assert_eq!(
            decide_trigger_action(false, &one),
            TriggerDecision::ShowTip(super::super::orca_picker::TipKind::Offline)
        );
        // Running with 0 items shows the empty tip; 1 opens directly; >=2 shows picker.
        assert_eq!(
            decide_trigger_action(true, &[]),
            TriggerDecision::ShowTip(super::super::orca_picker::TipKind::Empty)
        );
        assert_eq!(
            decide_trigger_action(true, &one),
            TriggerDecision::OpenSingle(&one[0])
        );
        assert_eq!(
            decide_trigger_action(true, &two),
            TriggerDecision::ShowPicker
        );
    }

    #[test]
    fn parses_needs_you_items_with_decisions_and_sorts_newest_first() {
        let raw = r#"{
          "ok": true,
          "result": {
            "botId": "bot-a",
            "botName": "WAO-研发负责人",
            "items": [
              {
                "uid": "uid-older",
                "number": 5,
                "title": "旧问题",
                "status": "needs_you",
                "lastEventId": "e9",
                "lastActivityAt": 1000,
                "createdAt": 800,
                "updatedAt": 1000,
                "question": {
                  "eventId": "e8",
                  "gist": "请选择分支策略",
                  "text": "请选择分支策略",
                  "decisions": [
                    {
                      "question": "合并到哪个分支？",
                      "replies": [
                        {"label": "main", "detail": "直接快进", "recommended": true},
                        {"label": "dev", "recommended": false}
                      ]
                    }
                  ]
                }
              },
              {
                "uid": "uid-newer",
                "number": 8,
                "title": "新问题",
                "status": "needs_you",
                "lastEventId": "e21",
                "lastActivityAt": 2000,
                "createdAt": 1500,
                "updatedAt": 2000,
                "question": {
                  "eventId": "e20",
                  "text": "第一行提问\n第二行详情"
                }
              }
            ]
          }
        }"#;
        let (items, not_found) =
            parse_needs_you_items(raw, "bot-a", "WAO-研发负责人", "local", None).unwrap();
        assert!(!not_found);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].uid, "uid-newer");
        assert_eq!(items[0].question_gist, "第一行提问");
        assert_eq!(items[0].dedupe_key, "uid-newer:e20");
        assert_eq!(items[1].uid, "uid-older");
        assert_eq!(items[1].dedupe_key, "uid-older:e8");
        assert_eq!(items[1].decisions.len(), 1);
        assert_eq!(items[1].decisions[0].replies[0].label, "main");
        assert!(items[1].decisions[0].replies[0].recommended);
    }

    #[test]
    fn compose_tray_menu_title_avoids_empty_noise_and_duplicates() {
        assert_eq!(compose_tray_menu_title("", 0, true), "");
        assert_eq!(compose_tray_menu_title("3 今日 2", 0, true), "3 今日 2");
        assert_eq!(compose_tray_menu_title("", 4, true), "⚡4");
        assert_eq!(compose_tray_menu_title("3 今日 2", 4, true), "3 今日 2 ⚡4");
        assert_eq!(compose_tray_menu_title("3 今日 2 ⚡1", 4, true), "3 今日 2 ⚡4");
        assert_eq!(compose_tray_menu_title("3 今日 2", 4, false), "3 今日 2");
    }

    #[test]
    fn validates_item_uid_against_flag_injection() {
        assert!(is_valid_item_uid("6da6ae80-03c6-4ab6-8012-a75161fc2bfc"));
        assert!(!is_valid_item_uid("--bot"));
        assert!(!is_valid_item_uid(""));
        assert!(!is_valid_item_uid("uid/bad"));
    }

    #[test]
    fn parse_bots_keeps_paired_remote_bots_and_isolates_relay_to_local_hosted_bots() {
        let raw = r#"{
          "ok": true,
          "result": {
            "bots": [
              {
                "id": "mac-local-1",
                "name": "Mac 专员",
                "agent": "codex",
                "paused": false,
                "specialty": "苹果端打包",
                "chats": { "home": true }
              },
              {
                "id": "win-remote-24h",
                "name": "产品经理-乔布斯（24h）",
                "agent": "antigravity",
                "paused": false,
                "specialty": "Home-Win32G",
                "server": { "name": "Home-Win32G", "on": "Home-Win32G" }
              },
              {
                "id": "unhosted-local-1",
                "name": "非本机托管记录",
                "agent": "antigravity",
                "paused": false
              },
              {
                "id": "mac-local-1",
                "name": "远端同名",
                "on": "Home-Win32G",
                "paused": false
              },
              {
                "id": "client-only-1",
                "name": "反向客户端",
                "onClient": "Windows1",
                "paused": false
              }
            ],
            "unreachable": []
          }
        }"#;
        let envs = vec![SavedEnvironment {
            id: "env-home-win-uuid".to_owned(),
            name: "Home-Win32G".to_owned(),
        }];
        let local_ids: HashSet<String> = ["mac-local-1".to_owned()].into_iter().collect();
        let parsed = parse_bots(raw, &local_ids, &envs).unwrap();
        assert!(!parsed.has_unreachable);
        assert!(parsed.has_unreachable_field);
        assert_eq!(parsed.bots.len(), 3);
        assert_eq!(parsed.bots[0].id, "mac-local-1");
        assert_eq!(parsed.bots[0].environment, "local");
        assert_eq!(parsed.bots[0].server_name, None);
        assert!(parsed.bots[0].is_local_hosted);
        assert!(parsed.bots[0].has_home_chat);
        assert_eq!(parsed.bots[1].id, "win-remote-24h");
        assert_eq!(parsed.bots[1].environment, "env-home-win-uuid");
        assert_eq!(parsed.bots[1].server_name.as_deref(), Some("Home-Win32G"));
        assert!(!parsed.bots[1].is_local_hosted);
        assert!(!parsed.bots[2].is_local_hosted);

        // Relay heartbeat must strictly keep ONLY local-hosted bots.
        let relay = build_relay_cached_bots(&parsed.bots);
        assert_eq!(relay.len(), 1);
        assert_eq!(relay[0].id, "mac-local-1");

        // Spoofed remote appearing before real local with same id must still prefer local.
        let reversed_raw = r#"{
          "ok": true,
          "result": {
            "bots": [
              { "id": "mac-local-1", "name": "伪造远端", "server": { "name": "Home-Win32G", "on": "Home-Win32G" } },
              { "id": "mac-local-1", "name": "Mac 专员", "chats": { "home": true } }
            ],
            "unreachable": ["Offline-Win"]
          }
        }"#;
        let reversed = parse_bots(reversed_raw, &local_ids, &envs).unwrap();
        assert!(reversed.has_unreachable);
        assert_eq!(reversed.bots.len(), 1);
        assert_eq!(reversed.bots[0].name, "Mac 专员");
        assert_eq!(reversed.bots[0].environment, "local");
        assert!(reversed.bots[0].is_local_hosted);
    }

    #[test]
    fn parses_sanitized_live_paired_multi_decision_item_79() {
        let raw = r#"{
          "ok": true,
          "result": {
            "botId": "bot-pd-24h",
            "botName": "产品经理-乔布斯（24h）",
            "items": [
              {
                "uid": "uid-demo-79",
                "number": 79,
                "owner": { "botId": "bot-pd-24h", "name": "产品经理-乔布斯（24h）" },
                "title": "伴随视频框缺陷修复与体验打磨",
                "status": "needs_you",
                "lastEventId": "e964",
                "lastActivityAt": 1798592983610,
                "createdAt": 1798592762550,
                "updatedAt": 1798592983610,
                "question": {
                  "eventId": "e963",
                  "gist": "请拍板以下 4 项方案",
                  "text": "请拍板以下 4 项方案\n\n1. 默认显示范围?",
                  "decisions": [
                    {
                      "question": "视频框默认显示范围怎么设?",
                      "replies": [
                        { "label": "仅 WAO 内显示", "detail": "切其他 App 自动隐藏", "recommended": true },
                        { "label": "跨应用桌面悬浮", "detail": "延续全局伴随", "recommended": false }
                      ]
                    },
                    {
                      "question": "最小化形态?",
                      "replies": [
                        { "label": "1 行隐私微胶囊", "recommended": true },
                        { "label": "高斯模糊遮罩", "recommended": false }
                      ]
                    },
                    {
                      "question": "关闭视频后的麦克风联动?",
                      "replies": [
                        { "label": "自动静麦并结束", "recommended": true },
                        { "label": "保留纯语音通话", "recommended": false }
                      ]
                    },
                    {
                      "question": "研发档位?",
                      "replies": [
                        { "label": "旗舰精雕", "recommended": true },
                        { "label": "快车道", "recommended": false }
                      ]
                    }
                  ]
                }
              }
            ]
          }
        }"#;
        let (items, not_found) = parse_needs_you_items(
            raw,
            "bot-pd-24h",
            "产品经理-乔布斯（24h）",
            "env-home-win-uuid",
            Some("Home-Win32G"),
        )
        .unwrap();
        assert!(!not_found);
        assert_eq!(items.len(), 1);
        let item = &items[0];
        assert_eq!(item.number, 79);
        assert_eq!(item.environment.as_deref(), Some("env-home-win-uuid"));
        assert_eq!(item.server_name.as_deref(), Some("Home-Win32G"));
        assert_eq!(item.dedupe_key, "uid-demo-79:e963");
        assert_eq!(item.decisions.len(), 4);
        assert_eq!(item.decisions[0].replies[0].label, "仅 WAO 内显示");
        assert_eq!(
            item.decisions[0].replies[0].detail.as_deref(),
            Some("切其他 App 自动隐藏")
        );
        assert!(item.decisions[0].replies[0].recommended);
        assert!(item.decisions.iter().all(|d| !d.answered));
    }

    #[test]
    fn parses_ask_questions_schema_with_index_recommended_and_answered_progress() {
        let raw = r#"{
          "ok": true,
          "result": {
            "botId": "bot-pd-24h",
            "botName": "产品经理-乔布斯（24h）",
            "items": [
              {
                "uid": "uid-ask-4q",
                "number": 80,
                "title": "多问进度卡片",
                "status": "needs_you",
                "lastEventId": "e100",
                "ask": {
                  "eventId": "e99",
                  "context": "背景摘要第一行\n背景摘要第二行",
                  "questions": [
                    {
                      "id": "q1",
                      "prompt": "第 1 题已答?",
                      "options": [
                        { "label": "方案 A", "detail": "详情 A" },
                        { "label": "方案 B" }
                      ],
                      "recommended": 0,
                      "answered": true
                    },
                    {
                      "id": "q2",
                      "prompt": "第 2 题待答?",
                      "options": [
                        { "label": "选项 X" },
                        { "label": "选项 Y" }
                      ],
                      "recommended": 1,
                      "multiSelect": true
                    }
                  ],
                  "answers": {
                    "q1": "方案 A"
                  }
                }
              }
            ]
          }
        }"#;
        let (items, _) = parse_needs_you_items(
            raw,
            "bot-pd-24h",
            "产品经理-乔布斯（24h）",
            "Home-Win32G",
            Some("Home-Win32G"),
        )
        .unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].question_event_id.as_deref(), Some("e99"));
        assert_eq!(items[0].question_gist, "背景摘要第一行");
        assert_eq!(items[0].decisions.len(), 2);
        assert!(items[0].decisions[0].answered);
        assert!(items[0].decisions[0].replies[0].recommended);
        assert!(!items[0].decisions[0].replies[1].recommended);
        assert!(!items[0].decisions[1].answered);
        assert!(items[0].decisions[1].multi);
        assert!(!items[0].decisions[1].replies[0].recommended);
        assert!(items[0].decisions[1].replies[1].recommended);
    }

    #[test]
    fn parses_legacy_single_question_and_questionless_needs_you_items() {
        let raw = r#"{
          "ok": true,
          "result": {
            "botId": "bot-local",
            "botName": "本地机器人",
            "items": [
              {
                "uid": "uid-no-q",
                "number": 12,
                "title": "请查看部署日志",
                "status": "needs_you",
                "lastEventId": "e12",
                "lastActivityAt": 500
              },
              {
                "uid": "uid-legacy-1q",
                "number": 11,
                "title": "旧版单问",
                "status": "needs-you",
                "lastEventId": "e11",
                "lastActivityAt": 400,
                "question": {
                  "eventId": "e10",
                  "text": "是否发布？",
                  "decisions": [
                    { "question": "是否发布？", "replies": [{ "label": "是", "recommended": true }] }
                  ]
                }
              }
            ]
          }
        }"#;
        let (items, _) = parse_needs_you_items(raw, "bot-local", "本地机器人", "local", None).unwrap();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].uid, "uid-no-q");
        assert_eq!(items[0].environment, None);
        assert_eq!(items[0].server_name, None);
        assert_eq!(items[0].dedupe_key, "uid-no-q:e12");
        assert!(items[0].decisions.is_empty());
        assert_eq!(items[1].uid, "uid-legacy-1q");
        assert_eq!(items[1].decisions.len(), 1);
        assert!(!items[1].decisions[0].answered);
    }

    #[test]
    fn discover_bots_and_needs_you_fetches_local_and_paired_environments_and_handles_partial_failure() {
        let local_ids: HashSet<String> = ["bot-mac".to_owned()].into_iter().collect();
        let (bots, unreachable) = discover_bots_with_runner(&local_ids, |args, _| {
            if args[0] == "bot" && args[1] == "list" {
                return Ok(orca_bridge::CommandOutput {
                    success: true,
                    stdout: json!({
                        "ok": true,
                        "result": {
                            "bots": [
                                { "id": "bot-mac", "name": "Mac研发" },
                                { "id": "bot-pd", "name": "产品经理-乔布斯（24h）", "server": { "name": "Home-Win32G", "on": "Home-Win32G" } },
                                { "id": "bot-nl", "name": "能良研发主管（24h）", "server": { "name": "能良-Win32G", "on": "能良-Win32G" } }
                            ],
                            "unreachable": []
                        }
                    })
                    .to_string(),
                    stderr: String::new(),
                });
            }
            if args[0] == "environment" && args[1] == "list" {
                return Ok(orca_bridge::CommandOutput {
                    success: true,
                    stdout: json!({
                        "ok": true,
                        "result": {
                            "environments": [
                                { "id": "env-home-id", "name": "Home-Win32G" },
                                { "id": "env-nl-id", "name": "能良-Win32G" }
                            ]
                        }
                    })
                    .to_string(),
                    stderr: String::new(),
                });
            }
            panic!("unexpected args: {args:?}");
        })
        .unwrap();
        assert!(!unreachable);
        assert_eq!(bots.len(), 3);

        // Fetch items per environment; simulate 能良-Win32G failing while local + Home-Win32G succeed.
        let mut collected = Vec::new();
        let mut saw_error = false;
        for bot in &bots {
            let res = fetch_bot_items_with_runner(bot, |args, _| {
                let env_idx = args.iter().position(|a| a == "--environment").unwrap();
                let env_arg = &args[env_idx + 1];
                if env_arg == "env-nl-id" {
                    return Err(RunError::Timeout);
                }
                if env_arg == "env-home-id" {
                    return Ok(orca_bridge::CommandOutput {
                        success: true,
                        stdout: json!({
                            "ok": true,
                            "result": {
                                "botId": "bot-pd",
                                "botName": "产品经理-乔布斯（24h）",
                                "items": [{ "uid": "u79", "number": 79, "title": "多问卡片", "status": "needs_you", "lastEventId": "e1" }]
                            }
                        })
                        .to_string(),
                        stderr: String::new(),
                    });
                }
                Ok(orca_bridge::CommandOutput {
                    success: true,
                    stdout: json!({ "ok": true, "result": { "botId": "bot-mac", "botName": "Mac研发", "items": [] } }).to_string(),
                    stderr: String::new(),
                })
            });
            match res {
                Ok((items, _)) => collected.extend(items),
                Err(_) => saw_error = true,
            }
        }
        assert!(saw_error);
        assert_eq!(collected.len(), 1);
        assert_eq!(collected[0].number, 79);
        assert_eq!(collected[0].environment.as_deref(), Some("env-home-id"));
        assert_eq!(collected[0].server_name.as_deref(), Some("Home-Win32G"));

        // Fallback enumeration when `bot list` omits `unreachable` and returns only local bots.
        let (fallback_bots, _) = discover_bots_with_runner(&local_ids, |args, _| {
            if args[0] == "environment" {
                return Ok(orca_bridge::CommandOutput {
                    success: true,
                    stdout: json!({ "ok": true, "result": { "environments": [{ "id": "env-home-id", "name": "Home-Win32G" }] } }).to_string(),
                    stderr: String::new(),
                });
            }
            let env_idx = args.iter().position(|a| a == "--environment").unwrap();
            if args[env_idx + 1] == "local" {
                return Ok(orca_bridge::CommandOutput {
                    success: true,
                    stdout: json!({ "ok": true, "result": { "bots": [{ "id": "bot-mac", "name": "Mac研发" }] } }).to_string(),
                    stderr: String::new(),
                });
            }
            Ok(orca_bridge::CommandOutput {
                success: true,
                stdout: json!({ "ok": true, "result": { "bots": [{ "id": "bot-pd", "name": "产品经理-乔布斯（24h）" }] } }).to_string(),
                stderr: String::new(),
            })
        })
        .unwrap();
        assert_eq!(fallback_bots.len(), 2);
        assert_eq!(fallback_bots[1].environment, "env-home-id");
        assert_eq!(fallback_bots[1].server_name.as_deref(), Some("Home-Win32G"));
    }

    #[test]
    fn item_detail_resolves_cached_remote_environment_by_uid() {
        let mut item = sample_item("uid-remote-79", 79, Some("e963"), "e964");
        item.environment = Some("env-home-id".to_owned());
        item.server_name = Some("Home-Win32G".to_owned());
        let items = vec![item];
        assert_eq!(
            resolve_item_detail_environment(None, &items, "uid-remote-79"),
            "env-home-id"
        );
        assert_eq!(
            resolve_item_detail_environment(Some("explicit-env"), &items, "uid-remote-79"),
            "explicit-env"
        );
        assert_eq!(
            resolve_item_detail_environment(None, &items, "uid-unknown"),
            "local"
        );
    }

    #[test]
    #[ignore = "live read-only probe against local and paired Orca runtimes"]
    fn live_readonly_probe_discovers_paired_needs_you() {
        let home = PathBuf::from(std::env::var_os("HOME").expect("HOME required"));
        let exe = resolve_orca_executable(&home).expect("orca executable");
        let local_ids = orca_bridge::read_local_hosted_bot_ids(&home);
        let (bots, unreachable) = discover_bots_with_runner(&local_ids, |args, timeout| {
            run_orca_command(&exe, &home, args, timeout)
        })
        .expect("discover_bots_with_runner should succeed");
        println!(
            "PROBE_BOTS_TOTAL={} UNREACHABLE={} LOCAL_HOSTED={}",
            bots.len(),
            unreachable,
            build_relay_cached_bots(&bots).len()
        );
        assert!(!bots.is_empty(), "expected at least one reachable bot");
        let mut all_items = Vec::new();
        let mut ok_count = 0usize;
        for bot in &bots {
            match fetch_bot_items(&exe, &home, bot) {
                Ok((items, not_found)) => {
                    assert!(
                        !not_found,
                        "bot {} on env {} returned not_found",
                        bot.name, bot.environment
                    );
                    ok_count += 1;
                    println!(
                        "PROBE_BOT name={} env={} server={:?} local_hosted={} items={} not_found={}",
                        bot.name,
                        bot.environment,
                        bot.server_name,
                        bot.is_local_hosted,
                        items.len(),
                        not_found
                    );
                    for item in &items {
                        println!(
                            "  PROBE_ITEM #{} bot={} server={:?} decisions={} title={}",
                            item.number,
                            item.bot_name,
                            item.server_name,
                            item.decisions.len(),
                            item.title
                        );
                    }
                    all_items.extend(items);
                }
                Err(RunError::Timeout) => {
                    println!("PROBE_BOT_TIMEOUT name={} env={}", bot.name, bot.environment);
                }
                Err(RunError::Spawn(msg)) => {
                    println!("PROBE_BOT_ERROR name={} env={} err={msg}", bot.name, bot.environment);
                }
            }
        }
        println!("PROBE_OK_BOTS={ok_count}/{} PROBE_NEEDS_YOU_TOTAL={}", bots.len(), all_items.len());
        assert!(
            bots.iter().any(|b| b.server_name.as_deref() == Some("Home-Win32G")),
            "expected Home-Win32G bots to be discovered"
        );
        assert_eq!(ok_count, bots.len(), "expected all discovered bots to be queryable read-only");
    }
}
