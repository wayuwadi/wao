use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap},
    fs,
    io::{Read, Write},
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    sync::Mutex,
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager};

use super::{hash, Result};

pub(super) const SOURCE_WETYPE_MAC: &str = "wetype_mac";
pub(super) const SERVER_ORIGIN: &str = "https://wao.wayuwa.cn";
pub(super) const MAX_JSON_FILE_BYTES: u64 = 5 * 1024 * 1024;
pub(super) const EVENT_CANDIDATE: &str = "wetype-voice-candidate";

const DEFAULT_TITLE: &str = "未命名录音";
pub(super) const WATCH_IDLE_POLL_INTERVAL: Duration = Duration::from_millis(3000);
pub(super) const WATCH_ACTIVE_POLL_INTERVAL: Duration = Duration::from_millis(500);
const WATCH_DEBOUNCE_DURATION: Duration = Duration::from_millis(1000);
const STATE_DIR_NAME: &str = "wetype-voice-sync";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct VoiceRecordingPayload {
    pub source: String,
    pub external_voice_id: String,
    pub external_version: i64,
    pub title: String,
    pub recorded_at: i64,
    pub duration_ms: i64,
    pub transcript_text: String,
    pub raw_html: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub share_token: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct VoiceHistoryItem {
    pub external_voice_id: String,
    pub external_version: i64,
    pub recorded_at: i64,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub synced_version: Option<i64>,
}

fn default_enabled() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct VoiceSyncAccountState {
    #[serde(default = "default_enabled")]
    pub enabled: bool,
    #[serde(default)]
    pub synced_versions: BTreeMap<String, i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_sync_at: Option<i64>,
}

impl Default for VoiceSyncAccountState {
    fn default() -> Self {
        Self {
            enabled: true,
            synced_versions: BTreeMap::new(),
            last_sync_at: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct VoiceCandidateEvent {
    pub profile: String,
    pub external_voice_id: String,
    pub external_version: i64,
}

#[derive(Debug, Clone)]
pub(super) struct ScannedRecord {
    pub payload: VoiceRecordingPayload,
    pub path: PathBuf,
}

#[derive(Debug, Clone)]
pub(super) struct ScanResult {
    pub available: bool,
    pub records: Vec<ScannedRecord>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct FileStamp {
    len: u64,
    modified: Option<SystemTime>,
}

#[derive(Debug, Clone)]
struct DebounceEntry {
    changed_at: Instant,
}

struct ActiveWatch {
    profile: String,
    app_data_root: PathBuf,
    server_origin: String,
    recap_dir: PathBuf,
    baseline_versions: HashMap<String, i64>,
    emitted_versions: HashMap<String, i64>,
    seen_files: HashMap<PathBuf, FileStamp>,
    debouncing: HashMap<PathBuf, DebounceEntry>,
}

#[derive(Default)]
struct WatcherRuntime {
    active: Option<ActiveWatch>,
    voice_id_paths: HashMap<String, PathBuf>,
}

#[derive(Default)]
pub(super) struct WeTypeVoiceSyncState {
    runtime: Mutex<WatcherRuntime>,
}

pub(super) fn default_recap_dir(home: &Path) -> PathBuf {
    home.join("Library")
        .join("Application Support")
        .join("WeType")
        .join("VoiceRecorderSessions")
        .join("recap-details")
}

fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

fn non_empty_trimmed(val: Option<&Value>) -> Option<String> {
    val.and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

fn as_i64_value(val: &Value) -> Option<i64> {
    if let Some(n) = val.as_i64() {
        return Some(n);
    }
    if let Some(u) = val.as_u64() {
        return i64::try_from(u).ok();
    }
    if let Some(f) = val.as_f64() {
        if f.is_finite() && f.fract() == 0.0 && f >= i64::MIN as f64 && f <= i64::MAX as f64 {
            return Some(f as i64);
        }
    }
    None
}

fn as_non_negative_i64(val: &Value) -> Option<i64> {
    as_i64_value(val).filter(|&n| n >= 0)
}

fn as_positive_i64(val: &Value) -> Option<i64> {
    as_i64_value(val).filter(|&n| n > 0)
}

fn is_json_filename(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
        return false;
    };
    if name.starts_with('.') {
        return false;
    }
    path.extension()
        .and_then(|s| s.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("json"))
}

fn resolve_safe_recap_dir(dir: &Path) -> Option<PathBuf> {
    let meta = fs::symlink_metadata(dir).ok()?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return None;
    }
    fs::canonicalize(dir).ok()
}

pub(super) fn parse_recap_json(
    bytes: &[u8],
    mtime_ms: Option<i64>,
) -> Option<VoiceRecordingPayload> {
    let root: Value = serde_json::from_slice(bytes).ok()?;
    if root.get("isFinal").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    let meta = root.get("responseMetadata").and_then(Value::as_object)?;
    if meta.get("status").and_then(Value::as_str) != Some("FINAL") {
        return None;
    }
    if root.get("sessionStatus").and_then(as_i64_value) != Some(2) {
        return None;
    }
    let external_voice_id = non_empty_trimmed(root.get("voiceID"))
        .or_else(|| non_empty_trimmed(root.get("contentVoiceID")))?;
    let external_version = root
        .get("version")
        .and_then(as_non_negative_i64)
        .or_else(|| meta.get("version").and_then(as_non_negative_i64))
        .unwrap_or(0);
    let title = non_empty_trimmed(root.get("title"))
        .or_else(|| non_empty_trimmed(meta.get("title")))
        .unwrap_or_else(|| DEFAULT_TITLE.to_owned());
    let recorded_at = root
        .get("updatedAt")
        .and_then(as_positive_i64)
        .or_else(|| root.get("lastAccessedAt").and_then(as_positive_i64))
        .or_else(|| mtime_ms.filter(|&ms| ms > 0))
        .unwrap_or(0);
    let duration_ms = meta
        .get("preResumeVoiceTimeMS")
        .and_then(as_non_negative_i64)
        .unwrap_or(0);
    let transcript_text = root
        .get("asrText")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let raw_html = root
        .get("html")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let share_token = non_empty_trimmed(root.get("shareToken"))
        .or_else(|| non_empty_trimmed(meta.get("shareToken")));

    Some(VoiceRecordingPayload {
        source: SOURCE_WETYPE_MAC.to_owned(),
        external_voice_id,
        external_version,
        title,
        recorded_at,
        duration_ms,
        transcript_text,
        raw_html,
        share_token,
    })
}

fn safe_read_recap_file(
    canon_dir: &Path,
    path: &Path,
    max_bytes: u64,
) -> Option<VoiceRecordingPayload> {
    if !is_json_filename(path) {
        return None;
    }
    let lmeta = fs::symlink_metadata(path).ok()?;
    if lmeta.file_type().is_symlink() || !lmeta.file_type().is_file() {
        return None;
    }
    if lmeta.len() > max_bytes {
        return None;
    }
    let canon_path = fs::canonicalize(path).ok()?;
    if !canon_path.starts_with(canon_dir) {
        return None;
    }
    let mtime_ms = lmeta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64);

    let file = fs::File::open(&canon_path).ok()?;
    let fmeta = file.metadata().ok()?;
    if !fmeta.is_file() || fmeta.len() > max_bytes {
        return None;
    }
    let mut buf = Vec::with_capacity(fmeta.len().min(64 * 1024) as usize);
    file.take(max_bytes.saturating_add(1))
        .read_to_end(&mut buf)
        .ok()?;
    if buf.len() as u64 > max_bytes {
        return None;
    }
    parse_recap_json(&buf, mtime_ms)
}

pub(super) fn scan_final_records(dir: &Path, max_bytes: u64) -> ScanResult {
    let Some(canon_dir) = resolve_safe_recap_dir(dir) else {
        return ScanResult {
            available: false,
            records: Vec::new(),
        };
    };
    let Ok(entries) = fs::read_dir(&canon_dir) else {
        return ScanResult {
            available: false,
            records: Vec::new(),
        };
    };

    let mut dedup: HashMap<String, ScannedRecord> = HashMap::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(payload) = safe_read_recap_file(&canon_dir, &path, max_bytes) else {
            continue;
        };
        let voice_id = payload.external_voice_id.clone();
        let replace = match dedup.get(&voice_id) {
            None => true,
            Some(prev) => {
                payload.external_version > prev.payload.external_version
                    || (payload.external_version == prev.payload.external_version
                        && payload.recorded_at > prev.payload.recorded_at)
            }
        };
        if replace {
            dedup.insert(voice_id, ScannedRecord { payload, path });
        }
    }

    let mut records: Vec<ScannedRecord> = dedup.into_values().collect();
    records.sort_by(|a, b| {
        b.payload
            .recorded_at
            .cmp(&a.payload.recorded_at)
            .then_with(|| b.payload.external_version.cmp(&a.payload.external_version))
            .then_with(|| a.payload.external_voice_id.cmp(&b.payload.external_voice_id))
    });

    ScanResult {
        available: true,
        records,
    }
}

pub(super) fn account_state_path(
    app_data_root: &Path,
    server_origin: &str,
    profile: &str,
) -> PathBuf {
    let origin = server_origin.trim().trim_end_matches('/');
    let key = hash(format!("{origin}\0{profile}").as_bytes());
    app_data_root.join(STATE_DIR_NAME).join(format!("{key}.json"))
}

pub(super) fn load_account_state(
    app_data_root: &Path,
    server_origin: &str,
    profile: &str,
) -> VoiceSyncAccountState {
    let path = account_state_path(app_data_root, server_origin, profile);
    let Ok(bytes) = fs::read(&path) else {
        return VoiceSyncAccountState::default();
    };
    serde_json::from_slice(&bytes).unwrap_or_default()
}

pub(super) fn save_account_state(
    app_data_root: &Path,
    server_origin: &str,
    profile: &str,
    state: &VoiceSyncAccountState,
) -> Result<()> {
    let dir = app_data_root.join(STATE_DIR_NAME);
    fs::create_dir_all(&dir)?;
    let _ = fs::set_permissions(&dir, fs::Permissions::from_mode(0o700));
    let target = account_state_path(app_data_root, server_origin, profile);
    let serialized = serde_json::to_vec_pretty(state)?;
    let mut temp = tempfile::NamedTempFile::new_in(&dir)?;
    temp.write_all(&serialized)?;
    temp.flush()?;
    let _ = fs::set_permissions(temp.path(), fs::Permissions::from_mode(0o600));
    temp.persist(&target).map_err(|e| e.error)?;
    Ok(())
}

pub(super) fn is_already_synced(
    state: &VoiceSyncAccountState,
    external_voice_id: &str,
    external_version: i64,
) -> bool {
    state
        .synced_versions
        .get(external_voice_id)
        .is_some_and(|&v| v >= external_version)
}

pub(super) fn compute_pending_count(
    records: &[ScannedRecord],
    state: &VoiceSyncAccountState,
) -> usize {
    records
        .iter()
        .filter(|rec| {
            !is_already_synced(
                state,
                &rec.payload.external_voice_id,
                rec.payload.external_version,
            )
        })
        .count()
}

fn collect_file_stamps(canon_dir: &Path, max_bytes: u64) -> HashMap<PathBuf, FileStamp> {
    let mut stamps = HashMap::new();
    let Ok(entries) = fs::read_dir(canon_dir) else {
        return stamps;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !is_json_filename(&path) {
            continue;
        }
        let Ok(lmeta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if lmeta.file_type().is_symlink() || !lmeta.file_type().is_file() {
            continue;
        }
        if lmeta.len() > max_bytes {
            continue;
        }
        let Ok(canon_path) = fs::canonicalize(&path) else {
            continue;
        };
        if !canon_path.starts_with(canon_dir) {
            continue;
        }
        stamps.insert(
            canon_path,
            FileStamp {
                len: lmeta.len(),
                modified: lmeta.modified().ok(),
            },
        );
    }
    stamps
}

impl ActiveWatch {
    fn new(
        profile: String,
        app_data_root: PathBuf,
        server_origin: String,
        recap_dir: PathBuf,
        max_bytes: u64,
    ) -> Option<(Self, HashMap<String, PathBuf>)> {
        let canon_dir = resolve_safe_recap_dir(&recap_dir)?;
        let seen_files = collect_file_stamps(&canon_dir, max_bytes);
        let scan = scan_final_records(&canon_dir, max_bytes);
        let persisted = load_account_state(&app_data_root, &server_origin, &profile);
        let mut baseline_versions = HashMap::with_capacity(scan.records.len());
        let mut voice_id_paths = HashMap::with_capacity(scan.records.len());
        for rec in scan.records {
            let voice_id = rec.payload.external_voice_id;
            let version = rec.payload.external_version;
            voice_id_paths.insert(voice_id.clone(), rec.path);
            if version > 0 || is_already_synced(&persisted, &voice_id, version) {
                baseline_versions.insert(voice_id, version);
            }
        }
        Some((
            Self {
                profile,
                app_data_root,
                server_origin,
                recap_dir,
                baseline_versions,
                emitted_versions: HashMap::new(),
                seen_files,
                debouncing: HashMap::new(),
            },
            voice_id_paths,
        ))
    }

    fn poll_once(
        &mut self,
        now: Instant,
        debounce: Duration,
        max_bytes: u64,
        voice_id_paths: &mut HashMap<String, PathBuf>,
    ) -> Vec<VoiceCandidateEvent> {
        let Some(canon_dir) = resolve_safe_recap_dir(&self.recap_dir) else {
            self.debouncing.clear();
            return Vec::new();
        };

        let current_stamps = collect_file_stamps(&canon_dir, max_bytes);
        for (path, stamp) in &current_stamps {
            let changed = self
                .seen_files
                .get(path)
                .is_none_or(|prev| prev != stamp);
            if changed {
                self.seen_files.insert(path.clone(), stamp.clone());
                self.debouncing
                    .insert(path.clone(), DebounceEntry { changed_at: now });
            }
        }
        self.seen_files
            .retain(|path, _| current_stamps.contains_key(path));
        self.debouncing
            .retain(|path, _| current_stamps.contains_key(path));

        let matured: Vec<PathBuf> = self
            .debouncing
            .iter()
            .filter_map(|(path, entry)| {
                (now.saturating_duration_since(entry.changed_at) >= debounce)
                    .then(|| path.clone())
            })
            .collect();
        if matured.is_empty() {
            return Vec::new();
        }

        let persisted =
            load_account_state(&self.app_data_root, &self.server_origin, &self.profile);
        if !persisted.enabled {
            for path in matured {
                self.debouncing.remove(&path);
            }
            return Vec::new();
        }

        let mut events = Vec::new();
        for path in matured {
            self.debouncing.remove(&path);
            let Some(payload) = safe_read_recap_file(&canon_dir, &path, max_bytes) else {
                continue;
            };
            let voice_id = payload.external_voice_id.clone();
            let version = payload.external_version;
            voice_id_paths.insert(voice_id.clone(), path);

            if self
                .baseline_versions
                .get(&voice_id)
                .is_some_and(|&v| v >= version)
            {
                continue;
            }
            if self
                .emitted_versions
                .get(&voice_id)
                .is_some_and(|&v| v >= version)
            {
                continue;
            }
            if is_already_synced(&persisted, &voice_id, version) {
                self.baseline_versions
                    .entry(voice_id)
                    .and_modify(|v| *v = (*v).max(version))
                    .or_insert(version);
                continue;
            }
            self.emitted_versions.insert(voice_id.clone(), version);
            events.push(VoiceCandidateEvent {
                profile: self.profile.clone(),
                external_voice_id: voice_id,
                external_version: version,
            });
        }
        events
    }
}

impl WeTypeVoiceSyncState {
    fn activate_for_dir(
        &self,
        profile: &str,
        app_data_root: &Path,
        server_origin: &str,
        recap_dir: &Path,
    ) {
        let created = ActiveWatch::new(
            profile.to_owned(),
            app_data_root.to_path_buf(),
            server_origin.to_owned(),
            recap_dir.to_path_buf(),
            MAX_JSON_FILE_BYTES,
        );
        if let Ok(mut guard) = self.runtime.lock() {
            match created {
                Some((watch, paths)) => {
                    guard.active = Some(watch);
                    guard.voice_id_paths = paths;
                }
                None => {
                    guard.active = None;
                }
            }
        }
    }

    pub(super) fn deactivate(&self) {
        if let Ok(mut guard) = self.runtime.lock() {
            guard.active = None;
        }
    }

    fn update_path_cache(&self, records: &[ScannedRecord]) {
        if let Ok(mut guard) = self.runtime.lock() {
            guard.voice_id_paths.clear();
            for rec in records {
                guard
                    .voice_id_paths
                    .insert(rec.payload.external_voice_id.clone(), rec.path.clone());
            }
        }
    }

    fn cached_path_for(&self, voice_id: &str) -> Option<PathBuf> {
        self.runtime
            .lock()
            .ok()
            .and_then(|guard| guard.voice_id_paths.get(voice_id).cloned())
    }

    fn note_synced(&self, profile: &str, voice_id: &str, version: i64) {
        if let Ok(mut guard) = self.runtime.lock() {
            if let Some(active) = guard.active.as_mut().filter(|a| a.profile == profile) {
                active
                    .baseline_versions
                    .entry(voice_id.to_owned())
                    .and_modify(|v| *v = (*v).max(version))
                    .or_insert(version);
                active
                    .emitted_versions
                    .entry(voice_id.to_owned())
                    .and_modify(|v| *v = (*v).max(version))
                    .or_insert(version);
            }
        }
    }

    fn poll_tick(&self, now: Instant) -> (Vec<VoiceCandidateEvent>, bool) {
        let Ok(mut guard) = self.runtime.lock() else {
            return (Vec::new(), false);
        };
        let WatcherRuntime {
            active,
            voice_id_paths,
        } = &mut *guard;
        let Some(watch) = active.as_mut() else {
            return (Vec::new(), false);
        };
        let events = watch.poll_once(now, WATCH_DEBOUNCE_DURATION, MAX_JSON_FILE_BYTES, voice_id_paths);
        let has_pending_debounce = !watch.debouncing.is_empty();
        (events, has_pending_debounce)
    }
}

pub(super) fn start_watcher(app: AppHandle) {
    let _ = thread::Builder::new()
        .name("wao-wetype-voice-watch".into())
        .spawn(move || {
            let mut sleep_interval = WATCH_IDLE_POLL_INTERVAL;
            loop {
                thread::sleep(sleep_interval);
                let (events, has_pending_debounce) = app
                    .state::<WeTypeVoiceSyncState>()
                    .poll_tick(Instant::now());
                sleep_interval = if has_pending_debounce {
                    WATCH_ACTIVE_POLL_INTERVAL
                } else {
                    WATCH_IDLE_POLL_INTERVAL
                };
                if !events.is_empty() {
                    if let Some(main) = app.get_webview_window("main") {
                        for event in events {
                            let _ = main.emit(EVENT_CANDIDATE, event);
                        }
                    }
                }
            }
        });
}

pub(super) fn on_session_opened(app: &AppHandle, profile: &str, app_data_root: &Path) {
    let sync_state = app.state::<WeTypeVoiceSyncState>();
    sync_state.deactivate();
    if profile.is_empty() || profile == "local" {
        return;
    }
    let persisted = load_account_state(app_data_root, SERVER_ORIGIN, profile);
    if !persisted.enabled {
        return;
    }
    if let Ok(home) = app.path().home_dir() {
        let recap_dir = default_recap_dir(&home);
        sync_state.activate_for_dir(profile, app_data_root, SERVER_ORIGIN, &recap_dir);
    }
}

pub(super) fn on_session_locked(app: &AppHandle) {
    app.state::<WeTypeVoiceSyncState>().deactivate();
}

fn validate_voice_id(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 256 || trimmed.chars().any(char::is_control) {
        return Err("录音标识无效".into());
    }
    Ok(trimmed.to_owned())
}

pub(super) fn handle_action(
    app: &AppHandle,
    profile: &str,
    app_data_root: &Path,
    action: &str,
    args: &Value,
) -> Result<Value> {
    if profile.is_empty() || profile == "local" {
        return Err("请先登录 WAO 账号".into());
    }
    let home = app.path().home_dir()?;
    let recap_dir = default_recap_dir(&home);
    let sync_state = app.state::<WeTypeVoiceSyncState>();
    handle_action_with_paths(
        &sync_state,
        profile,
        app_data_root,
        SERVER_ORIGIN,
        &recap_dir,
        action,
        args,
    )
}

fn handle_action_with_paths(
    sync_state: &WeTypeVoiceSyncState,
    profile: &str,
    app_data_root: &Path,
    server_origin: &str,
    recap_dir: &Path,
    action: &str,
    args: &Value,
) -> Result<Value> {
    match action {
        "wetype_voice_status" => {
            let scan = scan_final_records(recap_dir, MAX_JSON_FILE_BYTES);
            if !scan.available {
                return Ok(json!({
                    "available": false,
                    "enabled": false,
                    "totalFinal": 0,
                    "pendingCount": 0,
                }));
            }
            sync_state.update_path_cache(&scan.records);
            let persisted = load_account_state(app_data_root, server_origin, profile);
            let pending_count = compute_pending_count(&scan.records, &persisted);
            let mut out = json!({
                "available": true,
                "enabled": persisted.enabled,
                "totalFinal": scan.records.len(),
                "pendingCount": pending_count,
            });
            if let Some(last_sync_at) = persisted.last_sync_at.filter(|&ts| ts > 0) {
                out["lastSyncAt"] = json!(last_sync_at);
            }
            Ok(out)
        }
        "wetype_voice_set_enabled" => {
            let enabled = args
                .get("enabled")
                .and_then(Value::as_bool)
                .ok_or("缺少开关参数")?;
            if enabled && resolve_safe_recap_dir(recap_dir).is_none() {
                sync_state.deactivate();
                return Ok(json!({
                    "available": false,
                    "enabled": false,
                }));
            }
            let mut persisted = load_account_state(app_data_root, server_origin, profile);
            persisted.enabled = enabled;
            save_account_state(app_data_root, server_origin, profile, &persisted)?;
            if enabled {
                sync_state.activate_for_dir(profile, app_data_root, server_origin, recap_dir);
            } else {
                sync_state.deactivate();
            }
            Ok(json!({
                "available": resolve_safe_recap_dir(recap_dir).is_some(),
                "enabled": enabled,
            }))
        }
        "wetype_voice_list_history" => {
            let scan = scan_final_records(recap_dir, MAX_JSON_FILE_BYTES);
            if !scan.available {
                return Ok(json!({
                    "available": false,
                    "items": [],
                }));
            }
            sync_state.update_path_cache(&scan.records);
            let persisted = load_account_state(app_data_root, server_origin, profile);
            let limit = args
                .get("limit")
                .and_then(as_positive_i64)
                .and_then(|n| usize::try_from(n).ok());
            let iter = scan.records.iter();
            let items: Vec<VoiceHistoryItem> = match limit {
                Some(n) => iter
                    .take(n)
                    .map(|rec| VoiceHistoryItem {
                        external_voice_id: rec.payload.external_voice_id.clone(),
                        external_version: rec.payload.external_version,
                        recorded_at: rec.payload.recorded_at,
                        title: rec.payload.title.clone(),
                        synced_version: persisted
                            .synced_versions
                            .get(&rec.payload.external_voice_id)
                            .copied(),
                    })
                    .collect(),
                None => iter
                    .map(|rec| VoiceHistoryItem {
                        external_voice_id: rec.payload.external_voice_id.clone(),
                        external_version: rec.payload.external_version,
                        recorded_at: rec.payload.recorded_at,
                        title: rec.payload.title.clone(),
                        synced_version: persisted
                            .synced_versions
                            .get(&rec.payload.external_voice_id)
                            .copied(),
                    })
                    .collect(),
            };
            Ok(json!({
                "available": true,
                "items": items,
            }))
        }
        "wetype_voice_read_record" => {
            let voice_id = validate_voice_id(
                args.get("externalVoiceId")
                    .and_then(Value::as_str)
                    .ok_or("缺少录音标识")?,
            )?;
            let persisted = load_account_state(app_data_root, server_origin, profile);
            let synced_version = persisted.synced_versions.get(&voice_id).copied();
            let Some(canon_dir) = resolve_safe_recap_dir(recap_dir) else {
                return Ok(json!({
                    "available": false,
                    "enabled": false,
                    "record": Value::Null,
                    "syncedVersion": synced_version,
                }));
            };
            let mut record = sync_state
                .cached_path_for(&voice_id)
                .and_then(|path| safe_read_recap_file(&canon_dir, &path, MAX_JSON_FILE_BYTES))
                .filter(|payload| payload.external_voice_id == voice_id);
            if record.is_none() {
                let scan = scan_final_records(&canon_dir, MAX_JSON_FILE_BYTES);
                sync_state.update_path_cache(&scan.records);
                record = scan
                    .records
                    .into_iter()
                    .find(|rec| rec.payload.external_voice_id == voice_id)
                    .map(|rec| rec.payload);
            }
            Ok(json!({
                "available": true,
                "enabled": persisted.enabled,
                "record": record,
                "syncedVersion": synced_version,
            }))
        }
        "wetype_voice_mark_synced" => {
            let voice_id = validate_voice_id(
                args.get("externalVoiceId")
                    .and_then(Value::as_str)
                    .ok_or("缺少录音标识")?,
            )?;
            let external_version = args
                .get("externalVersion")
                .and_then(as_non_negative_i64)
                .ok_or("缺少有效版本号")?;
            let status = args
                .get("status")
                .and_then(Value::as_str)
                .filter(|s| matches!(*s, "created" | "updated" | "unchanged"))
                .ok_or("同步状态无效")?;
            let synced_at = args
                .get("syncedAt")
                .and_then(as_positive_i64)
                .unwrap_or_else(now_millis);

            let mut persisted = load_account_state(app_data_root, server_origin, profile);
            let next_version = persisted
                .synced_versions
                .get(&voice_id)
                .copied()
                .map_or(external_version, |prev| prev.max(external_version));
            persisted
                .synced_versions
                .insert(voice_id.clone(), next_version);
            if matches!(status, "created" | "updated") {
                persisted.last_sync_at = Some(
                    persisted
                        .last_sync_at
                        .map_or(synced_at, |prev| prev.max(synced_at)),
                );
            }
            save_account_state(app_data_root, server_origin, profile, &persisted)?;
            sync_state.note_synced(profile, &voice_id, next_version);
            Ok(json!({
                "syncedVersion": next_version,
                "lastSyncAt": persisted.last_sync_at,
            }))
        }
        _ => Err("未知的录音同步操作".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    fn sample_final_json(voice_id: &str, version: i64, updated_at: i64, title: &str) -> String {
        json!({
            "isFinal": true,
            "sessionStatus": 2,
            "voiceID": voice_id,
            "contentVoiceID": format!("content-{voice_id}"),
            "version": version,
            "title": title,
            "updatedAt": updated_at,
            "lastAccessedAt": updated_at - 1000,
            "asrText": format!("转写正文 {title}"),
            "html": format!("<p>摘要 {title}</p>"),
            "shareToken": "tok_abc123",
            "responseMetadata": {
                "status": "FINAL",
                "version": version - 1,
                "title": "meta title",
                "preResumeVoiceTimeMS": 42500
            }
        })
        .to_string()
    }

    #[test]
    fn parses_final_json_and_applies_field_fallbacks() {
        // Primary fields populated
        let raw = sample_final_json("v-001", 1021000, 1797410853827, "周会纪要");
        let parsed = parse_recap_json(raw.as_bytes(), Some(1700000000000)).unwrap();
        assert_eq!(parsed.source, "wetype_mac");
        assert_eq!(parsed.external_voice_id, "v-001");
        assert_eq!(parsed.external_version, 1021000);
        assert_eq!(parsed.title, "周会纪要");
        assert_eq!(parsed.recorded_at, 1797410853827);
        assert_eq!(parsed.duration_ms, 42500);
        assert_eq!(parsed.transcript_text, "转写正文 周会纪要");
        assert_eq!(parsed.raw_html, "<p>摘要 周会纪要</p>");
        assert_eq!(parsed.share_token.as_deref(), Some("tok_abc123"));

        // Fallbacks: contentVoiceID, responseMetadata.version/title, lastAccessedAt, omitted shareToken
        let fallback_raw = json!({
            "isFinal": true,
            "sessionStatus": 2,
            "voiceID": "   ",
            "contentVoiceID": "fallback-voice-2",
            "title": "",
            "lastAccessedAt": 1797000000123i64,
            "shareToken": "  ",
            "responseMetadata": {
                "status": "FINAL",
                "version": 88,
                "title": "备选标题"
            }
        })
        .to_string();
        let fallback = parse_recap_json(fallback_raw.as_bytes(), Some(1700000000000)).unwrap();
        assert_eq!(fallback.external_voice_id, "fallback-voice-2");
        assert_eq!(fallback.external_version, 88);
        assert_eq!(fallback.title, "备选标题");
        assert_eq!(fallback.recorded_at, 1797000000123);
        assert_eq!(fallback.duration_ms, 0);
        assert_eq!(fallback.transcript_text, "");
        assert_eq!(fallback.raw_html, "");
        assert_eq!(fallback.share_token, None);
        let serialized = serde_json::to_value(&fallback).unwrap();
        assert!(serialized.get("shareToken").is_none());

        // Fallback to default title and mtime when title/updatedAt/lastAccessedAt are absent
        let minimal_raw = json!({
            "isFinal": true,
            "sessionStatus": 2,
            "voiceID": "v-minimal",
            "responseMetadata": { "status": "FINAL" }
        })
        .to_string();
        let minimal = parse_recap_json(minimal_raw.as_bytes(), Some(1799999999000)).unwrap();
        assert_eq!(minimal.title, "未命名录音");
        assert_eq!(minimal.recorded_at, 1799999999000);
        assert_eq!(minimal.external_version, 0);
    }

    #[test]
    fn filters_non_final_incomplete_or_corrupted_json_silently() {
        let cases = [
            // isFinal false
            json!({
                "isFinal": false,
                "sessionStatus": 2,
                "voiceID": "v1",
                "responseMetadata": { "status": "FINAL" }
            })
            .to_string(),
            // status IN_PROGRESS
            json!({
                "isFinal": true,
                "sessionStatus": 2,
                "voiceID": "v2",
                "responseMetadata": { "status": "IN_PROGRESS" }
            })
            .to_string(),
            // sessionStatus != 2
            json!({
                "isFinal": true,
                "sessionStatus": 1,
                "voiceID": "v3",
                "responseMetadata": { "status": "FINAL" }
            })
            .to_string(),
            // missing both voiceID and contentVoiceID
            json!({
                "isFinal": true,
                "sessionStatus": 2,
                "voiceID": "",
                "contentVoiceID": "  ",
                "responseMetadata": { "status": "FINAL" }
            })
            .to_string(),
            // half-written / truncated JSON
            r#"{"isFinal":true,"sessionStatus":2,"voiceID":"v-broken","responseMetadata":{"status":"FIN"#.to_owned(),
            // invalid UTF-8 / garbage
            "not json at all".to_owned(),
        ];
        for raw in cases {
            assert!(
                parse_recap_json(raw.as_bytes(), Some(1790000000000)).is_none(),
                "expected skip for: {raw}"
            );
        }
    }

    #[test]
    fn missing_directory_degrades_gracefully_with_available_false() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let missing_dir = tmp.path().join("does-not-exist");
        let app_data = tmp.path().join("app-data");
        let state = WeTypeVoiceSyncState::default();

        let status = handle_action_with_paths(
            &state,
            "profile-a",
            &app_data,
            SERVER_ORIGIN,
            &missing_dir,
            "wetype_voice_status",
            &Value::Null,
        )?;
        assert_eq!(
            status,
            json!({
                "available": false,
                "enabled": false,
                "totalFinal": 0,
                "pendingCount": 0,
            })
        );

        let enabled_res = handle_action_with_paths(
            &state,
            "profile-a",
            &app_data,
            SERVER_ORIGIN,
            &missing_dir,
            "wetype_voice_set_enabled",
            &json!({ "enabled": true }),
        )?;
        assert_eq!(enabled_res, json!({ "available": false, "enabled": false }));

        let list = handle_action_with_paths(
            &state,
            "profile-a",
            &app_data,
            SERVER_ORIGIN,
            &missing_dir,
            "wetype_voice_list_history",
            &json!({}),
        )?;
        assert_eq!(list, json!({ "available": false, "items": [] }));
        Ok(())
    }

    #[test]
    fn rejects_symlinks_and_oversized_files_without_reading_outside_dir() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let recap_dir = tmp.path().join("recap-details");
        fs::create_dir_all(&recap_dir)?;

        // Valid regular file
        fs::write(
            recap_dir.join("valid.json"),
            sample_final_json("v-valid", 10, 1790000001000, "合法录音"),
        )?;

        // Symlink escaping outside recap-details
        let outside_file = tmp.path().join("secret.json");
        fs::write(
            &outside_file,
            sample_final_json("v-escaped", 10, 1790000002000, "越界录音"),
        )?;
        symlink(&outside_file, recap_dir.join("escape.json"))?;

        // Oversized file (> 5 MiB)
        let padding = "x".repeat((MAX_JSON_FILE_BYTES as usize) + 1024);
        let oversized = json!({
            "isFinal": true,
            "sessionStatus": 2,
            "voiceID": "v-huge",
            "version": 1,
            "title": "超大文件",
            "updatedAt": 1790000003000i64,
            "asrText": padding,
            "responseMetadata": { "status": "FINAL" }
        })
        .to_string();
        fs::write(recap_dir.join("huge.json"), oversized)?;

        // Corrupted half-written file
        fs::write(recap_dir.join("partial.json"), r#"{"isFinal":true,"voiceID":"#)?;

        // Non-json and hidden files
        fs::write(
            recap_dir.join(".hidden.json"),
            sample_final_json("v-hidden", 10, 1790000004000, "隐藏文件"),
        )?;
        fs::write(
            recap_dir.join("notes.txt"),
            sample_final_json("v-txt", 10, 1790000005000, "非JSON"),
        )?;

        let scan = scan_final_records(&recap_dir, MAX_JSON_FILE_BYTES);
        assert!(scan.available);
        assert_eq!(scan.records.len(), 1);
        assert_eq!(scan.records[0].payload.external_voice_id, "v-valid");

        // Symlinked recap-details directory itself must be rejected
        let symlinked_dir = tmp.path().join("recap-link");
        symlink(&recap_dir, &symlinked_dir)?;
        let link_scan = scan_final_records(&symlinked_dir, MAX_JSON_FILE_BYTES);
        assert!(!link_scan.available);
        assert!(link_scan.records.is_empty());
        Ok(())
    }

    #[test]
    fn isolates_persistence_by_account_and_origin_and_enforces_version_idempotency() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let recap_dir = tmp.path().join("recap-details");
        let app_data = tmp.path().join("app-data");
        fs::create_dir_all(&recap_dir)?;

        fs::write(
            recap_dir.join("a.json"),
            sample_final_json("v-1", 100, 1790000001000, "录音一"),
        )?;
        fs::write(
            recap_dir.join("b.json"),
            sample_final_json("v-2", 200, 1790000002000, "录音二"),
        )?;

        let state = WeTypeVoiceSyncState::default();

        // Enable and sync v-1 for account A
        handle_action_with_paths(
            &state,
            "profile-a",
            &app_data,
            SERVER_ORIGIN,
            &recap_dir,
            "wetype_voice_set_enabled",
            &json!({ "enabled": true }),
        )?;
        handle_action_with_paths(
            &state,
            "profile-a",
            &app_data,
            SERVER_ORIGIN,
            &recap_dir,
            "wetype_voice_mark_synced",
            &json!({
                "externalVoiceId": "v-1",
                "externalVersion": 100,
                "status": "created",
                "syncedAt": 1790000099000i64
            }),
        )?;

        let status_a = handle_action_with_paths(
            &state,
            "profile-a",
            &app_data,
            SERVER_ORIGIN,
            &recap_dir,
            "wetype_voice_status",
            &Value::Null,
        )?;
        assert_eq!(status_a["available"], true);
        assert_eq!(status_a["enabled"], true);
        assert_eq!(status_a["totalFinal"], 2);
        assert_eq!(status_a["pendingCount"], 1);
        assert_eq!(status_a["lastSyncAt"], 1790000099000i64);

        // Account B has completely independent state (default enabled = true, 2 pending, no lastSyncAt)
        let status_b = handle_action_with_paths(
            &state,
            "profile-b",
            &app_data,
            SERVER_ORIGIN,
            &recap_dir,
            "wetype_voice_status",
            &Value::Null,
        )?;
        assert_eq!(status_b["available"], true);
        assert_eq!(status_b["enabled"], true);
        assert_eq!(status_b["totalFinal"], 2);
        assert_eq!(status_b["pendingCount"], 2);
        assert!(status_b.get("lastSyncAt").is_none());

        // Explicitly pausing account B does not affect account A
        handle_action_with_paths(
            &state,
            "profile-b",
            &app_data,
            SERVER_ORIGIN,
            &recap_dir,
            "wetype_voice_set_enabled",
            &json!({ "enabled": false }),
        )?;
        let status_b_paused = handle_action_with_paths(
            &state,
            "profile-b",
            &app_data,
            SERVER_ORIGIN,
            &recap_dir,
            "wetype_voice_status",
            &Value::Null,
        )?;
        assert_eq!(status_b_paused["enabled"], false);
        let status_a_still_enabled = handle_action_with_paths(
            &state,
            "profile-a",
            &app_data,
            SERVER_ORIGIN,
            &recap_dir,
            "wetype_voice_status",
            &Value::Null,
        )?;
        assert_eq!(status_a_still_enabled["enabled"], true);

        // Different server origin is also isolated (default enabled = true, 2 pending)
        let status_other_origin = handle_action_with_paths(
            &state,
            "profile-a",
            &app_data,
            "https://staging.example.test",
            &recap_dir,
            "wetype_voice_status",
            &Value::Null,
        )?;
        assert_eq!(status_other_origin["enabled"], true);
        assert_eq!(status_other_origin["pendingCount"], 2);

        // Marking v-2 as unchanged updates synced version without bumping lastSyncAt
        handle_action_with_paths(
            &state,
            "profile-a",
            &app_data,
            SERVER_ORIGIN,
            &recap_dir,
            "wetype_voice_mark_synced",
            &json!({
                "externalVoiceId": "v-2",
                "externalVersion": 200,
                "status": "unchanged",
                "syncedAt": 1790000150000i64
            }),
        )?;
        let status_a_after = handle_action_with_paths(
            &state,
            "profile-a",
            &app_data,
            SERVER_ORIGIN,
            &recap_dir,
            "wetype_voice_status",
            &Value::Null,
        )?;
        assert_eq!(status_a_after["pendingCount"], 0);
        assert_eq!(status_a_after["lastSyncAt"], 1790000099000i64);

        // Increasing file version of v-1 makes it pending again
        fs::write(
            recap_dir.join("a.json"),
            sample_final_json("v-1", 101, 1790000003000, "录音一更新"),
        )?;
        let status_a_bumped = handle_action_with_paths(
            &state,
            "profile-a",
            &app_data,
            SERVER_ORIGIN,
            &recap_dir,
            "wetype_voice_status",
            &Value::Null,
        )?;
        assert_eq!(status_a_bumped["pendingCount"], 1);

        // History list sorts by recordedAt descending and respects positive limit
        let limited = handle_action_with_paths(
            &state,
            "profile-a",
            &app_data,
            SERVER_ORIGIN,
            &recap_dir,
            "wetype_voice_list_history",
            &json!({ "limit": 1 }),
        )?;
        let items = limited["items"].as_array().unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0]["externalVoiceId"], "v-1");
        assert_eq!(items[0]["syncedVersion"], 100);
        Ok(())
    }

    #[test]
    fn watcher_snapshots_baseline_without_flushing_history_and_debounces_new_or_updated_files() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let recap_dir = tmp.path().join("recap-details");
        let app_data = tmp.path().join("app-data");
        fs::create_dir_all(&recap_dir)?;

        // Existing history before enabling sync
        fs::write(
            recap_dir.join("hist1.json"),
            sample_final_json("v-hist-1", 10, 1790000001000, "历史1"),
        )?;
        fs::write(
            recap_dir.join("hist2.json"),
            sample_final_json("v-hist-2", 20, 1790000002000, "历史2"),
        )?;

        let persisted = VoiceSyncAccountState {
            enabled: true,
            ..Default::default()
        };
        save_account_state(&app_data, SERVER_ORIGIN, "profile-w", &persisted)?;

        let (mut watch, mut path_cache) = ActiveWatch::new(
            "profile-w".to_owned(),
            app_data.clone(),
            SERVER_ORIGIN.to_owned(),
            recap_dir.clone(),
            MAX_JSON_FILE_BYTES,
        )
        .unwrap();

        let t0 = Instant::now();
        // Existing history files must NOT trigger auto-sync events
        assert!(watch
            .poll_once(t0, WATCH_DEBOUNCE_DURATION, MAX_JSON_FILE_BYTES, &mut path_cache)
            .is_empty());
        assert!(watch
            .poll_once(
                t0 + Duration::from_secs(3),
                WATCH_DEBOUNCE_DURATION,
                MAX_JSON_FILE_BYTES,
                &mut path_cache,
            )
            .is_empty());

        // Write a brand-new final file -> debounced for 1s before firing
        let t1 = t0 + Duration::from_secs(5);
        fs::write(
            recap_dir.join("new.json"),
            sample_final_json("v-new", 1, 1790000005000, "新录音"),
        )?;
        assert!(watch
            .poll_once(t1, WATCH_DEBOUNCE_DURATION, MAX_JSON_FILE_BYTES, &mut path_cache)
            .is_empty());
        assert!(watch
            .poll_once(
                t1 + Duration::from_millis(500),
                WATCH_DEBOUNCE_DURATION,
                MAX_JSON_FILE_BYTES,
                &mut path_cache,
            )
            .is_empty());

        let emitted = watch.poll_once(
            t1 + Duration::from_millis(1100),
            WATCH_DEBOUNCE_DURATION,
            MAX_JSON_FILE_BYTES,
            &mut path_cache,
        );
        assert_eq!(emitted.len(), 1);
        assert_eq!(emitted[0].profile, "profile-w");
        assert_eq!(emitted[0].external_voice_id, "v-new");
        assert_eq!(emitted[0].external_version, 1);

        // Next tick does not re-emit the same version
        assert!(watch
            .poll_once(
                t1 + Duration::from_secs(3),
                WATCH_DEBOUNCE_DURATION,
                MAX_JSON_FILE_BYTES,
                &mut path_cache,
            )
            .is_empty());

        // Bumping version on a historical file DOES trigger auto-sync after debounce
        let t2 = t1 + Duration::from_secs(5);
        fs::write(
            recap_dir.join("hist1.json"),
            sample_final_json("v-hist-1", 11, 1790000009000, "历史1新版本"),
        )?;
        assert!(watch
            .poll_once(t2, WATCH_DEBOUNCE_DURATION, MAX_JSON_FILE_BYTES, &mut path_cache)
            .is_empty());
        let bumped = watch.poll_once(
            t2 + Duration::from_millis(1100),
            WATCH_DEBOUNCE_DURATION,
            MAX_JSON_FILE_BYTES,
            &mut path_cache,
        );
        assert_eq!(bumped.len(), 1);
        assert_eq!(bumped[0].external_voice_id, "v-hist-1");
        assert_eq!(bumped[0].external_version, 11);
        Ok(())
    }

    #[test]
    fn defaults_to_enabled_when_state_absent_or_field_missing_and_respects_explicit_pause() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let recap_dir = tmp.path().join("recap-details");
        let app_data = tmp.path().join("app-data");
        fs::create_dir_all(&recap_dir)?;
        fs::write(
            recap_dir.join("r1.json"),
            sample_final_json("v-default-1", 1, 1790000001000, "默认开启测试"),
        )?;

        let state = WeTypeVoiceSyncState::default();

        // 1. State file does not exist -> defaults to enabled = true when recap_dir is valid
        let status = handle_action_with_paths(
            &state,
            "profile-new",
            &app_data,
            SERVER_ORIGIN,
            &recap_dir,
            "wetype_voice_status",
            &Value::Null,
        )?;
        assert_eq!(status["available"], true);
        assert_eq!(status["enabled"], true);
        assert_eq!(status["pendingCount"], 1);

        // 2. Legacy state JSON without `enabled` field -> defaults to enabled = true
        let legacy_path = account_state_path(&app_data, SERVER_ORIGIN, "profile-legacy");
        fs::create_dir_all(legacy_path.parent().unwrap())?;
        fs::write(&legacy_path, r#"{"syncedVersions":{"v-other":2}}"#)?;
        let legacy_status = handle_action_with_paths(
            &state,
            "profile-legacy",
            &app_data,
            SERVER_ORIGIN,
            &recap_dir,
            "wetype_voice_status",
            &Value::Null,
        )?;
        assert_eq!(legacy_status["enabled"], true);

        // 3. Explicit setEnabled(false) persists false and is respected across reloads & watcher polls
        handle_action_with_paths(
            &state,
            "profile-new",
            &app_data,
            SERVER_ORIGIN,
            &recap_dir,
            "wetype_voice_set_enabled",
            &json!({ "enabled": false }),
        )?;
        let paused_status = handle_action_with_paths(
            &state,
            "profile-new",
            &app_data,
            SERVER_ORIGIN,
            &recap_dir,
            "wetype_voice_status",
            &Value::Null,
        )?;
        assert_eq!(paused_status["available"], true);
        assert_eq!(paused_status["enabled"], false);

        // Watcher must not emit when persisted state is explicitly paused
        let (mut watch, mut path_cache) = ActiveWatch::new(
            "profile-new".to_owned(),
            app_data.clone(),
            SERVER_ORIGIN.to_owned(),
            recap_dir.clone(),
            MAX_JSON_FILE_BYTES,
        )
        .unwrap();
        let t0 = Instant::now();
        fs::write(
            recap_dir.join("r2.json"),
            sample_final_json("v-default-2", 1, 1790000002000, "暂停期间新录音"),
        )?;
        assert!(watch
            .poll_once(t0, WATCH_DEBOUNCE_DURATION, MAX_JSON_FILE_BYTES, &mut path_cache)
            .is_empty());
        assert!(watch
            .poll_once(
                t0 + Duration::from_millis(1200),
                WATCH_DEBOUNCE_DURATION,
                MAX_JSON_FILE_BYTES,
                &mut path_cache,
            )
            .is_empty());
        Ok(())
    }

    #[test]
    fn scans_and_watches_version_zero_short_recording_with_empty_html_without_baseline_swallow() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let recap_dir = tmp.path().join("recap-details");
        let app_data = tmp.path().join("app-data");
        fs::create_dir_all(&recap_dir)?;

        let short_v0 = |asr: &str, updated_at: i64| {
            json!({
                "isFinal": true,
                "sessionStatus": 2,
                "voiceID": "v-short-0",
                "version": 0,
                "title": "短录音",
                "updatedAt": updated_at,
                "asrText": asr,
                "html": "",
                "responseMetadata": {
                    "status": "FINAL",
                    "preResumeVoiceTimeMS": 2500
                }
            })
            .to_string()
        };

        // Pre-existing unsynced version == 0 short recording with empty HTML
        let path = recap_dir.join("short.json");
        fs::write(&path, short_v0("刚录完的短录音", 1790000010000))?;

        let scan = scan_final_records(&recap_dir, MAX_JSON_FILE_BYTES);
        assert!(scan.available);
        assert_eq!(scan.records.len(), 1);
        assert_eq!(scan.records[0].payload.external_version, 0);
        assert_eq!(scan.records[0].payload.transcript_text, "刚录完的短录音");
        assert_eq!(scan.records[0].payload.raw_html, "");

        // ActiveWatch baseline must NOT permanently swallow unsynced version == 0 records
        let (mut watch, mut path_cache) = ActiveWatch::new(
            "profile-v0".to_owned(),
            app_data.clone(),
            SERVER_ORIGIN.to_owned(),
            recap_dir.clone(),
            MAX_JSON_FILE_BYTES,
        )
        .unwrap();

        let t0 = Instant::now();
        // Re-writing the version == 0 file (e.g. ASR finalized) triggers emission after 1s debounce
        fs::write(&path, short_v0("刚录完的短录音补充内容", 1790000011000))?;
        assert!(watch
            .poll_once(t0, WATCH_DEBOUNCE_DURATION, MAX_JSON_FILE_BYTES, &mut path_cache)
            .is_empty());
        let emitted = watch.poll_once(
            t0 + Duration::from_millis(1100),
            WATCH_DEBOUNCE_DURATION,
            MAX_JSON_FILE_BYTES,
            &mut path_cache,
        );
        assert_eq!(emitted.len(), 1);
        assert_eq!(emitted[0].external_voice_id, "v-short-0");
        assert_eq!(emitted[0].external_version, 0);

        // Once synced at version == 0, same version is deduplicated and not re-emitted
        let state = WeTypeVoiceSyncState::default();
        handle_action_with_paths(
            &state,
            "profile-v0",
            &app_data,
            SERVER_ORIGIN,
            &recap_dir,
            "wetype_voice_mark_synced",
            &json!({
                "externalVoiceId": "v-short-0",
                "externalVersion": 0,
                "status": "created",
                "syncedAt": 1790000012000i64
            }),
        )?;
        let status = handle_action_with_paths(
            &state,
            "profile-v0",
            &app_data,
            SERVER_ORIGIN,
            &recap_dir,
            "wetype_voice_status",
            &Value::Null,
        )?;
        assert_eq!(status["pendingCount"], 0);

        let (mut watch_after_sync, mut path_cache_2) = ActiveWatch::new(
            "profile-v0".to_owned(),
            app_data.clone(),
            SERVER_ORIGIN.to_owned(),
            recap_dir.clone(),
            MAX_JSON_FILE_BYTES,
        )
        .unwrap();
        let t1 = t0 + Duration::from_secs(5);
        fs::write(&path, short_v0("同版本再次写入不应重复上传", 1790000013000))?;
        assert!(watch_after_sync
            .poll_once(t1, WATCH_DEBOUNCE_DURATION, MAX_JSON_FILE_BYTES, &mut path_cache_2)
            .is_empty());
        assert!(watch_after_sync
            .poll_once(
                t1 + Duration::from_millis(1200),
                WATCH_DEBOUNCE_DURATION,
                MAX_JSON_FILE_BYTES,
                &mut path_cache_2,
            )
            .is_empty());
        Ok(())
    }

    #[test]
    fn list_history_sorts_by_recorded_at_descending() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let recap_dir = tmp.path().join("recap-details");
        let app_data = tmp.path().join("app-data");
        fs::create_dir_all(&recap_dir)?;

        fs::write(
            recap_dir.join("old.json"),
            sample_final_json("v-old", 1, 1790000001000, "最早录音"),
        )?;
        fs::write(
            recap_dir.join("newest.json"),
            sample_final_json("v-newest", 1, 1790000009000, "最新录音"),
        )?;
        fs::write(
            recap_dir.join("mid.json"),
            sample_final_json("v-mid", 1, 1790000005000, "中间录音"),
        )?;

        let state = WeTypeVoiceSyncState::default();
        let res = handle_action_with_paths(
            &state,
            "profile-sort",
            &app_data,
            SERVER_ORIGIN,
            &recap_dir,
            "wetype_voice_list_history",
            &json!({}),
        )?;
        let ids: Vec<&str> = res["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["externalVoiceId"].as_str().unwrap())
            .collect();
        assert_eq!(ids, vec!["v-newest", "v-mid", "v-old"]);
        Ok(())
    }
}
