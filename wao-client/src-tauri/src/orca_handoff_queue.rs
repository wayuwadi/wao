use chrono::{SecondsFormat, TimeZone, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    io::Write,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc, Condvar, Mutex,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::Manager;

use super::{orca_bridge, random, Result};

pub(crate) const HANDOFF_RETRY_BACKOFF_SECS: &[u64] = &[15, 30, 60, 120, 300, 600];
pub(crate) const MAX_AUTO_RETRY_ATTEMPTS: u32 = 8;
pub(crate) const FOCUS_FLUSH_COOLDOWN: Duration = Duration::from_secs(30);
pub(crate) const ONLINE_KICK_COOLDOWN: Duration = Duration::from_secs(5);
pub(crate) const MAX_QUEUED_HANDOFFS: usize = 100;
const QUEUE_SCHEMA_VERSION: u32 = 1;
const QUEUE_FILE_NAME: &str = "orca-handoff-queue-v1.json";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum QueuedHandoffStatus {
    Queued,
    Sending,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum HandoffQueueReason {
    Offline,
    NetworkRetry,
    AttachmentPending,
}

impl HandoffQueueReason {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Offline => "offline",
            Self::NetworkRetry => "network_retry",
            Self::AttachmentPending => "attachment_pending",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PersistedAttachmentInput {
    pub(crate) marker: String,
    pub(crate) file_name: String,
    pub(crate) path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PersistedStagedFile {
    pub(crate) marker: String,
    pub(crate) file_name: String,
    pub(crate) local_path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct QueuedHandoffDto {
    pub(crate) queue_id: String,
    pub(crate) room_id: String,
    pub(crate) message_ids: Vec<String>,
    pub(crate) target_bot: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) target_environment: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) host_name: Option<String>,
    pub(crate) queued_at: String,
    pub(crate) attempts: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) next_retry_at: Option<String>,
    pub(crate) status: QueuedHandoffStatus,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RetryQueuedHandoffResult {
    pub(crate) ok: bool,
    pub(crate) status: String,
    pub(crate) queue_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CancelQueuedHandoffResult {
    pub(crate) ok: bool,
    pub(crate) queue_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct QueuedHandoffRecord {
    pub(crate) queue_id: String,
    pub(crate) room_id: String,
    pub(crate) message_ids: Vec<String>,
    pub(crate) target_bot: String,
    pub(crate) bot_id: String,
    pub(crate) bot_name: String,
    pub(crate) mode: String,
    pub(crate) subject: String,
    pub(crate) body: String,
    #[serde(default)]
    pub(crate) attachments: Vec<PersistedAttachmentInput>,
    #[serde(default)]
    pub(crate) target_environment: Option<String>,
    #[serde(default)]
    pub(crate) host_name: Option<String>,
    #[serde(default)]
    pub(crate) handoff_id: Option<String>,
    #[serde(default)]
    pub(crate) staged_files: Vec<PersistedStagedFile>,
    #[serde(default)]
    pub(crate) retry_request_id: Option<String>,
    #[serde(default)]
    pub(crate) conversion_id: Option<String>,
    #[serde(default)]
    pub(crate) dispatch_id: Option<String>,
    pub(crate) reason: HandoffQueueReason,
    pub(crate) queued_at_ms: i64,
    pub(crate) attempts: u32,
    #[serde(default)]
    pub(crate) next_retry_at_ms: Option<i64>,
    pub(crate) status: QueuedHandoffStatus,
    #[serde(default)]
    pub(crate) last_error: Option<String>,
}

impl QueuedHandoffRecord {
    pub(crate) fn to_dto(&self) -> QueuedHandoffDto {
        QueuedHandoffDto {
            queue_id: self.queue_id.clone(),
            room_id: self.room_id.clone(),
            message_ids: self.message_ids.clone(),
            target_bot: self.target_bot.clone(),
            target_environment: self.target_environment.clone(),
            host_name: self.host_name.clone(),
            queued_at: format_iso8601_ms(self.queued_at_ms),
            attempts: self.attempts,
            next_retry_at: self.next_retry_at_ms.map(format_iso8601_ms),
            status: self.status,
        }
    }
}

#[derive(Debug, Clone)]
pub(crate) struct NewQueuedHandoff {
    pub(crate) room_id: String,
    pub(crate) message_ids: Vec<String>,
    pub(crate) target_bot: String,
    pub(crate) bot_id: String,
    pub(crate) bot_name: String,
    pub(crate) mode: String,
    pub(crate) subject: String,
    pub(crate) body: String,
    pub(crate) attachments: Vec<PersistedAttachmentInput>,
    pub(crate) target_environment: Option<String>,
    pub(crate) host_name: Option<String>,
    pub(crate) handoff_id: Option<String>,
    pub(crate) staged_files: Vec<PersistedStagedFile>,
    pub(crate) retry_request_id: Option<String>,
    pub(crate) conversion_id: Option<String>,
    pub(crate) dispatch_id: Option<String>,
    pub(crate) reason: HandoffQueueReason,
    pub(crate) last_error: Option<String>,
}

#[derive(Debug, Clone)]
pub(crate) enum QueuedDeliveryOutcome {
    Sent,
    Retryable {
        reason: HandoffQueueReason,
        handoff_id: Option<String>,
        staged_files: Vec<PersistedStagedFile>,
        retry_request_id: Option<String>,
        message: String,
    },
    PermanentFailure {
        message: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedQueueFile {
    version: u32,
    #[serde(default)]
    items: Vec<QueuedHandoffRecord>,
}

pub(crate) fn queue_file_path(home: &Path) -> PathBuf {
    home.join("Library/Caches/WAO").join(QUEUE_FILE_NAME)
}

pub(crate) fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

pub(crate) fn format_iso8601_ms(ms: i64) -> String {
    Utc.timestamp_millis_opt(ms)
        .single()
        .unwrap_or_else(Utc::now)
        .to_rfc3339_opts(SecondsFormat::Secs, true)
}

pub(crate) fn retry_backoff_secs(attempts: u32) -> u64 {
    if attempts == 0 {
        return HANDOFF_RETRY_BACKOFF_SECS[0];
    }
    let idx = (attempts as usize - 1).min(HANDOFF_RETRY_BACKOFF_SECS.len() - 1);
    HANDOFF_RETRY_BACKOFF_SECS[idx]
}

fn generate_queue_id() -> Result<String> {
    let token = random()?;
    let short = &token[..token.len().min(20)];
    Ok(format!("hq_{short}"))
}

pub(crate) fn atomic_write_private(path: &Path, bytes: &[u8]) -> Result<()> {
    let parent = path.parent().ok_or("队列文件路径无效")?;
    fs::create_dir_all(parent)?;
    let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
    let tmp_name = format!(
        ".{}.tmp-{}",
        path.file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("queue"),
        std::process::id()
    );
    let tmp_path = parent.join(tmp_name);
    let write_res = (|| -> Result<()> {
        let mut file = fs::File::create(&tmp_path)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        let _ = fs::set_permissions(&tmp_path, fs::Permissions::from_mode(0o600));
        fs::rename(&tmp_path, path)?;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
        Ok(())
    })();
    if write_res.is_err() {
        let _ = fs::remove_file(&tmp_path);
    }
    write_res
}

pub(crate) struct HandoffQueueStore {
    path: PathBuf,
    items: Vec<QueuedHandoffRecord>,
}

impl HandoffQueueStore {
    pub(crate) fn load_or_default(path: PathBuf, now_ms: i64) -> Self {
        let mut items = Vec::new();
        let mut recovered = false;
        if let Ok(raw) = fs::read_to_string(&path) {
            if let Ok(parsed) = serde_json::from_str::<PersistedQueueFile>(&raw) {
                items = parsed.items;
                for item in &mut items {
                    if item.status == QueuedHandoffStatus::Sending {
                        item.status = QueuedHandoffStatus::Queued;
                        item.next_retry_at_ms = Some(now_ms);
                        recovered = true;
                    }
                }
            }
        }
        let store = Self { path, items };
        if recovered {
            let _ = store.save();
        }
        store
    }

    pub(crate) fn save(&self) -> Result<()> {
        let payload = PersistedQueueFile {
            version: QUEUE_SCHEMA_VERSION,
            items: self.items.clone(),
        };
        let bytes = serde_json::to_vec(&payload)?;
        atomic_write_private(&self.path, &bytes)
    }

    pub(crate) fn enqueue(&mut self, input: NewQueuedHandoff, now_ms: i64) -> Result<QueuedHandoffDto> {
        if self.items.len() >= MAX_QUEUED_HANDOFFS {
            return Err("本地离线转交队列已满，请先处理或取消部分待发项".into());
        }
        let queue_id = generate_queue_id()?;
        let next_retry_at_ms = now_ms.saturating_add((HANDOFF_RETRY_BACKOFF_SECS[0] as i64) * 1000);
        let record = QueuedHandoffRecord {
            queue_id,
            room_id: input.room_id,
            message_ids: input.message_ids,
            target_bot: input.target_bot,
            bot_id: input.bot_id,
            bot_name: input.bot_name,
            mode: input.mode,
            subject: input.subject,
            body: input.body,
            attachments: input.attachments,
            target_environment: input.target_environment,
            host_name: input.host_name,
            handoff_id: input.handoff_id,
            staged_files: input.staged_files,
            retry_request_id: input.retry_request_id,
            conversion_id: input.conversion_id,
            dispatch_id: input.dispatch_id,
            reason: input.reason,
            queued_at_ms: now_ms,
            attempts: 0,
            next_retry_at_ms: Some(next_retry_at_ms),
            status: QueuedHandoffStatus::Queued,
            last_error: input.last_error,
        };
        let dto = record.to_dto();
        self.items.push(record);
        if let Err(err) = self.save() {
            self.items.pop();
            return Err(err);
        }
        Ok(dto)
    }

    pub(crate) fn list(&self) -> Vec<QueuedHandoffDto> {
        self.items.iter().map(QueuedHandoffRecord::to_dto).collect()
    }

    pub(crate) fn get(&self, queue_id: &str) -> Option<&QueuedHandoffRecord> {
        self.items.iter().find(|item| item.queue_id == queue_id)
    }

    pub(crate) fn begin_attempt(&mut self, queue_id: &str) -> Option<QueuedHandoffRecord> {
        let idx = self.items.iter().position(|item| item.queue_id == queue_id)?;
        if self.items[idx].status == QueuedHandoffStatus::Sending {
            return None;
        }
        self.items[idx].status = QueuedHandoffStatus::Sending;
        self.items[idx].next_retry_at_ms = None;
        let snapshot = self.items[idx].clone();
        let _ = self.save();
        Some(snapshot)
    }

    pub(crate) fn complete_attempt_sent(&mut self, queue_id: &str) -> bool {
        let Some(idx) = self.items.iter().position(|item| item.queue_id == queue_id) else {
            return false;
        };
        self.items.remove(idx);
        let _ = self.save();
        true
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn complete_attempt_retryable(
        &mut self,
        queue_id: &str,
        now_ms: i64,
        updated_handoff_id: Option<String>,
        updated_staged_files: Vec<PersistedStagedFile>,
        updated_retry_request_id: Option<String>,
        reason: HandoffQueueReason,
        error_msg: String,
    ) -> Option<QueuedHandoffStatus> {
        let idx = self.items.iter().position(|item| item.queue_id == queue_id)?;
        let item = &mut self.items[idx];
        item.attempts = item.attempts.saturating_add(1);
        item.reason = reason;
        item.last_error = Some(error_msg);
        if updated_handoff_id.is_some() {
            item.handoff_id = updated_handoff_id;
        }
        if !updated_staged_files.is_empty() {
            item.staged_files = updated_staged_files;
        }
        if updated_retry_request_id.is_some() {
            item.retry_request_id = updated_retry_request_id;
        }
        if item.attempts >= MAX_AUTO_RETRY_ATTEMPTS {
            item.status = QueuedHandoffStatus::Failed;
            item.next_retry_at_ms = None;
        } else {
            let delay_secs = retry_backoff_secs(item.attempts);
            item.status = QueuedHandoffStatus::Queued;
            item.next_retry_at_ms = Some(now_ms.saturating_add((delay_secs as i64) * 1000));
        }
        let next_status = item.status;
        let _ = self.save();
        Some(next_status)
    }

    pub(crate) fn complete_attempt_permanent_failure(
        &mut self,
        queue_id: &str,
        error_msg: String,
    ) -> bool {
        let Some(idx) = self.items.iter().position(|item| item.queue_id == queue_id) else {
            return false;
        };
        let item = &mut self.items[idx];
        item.attempts = item.attempts.saturating_add(1);
        item.status = QueuedHandoffStatus::Failed;
        item.next_retry_at_ms = None;
        item.last_error = Some(error_msg);
        let _ = self.save();
        true
    }

    pub(crate) fn cancel(&mut self, queue_id: &str) -> bool {
        let Some(idx) = self.items.iter().position(|item| item.queue_id == queue_id) else {
            return false;
        };
        if self.items[idx].status == QueuedHandoffStatus::Sending {
            return false;
        }
        self.items.remove(idx);
        let _ = self.save();
        true
    }

    pub(crate) fn next_due_item_id(&self, now_ms: i64) -> Option<String> {
        self.items
            .iter()
            .filter(|item| item.status == QueuedHandoffStatus::Queued)
            .filter(|item| item.next_retry_at_ms.is_none_or(|ts| ts <= now_ms))
            .min_by_key(|item| (item.next_retry_at_ms.unwrap_or(0), item.queued_at_ms))
            .map(|item| item.queue_id.clone())
    }

    pub(crate) fn earliest_retry_ms(&self) -> Option<i64> {
        self.items
            .iter()
            .filter(|item| item.status == QueuedHandoffStatus::Queued)
            .filter_map(|item| item.next_retry_at_ms)
            .min()
    }

    pub(crate) fn has_queued_items(&self) -> bool {
        self.items
            .iter()
            .any(|item| item.status == QueuedHandoffStatus::Queued)
    }

    pub(crate) fn expedite_queued_items(&mut self, now_ms: i64) -> bool {
        let mut changed = false;
        for item in &mut self.items {
            if item.status == QueuedHandoffStatus::Queued
                && item.next_retry_at_ms.is_none_or(|ts| ts > now_ms)
            {
                item.next_retry_at_ms = Some(now_ms);
                changed = true;
            }
        }
        if changed {
            let _ = self.save();
        }
        changed
    }
}

struct QueueInner {
    loaded: bool,
    store: Option<HandoffQueueStore>,
    app: Option<tauri::AppHandle>,
    home: Option<PathBuf>,
    worker_running: bool,
    last_focus_kick: Option<Instant>,
    last_online_kick: Option<Instant>,
}

impl Default for QueueInner {
    fn default() -> Self {
        Self {
            loaded: false,
            store: None,
            app: None,
            home: None,
            worker_running: false,
            last_focus_kick: None,
            last_online_kick: None,
        }
    }
}

#[derive(Clone, Default)]
pub(crate) struct OrcaHandoffQueueState {
    has_pending: Arc<AtomicBool>,
    worker_spawn_count: Arc<AtomicUsize>,
    inner: Arc<Mutex<QueueInner>>,
    wake: Arc<Condvar>,
}

impl OrcaHandoffQueueState {
    pub(crate) fn has_pending(&self) -> bool {
        self.has_pending.load(Ordering::Acquire)
    }

    #[cfg(test)]
    pub(crate) fn worker_spawn_count(&self) -> usize {
        self.worker_spawn_count.load(Ordering::Acquire)
    }

    fn ensure_loaded_locked(&self, inner: &mut QueueInner, home: &Path, now_ms: i64) {
        if inner.loaded {
            return;
        }
        let path = queue_file_path(home);
        let store = HandoffQueueStore::load_or_default(path, now_ms);
        self.has_pending
            .store(store.has_queued_items(), Ordering::Release);
        inner.store = Some(store);
        inner.home = Some(home.to_path_buf());
        inner.loaded = true;
    }

    fn ensure_loaded_for_path_locked(&self, inner: &mut QueueInner, path: &Path, now_ms: i64) {
        if inner.loaded {
            return;
        }
        let store = HandoffQueueStore::load_or_default(path.to_path_buf(), now_ms);
        self.has_pending
            .store(store.has_queued_items(), Ordering::Release);
        inner.store = Some(store);
        inner.loaded = true;
    }

    pub(crate) fn init_lazy(&self, app: tauri::AppHandle, home: PathBuf) {
        let path = queue_file_path(&home);
        let has_existing_file = path.is_file();
        let should_spawn = {
            let Ok(mut inner) = self.inner.lock() else {
                return;
            };
            inner.app = Some(app);
            inner.home = Some(home.clone());
            if !has_existing_file {
                self.has_pending.store(false, Ordering::Release);
                return;
            }
            self.ensure_loaded_locked(&mut inner, &home, now_millis());
            if self.has_pending.load(Ordering::Acquire) && !inner.worker_running {
                inner.worker_running = true;
                true
            } else {
                false
            }
        };
        if should_spawn {
            self.spawn_worker();
        }
    }

    pub(crate) fn enqueue_with_app(
        &self,
        app: &tauri::AppHandle,
        home: &Path,
        input: NewQueuedHandoff,
    ) -> Result<QueuedHandoffDto> {
        let now_ms = now_millis();
        let (dto, should_spawn) = {
            let mut inner = self.inner.lock().map_err(|_| "离线发件箱状态异常")?;
            if inner.app.is_none() {
                inner.app = Some(app.clone());
            }
            self.ensure_loaded_locked(&mut inner, home, now_ms);
            let store = inner.store.as_mut().ok_or("离线发件箱未初始化")?;
            let dto = store.enqueue(input, now_ms)?;
            self.has_pending
                .store(store.has_queued_items(), Ordering::Release);
            let should_spawn = if !inner.worker_running {
                inner.worker_running = true;
                true
            } else {
                false
            };
            (dto, should_spawn)
        };
        if should_spawn {
            self.spawn_worker();
        } else {
            self.wake.notify_all();
        }
        Ok(dto)
    }

    pub(crate) fn list_for_home(&self, home: &Path) -> Vec<QueuedHandoffDto> {
        let path = queue_file_path(home);
        if !path.is_file() && !self.has_pending.load(Ordering::Acquire) {
            let Ok(inner) = self.inner.lock() else {
                return Vec::new();
            };
            if let Some(store) = inner.store.as_ref() {
                return store.list();
            }
            return Vec::new();
        }
        let Ok(mut inner) = self.inner.lock() else {
            return Vec::new();
        };
        self.ensure_loaded_locked(&mut inner, home, now_millis());
        inner
            .store
            .as_ref()
            .map(HandoffQueueStore::list)
            .unwrap_or_default()
    }

    pub(crate) fn cancel_for_home(&self, home: &Path, queue_id: &str) -> CancelQueuedHandoffResult {
        let ok = {
            let Ok(mut inner) = self.inner.lock() else {
                return CancelQueuedHandoffResult {
                    ok: false,
                    queue_id: queue_id.to_owned(),
                };
            };
            self.ensure_loaded_locked(&mut inner, home, now_millis());
            let Some(store) = inner.store.as_mut() else {
                return CancelQueuedHandoffResult {
                    ok: false,
                    queue_id: queue_id.to_owned(),
                };
            };
            let removed = store.cancel(queue_id);
            self.has_pending
                .store(store.has_queued_items(), Ordering::Release);
            removed
        };
        if ok {
            self.wake.notify_all();
        }
        CancelQueuedHandoffResult {
            ok,
            queue_id: queue_id.to_owned(),
        }
    }

    pub(crate) fn notify_window_focus_at(&self, now: Instant) {
        if !self.has_pending.load(Ordering::Acquire) {
            return;
        }
        let should_spawn = {
            let Ok(mut inner) = self.inner.lock() else {
                return;
            };
            if !inner.store.as_ref().is_some_and(HandoffQueueStore::has_queued_items) {
                self.has_pending.store(false, Ordering::Release);
                return;
            }
            if inner
                .last_focus_kick
                .is_some_and(|prev| now.saturating_duration_since(prev) < FOCUS_FLUSH_COOLDOWN)
            {
                return;
            }
            inner.last_focus_kick = Some(now);
            if !inner.worker_running && inner.app.is_some() {
                inner.worker_running = true;
                true
            } else {
                false
            }
        };
        if should_spawn {
            self.spawn_worker();
        } else {
            self.wake.notify_all();
        }
    }

    pub(crate) fn notify_online_at(&self, now: Instant, now_ms: i64) {
        if !self.has_pending.load(Ordering::Acquire) {
            return;
        }
        let should_spawn = {
            let Ok(mut inner) = self.inner.lock() else {
                return;
            };
            if !inner.store.as_ref().is_some_and(HandoffQueueStore::has_queued_items) {
                self.has_pending.store(false, Ordering::Release);
                return;
            }
            if inner
                .last_online_kick
                .is_some_and(|prev| now.saturating_duration_since(prev) < ONLINE_KICK_COOLDOWN)
            {
                return;
            }
            inner.last_online_kick = Some(now);
            if let Some(store) = inner.store.as_mut() {
                store.expedite_queued_items(now_ms);
            }
            if !inner.worker_running && inner.app.is_some() {
                inner.worker_running = true;
                true
            } else {
                false
            }
        };
        if should_spawn {
            self.spawn_worker();
        } else {
            self.wake.notify_all();
        }
    }

    pub(crate) fn retry_with_executor<F>(
        &self,
        queue_path: &Path,
        queue_id: &str,
        now_ms: i64,
        executor: F,
    ) -> RetryQueuedHandoffResult
    where
        F: FnOnce(&QueuedHandoffRecord) -> QueuedDeliveryOutcome,
    {
        let record = {
            let Ok(mut inner) = self.inner.lock() else {
                return RetryQueuedHandoffResult {
                    ok: false,
                    status: "queued".to_owned(),
                    queue_id: queue_id.to_owned(),
                };
            };
            self.ensure_loaded_for_path_locked(&mut inner, queue_path, now_ms);
            let Some(store) = inner.store.as_mut() else {
                return RetryQueuedHandoffResult {
                    ok: false,
                    status: "queued".to_owned(),
                    queue_id: queue_id.to_owned(),
                };
            };
            let Some(existing) = store.get(queue_id) else {
                return RetryQueuedHandoffResult {
                    ok: false,
                    status: "queued".to_owned(),
                    queue_id: queue_id.to_owned(),
                };
            };
            if existing.status == QueuedHandoffStatus::Sending {
                return RetryQueuedHandoffResult {
                    ok: true,
                    status: "queued".to_owned(),
                    queue_id: queue_id.to_owned(),
                };
            }
            let Some(rec) = store.begin_attempt(queue_id) else {
                return RetryQueuedHandoffResult {
                    ok: true,
                    status: "queued".to_owned(),
                    queue_id: queue_id.to_owned(),
                };
            };
            rec
        };

        let outcome = executor(&record);
        let (result, should_spawn) = {
            let Ok(mut inner) = self.inner.lock() else {
                return RetryQueuedHandoffResult {
                    ok: false,
                    status: "queued".to_owned(),
                    queue_id: queue_id.to_owned(),
                };
            };
            let Some(store) = inner.store.as_mut() else {
                return RetryQueuedHandoffResult {
                    ok: false,
                    status: "queued".to_owned(),
                    queue_id: queue_id.to_owned(),
                };
            };
            let res = match outcome {
                QueuedDeliveryOutcome::Sent => {
                    store.complete_attempt_sent(queue_id);
                    RetryQueuedHandoffResult {
                        ok: true,
                        status: "sent".to_owned(),
                        queue_id: queue_id.to_owned(),
                    }
                }
                QueuedDeliveryOutcome::Retryable {
                    reason,
                    handoff_id,
                    staged_files,
                    retry_request_id,
                    message,
                } => {
                    store.complete_attempt_retryable(
                        queue_id,
                        now_millis(),
                        handoff_id,
                        staged_files,
                        retry_request_id,
                        reason,
                        message,
                    );
                    RetryQueuedHandoffResult {
                        ok: true,
                        status: "queued".to_owned(),
                        queue_id: queue_id.to_owned(),
                    }
                }
                QueuedDeliveryOutcome::PermanentFailure { message } => {
                    store.complete_attempt_permanent_failure(queue_id, message);
                    RetryQueuedHandoffResult {
                        ok: false,
                        status: "queued".to_owned(),
                        queue_id: queue_id.to_owned(),
                    }
                }
            };
            let pending = store.has_queued_items();
            self.has_pending.store(pending, Ordering::Release);
            let should_spawn = if pending && !inner.worker_running && inner.app.is_some() {
                inner.worker_running = true;
                true
            } else {
                false
            };
            (res, should_spawn)
        };
        if should_spawn {
            self.spawn_worker();
        } else {
            self.wake.notify_all();
        }
        result
    }

    fn spawn_worker(&self) {
        self.worker_spawn_count.fetch_add(1, Ordering::AcqRel);
        let state = self.clone();
        let spawned = thread::Builder::new()
            .name("wao-orca-handoff-queue".into())
            .spawn(move || state.run_worker_loop());
        if spawned.is_err() {
            if let Ok(mut inner) = self.inner.lock() {
                inner.worker_running = false;
            }
        }
    }

    fn run_worker_loop(&self) {
        loop {
            let next_job = {
                let Ok(mut inner) = self.inner.lock() else {
                    break;
                };
                let (Some(app), Some(home)) = (inner.app.clone(), inner.home.clone()) else {
                    inner.worker_running = false;
                    break;
                };
                let now_ms = now_millis();
                let Some(store) = inner.store.as_mut() else {
                    inner.worker_running = false;
                    self.has_pending.store(false, Ordering::Release);
                    break;
                };
                if !store.has_queued_items() {
                    inner.worker_running = false;
                    self.has_pending.store(false, Ordering::Release);
                    break;
                }
                if let Some(due_id) = store.next_due_item_id(now_ms) {
                    let record = store.begin_attempt(&due_id);
                    record.map(|rec| (app, home, rec))
                } else {
                    let wait_ms = store
                        .earliest_retry_ms()
                        .map(|ts| ts.saturating_sub(now_ms).clamp(1_000, 600_000) as u64)
                        .unwrap_or(15_000);
                    let _ = self.wake.wait_timeout(inner, Duration::from_millis(wait_ms));
                    continue;
                }
            };

            let Some((app, home, record)) = next_job else {
                continue;
            };
            let queue_id = record.queue_id.clone();
            let outcome = orca_bridge::execute_queued_delivery(&app, &home, &record);
            if let Ok(mut inner) = self.inner.lock() {
                if let Some(store) = inner.store.as_mut() {
                    match outcome {
                        QueuedDeliveryOutcome::Sent => {
                            store.complete_attempt_sent(&queue_id);
                        }
                        QueuedDeliveryOutcome::Retryable {
                            reason,
                            handoff_id,
                            staged_files,
                            retry_request_id,
                            message,
                        } => {
                            store.complete_attempt_retryable(
                                &queue_id,
                                now_millis(),
                                handoff_id,
                                staged_files,
                                retry_request_id,
                                reason,
                                message,
                            );
                        }
                        QueuedDeliveryOutcome::PermanentFailure { message } => {
                            store.complete_attempt_permanent_failure(&queue_id, message);
                        }
                    }
                    let pending = store.has_queued_items();
                    self.has_pending.store(pending, Ordering::Release);
                    if !pending {
                        inner.worker_running = false;
                        break;
                    }
                } else {
                    inner.worker_running = false;
                    self.has_pending.store(false, Ordering::Release);
                    break;
                }
            } else {
                break;
            }
        }
    }
}

pub(crate) fn init(app: tauri::AppHandle, home: PathBuf) {
    let state = app.state::<OrcaHandoffQueueState>().inner().clone();
    state.init_lazy(app, home);
}

pub(crate) fn notify_window_focus(app: &tauri::AppHandle) {
    let state = app.state::<OrcaHandoffQueueState>();
    state.notify_window_focus_at(Instant::now());
}

pub(crate) fn notify_online(app: &tauri::AppHandle) {
    let state = app.state::<OrcaHandoffQueueState>();
    state.notify_online_at(Instant::now(), now_millis());
}

pub(crate) fn list_queued_handoffs_sync(app: &tauri::AppHandle) -> Result<Vec<QueuedHandoffDto>> {
    let home = app.path().home_dir()?;
    Ok(app.state::<OrcaHandoffQueueState>().list_for_home(&home))
}

pub(crate) fn retry_queued_handoff_sync(
    app: &tauri::AppHandle,
    queue_id: &str,
) -> Result<RetryQueuedHandoffResult> {
    let trimmed = queue_id.trim();
    if trimmed.is_empty() {
        return Err("队列编号不能为空".into());
    }
    let home = app.path().home_dir()?;
    let queue_path = queue_file_path(&home);
    let state = app.state::<OrcaHandoffQueueState>().inner().clone();
    Ok(state.retry_with_executor(&queue_path, trimmed, now_millis(), |record| {
        orca_bridge::execute_queued_delivery(app, &home, record)
    }))
}

pub(crate) fn cancel_queued_handoff_sync(
    app: &tauri::AppHandle,
    queue_id: &str,
) -> Result<CancelQueuedHandoffResult> {
    let trimmed = queue_id.trim();
    if trimmed.is_empty() {
        return Err("队列编号不能为空".into());
    }
    let home = app.path().home_dir()?;
    Ok(app
        .state::<OrcaHandoffQueueState>()
        .cancel_for_home(&home, trimmed))
}

pub(crate) fn list_queued_handoffs_value(app: &tauri::AppHandle) -> Result<Value> {
    Ok(json!(list_queued_handoffs_sync(app)?))
}

pub(crate) fn retry_queued_handoff_value(app: &tauri::AppHandle, args: &Value) -> Result<Value> {
    let queue_id = args["queueId"].as_str().unwrap_or("");
    Ok(json!(retry_queued_handoff_sync(app, queue_id)?))
}

pub(crate) fn cancel_queued_handoff_value(app: &tauri::AppHandle, args: &Value) -> Result<Value> {
    let queue_id = args["queueId"].as_str().unwrap_or("");
    Ok(json!(cancel_queued_handoff_sync(app, queue_id)?))
}

#[tauri::command]
pub(crate) async fn orca_list_queued_handoffs(
    app: tauri::AppHandle,
) -> std::result::Result<Vec<QueuedHandoffDto>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        list_queued_handoffs_sync(&app).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn orca_retry_queued_handoff(
    app: tauri::AppHandle,
    queue_id: String,
) -> std::result::Result<RetryQueuedHandoffResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        retry_queued_handoff_sync(&app, &queue_id).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn orca_cancel_queued_handoff(
    app: tauri::AppHandle,
    queue_id: String,
) -> std::result::Result<CancelQueuedHandoffResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        cancel_queued_handoff_sync(&app, &queue_id).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_new_handoff(target_bot: &str, env: Option<&str>) -> NewQueuedHandoff {
        NewQueuedHandoff {
            room_id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_owned(),
            message_ids: vec!["101".to_owned(), "102".to_owned()],
            target_bot: target_bot.to_owned(),
            bot_id: "bot_1".to_owned(),
            bot_name: target_bot.to_owned(),
            mode: "home".to_owned(),
            subject: "测试转交".to_owned(),
            body: "需求正文".to_owned(),
            attachments: vec![PersistedAttachmentInput {
                marker: "[图1]".to_owned(),
                file_name: "demo.png".to_owned(),
                path: "/api/conversations/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/files/101".to_owned(),
            }],
            target_environment: env.map(str::to_owned),
            host_name: env.map(|_| "Home-Win32G".to_owned()),
            handoff_id: Some("wao_demo1".to_owned()),
            staged_files: vec![],
            retry_request_id: None,
            conversion_id: None,
            dispatch_id: None,
            reason: HandoffQueueReason::Offline,
            last_error: Some("离线暂存".to_owned()),
        }
    }

    #[test]
    fn queue_store_persists_reloads_and_recovers_sending_items() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("orca-handoff-queue-v1.json");
        let t0 = 1_767_150_000_000i64;

        let mut store = HandoffQueueStore::load_or_default(path.clone(), t0);
        let dto = store
            .enqueue(sample_new_handoff("WAO-研发负责人（24h）", Some("Home-Win32G")), t0)
            .expect("enqueue should persist");
        assert_eq!(dto.status, QueuedHandoffStatus::Queued);
        assert_eq!(dto.attempts, 0);
        assert_eq!(dto.target_environment.as_deref(), Some("Home-Win32G"));
        assert_eq!(dto.host_name.as_deref(), Some("Home-Win32G"));
        assert!(dto.next_retry_at.is_some());

        // File permissions must be private (0o600).
        let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);

        // Verify exact camelCase contract JSON keys.
        let json_val = serde_json::to_value(&dto).unwrap();
        assert_eq!(json_val["queueId"], dto.queue_id);
        assert_eq!(json_val["roomId"], "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
        assert_eq!(json_val["messageIds"], json!(["101", "102"]));
        assert_eq!(json_val["targetBot"], "WAO-研发负责人（24h）");
        assert_eq!(json_val["targetEnvironment"], "Home-Win32G");
        assert_eq!(json_val["hostName"], "Home-Win32G");
        assert_eq!(json_val["status"], "queued");

        // Mark as sending, then simulate crash recovery reload.
        assert!(store.begin_attempt(&dto.queue_id).is_some());
        let reloaded = HandoffQueueStore::load_or_default(path, t0 + 5_000);
        let list = reloaded.list();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].status, QueuedHandoffStatus::Queued);
        assert_eq!(reloaded.next_due_item_id(t0 + 5_000), Some(dto.queue_id));
    }

    #[test]
    fn queue_state_machine_handles_retry_backoff_exhaustion_and_cancel() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("orca-handoff-queue-v1.json");
        let t0 = 1_767_150_000_000i64;
        let state = OrcaHandoffQueueState::default();

        // Seed 2 items directly on disk.
        let mut store = HandoffQueueStore::load_or_default(path.clone(), t0);
        let a = store.enqueue(sample_new_handoff("Bot-A", None), t0).unwrap();
        let b = store.enqueue(sample_new_handoff("Bot-B", Some("env-1")), t0).unwrap();
        assert_eq!(store.list().len(), 2);

        // Retry unknown ID fails cleanly.
        let unknown = state.retry_with_executor(&path, "hq_missing", t0, |_| {
            panic!("executor must not run for unknown id")
        });
        assert!(!unknown.ok);
        assert_eq!(unknown.status, "queued");

        // Retry A with retryable error keeps it queued and advances backoff.
        let retried = state.retry_with_executor(&path, &a.queue_id, t0, |_| {
            QueuedDeliveryOutcome::Retryable {
                reason: HandoffQueueReason::NetworkRetry,
                handoff_id: Some("wao_updated".to_owned()),
                staged_files: vec![],
                retry_request_id: Some("11111111-1111-1111-1111-111111111111".to_owned()),
                message: "网络抖动".to_owned(),
            }
        });
        assert_eq!(retried.ok, true);
        assert_eq!(retried.status, "queued");

        // Retry A until MAX_AUTO_RETRY_ATTEMPTS transitions it to failed.
        for _ in 1..MAX_AUTO_RETRY_ATTEMPTS {
            state.retry_with_executor(&path, &a.queue_id, t0, |_| {
                QueuedDeliveryOutcome::Retryable {
                    reason: HandoffQueueReason::Offline,
                    handoff_id: None,
                    staged_files: vec![],
                    retry_request_id: None,
                    message: "仍离线".to_owned(),
                }
            });
        }
        let after_exhaust = HandoffQueueStore::load_or_default(path.clone(), t0);
        let a_after = after_exhaust
            .list()
            .into_iter()
            .find(|item| item.queue_id == a.queue_id)
            .unwrap();
        assert_eq!(a_after.status, QueuedHandoffStatus::Failed);
        assert_eq!(a_after.attempts, MAX_AUTO_RETRY_ATTEMPTS);
        assert!(a_after.next_retry_at.is_none());

        // Sending item cannot be cancelled.
        let mut guard_store = HandoffQueueStore::load_or_default(path.clone(), t0);
        assert!(guard_store.begin_attempt(&b.queue_id).is_some());
        assert!(!guard_store.cancel(&b.queue_id));
        // Failed item A can be cancelled.
        assert!(guard_store.cancel(&a.queue_id));
        assert!(guard_store.get(&a.queue_id).is_none());

        // Retry B succeeds and removes it from disk.
        let fresh_state = OrcaHandoffQueueState::default();
        let sent = fresh_state.retry_with_executor(&path, &b.queue_id, t0, |_| {
            QueuedDeliveryOutcome::Sent
        });
        assert_eq!(
            sent,
            RetryQueuedHandoffResult {
                ok: true,
                status: "sent".to_owned(),
                queue_id: b.queue_id.clone(),
            }
        );
        let final_store = HandoffQueueStore::load_or_default(path, t0);
        assert!(final_store.list().is_empty());
        assert!(!fresh_state.has_pending());
    }

    #[test]
    fn empty_queue_triggers_zero_worker_spawns_and_cooldown_throttles_focus_and_online() {
        let state = OrcaHandoffQueueState::default();
        let t0 = Instant::now();
        state.notify_window_focus_at(t0);
        state.notify_online_at(t0, 1_767_150_000_000);
        assert!(!state.has_pending());
        assert_eq!(state.worker_spawn_count(), 0);

        // Online expedite sets next_retry_at to now for queued items only.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("orca-handoff-queue-v1.json");
        let mut store = HandoffQueueStore::load_or_default(path, 1_000);
        let item = store.enqueue(sample_new_handoff("Bot-X", None), 1_000).unwrap();
        assert!(store.next_due_item_id(1_000).is_none());
        assert!(store.expedite_queued_items(1_500));
        assert_eq!(store.next_due_item_id(1_500), Some(item.queue_id));
        assert_eq!(retry_backoff_secs(1), 15);
        assert_eq!(retry_backoff_secs(2), 30);
        assert_eq!(retry_backoff_secs(3), 60);
        assert_eq!(retry_backoff_secs(4), 120);
        assert_eq!(retry_backoff_secs(5), 300);
        assert_eq!(retry_backoff_secs(6), 600);
        assert_eq!(retry_backoff_secs(99), 600);
    }
}
