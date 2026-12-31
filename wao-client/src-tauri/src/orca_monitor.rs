use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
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

pub(super) const BOT_LIST_TTL: Duration = Duration::from_secs(300);
pub(super) const UNREACHABLE_BOT_LIST_TTL: Duration = Duration::from_secs(300);
const PAUSED_BOT_INTERVAL: Duration = Duration::from_secs(300);
pub(super) const WORKTREE_INTERVAL: Duration = Duration::from_secs(90);
pub(super) const WORKTREE_CACHE_TTL: Duration = Duration::from_secs(45);
pub(super) const FAST_ACTIVE_INTERVAL: Duration = Duration::from_secs(45);
pub(super) const FAST_UNFOCUSED_INTERVAL: Duration = Duration::from_secs(180);
pub(super) const REMOTE_ACTIVE_INTERVAL: Duration = Duration::from_secs(180);
pub(super) const FOCUS_REFRESH_MIN_AGE: Duration = Duration::from_secs(45);
pub(super) const EVENT_REFRESH_DEBOUNCE: Duration = Duration::from_millis(2500);
pub(super) const PENDING_RETURN_TTL: Duration = Duration::from_secs(600);
const EVENT_BOT_LIST_MIN_AGE: Duration = Duration::from_secs(60);
const IDLE_THRESHOLD_SECS: i32 = 120;
const TRIGGER_CACHE_FRESH: Duration = Duration::from_secs(5);
const TRIGGER_WAIT_BUDGET: Duration = Duration::from_millis(1500);
const TRIGGER_COLD_WAIT_BUDGET: Duration = Duration::from_millis(2500);
pub(super) const CLI_TIMEOUT: Duration = Duration::from_secs(6);
pub(super) const REMOTE_CLI_TIMEOUT: Duration = Duration::from_secs(5);
pub(super) const MAX_CONCURRENT_ITEM_LISTS: usize = 3;
pub(crate) const REMOTE_ENV_BACKOFF_SECS: &[u64] = &[60, 120, 300, 600];
const MAX_SEEN_KEYS: usize = 200;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct MonitorActivityState {
    pub(crate) window_visible: bool,
    pub(crate) window_minimized: bool,
    pub(crate) window_focused: bool,
    pub(crate) picker_visible: bool,
    pub(crate) desktop_idle_secs: i32,
    pub(crate) has_needs_you: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct PollSchedule {
    pub(crate) fast_interval: Option<Duration>,
    pub(crate) include_remote_envs: bool,
    pub(crate) include_worktrees: bool,
    pub(crate) loop_sleep: Duration,
}

pub(crate) fn decide_monitor_schedule(activity: MonitorActivityState) -> PollSchedule {
    if activity.desktop_idle_secs == -1 {
        return PollSchedule {
            fast_interval: None,
            include_remote_envs: false,
            include_worktrees: false,
            loop_sleep: Duration::from_secs(15),
        };
    }
    if (!activity.window_visible || activity.window_minimized) && !activity.picker_visible {
        return PollSchedule {
            fast_interval: None,
            include_remote_envs: false,
            include_worktrees: false,
            loop_sleep: Duration::from_secs(30),
        };
    }
    if activity.desktop_idle_secs >= IDLE_THRESHOLD_SECS && !activity.picker_visible {
        return PollSchedule {
            fast_interval: None,
            include_remote_envs: false,
            include_worktrees: false,
            loop_sleep: Duration::from_secs(30),
        };
    }
    if !activity.window_focused && !activity.picker_visible {
        return PollSchedule {
            fast_interval: Some(FAST_UNFOCUSED_INTERVAL),
            include_remote_envs: false,
            include_worktrees: false,
            loop_sleep: Duration::from_secs(15),
        };
    }
    PollSchedule {
        fast_interval: Some(FAST_ACTIVE_INTERVAL),
        include_remote_envs: true,
        include_worktrees: true,
        loop_sleep: Duration::from_secs(10),
    }
}

#[derive(Debug, Clone)]
struct EnvBackoffEntry {
    failures: u32,
    next_retry_at: Instant,
}

#[derive(Debug, Default)]
pub(crate) struct RemoteEnvBackoffTracker {
    entries: HashMap<String, EnvBackoffEntry>,
}

impl RemoteEnvBackoffTracker {
    pub(crate) fn normalize_env_key(env: &str) -> &str {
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
        let idx = (failures as usize - 1).min(REMOTE_ENV_BACKOFF_SECS.len() - 1);
        let delay = Duration::from_secs(REMOTE_ENV_BACKOFF_SECS[idx]);
        self.entries.insert(
            key.to_owned(),
            EnvBackoffEntry {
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

    pub(crate) fn has_backed_off(&self, now: Instant) -> bool {
        self.entries.values().any(|entry| entry.next_retry_at > now)
    }
}

pub(super) struct GroupedFetchOutcome<T> {
    pub(super) results: Vec<(CachedBot, std::result::Result<T, RunError>)>,
    pub(super) failed_remote_envs: HashSet<String>,
    pub(super) skipped_remote_for_idle: bool,
    pub(super) had_backed_off_remote: bool,
    pub(super) queried_remote: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PendingReturnTarget {
    pub(crate) target_env: String,
    pub(crate) bot_id: Option<String>,
    pub(crate) bot_item: Option<u64>,
    pub(crate) recorded_at: Instant,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum FocusRefreshPlan {
    None,
    StandardFast,
    TargetedReturn { target_env: String },
}

#[derive(Debug, Clone, Default)]
struct RefreshOptions {
    force_bots: bool,
    include_worktrees: bool,
    force_worktrees: bool,
    include_remote_envs: bool,
    force_remote: bool,
    target_env: Option<String>,
    is_event_refresh: bool,
}

pub(super) fn bot_matches_target_env(bot: &CachedBot, target_env: &str) -> bool {
    let norm_target = RemoteEnvBackoffTracker::normalize_env_key(target_env);
    let norm_bot = RemoteEnvBackoffTracker::normalize_env_key(&bot.environment);
    if norm_bot.eq_ignore_ascii_case(norm_target) {
        return true;
    }
    if norm_target != "local" {
        return bot
            .server_name
            .as_deref()
            .is_some_and(|s| s.trim().eq_ignore_ascii_case(norm_target));
    }
    false
}

pub(super) fn resolve_target_env_against_bots(raw_env: &str, bots: &[CachedBot]) -> String {
    let norm_target = RemoteEnvBackoffTracker::normalize_env_key(raw_env);
    if norm_target == "local" {
        return "local".to_owned();
    }
    for bot in bots {
        if bot_matches_target_env(bot, norm_target) {
            return RemoteEnvBackoffTracker::normalize_env_key(&bot.environment).to_owned();
        }
    }
    norm_target.to_owned()
}

pub(crate) fn evaluate_focus_refresh(
    wake_requested: bool,
    now: Instant,
    last_fast_at: Option<Instant>,
    pending_return: &mut Option<PendingReturnTarget>,
    last_env_refresh_at: Option<Instant>,
) -> FocusRefreshPlan {
    if pending_return
        .as_ref()
        .is_some_and(|t| now.saturating_duration_since(t.recorded_at) > PENDING_RETURN_TTL)
    {
        *pending_return = None;
    }
    if !wake_requested {
        return FocusRefreshPlan::None;
    }
    if let Some(target) = pending_return.as_ref() {
        let recently_refreshed_after_click = last_env_refresh_at.is_some_and(|at| {
            at >= target.recorded_at && now.saturating_duration_since(at) < EVENT_REFRESH_DEBOUNCE
        });
        if recently_refreshed_after_click {
            return FocusRefreshPlan::None;
        }
        return FocusRefreshPlan::TargetedReturn {
            target_env: target.target_env.clone(),
        };
    }
    if last_fast_at.is_none_or(|at| now.saturating_duration_since(at) >= FOCUS_REFRESH_MIN_AGE) {
        FocusRefreshPlan::StandardFast
    } else {
        FocusRefreshPlan::None
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn should_debounce_event_refresh(
    now: Instant,
    target_env: Option<&str>,
    include_worktrees: bool,
    last_global_event_at: Option<Instant>,
    last_worktrees_at: Option<Instant>,
    last_env_at: Option<Instant>,
    pending_return: Option<&PendingReturnTarget>,
    has_running_snapshot: bool,
) -> bool {
    if !has_running_snapshot {
        return false;
    }
    if let Some(env) = target_env {
        let click_at = pending_return
            .filter(|p| {
                now.saturating_duration_since(p.recorded_at) <= PENDING_RETURN_TTL
                    && p.target_env.eq_ignore_ascii_case(env)
            })
            .map(|p| p.recorded_at);
        if let Some(at) = last_env_at {
            if click_at.is_some_and(|rec| at < rec) {
                return false;
            }
            if now.saturating_duration_since(at) < EVENT_REFRESH_DEBOUNCE {
                return true;
            }
        }
        return false;
    }
    if last_global_event_at
        .is_some_and(|at| now.saturating_duration_since(at) < EVENT_REFRESH_DEBOUNCE)
    {
        if include_worktrees
            && last_worktrees_at
                .is_none_or(|wt| now.saturating_duration_since(wt) >= WORKTREE_CACHE_TTL)
        {
            return false;
        }
        return true;
    }
    false
}

pub(crate) fn reconcile_pending_return(
    pending_return: &mut Option<PendingReturnTarget>,
    snap: &OrcaNeedsYouSnapshot,
    now: Instant,
    targeted_refreshed: bool,
) {
    let Some(target) = pending_return.as_ref() else {
        return;
    };
    if now.saturating_duration_since(target.recorded_at) > PENDING_RETURN_TTL {
        *pending_return = None;
        return;
    }
    if let (Some(bid), Some(num)) = (target.bot_id.as_deref(), target.bot_item) {
        let still_pending = snap
            .items
            .iter()
            .any(|it| it.bot_id == bid && it.number == num);
        if !still_pending || snap.needs_you_count == 0 {
            *pending_return = None;
        }
    } else if targeted_refreshed || snap.needs_you_count == 0 {
        *pending_return = None;
    }
}

pub(super) fn fetch_items_grouped_by_env_for_target<T, F>(
    bots: &[CachedBot],
    target_env: Option<&str>,
    include_remote: bool,
    force_remote: bool,
    backoff: &mut RemoteEnvBackoffTracker,
    now: Instant,
    fetch_one: F,
) -> GroupedFetchOutcome<T>
where
    T: Send,
    F: Fn(&CachedBot, Duration) -> std::result::Result<T, RunError> + Sync,
{
    let mut local_bots: Vec<CachedBot> = Vec::new();
    let mut remote_order: Vec<String> = Vec::new();
    let mut remote_groups: HashMap<String, Vec<CachedBot>> = HashMap::new();
    let mut skipped_remote_for_idle = false;
    let mut had_backed_off_remote = false;

    for bot in bots {
        if let Some(target) = target_env {
            if !bot_matches_target_env(bot, target) {
                continue;
            }
        }
        let env_key = RemoteEnvBackoffTracker::normalize_env_key(&bot.environment);
        if env_key == "local" {
            local_bots.push(bot.clone());
            continue;
        }
        if !include_remote && !force_remote {
            skipped_remote_for_idle = true;
            continue;
        }
        if !force_remote && backoff.should_skip(env_key, now) {
            had_backed_off_remote = true;
            continue;
        }
        if !remote_groups.contains_key(env_key) {
            remote_order.push(env_key.to_owned());
        }
        remote_groups
            .entry(env_key.to_owned())
            .or_default()
            .push(bot.clone());
    }

    enum PoolTask {
        Local(CachedBot),
        RemoteEnv(String, Vec<CachedBot>),
    }

    let mut tasks: Vec<PoolTask> = Vec::with_capacity(local_bots.len() + remote_order.len());
    for bot in local_bots {
        tasks.push(PoolTask::Local(bot));
    }
    let queried_remote = !remote_order.is_empty();
    for env_key in remote_order {
        if let Some(group) = remote_groups.remove(&env_key) {
            tasks.push(PoolTask::RemoteEnv(env_key, group));
        }
    }

    let task_outputs = run_bounded_pool(&tasks, MAX_CONCURRENT_ITEM_LISTS, |task| match task {
        PoolTask::Local(bot) => {
            let res = fetch_one(bot, CLI_TIMEOUT);
            (vec![(bot.clone(), res)], None)
        }
        PoolTask::RemoteEnv(env_key, group) => {
            let mut env_results = Vec::with_capacity(group.len());
            let mut failed = false;
            for bot in group {
                let res = fetch_one(bot, REMOTE_CLI_TIMEOUT);
                let is_err = res.is_err();
                env_results.push((bot.clone(), res));
                if is_err {
                    failed = true;
                    // Short-circuit remaining bots on the same unreachable/timed-out remote host.
                    break;
                }
            }
            (env_results, Some((env_key.clone(), failed)))
        }
    });

    let mut results = Vec::new();
    let mut failed_remote_envs = HashSet::new();
    for (batch, remote_status) in task_outputs {
        results.extend(batch);
        if let Some((env_key, failed)) = remote_status {
            if failed {
                backoff.record_failure(&env_key, now);
                failed_remote_envs.insert(env_key);
            } else {
                backoff.record_success(&env_key);
            }
        }
    }

    GroupedFetchOutcome {
        results,
        failed_remote_envs,
        skipped_remote_for_idle,
        had_backed_off_remote,
        queried_remote,
    }
}

pub(super) fn fetch_items_grouped_by_env<T, F>(
    bots: &[CachedBot],
    include_remote: bool,
    force_remote: bool,
    backoff: &mut RemoteEnvBackoffTracker,
    now: Instant,
    fetch_one: F,
) -> GroupedFetchOutcome<T>
where
    T: Send,
    F: Fn(&CachedBot, Duration) -> std::result::Result<T, RunError> + Sync,
{
    fetch_items_grouped_by_env_for_target(
        bots,
        None,
        include_remote,
        force_remote,
        backoff,
        now,
        fetch_one,
    )
}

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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) host_name: Option<String>,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) host_name: Option<String>,
    pub(super) agent: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) model: Option<String>,
    pub(super) paused: bool,
    pub(super) specialty: String,
    pub(super) needs_you_count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) worker_count: Option<usize>,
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
    pub(super) model: Option<String>,
    pub(super) paused: bool,
    pub(super) specialty: String,
    pub(super) has_home_chat: bool,
}

#[derive(Debug, Clone)]
struct ParsedBotList {
    bots: Vec<CachedBot>,
    has_unreachable: bool,
    has_unreachable_field: bool,
    unreachable_names: Vec<String>,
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
    worker_count: usize,
    model: Option<String>,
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
    last_remote_at: Option<Instant>,
    last_global_event_at: Option<Instant>,
    last_env_refresh_at: HashMap<String, Instant>,
    pending_return: Option<PendingReturnTarget>,
    env_backoff: RemoteEnvBackoffTracker,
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
    loop_wake: (Mutex<bool>, Condvar),
    wake_refresh_requested: AtomicBool,
}

impl Default for OrcaMonitorState {
    fn default() -> Self {
        Self {
            snapshot: RwLock::new(OrcaNeedsYouSnapshot::default()),
            prefs: RwLock::new(OrcaMonitorPrefs::default()),
            cache: Mutex::new(MonitorCache::default()),
            flight: Mutex::new(FlightState::default()),
            flight_cv: Condvar::new(),
            loop_wake: (Mutex::new(false), Condvar::new()),
            wake_refresh_requested: AtomicBool::new(false),
        }
    }
}

fn signal_loop_wake(state: &OrcaMonitorState, request_refresh: bool) {
    if request_refresh {
        state.wake_refresh_requested.store(true, Ordering::Release);
    }
    let (lock, cv) = &state.loop_wake;
    if let Ok(mut pending) = lock.lock() {
        *pending = true;
        cv.notify_all();
    }
}

fn wait_loop_wake(state: &OrcaMonitorState, timeout: Duration) -> bool {
    let (lock, cv) = &state.loop_wake;
    let Ok(mut pending) = lock.lock() else {
        thread::sleep(timeout);
        return false;
    };
    if *pending {
        *pending = false;
        return true;
    }
    match cv.wait_timeout(pending, timeout) {
        Ok((mut guard, _)) => {
            let woken = *guard;
            *guard = false;
            woken
        }
        Err(_) => false,
    }
}

pub(super) fn notify_window_activity(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<OrcaMonitorState>() {
        signal_loop_wake(&state, true);
    }
}

pub(super) fn notify_system_wake(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<OrcaMonitorState>() {
        signal_loop_wake(&state, true);
    }
}

pub(super) fn record_pending_return(
    app: &tauri::AppHandle,
    environment: Option<&str>,
    bot_id: Option<&str>,
    bot_item: Option<u64>,
) {
    let Some(state) = app.try_state::<OrcaMonitorState>() else {
        return;
    };
    let Ok(mut cache) = state.cache.lock() else {
        return;
    };
    let raw_env = environment
        .map(str::trim)
        .filter(|s| !s.is_empty() && orca_bridge::is_valid_environment(s));
    let target_env = if let Some(env) = raw_env {
        resolve_target_env_against_bots(env, &cache.bots)
    } else if let Some(bid) = bot_id.map(str::trim).filter(|s| !s.is_empty()) {
        cache
            .bots
            .iter()
            .find(|b| b.id == bid)
            .map(|b| RemoteEnvBackoffTracker::normalize_env_key(&b.environment).to_owned())
            .unwrap_or_else(|| "local".to_owned())
    } else {
        "local".to_owned()
    };
    cache.pending_return = Some(PendingReturnTarget {
        target_env,
        bot_id: bot_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned),
        bot_item,
        recorded_at: Instant::now(),
    });
}

pub(super) fn should_skip_remote_env(app: &tauri::AppHandle, env: &str) -> bool {
    app.try_state::<OrcaMonitorState>()
        .and_then(|state| state.cache.lock().ok().map(|c| c.env_backoff.should_skip(env, Instant::now())))
        .unwrap_or(false)
}

pub(super) fn record_remote_env_failure(app: &tauri::AppHandle, env: &str) {
    if let Some(state) = app.try_state::<OrcaMonitorState>() {
        if let Ok(mut cache) = state.cache.lock() {
            cache.env_backoff.record_failure(env, Instant::now());
        }
    }
}

pub(super) fn record_remote_env_success(app: &tauri::AppHandle, env: &str) {
    if let Some(state) = app.try_state::<OrcaMonitorState>() {
        if let Ok(mut cache) = state.cache.lock() {
            cache.env_backoff.record_success(env);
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

fn extract_bot_model(entry: &Value) -> Option<String> {
    entry["model"]
        .as_str()
        .or_else(|| entry["defaultModel"].as_str())
        .or_else(|| entry["config"]["model"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(48).collect())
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
    let unreachable_names: Vec<String> = result["unreachable"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|v| {
                    v.as_str()
                        .or_else(|| v["name"].as_str())
                        .or_else(|| v["id"].as_str())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_owned)
                })
                .collect()
        })
        .unwrap_or_default();
    let has_unreachable = !unreachable_names.is_empty();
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
            model: extract_bot_model(entry),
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
        unreachable_names,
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
            model: extract_bot_model(entry),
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
    let mut backoff = RemoteEnvBackoffTracker::default();
    discover_bots_with_backoff(local_hosted_ids, true, &mut backoff, Instant::now(), run_cli)
}

pub(super) fn discover_bots_with_backoff<F>(
    local_hosted_ids: &HashSet<String>,
    force_remote: bool,
    backoff: &mut RemoteEnvBackoffTracker,
    now: Instant,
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
    let mut has_unreachable = parsed.has_unreachable;
    for raw_unreach in &parsed.unreachable_names {
        let lower = raw_unreach.to_ascii_lowercase();
        let matched = saved_envs.iter().find(|env| {
            env.id.eq_ignore_ascii_case(&lower) || env.name.eq_ignore_ascii_case(&lower)
        });
        if let Some(env) = matched {
            backoff.record_failure(&env.id, now);
        } else {
            backoff.record_failure(raw_unreach, now);
        }
    }

    let has_remote = parsed.bots.iter().any(|b| b.server_name.is_some());

    // 兼容未在 local `bot list` 中自动聚合远端配对服务器的 Orca CLI。
    if !parsed.has_unreachable_field && !has_remote && !saved_envs.is_empty() {
        let mut seen_ids: HashSet<String> = parsed.bots.iter().map(|b| b.id.clone()).collect();
        let probe_envs: Vec<SavedEnvironment> = saved_envs
            .iter()
            .filter(|env| {
                if force_remote || !backoff.should_skip(&env.id, now) {
                    true
                } else {
                    has_unreachable = true;
                    false
                }
            })
            .cloned()
            .collect();
        let results = run_bounded_pool(&probe_envs, MAX_CONCURRENT_ITEM_LISTS, |env| {
            let args = vec![
                "bot".to_owned(),
                "list".to_owned(),
                "--environment".to_owned(),
                env.id.clone(),
                "--json".to_owned(),
            ];
            (env.clone(), run_cli(&args, REMOTE_CLI_TIMEOUT))
        });
        for (env, res) in results {
            match res {
                Ok(env_out) if env_out.success => {
                    if let Some(env_bots) = parse_environment_bots(&env_out.stdout, &env) {
                        backoff.record_success(&env.id);
                        for bot in env_bots {
                            if seen_ids.insert(bot.id.clone()) {
                                parsed.bots.push(bot);
                            }
                        }
                    } else {
                        backoff.record_failure(&env.id, now);
                        has_unreachable = true;
                    }
                }
                _ => {
                    backoff.record_failure(&env.id, now);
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
            host_name: stored_server.clone(),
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
        let mut active_worker_ids = HashSet::new();
        let mut wt_model: Option<String> = None;
        if let Some(arr) = agents {
            for (idx, a) in arr.iter().enumerate() {
                if wt_model.is_none() {
                    wt_model = a["model"]
                        .as_str()
                        .or_else(|| a["agentType"].as_str())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(|s| s.chars().take(48).collect());
                }
                let active = matches!(
                    a["state"].as_str(),
                    Some("working" | "running" | "thinking")
                ) || matches!(
                    a["mainAgent"]["state"].as_str(),
                    Some("working" | "running" | "thinking")
                );
                if active {
                    let wid = a["orcaSessionId"]
                        .as_str()
                        .or_else(|| a["paneKey"].as_str())
                        .or_else(|| a["address"].as_str())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_owned)
                        .unwrap_or_else(|| format!("wt-{idx}"));
                    active_worker_ids.insert(wid);
                }
            }
        }
        let any_working = wt["sidebarStatus"].as_str() == Some("working")
            || wt["status"].as_str() == Some("working")
            || !active_worker_ids.is_empty();
        let wt_worker_count = if !active_worker_ids.is_empty() {
            active_worker_ids.len()
        } else if any_working {
            1
        } else {
            0
        };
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
        entry.worker_count = entry.worker_count.saturating_add(wt_worker_count);
        if entry.model.is_none() && wt_model.is_some() {
            entry.model = wt_model;
        }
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

fn fetch_bot_items_with_runner_timeout<F>(
    bot: &CachedBot,
    timeout: Duration,
    run_cli: F,
) -> std::result::Result<(Vec<OrcaNeedsYouItem>, bool), RunError>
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
        "--status".to_owned(),
        "needs-you".to_owned(),
        "--json".to_owned(),
    ];
    let out = run_cli(&args, timeout)?;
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

#[cfg(test)]
fn fetch_bot_items_with_runner<F>(
    bot: &CachedBot,
    run_cli: F,
) -> std::result::Result<(Vec<OrcaNeedsYouItem>, bool), RunError>
where
    F: Fn(&[String], Duration) -> std::result::Result<CommandOutput, RunError>,
{
    fetch_bot_items_with_runner_timeout(bot, CLI_TIMEOUT, run_cli)
}

fn fetch_bot_items_with_timeout(
    exe: &Path,
    home: &Path,
    bot: &CachedBot,
    timeout: Duration,
) -> std::result::Result<(Vec<OrcaNeedsYouItem>, bool), RunError> {
    fetch_bot_items_with_runner_timeout(bot, timeout, |args, t| {
        run_orca_command(exe, home, args, t)
    })
}

#[cfg(test)]
fn fetch_bot_items(
    exe: &Path,
    home: &Path,
    bot: &CachedBot,
) -> std::result::Result<(Vec<OrcaNeedsYouItem>, bool), RunError> {
    fetch_bot_items_with_timeout(exe, home, bot, CLI_TIMEOUT)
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
                host_name: bot.server_name.clone(),
                agent: bot.agent.clone(),
                model: bot
                    .model
                    .clone()
                    .or_else(|| wt.and_then(|w| w.model.clone()))
                    .or_else(|| (!bot.agent.is_empty()).then(|| bot.agent.clone())),
                paused: bot.paused,
                specialty: bot.specialty.clone(),
                needs_you_count: counts.get(bot.id.as_str()).copied().unwrap_or(0),
                worker_count: running.then(|| wt.map(|w| w.worker_count).unwrap_or(0)),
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

pub(crate) fn should_sync_tray_on_publish(changed: bool, has_signature: bool) -> bool {
    changed || !has_signature
}

pub(crate) fn should_sync_tray_on_base_update(
    prev_title: &str,
    prev_menu_title: &str,
    next_title: &str,
    next_menu_title: &str,
    has_signature: bool,
) -> bool {
    !has_signature || prev_title != next_title || prev_menu_title != next_menu_title
}

pub(super) fn update_tray_base(app: &tauri::AppHandle, title: &str, menu_title: &str) {
    let mut should_sync = true;
    if let Some(state) = app.try_state::<OrcaMonitorState>() {
        if let Ok(mut cache) = state.cache.lock() {
            should_sync = should_sync_tray_on_base_update(
                &cache.tray_base.title,
                &cache.tray_base.menu_title,
                title,
                menu_title,
                !cache.last_tray_signature.is_empty(),
            );
            cache.tray_base = TrayBaseState {
                title: title.to_owned(),
                menu_title: menu_title.to_owned(),
            };
        }
    }
    if should_sync {
        sync_tray(app);
    }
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
    opts: RefreshOptions,
) -> OrcaNeedsYouSnapshot {
    let state = app.state::<OrcaMonitorState>();
    ensure_paths_loaded(app, &state);
    let prefs = state.prefs.read().map(|p| p.clone()).unwrap_or_default();
    let now = Instant::now();

    let Some(exe) = resolve_orca_executable(home) else {
        let snap = OrcaNeedsYouSnapshot {
            installed: false,
            running: false,
            updated_at: now_millis(),
            error: Some("未检测到本机 Orca".to_owned()),
            ..Default::default()
        };
        if let Ok(mut cache) = state.cache.lock() {
            cache.last_fast_at = Some(now);
            cache.offline_backoff_secs = next_offline_backoff(cache.offline_backoff_secs);
            cache.next_poll_at = Some(now + Duration::from_secs(cache.offline_backoff_secs));
        }
        publish_snapshot(app, &state, snap.clone());
        return snap;
    };

    let (
        need_bots,
        mut bots,
        mut has_unreachable_servers,
        paused_fetched_at,
        need_worktrees,
        remote_due,
        mut backoff_snapshot,
        resolved_target_env,
    ) = {
        let Ok(cache) = state.cache.lock() else {
            return cached_snapshot(app);
        };
        let resolved_target = opts
            .target_env
            .as_deref()
            .map(|t| resolve_target_env_against_bots(t, &cache.bots));
        let bot_ttl = if cache.has_unreachable_servers {
            UNREACHABLE_BOT_LIST_TTL
        } else {
            BOT_LIST_TTL
        };
        let missing_target_bot = resolved_target
            .as_deref()
            .is_some_and(|target| !cache.bots.iter().any(|b| bot_matches_target_env(b, target)));
        let need_bots = if resolved_target.is_some() {
            cache.bots.is_empty() || cache.offline_backoff_secs > 0 || missing_target_bot
        } else {
            opts.force_bots
                || cache.bots_fetched_at.is_none_or(|t| t.elapsed() >= bot_ttl)
                || cache.offline_backoff_secs > 0
        };
        let need_wt = opts.include_worktrees
            && (opts.force_worktrees
                || cache
                    .worktrees_fetched_at
                    .is_none_or(|t| t.elapsed() >= WORKTREE_CACHE_TTL));
        let remote_due = opts.force_remote
            || opts.force_bots
            || resolved_target.is_some()
            || (opts.include_remote_envs
                && cache
                    .last_remote_at
                    .is_none_or(|t| t.elapsed() >= REMOTE_ACTIVE_INTERVAL));
        let mut backoff_copy = RemoteEnvBackoffTracker::default();
        for (k, v) in &cache.env_backoff.entries {
            if v.next_retry_at > now {
                backoff_copy.entries.insert(k.clone(), v.clone());
            }
        }
        (
            need_bots,
            cache.bots.clone(),
            cache.has_unreachable_servers,
            cache.paused_fetched_at.clone(),
            need_wt,
            remote_due,
            backoff_copy,
            resolved_target,
        )
    };

    if need_bots {
        let local_hosted_ids = orca_bridge::read_local_hosted_bot_ids(home);
        match discover_bots_with_backoff(
            &local_hosted_ids,
            opts.force_remote || opts.force_bots,
            &mut backoff_snapshot,
            now,
            |args, timeout| run_orca_command(&exe, home, args, timeout),
        ) {
            Ok((parsed, unreachable)) => {
                bots = parsed;
                has_unreachable_servers = unreachable;
                if let Ok(mut cache) = state.cache.lock() {
                    cache.bots = bots.clone();
                    cache.bots_fetched_at = Some(now);
                    cache.has_unreachable_servers = unreachable;
                    cache.offline_backoff_secs = 0;
                    cache.env_backoff = RemoteEnvBackoffTracker {
                        entries: backoff_snapshot.entries.clone(),
                    };
                    let valid_ids: HashSet<&str> = bots.iter().map(|b| b.id.as_str()).collect();
                    cache
                        .items_by_bot
                        .retain(|id, _| valid_ids.contains(id.as_str()));
                }
            }
            Err(message) => {
                if resolved_target_env.as_deref().is_some_and(|t| t != "local") && !bots.is_empty() {
                    return cached_snapshot(app);
                }
                return mark_offline(app, &state, &message);
            }
        }
    }

    let final_target_env = resolved_target_env
        .as_deref()
        .map(|t| resolve_target_env_against_bots(t, &bots));
    let targeted_remote = final_target_env.as_deref().is_some_and(|t| t != "local");

    let bots_to_query: Vec<CachedBot> = bots
        .iter()
        .filter(|bot| {
            if final_target_env.is_some() {
                return true;
            }
            if !bot.paused || opts.force_bots {
                return true;
            }
            paused_fetched_at
                .get(&bot.id)
                .is_none_or(|t| t.elapsed() >= PAUSED_BOT_INTERVAL)
        })
        .cloned()
        .collect();

    let grouped = fetch_items_grouped_by_env_for_target(
        &bots_to_query,
        final_target_env.as_deref(),
        remote_due,
        opts.force_remote || final_target_env.is_some(),
        &mut backoff_snapshot,
        now,
        |bot, timeout| fetch_bot_items_with_timeout(&exe, home, bot, timeout),
    );

    let mut saw_not_found = false;
    let mut local_bots_total = 0usize;
    let mut local_bots_failed = 0usize;
    let mut any_ok = false;
    let mut any_failed = false;
    let mut queried_envs: HashSet<String> = HashSet::new();
    for (bot, res) in &grouped.results {
        queried_envs.insert(RemoteEnvBackoffTracker::normalize_env_key(&bot.environment).to_owned());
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
    if !targeted_remote
        && !grouped.results.is_empty()
        && ((local_bots_total > 0 && local_bots_failed == local_bots_total)
            || (!need_bots && !any_ok))
    {
        return mark_offline(app, &state, "无法连接本机 Orca");
    }
    let has_remote_backoff = backoff_snapshot.has_backed_off(now);
    let partial_error = if any_failed || grouped.had_backed_off_remote || has_remote_backoff || has_unreachable_servers {
        has_unreachable_servers = true;
        Some("部分配对服务器暂时不可达".to_owned())
    } else {
        None
    };

    let fetched_worktrees = if need_worktrees {
        let mut envs: Vec<String> = Vec::new();
        for bot in &bots {
            if let Some(target) = final_target_env.as_deref() {
                if !bot_matches_target_env(bot, target) {
                    continue;
                }
            }
            let env_sel = RemoteEnvBackoffTracker::normalize_env_key(&bot.environment);
            if env_sel != "local" {
                if !remote_due && !opts.force_remote && final_target_env.is_none() {
                    continue;
                }
                if grouped.failed_remote_envs.contains(env_sel)
                    || (!opts.force_remote
                        && final_target_env.is_none()
                        && backoff_snapshot.should_skip(env_sel, now))
                {
                    continue;
                }
            }
            if !envs.iter().any(|e| e == env_sel) {
                envs.push(env_sel.to_owned());
            }
        }
        if envs.is_empty() && final_target_env.is_none() {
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
            let timeout = if env_sel == "local" {
                CLI_TIMEOUT
            } else {
                REMOTE_CLI_TIMEOUT
            };
            let outcome = run_orca_command(&exe, home, &wt_args, timeout);
            let parsed = outcome
                .ok()
                .filter(|out| out.success)
                .and_then(|out| parse_worktrees(&out.stdout));
            (env_sel.clone(), parsed)
        });
        let mut merged: HashMap<(String, String), CachedWorktreeState> = HashMap::new();
        for (env_sel, parsed) in wt_results {
            if let Some(map) = parsed {
                if env_sel != "local" {
                    backoff_snapshot.record_success(&env_sel);
                }
                for (bot_name, st) in map {
                    merged.insert((env_sel.clone(), bot_name), st);
                }
            } else if env_sel != "local" {
                backoff_snapshot.record_failure(&env_sel, now);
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
        for (bot, res) in grouped.results {
            if let Ok((items, not_found)) = res {
                if not_found {
                    saw_not_found = true;
                    cache.items_by_bot.remove(&bot.id);
                } else {
                    cache.items_by_bot.insert(bot.id.clone(), items);
                    if bot.paused {
                        cache.paused_fetched_at.insert(bot.id, now);
                    }
                }
            }
        }
        if saw_not_found {
            cache.bots_fetched_at = None;
        }
        cache.has_unreachable_servers = has_unreachable_servers;
        cache.env_backoff = backoff_snapshot;
        for env_key in queried_envs {
            cache.last_env_refresh_at.insert(env_key, now);
        }
        if let Some(target) = final_target_env.as_deref() {
            cache.last_env_refresh_at.insert(target.to_owned(), now);
            if target == "local" {
                cache.last_fast_at = Some(now);
            }
        } else {
            if grouped.queried_remote {
                cache.last_remote_at = Some(now);
            }
            cache.last_fast_at = Some(now);
            if opts.is_event_refresh {
                cache.last_global_event_at = Some(now);
            }
        }
        if let Some(wt) = fetched_worktrees {
            for (k, v) in wt {
                cache.worktrees.insert(k, v);
            }
            cache.worktrees_fetched_at = Some(now);
            cache.worktrees_updated_at = now_millis();
        }
        cache.offline_backoff_secs = 0;
        let snap = build_snapshot(true, true, &cache, partial_error);
        reconcile_pending_return(
            &mut cache.pending_return,
            &snap,
            now,
            final_target_env.is_some(),
        );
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
    super::orca_handoff_tracker::on_monitor_snapshot(app, home, &snapshot);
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
    let has_sig = state
        .cache
        .lock()
        .ok()
        .is_some_and(|c| !c.last_tray_signature.is_empty());
    if should_sync_tray_on_publish(changed, has_sig) {
        sync_tray(app);
    }
    if changed {
        let _ = app.emit("orca-needs-you-updated", &next);
    }
}

struct FlightResetGuard<'a> {
    state: &'a OrcaMonitorState,
}

impl Drop for FlightResetGuard<'_> {
    fn drop(&mut self) {
        let mut flight = match self.state.flight.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        flight.in_flight = false;
        self.state.flight_cv.notify_all();
    }
}

/// Single-flight refresh: concurrent callers wait for the active poll instead of spawning extra CLIs.
/// When `wait_budget` is `Some`, returns cached snapshot if the active refresh exceeds the budget.
fn refresh_single_flight(
    app: &tauri::AppHandle,
    home: &Path,
    opts: RefreshOptions,
    wait_budget: Option<Duration>,
) -> OrcaNeedsYouSnapshot {
    let state = app.state::<OrcaMonitorState>();
    let target_gen = {
        let mut flight = match state.flight.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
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
                        let (next_guard, _) = match state.flight_cv.wait_timeout(flight, remain) {
                            Ok(res) => res,
                            Err(poisoned) => poisoned.into_inner(),
                        };
                        flight = next_guard;
                    }
                    None => {
                        flight = match state.flight_cv.wait(flight) {
                            Ok(g) => g,
                            Err(poisoned) => poisoned.into_inner(),
                        };
                    }
                }
            }
            return cached_snapshot(app);
        }
        flight.in_flight = true;
        flight.generation += 1;
        flight.generation
    };

    if let Some(budget) = wait_budget {
        let app_clone = app.clone();
        let home_clone = home.to_path_buf();
        let spawn_res = thread::Builder::new()
            .name("wao-orca-refresh".into())
            .spawn(move || {
                let state = app_clone.state::<OrcaMonitorState>();
                let _reset = FlightResetGuard { state: &state };
                let _ = refresh_inner(&app_clone, &home_clone, opts);
            });
        if spawn_res.is_err() {
            let _reset = FlightResetGuard { state: &state };
            return cached_snapshot(app);
        }
        let mut flight = match state.flight.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        let end = Instant::now() + budget;
        while flight.in_flight && flight.generation == target_gen {
            let remain = end.saturating_duration_since(Instant::now());
            if remain.is_zero() {
                break;
            }
            let (next_guard, _) = match state.flight_cv.wait_timeout(flight, remain) {
                Ok(res) => res,
                Err(poisoned) => poisoned.into_inner(),
            };
            flight = next_guard;
        }
        return cached_snapshot(app);
    }

    let _reset = FlightResetGuard { state: &state };
    refresh_inner(app, home, opts)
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
    let force_refresh = args["forceRefresh"].as_bool() == Some(true);
    let force_remote = args["forceRemote"].as_bool() == Some(true) || force_refresh;
    let force_bots_arg = args["forceBots"].as_bool() == Some(true);
    let include_worktrees = args["includeWorktrees"].as_bool() == Some(true);
    let raw_target_env = args["targetEnv"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty() && orca_bridge::is_valid_environment(s));
    let now = Instant::now();
    let has_running = state
        .snapshot
        .read()
        .ok()
        .is_some_and(|s| s.running && s.updated_at > 0);

    let (resolved_target_env, debounced, worktrees_fresh, bots_stale_for_event) = {
        let Ok(cache) = state.cache.lock() else {
            return Ok(serde_json::to_value(cached_snapshot(app))?);
        };
        let resolved_target = raw_target_env.map(|env| resolve_target_env_against_bots(env, &cache.bots));
        let last_env_at = resolved_target
            .as_deref()
            .and_then(|env| cache.last_env_refresh_at.get(env).copied());
        let debounced = (force_refresh || force_remote || resolved_target.is_some())
            && should_debounce_event_refresh(
                now,
                resolved_target.as_deref(),
                include_worktrees,
                cache.last_global_event_at,
                cache.worktrees_fetched_at,
                last_env_at,
                cache.pending_return.as_ref(),
                has_running,
            );
        let wt_fresh = cache
            .worktrees_fetched_at
            .is_some_and(|t| now.saturating_duration_since(t) < WORKTREE_CACHE_TTL);
        let bots_stale = cache.bots.is_empty()
            || cache.has_unreachable_servers
            || cache
                .bots_fetched_at
                .is_none_or(|t| now.saturating_duration_since(t) >= EVENT_BOT_LIST_MIN_AGE);
        (resolved_target, debounced, wt_fresh, bots_stale)
    };

    let snap = if debounced {
        cached_snapshot(app)
    } else if force_refresh || force_remote || resolved_target_env.is_some() {
        let is_targeted = resolved_target_env.is_some();
        refresh_single_flight(
            app,
            home,
            RefreshOptions {
                force_bots: !is_targeted && (force_bots_arg || bots_stale_for_event),
                include_worktrees,
                force_worktrees: include_worktrees,
                include_remote_envs: force_remote || is_targeted,
                force_remote: force_remote || is_targeted,
                target_env: resolved_target_env,
                is_event_refresh: true,
            },
            None,
        )
    } else if include_worktrees && !worktrees_fresh {
        refresh_single_flight(
            app,
            home,
            RefreshOptions {
                force_bots: false,
                include_worktrees: true,
                force_worktrees: false,
                include_remote_envs: false,
                force_remote: false,
                target_env: None,
                is_event_refresh: false,
            },
            None,
        )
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
        refresh_single_flight(
            app,
            home,
            RefreshOptions {
                force_bots,
                include_worktrees: false,
                force_worktrees: false,
                include_remote_envs: true,
                force_remote: force_bots,
                target_env: None,
                is_event_refresh: true,
            },
            Some(wait_budget),
        )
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
            orca_bridge::open_bot_item_in_env(
                app,
                &item.bot_id,
                Some(item.number),
                item.environment.as_deref(),
            )?;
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
    let mut reenabled = false;
    let current = {
        let mut p = state.prefs.write().map_err(|_| "偏好状态不可用")?;
        if let Some(v) = args.get("enabled").and_then(Value::as_bool) {
            if !p.enabled && v {
                reenabled = true;
            }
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
        if reenabled {
            signal_loop_wake(&state, true);
        }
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
                    let _ = wait_loop_wake(&state, Duration::from_secs(30));
                    continue;
                }

                let idle = desktop_idle_seconds();
                let main_win = app.get_webview_window("main");
                let window_visible = main_win
                    .as_ref()
                    .and_then(|w| w.is_visible().ok())
                    .unwrap_or(false);
                let window_minimized = main_win
                    .as_ref()
                    .and_then(|w| w.is_minimized().ok())
                    .unwrap_or(false);
                let window_focused = main_win
                    .as_ref()
                    .and_then(|w| w.is_focused().ok())
                    .unwrap_or(false);
                let picker_visible = super::orca_picker::is_visible(&app);
                let has_needs_you = state
                    .snapshot
                    .read()
                    .is_ok_and(|s| s.needs_you_count > 0);

                let schedule = decide_monitor_schedule(MonitorActivityState {
                    window_visible,
                    window_minimized,
                    window_focused,
                    picker_visible,
                    desktop_idle_secs: idle,
                    has_needs_you,
                });

                if idle == -1 {
                    was_locked = true;
                    let _ = wait_loop_wake(&state, schedule.loop_sleep);
                    continue;
                }
                let wake_from_lock = was_locked;
                was_locked = false;
                let wake_requested = state.wake_refresh_requested.swap(false, Ordering::AcqRel);

                let Some(fast_interval) = schedule.fast_interval else {
                    let _ = wait_loop_wake(&state, schedule.loop_sleep);
                    continue;
                };

                let refresh_opts = {
                    let Ok(mut cache) = state.cache.lock() else {
                        let _ = wait_loop_wake(&state, Duration::from_secs(15));
                        continue;
                    };
                    let now = Instant::now();
                    let pending_env_at = cache
                        .pending_return
                        .as_ref()
                        .and_then(|p| cache.last_env_refresh_at.get(&p.target_env).copied());
                    let focus_plan = evaluate_focus_refresh(
                        wake_requested,
                        now,
                        cache.last_fast_at,
                        &mut cache.pending_return,
                        pending_env_at,
                    );
                    if let FocusRefreshPlan::TargetedReturn { target_env } = focus_plan {
                        Some(RefreshOptions {
                            force_bots: false,
                            include_worktrees: false,
                            force_worktrees: false,
                            include_remote_envs: true,
                            force_remote: true,
                            target_env: Some(target_env),
                            is_event_refresh: true,
                        })
                    } else if !wake_from_lock && cache.offline_backoff_secs > 0 {
                        let due = cache.next_poll_at.is_none_or(|at| now >= at);
                        due.then_some(RefreshOptions {
                            force_bots: false,
                            include_worktrees: schedule.include_worktrees,
                            force_worktrees: false,
                            include_remote_envs: schedule.include_remote_envs,
                            force_remote: false,
                            target_env: None,
                            is_event_refresh: false,
                        })
                    } else {
                        let focus_refresh_due = matches!(focus_plan, FocusRefreshPlan::StandardFast);
                        let fast = wake_from_lock
                            || focus_refresh_due
                            || cache
                                .last_fast_at
                                .is_none_or(|at| at.elapsed() >= fast_interval);
                        let wt = schedule.include_worktrees
                            && (wake_from_lock
                                || cache
                                    .worktrees_fetched_at
                                    .is_none_or(|at| at.elapsed() >= WORKTREE_INTERVAL));
                        let remote = schedule.include_remote_envs
                            && (wake_from_lock
                                || cache
                                    .last_remote_at
                                    .is_none_or(|at| at.elapsed() >= REMOTE_ACTIVE_INTERVAL));
                        fast.then_some(RefreshOptions {
                            force_bots: wake_from_lock,
                            include_worktrees: wt,
                            force_worktrees: false,
                            include_remote_envs: remote,
                            force_remote: wake_from_lock,
                            target_env: None,
                            is_event_refresh: false,
                        })
                    }
                };

                if let Some(opts) = refresh_opts {
                    let _ = refresh_single_flight(&app, &home, opts, None);
                }
                let _ = wait_loop_wake(&state, schedule.loop_sleep);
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
            host_name: None,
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

    #[test]
    fn decide_monitor_schedule_pauses_hidden_and_scopes_unfocused_to_local() {
        let locked = decide_monitor_schedule(MonitorActivityState {
            window_visible: true,
            window_minimized: false,
            window_focused: true,
            picker_visible: false,
            has_needs_you: false,
            desktop_idle_secs: -1,
        });
        assert_eq!(locked.fast_interval, None);
        assert!(!locked.include_remote_envs);
        assert!(!locked.include_worktrees);

        let hidden = decide_monitor_schedule(MonitorActivityState {
            window_visible: false,
            window_minimized: false,
            window_focused: false,
            picker_visible: false,
            has_needs_you: false,
            desktop_idle_secs: 5,
        });
        assert_eq!(hidden.fast_interval, None);
        assert!(!hidden.include_remote_envs);
        assert!(!hidden.include_worktrees);
        assert_eq!(hidden.loop_sleep, Duration::from_secs(30));

        let minimized = decide_monitor_schedule(MonitorActivityState {
            window_visible: true,
            window_minimized: true,
            window_focused: false,
            picker_visible: false,
            has_needs_you: false,
            desktop_idle_secs: 5,
        });
        assert_eq!(minimized.fast_interval, None);
        assert!(!minimized.include_remote_envs);

        let unfocused = decide_monitor_schedule(MonitorActivityState {
            window_visible: true,
            window_minimized: false,
            window_focused: false,
            picker_visible: false,
            has_needs_you: false,
            desktop_idle_secs: 5,
        });
        assert_eq!(unfocused.fast_interval, Some(FAST_UNFOCUSED_INTERVAL));
        assert!(!unfocused.include_remote_envs);
        assert!(!unfocused.include_worktrees);

        let active = decide_monitor_schedule(MonitorActivityState {
            window_visible: true,
            window_minimized: false,
            window_focused: true,
            picker_visible: false,
            has_needs_you: false,
            desktop_idle_secs: 5,
        });
        assert_eq!(active.fast_interval, Some(FAST_ACTIVE_INTERVAL));
        assert!(active.include_remote_envs);
        assert!(active.include_worktrees);

        let picker_open = decide_monitor_schedule(MonitorActivityState {
            window_visible: false,
            window_minimized: false,
            window_focused: false,
            picker_visible: true,
            has_needs_you: false,
            desktop_idle_secs: 600,
        });
        assert_eq!(picker_open.fast_interval, Some(FAST_ACTIVE_INTERVAL));
        assert!(picker_open.include_remote_envs);
    }

    #[test]
    fn remote_env_backoff_tracker_progresses_and_resets() {
        let mut tracker = RemoteEnvBackoffTracker::default();
        let t0 = Instant::now();
        assert!(!tracker.should_skip("local", t0));
        assert_eq!(tracker.record_failure("local", t0), Duration::ZERO);
        assert!(!tracker.should_skip("srv-a", t0));

        assert_eq!(tracker.record_failure("srv-a", t0), Duration::from_secs(60));
        assert!(tracker.should_skip("srv-a", t0 + Duration::from_secs(59)));
        assert!(!tracker.should_skip("srv-a", t0 + Duration::from_secs(60)));
        assert!(tracker.has_backed_off(t0 + Duration::from_secs(10)));

        assert_eq!(
            tracker.record_failure("srv-a", t0 + Duration::from_secs(60)),
            Duration::from_secs(120)
        );
        assert_eq!(
            tracker.record_failure("srv-a", t0 + Duration::from_secs(180)),
            Duration::from_secs(300)
        );
        assert_eq!(
            tracker.record_failure("srv-a", t0 + Duration::from_secs(480)),
            Duration::from_secs(600)
        );
        assert_eq!(
            tracker.record_failure("srv-a", t0 + Duration::from_secs(1080)),
            Duration::from_secs(600)
        );

        tracker.record_success("srv-a");
        assert!(!tracker.should_skip("srv-a", t0));
        assert!(!tracker.has_backed_off(t0));
    }

    #[test]
    fn fetch_items_grouped_by_env_short_circuits_dead_remote_and_keeps_local() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let make_bot = |id: &str, env: &str| CachedBot {
            id: id.to_owned(),
            name: id.to_owned(),
            environment: env.to_owned(),
            server_name: (env != "local").then(|| env.to_owned()),
            is_local_hosted: env == "local",
            agent: "agy".to_owned(),
            model: None,
            paused: false,
            specialty: String::new(),
            has_home_chat: false,
        };
        let bots = vec![
            make_bot("local-1", "local"),
            make_bot("dead-1", "env-dead"),
            make_bot("dead-2", "env-dead"),
            make_bot("skip-1", "env-skipped"),
        ];
        let mut backoff = RemoteEnvBackoffTracker::default();
        let t0 = Instant::now();
        backoff.record_failure("env-skipped", t0);

        let dead_calls = AtomicUsize::new(0);
        let skip_calls = AtomicUsize::new(0);
        let local_calls = AtomicUsize::new(0);

        let outcome = fetch_items_grouped_by_env(
            &bots,
            true,
            false,
            &mut backoff,
            t0 + Duration::from_secs(5),
            |bot, timeout| match bot.environment.as_str() {
                "local" => {
                    assert_eq!(timeout, CLI_TIMEOUT);
                    local_calls.fetch_add(1, Ordering::SeqCst);
                    Ok(1usize)
                }
                "env-dead" => {
                    assert_eq!(timeout, REMOTE_CLI_TIMEOUT);
                    dead_calls.fetch_add(1, Ordering::SeqCst);
                    Err(RunError::Timeout)
                }
                "env-skipped" => {
                    skip_calls.fetch_add(1, Ordering::SeqCst);
                    Ok(0usize)
                }
                _ => unreachable!(),
            },
        );

        assert_eq!(local_calls.load(Ordering::SeqCst), 1);
        assert_eq!(dead_calls.load(Ordering::SeqCst), 1);
        assert_eq!(skip_calls.load(Ordering::SeqCst), 0);
        assert!(outcome.queried_remote);
        assert!(outcome.failed_remote_envs.contains("env-dead"));
        assert!(outcome.had_backed_off_remote);
        assert!(!outcome.skipped_remote_for_idle);
        assert!(backoff.should_skip("env-dead", t0 + Duration::from_secs(10)));
        assert_eq!(outcome.results.len(), 2);
        assert!(outcome
            .results
            .iter()
            .any(|(b, res)| b.id == "local-1" && matches!(res, Ok(1))));
        assert!(outcome
            .results
            .iter()
            .any(|(b, res)| b.id == "dead-1" && res.is_err()));

        // Idle/unfocused poll skips remote environments completely and keeps local bots working.
        let idle_outcome = fetch_items_grouped_by_env(
            &bots,
            false,
            false,
            &mut backoff,
            t0 + Duration::from_secs(15),
            |bot, _| {
                assert_eq!(bot.environment, "local");
                Ok(1usize)
            },
        );
        assert!(idle_outcome.skipped_remote_for_idle);
        assert!(!idle_outcome.queried_remote);
        assert_eq!(idle_outcome.results.len(), 1);
    }

    #[test]
    fn event_refresh_debounce_2500ms_coalesces_panel_and_manual_refreshes_but_allows_post_click_return() {
        let t0 = Instant::now();
        // Cold / offline snapshot never debounces.
        assert!(!should_debounce_event_refresh(
            t0,
            None,
            true,
            Some(t0),
            Some(t0),
            None,
            None,
            false
        ));
        // Panel open / manual refresh within 2.5s coalesces to cached snapshot.
        assert!(should_debounce_event_refresh(
            t0 + Duration::from_millis(1200),
            None,
            true,
            Some(t0),
            Some(t0),
            None,
            None,
            true
        ));
        // At/after 2.5s allows fresh single-flight refresh.
        assert!(!should_debounce_event_refresh(
            t0 + Duration::from_millis(2500),
            None,
            true,
            Some(t0),
            Some(t0),
            None,
            None,
            true
        ));
        // Targeted host refresh debounced if refreshed after click within 2.5s.
        let pending = PendingReturnTarget {
            target_env: "env-home".to_owned(),
            bot_id: Some("bot-1".to_owned()),
            bot_item: Some(79),
            recorded_at: t0 + Duration::from_millis(500),
        };
        // Last refresh was BEFORE click (at t0), even though < 2.5s ago -> MUST NOT debounce!
        assert!(!should_debounce_event_refresh(
            t0 + Duration::from_millis(1000),
            Some("env-home"),
            false,
            Some(t0),
            Some(t0),
            Some(t0),
            Some(&pending),
            true
        ));
        // Last refresh was AFTER click (at t0 + 800ms) and within 2.5s -> debounces.
        assert!(should_debounce_event_refresh(
            t0 + Duration::from_millis(1500),
            Some("env-home"),
            false,
            Some(t0),
            Some(t0),
            Some(t0 + Duration::from_millis(800)),
            Some(&pending),
            true
        ));
    }

    #[test]
    fn pending_return_target_bypasses_45s_focus_guard_within_10min_ttl_and_expires_after_10min() {
        let t0 = Instant::now();
        let mut pending = Some(PendingReturnTarget {
            target_env: "env-home".to_owned(),
            bot_id: Some("bot-pd".to_owned()),
            bot_item: Some(79),
            recorded_at: t0,
        });
        // Within 10min TTL and only 5s after last_fast_at (< 45s FOCUS_REFRESH_MIN_AGE):
        // bypasses 45s guard ONLY for env-home!
        assert_eq!(
            evaluate_focus_refresh(
                true,
                t0 + Duration::from_secs(5),
                Some(t0 + Duration::from_secs(1)),
                &mut pending,
                Some(t0 - Duration::from_secs(1)),
            ),
            FocusRefreshPlan::TargetedReturn {
                target_env: "env-home".to_owned()
            }
        );
        assert!(pending.is_some());

        // Without pending target, focus refresh strictly obeys 45s FOCUS_REFRESH_MIN_AGE.
        let mut none_pending = None;
        assert_eq!(
            evaluate_focus_refresh(
                true,
                t0 + Duration::from_secs(44),
                Some(t0),
                &mut none_pending,
                None,
            ),
            FocusRefreshPlan::None
        );
        assert_eq!(
            evaluate_focus_refresh(
                true,
                t0 + Duration::from_secs(45),
                Some(t0),
                &mut none_pending,
                None,
            ),
            FocusRefreshPlan::StandardFast
        );

        // Once item disappears from needs_you snapshot, pending target clears cleanly.
        let cleared_snap = OrcaNeedsYouSnapshot {
            running: true,
            needs_you_count: 0,
            items: Vec::new(),
            ..Default::default()
        };
        reconcile_pending_return(&mut pending, &cleared_snap, t0 + Duration::from_secs(10), true);
        assert!(pending.is_none());

        // After 10min TTL (> 600s), pending target expires and falls back to 45s focus guard.
        let mut expired = Some(PendingReturnTarget {
            target_env: "env-home".to_owned(),
            bot_id: Some("bot-pd".to_owned()),
            bot_item: Some(80),
            recorded_at: t0,
        });
        assert_eq!(
            evaluate_focus_refresh(
                true,
                t0 + PENDING_RETURN_TTL + Duration::from_secs(1),
                Some(t0 + PENDING_RETURN_TTL - Duration::from_secs(10)),
                &mut expired,
                None,
            ),
            FocusRefreshPlan::None
        );
        assert!(expired.is_none());
    }

    #[test]
    fn fetch_items_grouped_by_env_for_target_queries_only_single_host_by_env_or_server_name() {
        let make_bot = |id: &str, env: &str, server: Option<&str>| CachedBot {
            id: id.to_owned(),
            name: id.to_owned(),
            environment: env.to_owned(),
            server_name: server.map(str::to_owned),
            is_local_hosted: env == "local",
            agent: "agy".to_owned(),
            model: None,
            paused: false,
            specialty: String::new(),
            has_home_chat: false,
        };
        let bots = vec![
            make_bot("local-1", "local", None),
            make_bot("home-1", "env-home-uuid", Some("Home-Win32G")),
            make_bot("home-2", "env-home-uuid", Some("Home-Win32G")),
            make_bot("other-1", "env-other-uuid", Some("Other-Win")),
        ];
        let mut backoff = RemoteEnvBackoffTracker::default();
        let t0 = Instant::now();
        // Even if env-home-uuid was backed off, targeted click-return bypasses backoff for ONLY that host.
        backoff.record_failure("env-home-uuid", t0);

        let outcome = fetch_items_grouped_by_env_for_target(
            &bots,
            Some("Home-Win32G"),
            true,
            true,
            &mut backoff,
            t0 + Duration::from_secs(2),
            |bot, _| Ok(bot.id.clone()),
        );
        let ids: Vec<String> = outcome
            .results
            .into_iter()
            .filter_map(|(_, r)| r.ok())
            .collect();
        assert_eq!(ids, vec!["home-1", "home-2"]);
        assert!(!backoff.should_skip("env-home-uuid", t0 + Duration::from_secs(2)));
    }

    #[test]
    fn needs_you_and_bot_runtime_expose_v2_host_name_model_worker_count_with_v1_server_name_compat() {
        let mut cache = MonitorCache::default();
        cache.bots.push(CachedBot {
            id: "win-1".to_owned(),
            name: "WAO-24h".to_owned(),
            environment: "env-home".to_owned(),
            server_name: Some("Home-Win32G".to_owned()),
            is_local_hosted: false,
            agent: "antigravity".to_owned(),
            model: Some("gemini-4-neon".to_owned()),
            paused: false,
            specialty: "24h".to_owned(),
            has_home_chat: true,
        });
        cache.worktrees.insert(
            ("env-home".to_owned(), "WAO-24h".to_owned()),
            CachedWorktreeState {
                working: true,
                state: "working".to_owned(),
                unread: false,
                worker_count: 3,
                model: None,
                last_summary: "正在交付".to_owned(),
                last_activity_at: 12345,
            },
        );
        let snap = build_snapshot(true, true, &cache, None);
        let json_val = serde_json::to_value(&snap).unwrap();
        assert_eq!(json_val["bots"][0]["serverName"], "Home-Win32G");
        assert_eq!(json_val["bots"][0]["hostName"], "Home-Win32G");
        assert_eq!(json_val["bots"][0]["model"], "gemini-4-neon");
        assert_eq!(json_val["bots"][0]["workerCount"], 3);

        // Local items keep environment/hostName omitted for clean UI rendering.
        let raw_local = r#"{"ok":true,"result":{"botId":"b1","botName":"本地","items":[{"uid":"u1","number":1,"title":"T","status":"needs_you","lastEventId":"e1"}]}}"#;
        let (local_items, _) = parse_needs_you_items(raw_local, "b1", "本地", "local", None).unwrap();
        assert_eq!(local_items[0].environment, None);
        assert_eq!(local_items[0].host_name, None);
        assert_eq!(local_items[0].server_name, None);

        // Remote items populate both legacy serverName and v2 hostName.
        let raw_remote = r#"{"ok":true,"result":{"botId":"win-1","botName":"WAO-24h","items":[{"uid":"u2","number":2,"title":"R","status":"needs_you","lastEventId":"e2"}]}}"#;
        let (remote_items, _) =
            parse_needs_you_items(raw_remote, "win-1", "WAO-24h", "env-home", Some("Home-Win32G"))
                .unwrap();
        assert_eq!(remote_items[0].environment.as_deref(), Some("env-home"));
        assert_eq!(remote_items[0].server_name.as_deref(), Some("Home-Win32G"));
        assert_eq!(remote_items[0].host_name.as_deref(), Some("Home-Win32G"));

        // Worktree parser counts distinct active workers per bot.
        let wt_raw = json!({
            "ok": true,
            "result": {
                "worktrees": [
                    {
                        "bot": "WAO-24h",
                        "lastActivityAt": 500,
                        "agents": [
                            { "orcaSessionId": "s1", "state": "working", "agentType": "codex" },
                            { "orcaSessionId": "s2", "state": "running", "model": "claude-4-opus" },
                            { "orcaSessionId": "s3", "state": "idle" }
                        ]
                    }
                ]
            }
        })
        .to_string();
        let parsed_wt = parse_worktrees(&wt_raw).unwrap();
        assert_eq!(parsed_wt["WAO-24h"].worker_count, 2);
        assert_eq!(parsed_wt["WAO-24h"].model.as_deref(), Some("codex"));
    }
}
