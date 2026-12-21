use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    sync::{Condvar, Mutex, RwLock},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{Emitter, Manager};

use super::orca_bridge::{
    self, is_valid_bot_id, is_valid_bot_item, resolve_orca_executable, run_orca_command, RunError,
};
use super::Result;

const BOT_LIST_TTL: Duration = Duration::from_secs(300);
const PAUSED_BOT_INTERVAL: Duration = Duration::from_secs(300);
const WORKTREE_INTERVAL: Duration = Duration::from_secs(30);
const WORKTREE_CACHE_TTL: Duration = Duration::from_secs(15);
const FAST_ACTIVE_INTERVAL: Duration = Duration::from_secs(10);
const FAST_BACKGROUND_INTERVAL: Duration = Duration::from_secs(15);
const FAST_IDLE_INTERVAL: Duration = Duration::from_secs(60);
const IDLE_THRESHOLD_SECS: i32 = 120;
const TRIGGER_CACHE_FRESH: Duration = Duration::from_secs(5);
const TRIGGER_WAIT_BUDGET: Duration = Duration::from_millis(800);
const CLI_TIMEOUT: Duration = Duration::from_secs(8);
const MAX_CONCURRENT_ITEM_LISTS: usize = 3;
const MAX_SEEN_KEYS: usize = 200;
const MAX_TRAY_ITEMS: usize = 8;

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
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct OrcaNeedsYouItem {
    pub(super) uid: String,
    pub(super) number: u64,
    pub(super) bot_id: String,
    pub(super) bot_name: String,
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
struct CachedBot {
    id: String,
    name: String,
    agent: String,
    paused: bool,
    specialty: String,
    has_home_chat: bool,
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
    paused_fetched_at: HashMap<String, Instant>,
    items_by_bot: HashMap<String, Vec<OrcaNeedsYouItem>>,
    worktrees: HashMap<String, CachedWorktreeState>,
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

fn now_millis() -> i64 {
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

fn parse_bots(stdout: &str, local_hosted_ids: &HashSet<String>) -> Option<Vec<CachedBot>> {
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
        if !is_valid_bot_id(id)
            || name.is_empty()
            || orca_bridge::is_remote_bot_entry(entry)
            || !local_hosted_ids.contains(id)
            || !seen.insert(id.to_owned())
        {
            continue;
        }
        bots.push(CachedBot {
            id: id.to_owned(),
            name: name.to_owned(),
            agent: entry["agent"].as_str().unwrap_or("").trim().to_owned(),
            paused: entry["paused"].as_bool() == Some(true),
            specialty: entry["specialty"].as_str().unwrap_or("").trim().to_owned(),
            has_home_chat: entry["chats"]["home"].as_bool().unwrap_or(false),
        });
    }
    Some(bots)
}

fn parse_decisions(question: &Value) -> Vec<OrcaDecision> {
    let Some(raw_decisions) = question["decisions"].as_array() else {
        return Vec::new();
    };
    raw_decisions
        .iter()
        .filter_map(|entry| {
            let prompt = entry["question"].as_str()?.trim();
            if prompt.is_empty() {
                return None;
            }
            let replies = entry["replies"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter_map(|opt| {
                            let label = opt["label"].as_str()?.trim();
                            if label.is_empty() {
                                return None;
                            }
                            let detail = opt["detail"]
                                .as_str()
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .map(str::to_owned);
                            Some(OrcaDecisionOption {
                                label: label.to_owned(),
                                detail,
                                recommended: opt["recommended"].as_bool() == Some(true),
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();
            Some(OrcaDecision {
                question: prompt.to_owned(),
                replies,
                multi: entry["multi"].as_bool() == Some(true),
            })
        })
        .collect()
}

pub(crate) fn parse_needs_you_items(
    stdout: &str,
    fallback_bot_id: &str,
    fallback_bot_name: &str,
) -> std::result::Result<(Vec<OrcaNeedsYouItem>, bool), ()> {
    let root: Value = serde_json::from_str(stdout).map_err(|_| ())?;
    if root["ok"].as_bool() != Some(true) {
        let code = root["error"]["code"].as_str().unwrap_or("");
        return Ok((Vec::new(), code == "not_found"));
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
        let question = &entry["question"];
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
            question["text"].as_str().unwrap_or("").trim().to_owned()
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
        let decisions = if question.is_object() {
            parse_decisions(question)
        } else {
            Vec::new()
        };
        let dedupe_key = make_dedupe_key(uid, question_event_id.as_deref(), last_event_id);
        items.push(OrcaNeedsYouItem {
            uid: uid.to_owned(),
            number,
            bot_id: item_bot_id.to_owned(),
            bot_name: item_bot_name.to_owned(),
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

fn fetch_bot_items(exe: &Path, home: &Path, bot: &CachedBot) -> std::result::Result<(Vec<OrcaNeedsYouItem>, bool), RunError> {
    let args = vec![
        "bot".to_owned(),
        "item".to_owned(),
        "list".to_owned(),
        "--environment".to_owned(),
        "local".to_owned(),
        "--bot".to_owned(),
        bot.name.clone(),
        "--status".to_owned(),
        "needs-you".to_owned(),
        "--json".to_owned(),
    ];
    let out = run_orca_command(exe, home, &args, CLI_TIMEOUT)?;
    if !out.success {
        let lower = format!("{} {}", out.stdout, out.stderr).to_lowercase();
        let not_found = lower.contains("not_found");
        if not_found {
            return Ok((Vec::new(), true));
        }
        return Err(RunError::Spawn("读取 Orca 待决定列表失败".to_owned()));
    }
    parse_needs_you_items(&out.stdout, &bot.id, &bot.name)
        .map_err(|_| RunError::Spawn("解析 Orca 待决定列表失败".to_owned()))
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
    let title = format!("{} 需要你决定", item.bot_name);
    let body = if item.question_gist.is_empty() {
        format!("#{} {}", item.number, item.title)
    } else {
        format!("#{} {}（{}）", item.number, item.title, item.question_gist)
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
            let wt = cache.worktrees.get(&bot.name);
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

fn tray_menu_signature(snapshot: &OrcaNeedsYouSnapshot) -> String {
    let mut parts = vec![format!("{}:{}", snapshot.running, snapshot.needs_you_count)];
    for item in snapshot.items.iter().take(MAX_TRAY_ITEMS) {
        parts.push(format!("{}:{}:{}", item.bot_id, item.number, item.title));
    }
    parts.join("|")
}

pub(super) fn sync_tray(app: &tauri::AppHandle) {
    let Some(state) = app.try_state::<OrcaMonitorState>() else {
        return;
    };
    let snapshot = state.snapshot.read().map(|s| s.clone()).unwrap_or_default();
    let prefs = state.prefs.read().map(|p| p.clone()).unwrap_or_default();
    let (menu_title, tooltip, rebuild_menu) = {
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
        let sig = tray_menu_signature(&snapshot);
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
        (title_out, tooltip_out, should_rebuild)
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
        if let Ok(menu) = super::build_tray_menu(app, Some(&snapshot)) {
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

    let (need_bots, mut bots, paused_fetched_at, need_worktrees) = {
        let Ok(cache) = state.cache.lock() else {
            return cached_snapshot(app);
        };
        let need_bots = force_bots
            || cache.bots_fetched_at.is_none_or(|t| t.elapsed() >= BOT_LIST_TTL)
            || cache.offline_backoff_secs > 0;
        let need_wt = include_worktrees
            && cache
                .worktrees_fetched_at
                .is_none_or(|t| t.elapsed() >= WORKTREE_CACHE_TTL);
        (
            need_bots,
            cache.bots.clone(),
            cache.paused_fetched_at.clone(),
            need_wt,
        )
    };

    if need_bots {
        let args = vec![
            "bot".to_owned(),
            "list".to_owned(),
            "--environment".to_owned(),
            "local".to_owned(),
            "--json".to_owned(),
        ];
        match run_orca_command(&exe, home, &args, CLI_TIMEOUT) {
            Ok(out) if out.success => {
                let local_hosted_ids = orca_bridge::read_local_hosted_bot_ids(home);
                match parse_bots(&out.stdout, &local_hosted_ids) {
                Some(parsed) => {
                    bots = parsed;
                    if let Ok(mut cache) = state.cache.lock() {
                        cache.bots = bots.clone();
                        cache.bots_fetched_at = Some(Instant::now());
                        cache.offline_backoff_secs = 0;
                        let valid_ids: HashSet<&str> =
                            bots.iter().map(|b| b.id.as_str()).collect();
                        cache
                            .items_by_bot
                            .retain(|id, _| valid_ids.contains(id.as_str()));
                    }
                }
                None => {
                    return mark_offline(app, &state, "Orca Bot 列表响应无效");
                }
            }
            }
            Ok(_) | Err(RunError::Timeout | RunError::Spawn(_)) => {
                return mark_offline(app, &state, "Orca 当前未运行");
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

    let mut fetched_results: Vec<(CachedBot, std::result::Result<(Vec<OrcaNeedsYouItem>, bool), RunError>)> =
        Vec::with_capacity(bots_to_query.len());
    for chunk in bots_to_query.chunks(MAX_CONCURRENT_ITEM_LISTS) {
        thread::scope(|scope| {
            let handles: Vec<_> = chunk
                .iter()
                .map(|bot| {
                    let exe_ref = &exe;
                    let bot_clone = bot.clone();
                    scope.spawn(move || {
                        let res = fetch_bot_items(exe_ref, home, &bot_clone);
                        (bot_clone, res)
                    })
                })
                .collect();
            for handle in handles {
                if let Ok(item) = handle.join() {
                    fetched_results.push(item);
                }
            }
        });
    }

    let mut saw_not_found = false;
    let mut all_failed = !bots_to_query.is_empty();
    for (_, res) in &fetched_results {
        if res.is_ok() {
            all_failed = false;
        }
    }
    if all_failed {
        return mark_offline(app, &state, "无法连接本机 Orca");
    }

    let fetched_worktrees = if need_worktrees {
        let wt_args = vec![
            "worktree".to_owned(),
            "ps".to_owned(),
            "--json".to_owned(),
        ];
        run_orca_command(&exe, home, &wt_args, CLI_TIMEOUT)
            .ok()
            .filter(|out| out.success)
            .and_then(|out| parse_worktrees(&out.stdout))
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
        if let Some(wt) = fetched_worktrees {
            cache.worktrees = wt;
            cache.worktrees_fetched_at = Some(Instant::now());
            cache.worktrees_updated_at = now_millis();
        }
        cache.last_fast_at = Some(Instant::now());
        cache.offline_backoff_secs = 0;
        let snap = build_snapshot(true, true, &cache, None);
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

pub(super) fn cached_relay_snapshot(app: &tauri::AppHandle) -> Option<RelayMonitorSnapshot> {
    let state = app.try_state::<OrcaMonitorState>()?;
    let snap = state.snapshot.read().ok()?;
    if snap.updated_at == 0 {
        return None;
    }
    let home_by_id: HashMap<String, bool> = state
        .cache
        .lock()
        .ok()
        .map(|cache| {
            cache
                .bots
                .iter()
                .map(|bot| (bot.id.clone(), bot.has_home_chat))
                .collect()
        })
        .unwrap_or_default();
    let bots = snap
        .bots
        .iter()
        .map(|bot| RelayCachedBot {
            id: bot.id.clone(),
            name: bot.name.clone(),
            agent: bot.agent.clone(),
            paused: bot.paused,
            specialty: bot.specialty.clone(),
            has_home_chat: home_by_id.get(&bot.id).copied().unwrap_or(false),
        })
        .collect();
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
    let is_fresh = {
        let cache = state.cache.lock().map_err(|_| "监控状态不可用")?;
        let snap = state.snapshot.read().map_err(|_| "监控状态不可用")?;
        snap.running
            && cache
                .last_fast_at
                .is_some_and(|t| t.elapsed() < TRIGGER_CACHE_FRESH)
    };
    let snap = if is_fresh {
        cached_snapshot(app)
    } else {
        refresh_single_flight(app, home, false, false, Some(TRIGGER_WAIT_BUDGET))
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

pub(super) fn item_detail(home: &Path, args: &Value) -> Result<Value> {
    let uid = args["itemUid"].as_str().unwrap_or("").trim();
    if !is_valid_item_uid(uid) {
        return Err("待决定卡片标识无效".into());
    }
    let exe = resolve_orca_executable(home)
        .ok_or("未检测到本机 Orca，请先安装官方 Orca 桌面端。")?;
    // Orca v1.4.314 `bot item show` rejects `--bot`; always query by globally unique uid.
    let cli_args = vec![
        "bot".to_owned(),
        "item".to_owned(),
        "show".to_owned(),
        uid.to_owned(),
        "--environment".to_owned(),
        "local".to_owned(),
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
                    let _ = refresh_single_flight(&app, &home, false, due_wt, None);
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
        let (items, not_found) = parse_needs_you_items(raw, "bot-a", "WAO-研发负责人").unwrap();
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
    fn parse_bots_filters_paired_remote_bots_and_keeps_local_hosted_bots() {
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
                "name": "WAO-研发负责人（24h）",
                "agent": "antigravity",
                "paused": false,
                "specialty": "Home-Win32G",
                "chats": { "home": true }
              },
              {
                "id": "mac-local-1",
                "name": "远端同名",
                "on": "Home-Win32G",
                "paused": false
              }
            ]
          }
        }"#;
        let local_ids: HashSet<String> = ["mac-local-1".to_owned()].into_iter().collect();
        let parsed = parse_bots(raw, &local_ids).unwrap();
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].id, "mac-local-1");
        assert_eq!(parsed[0].name, "Mac 专员");
        assert!(parsed[0].has_home_chat);
    }
}
