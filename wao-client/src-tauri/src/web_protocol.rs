// Local webviews share the authenticated client only within their permitted scope.
use super::*;
use tauri::http::{Request, Response};
type Reply = Response<Vec<u8>>;

fn error(status: u16, message: &str) -> Reply {
    Response::builder()
        .status(status)
        .header("Content-Type", "application/json")
        .header("Cache-Control", "no-store")
        .body(
            json!({"code":status,"message":message,"data":null})
                .to_string()
                .into_bytes(),
        )
        .unwrap()
}

/// Tauri custom URI scheme responses are fully buffered in memory before delivery.
/// Returning 204 No Content permanently stops browser EventSource reconnection loops
/// per the WHATWG EventSource specification instead of hanging a worker thread for 45s.
fn sse_unsupported_reply() -> Reply {
    Response::builder()
        .status(204)
        .header("Cache-Control", "no-store")
        .body(Vec::new())
        .unwrap()
}

pub(super) fn is_unsupported_buffered_sse_request(
    method: &str,
    path: &str,
    accept: Option<&str>,
) -> bool {
    if !method.eq_ignore_ascii_case("GET") && !method.eq_ignore_ascii_case("HEAD") {
        return false;
    }
    let clean_path = path.split('?').next().unwrap_or(path);
    if matches!(clean_path, "/api/task-changes" | "/api/conversations/events") {
        return true;
    }
    accept.is_some_and(|header| {
        header
            .to_ascii_lowercase()
            .contains("text/event-stream")
    })
}

pub(super) fn is_unsupported_buffered_sse_response(method: &str, content_type: &str) -> bool {
    (method.eq_ignore_ascii_case("GET") || method.eq_ignore_ascii_case("HEAD"))
        && content_type
            .trim()
            .to_ascii_lowercase()
            .starts_with("text/event-stream")
}

pub(super) const MAX_API_FORWARD_WORKERS: usize = 12;

type ApiForwardJob = Box<dyn FnOnce() + Send + 'static>;

struct ApiForwardQueueState {
    jobs: std::collections::VecDeque<ApiForwardJob>,
    closed: bool,
}

struct ApiForwardPool {
    state: std::sync::Arc<(std::sync::Mutex<ApiForwardQueueState>, std::sync::Condvar)>,
    workers: Vec<std::thread::JoinHandle<()>>,
}

impl ApiForwardPool {
    fn new(worker_count: usize) -> Self {
        let count = worker_count.max(1);
        let state = std::sync::Arc::new((
            std::sync::Mutex::new(ApiForwardQueueState {
                jobs: std::collections::VecDeque::new(),
                closed: false,
            }),
            std::sync::Condvar::new(),
        ));
        let mut workers = Vec::with_capacity(count);
        for idx in 0..count {
            let shared = std::sync::Arc::clone(&state);
            let builder = std::thread::Builder::new().name(format!("wao-api-fwd-{idx}"));
            let handle = builder
                .spawn(move || loop {
                    let job = {
                        let (lock, cvar) = &*shared;
                        let mut guard = match lock.lock() {
                            Ok(g) => g,
                            Err(poisoned) => poisoned.into_inner(),
                        };
                        while guard.jobs.is_empty() && !guard.closed {
                            guard = match cvar.wait(guard) {
                                Ok(g) => g,
                                Err(poisoned) => poisoned.into_inner(),
                            };
                        }
                        if let Some(job) = guard.jobs.pop_front() {
                            job
                        } else {
                            break;
                        }
                    };
                    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(job));
                })
                .expect("failed to spawn api forward worker");
            workers.push(handle);
        }
        Self { state, workers }
    }

    fn execute<F>(&self, job: F)
    where
        F: FnOnce() + Send + 'static,
    {
        let (lock, cvar) = &*self.state;
        let mut guard = match lock.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        if guard.closed {
            return;
        }
        guard.jobs.push_back(Box::new(job));
        cvar.notify_one();
    }
}

impl Drop for ApiForwardPool {
    fn drop(&mut self) {
        {
            let (lock, cvar) = &*self.state;
            let mut guard = match lock.lock() {
                Ok(g) => g,
                Err(poisoned) => poisoned.into_inner(),
            };
            guard.closed = true;
            cvar.notify_all();
        }
        for handle in self.workers.drain(..) {
            let _ = handle.join();
        }
    }
}

fn api_forward_pool() -> &'static ApiForwardPool {
    static POOL: std::sync::OnceLock<ApiForwardPool> = std::sync::OnceLock::new();
    POOL.get_or_init(|| ApiForwardPool::new(MAX_API_FORWARD_WORKERS))
}

pub(super) fn chat_file_path(path: &str) -> bool {
    let parts: Vec<_> = path.split('/').collect();
    let ["", "api", "conversations", room, "files", sequence, attachment @ ..] = parts.as_slice() else {
        return false;
    };
    room.len() == 32
        && room.bytes().all(|b| b.is_ascii_hexdigit())
        && !sequence.is_empty()
        && sequence.bytes().all(|b| b.is_ascii_digit())
        && sequence.parse::<u64>().is_ok_and(|n| n > 0)
        && match attachment {
            [] => true,
            [index] => index.bytes().all(|b| b.is_ascii_digit())
                && index.parse::<u32>().is_ok_and(|n| (1..=10000).contains(&n)),
            _ => false,
        }
}

fn private_version_path(path: &str) -> bool {
    let parts: Vec<_> = path.split('/').collect();
    let ["", "api", "materials", "files", id, "versions", revision] = parts.as_slice() else {
        return false;
    };
    id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit())
        && revision.bytes().all(|b| b.is_ascii_digit())
        && revision.parse::<u64>().is_ok_and(|n| n > 0)
}

const MAX_CACHEABLE_MEDIA_BYTES: usize = 200 * 1024 * 1024;

fn valid_media_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub(super) fn is_cacheable_media_path(path: &str) -> bool {
    let parts: Vec<_> = path.split('/').collect();
    match parts.as_slice() {
        ["", "api", "images", id, "raw" | "preview"] => valid_media_id(id),
        ["", "api", "reference-images", id, "raw" | "preview"] => valid_media_id(id),
        ["", "api", "files", id, "download"] => valid_media_id(id),
        _ => private_version_path(path) || chat_file_path(path),
    }
}

pub(super) fn cacheable_media_key(dest: &tauri::Url) -> Option<String> {
    if dest.query().is_none() && is_cacheable_media_path(dest.path()) {
        return Some(dest.path().to_owned());
    }
    if dest.query() == Some("preview=true") && chat_file_path(dest.path()) {
        return Some(format!("{}?preview=true", dest.path()));
    }
    None
}

fn eviction_paths_for_delete(path: &str) -> Vec<String> {
    let parts: Vec<_> = path.split('/').collect();
    match parts.as_slice() {
        ["", "api", "images", id] if valid_media_id(id) => {
            vec![format!("/api/images/{id}/raw"), format!("/api/images/{id}/preview")]
        }
        ["", "api", "reference-images", id] if valid_media_id(id) => {
            vec![
                format!("/api/reference-images/{id}/raw"),
                format!("/api/reference-images/{id}/preview"),
            ]
        }
        ["", "api", "files", id] if valid_media_id(id) => {
            vec![format!("/api/files/{id}/download")]
        }
        _ => vec![],
    }
}

fn media_cache_dir(root: &Path, profile: &str) -> PathBuf {
    root.join("media-cache").join(profile)
}

fn parse_byte_range(header: &str, total: usize) -> std::result::Result<(usize, usize), ()> {
    if total == 0 {
        return Err(());
    }
    let trimmed = header.trim();
    if trimmed.len() < 6 || !trimmed[..5].eq_ignore_ascii_case("bytes") {
        return Err(());
    }
    let rest = trimmed[5..].trim_start();
    let Some(spec) = rest.strip_prefix('=') else {
        return Err(());
    };
    let spec = spec.trim();
    if spec.contains(',') {
        return Err(());
    }
    let Some((start_raw, end_raw)) = spec.split_once('-') else {
        return Err(());
    };
    if start_raw.is_empty() && end_raw.is_empty() {
        return Err(());
    }
    if start_raw.is_empty() {
        let suffix: usize = end_raw.parse().map_err(|_| ())?;
        if suffix == 0 {
            return Err(());
        }
        let start = total.saturating_sub(suffix);
        return Ok((start, total - 1));
    }
    let start: usize = start_raw.parse().map_err(|_| ())?;
    if start >= total {
        return Err(());
    }
    let end = if end_raw.is_empty() {
        total - 1
    } else {
        end_raw.parse::<usize>().map_err(|_| ())?.min(total - 1)
    };
    if end < start {
        return Err(());
    }
    Ok((start, end))
}

fn percent_decode_utf8(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub(super) fn extract_disposition_filename(disposition: &str) -> Option<String> {
    let mut name = String::new();
    for part in disposition.split(';').skip(1) {
        let p = part.trim();
        let lower = p.to_ascii_lowercase();
        if let Some(rest) = lower.strip_prefix("filename*=") {
            let value = &p[p.len() - rest.len()..];
            let trimmed = value.trim().trim_matches('"');
            let encoded = trimmed.split_once("''").map(|(_, n)| n).unwrap_or(trimmed);
            name = percent_decode_utf8(encoded);
            break;
        }
        if let Some(rest) = lower.strip_prefix("filename=") {
            let value = &p[p.len() - rest.len()..];
            name = value.trim().trim_matches('"').to_owned();
        }
    }
    let clean = name
        .trim_matches(|c: char| c.is_control() || c == '"')
        .trim();
    if clean.is_empty() {
        None
    } else {
        Some(clean.to_owned())
    }
}

fn infer_media_content_type_from_disposition(disposition: &str) -> Option<&'static str> {
    let clean = extract_disposition_filename(disposition)?;
    let (_, ext) = clean.rsplit_once('.')?;
    match ext.to_ascii_lowercase().as_str() {
        "mp4" | "m4v" => Some("video/mp4"),
        "mov" => Some("video/quicktime"),
        "webm" => Some("video/webm"),
        "ogv" => Some("video/ogg"),
        "mp3" => Some("audio/mpeg"),
        "m4a" => Some("audio/mp4"),
        "aac" => Some("audio/aac"),
        "wav" => Some("audio/wav"),
        "ogg" | "oga" | "opus" => Some("audio/ogg"),
        "flac" => Some("audio/flac"),
        _ => None,
    }
}

fn resolve_cached_media_content_type(
    path: &str,
    stored_ct: &str,
    disposition: &str,
    is_range: bool,
) -> String {
    let trimmed = stored_ct.trim();
    if private_version_path(path) && !is_range {
        return if trimmed.is_empty() {
            "application/octet-stream".to_owned()
        } else {
            trimmed.to_owned()
        };
    }
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("application/octet-stream") {
        if let Some(inferred) = infer_media_content_type_from_disposition(disposition) {
            return inferred.to_owned();
        }
    }
    if trimmed.is_empty() {
        "application/octet-stream".to_owned()
    } else {
        trimmed.to_owned()
    }
}

fn inline_disposition(disposition: &str) -> String {
    let trimmed = disposition.trim();
    if trimmed.len() >= 10 && trimmed[..10].eq_ignore_ascii_case("attachment") {
        let rest = &trimmed[10..];
        if rest.is_empty() || rest.starts_with(';') || rest.starts_with(' ') {
            return format!("inline{rest}");
        }
    }
    trimmed.to_owned()
}

fn build_media_head_or_slice_response(
    path: &str,
    total: usize,
    content_type: &str,
    content_disposition: &str,
    range_header: Option<&str>,
    head_only: bool,
    slice_bytes: Option<Vec<u8>>,
) -> Result<Reply> {
    if let Some(raw_range) = range_header.map(str::trim).filter(|s| !s.is_empty()) {
        return match parse_byte_range(raw_range, total) {
            Ok((start, end)) => {
                let slice_len = end - start + 1;
                let ct = resolve_cached_media_content_type(path, content_type, content_disposition, true);
                let disp = inline_disposition(content_disposition);
                let mut builder = Response::builder()
                    .status(206)
                    .header("Content-Type", ct)
                    .header("Content-Range", format!("bytes {start}-{end}/{total}"))
                    .header("Accept-Ranges", "bytes")
                    .header("Content-Length", slice_len.to_string())
                    .header("Cache-Control", "no-store")
                    .header("X-Content-Type-Options", "nosniff")
                    .header("Content-Security-Policy", "default-src 'none'; sandbox")
                    .header("X-WAO-Local-Cache", "hit");
                if !disp.is_empty() {
                    builder = builder.header("Content-Disposition", disp);
                }
                let body = if head_only {
                    Vec::new()
                } else {
                    slice_bytes.unwrap_or_default()
                };
                Ok(builder.body(body)?)
            }
            Err(()) => Ok(Response::builder()
                .status(416)
                .header("Content-Range", format!("bytes */{total}"))
                .header("Accept-Ranges", "bytes")
                .header("Content-Length", "0")
                .header("Cache-Control", "no-store")
                .header("X-WAO-Local-Cache", "hit")
                .body(Vec::new())?),
        };
    }
    let ct = resolve_cached_media_content_type(path, content_type, content_disposition, false);
    let mut builder = Response::builder()
        .status(200)
        .header("Content-Type", ct)
        .header("Accept-Ranges", "bytes")
        .header("Content-Length", total.to_string())
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Security-Policy", "default-src 'none'; sandbox")
        .header("X-WAO-Local-Cache", "hit");
    if !content_disposition.is_empty() {
        builder = builder.header("Content-Disposition", content_disposition);
    }
    let body = if head_only {
        Vec::new()
    } else {
        slice_bytes.unwrap_or_default()
    };
    Ok(builder.body(body)?)
}

fn build_media_response(
    path: &str,
    bytes: Vec<u8>,
    content_type: &str,
    content_disposition: &str,
    range_header: Option<&str>,
    head_only: bool,
) -> Result<Reply> {
    let total = bytes.len();
    let slice = if head_only {
        None
    } else if let Some(raw_range) = range_header.map(str::trim).filter(|s| !s.is_empty()) {
        match parse_byte_range(raw_range, total) {
            Ok((start, end)) => Some(bytes[start..=end].to_vec()),
            Err(()) => None,
        }
    } else {
        Some(bytes)
    };
    build_media_head_or_slice_response(
        path,
        total,
        content_type,
        content_disposition,
        range_header,
        head_only,
        slice,
    )
}

const MAX_VERIFIED_MEDIA_ENTRIES: usize = 512;

#[derive(Clone, Copy)]
struct VerifiedMediaMeta {
    len: u64,
    modified_nanos: u128,
    epoch: u64,
}

#[derive(Default)]
pub(super) struct VerifiedMediaCache {
    entries: Mutex<std::collections::HashMap<(String, String), VerifiedMediaMeta>>,
}

impl VerifiedMediaCache {
    fn file_meta(path: &Path) -> Option<(u64, u128)> {
        let meta = fs::metadata(path).ok()?;
        if !meta.is_file() || meta.len() == 0 {
            return None;
        }
        let modified_nanos = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        Some((meta.len(), modified_nanos))
    }

    fn is_verified(&self, profile: &str, sha: &str, len: u64, modified_nanos: u128, epoch: u64) -> bool {
        let Ok(guard) = self.entries.lock() else {
            return false;
        };
        guard
            .get(&(profile.to_owned(), sha.to_owned()))
            .is_some_and(|m| m.len == len && m.modified_nanos == modified_nanos && m.epoch == epoch)
    }

    fn record(&self, profile: &str, sha: &str, len: u64, modified_nanos: u128, epoch: u64) {
        let Ok(mut guard) = self.entries.lock() else {
            return;
        };
        let key = (profile.to_owned(), sha.to_owned());
        if guard.len() >= MAX_VERIFIED_MEDIA_ENTRIES && !guard.contains_key(&key) {
            guard.clear();
        }
        guard.insert(
            key,
            VerifiedMediaMeta {
                len,
                modified_nanos,
                epoch,
            },
        );
    }
}

static VERIFIED_MEDIA_CACHE: std::sync::LazyLock<VerifiedMediaCache> =
    std::sync::LazyLock::new(VerifiedMediaCache::default);

#[allow(clippy::too_many_arguments)]
pub(super) fn read_verified_cached_media_with_cache(
    cache: &VerifiedMediaCache,
    profile: &str,
    file_path: &Path,
    expected_sha: &str,
    media_epoch: u64,
    dest_path: &str,
    content_type: &str,
    content_disposition: &str,
    range_header: Option<&str>,
    head_only: bool,
) -> Result<Option<(Reply, bool, usize)>> {
    let Some((len, modified_nanos)) = VerifiedMediaCache::file_meta(file_path) else {
        return Ok(None);
    };
    let total = len as usize;
    if cache.is_verified(profile, expected_sha, len, modified_nanos, media_epoch) {
        if head_only {
            let reply = build_media_head_or_slice_response(
                dest_path,
                total,
                content_type,
                content_disposition,
                range_header,
                true,
                None,
            )?;
            return Ok(Some((reply, false, 0)));
        }
        if let Some(raw_range) = range_header.map(str::trim).filter(|s| !s.is_empty()) {
            return match parse_byte_range(raw_range, total) {
                Ok((start, end)) => {
                    use std::io::{Read, Seek, SeekFrom};
                    let slice_len = end - start + 1;
                    let Ok(mut file) = fs::File::open(file_path) else {
                        return Ok(None);
                    };
                    if file.seek(SeekFrom::Start(start as u64)).is_err() {
                        return Ok(None);
                    }
                    let mut buf = vec![0u8; slice_len];
                    if file.read_exact(&mut buf).is_err() {
                        return Ok(None);
                    }
                    let reply = build_media_head_or_slice_response(
                        dest_path,
                        total,
                        content_type,
                        content_disposition,
                        range_header,
                        false,
                        Some(buf),
                    )?;
                    Ok(Some((reply, false, slice_len)))
                }
                Err(()) => {
                    let reply = build_media_head_or_slice_response(
                        dest_path,
                        total,
                        content_type,
                        content_disposition,
                        range_header,
                        false,
                        None,
                    )?;
                    Ok(Some((reply, false, 0)))
                }
            };
        }
        let Ok(bytes) = fs::read(file_path) else {
            return Ok(None);
        };
        if bytes.len() as u64 != len {
            return Ok(None);
        }
        let bytes_read = bytes.len();
        let reply = build_media_response(
            dest_path,
            bytes,
            content_type,
            content_disposition,
            range_header,
            false,
        )?;
        return Ok(Some((reply, false, bytes_read)));
    }

    let Ok(bytes) = fs::read(file_path) else {
        return Ok(None);
    };
    if bytes.is_empty() || hash(&bytes) != expected_sha {
        return Ok(None);
    }
    let bytes_read = bytes.len();
    cache.record(profile, expected_sha, len, modified_nanos, media_epoch);
    let reply = build_media_response(
        dest_path,
        bytes,
        content_type,
        content_disposition,
        range_header,
        head_only,
    )?;
    Ok(Some((reply, true, bytes_read)))
}

fn media_cache_lookup(db: &Connection, path: &str) -> Result<Option<(String, String, String)>> {
    Ok(db
        .query_row(
            "SELECT sha256, content_type, file_name FROM media_cache WHERE path=?",
            [path],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)),
        )
        .optional()?)
}

#[derive(Default)]
struct MediaWriteTracker {
    in_flight: Mutex<std::collections::HashSet<(String, String)>>,
    changed: std::sync::Condvar,
}

struct MediaWriteClaim {
    tracker: Arc<MediaWriteTracker>,
    key: (String, String),
}

impl MediaWriteTracker {
    fn try_claim(self: &Arc<Self>, profile: &str, cache_key: &str) -> Option<MediaWriteClaim> {
        let key = (profile.to_owned(), cache_key.to_owned());
        let mut set = self.in_flight.lock().ok()?;
        if !set.insert(key.clone()) {
            return None;
        }
        Some(MediaWriteClaim {
            tracker: Arc::clone(self),
            key,
        })
    }

    fn wait_if_inflight(&self, profile: &str, cache_key: &str, timeout: Duration) {
        let key = (profile.to_owned(), cache_key.to_owned());
        let deadline = std::time::Instant::now() + timeout;
        let Ok(mut set) = self.in_flight.lock() else {
            return;
        };
        while set.contains(&key) {
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            if remaining.is_zero() {
                break;
            }
            let Ok((guard, wait_res)) = self.changed.wait_timeout(set, remaining) else {
                break;
            };
            set = guard;
            if wait_res.timed_out() {
                break;
            }
        }
    }
}

impl Drop for MediaWriteClaim {
    fn drop(&mut self) {
        if let Ok(mut set) = self.tracker.in_flight.lock() {
            set.remove(&self.key);
            self.tracker.changed.notify_all();
        }
    }
}

static INFLIGHT_MEDIA_WRITES: std::sync::LazyLock<Arc<MediaWriteTracker>> =
    std::sync::LazyLock::new(|| Arc::new(MediaWriteTracker::default()));

static MEDIA_CACHE_EPOCH: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static WARM_GENERATION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum ChatFileFetchErrorKind {
    Permanent,
    Offline,
    Network,
}

#[derive(Debug, Clone)]
pub(super) struct ChatFileFetchError {
    pub(super) message: String,
    pub(super) retryable: bool,
    pub(super) kind: ChatFileFetchErrorKind,
}

impl ChatFileFetchError {
    pub(super) fn permanent(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            retryable: false,
            kind: ChatFileFetchErrorKind::Permanent,
        }
    }

    pub(super) fn offline(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            retryable: false,
            kind: ChatFileFetchErrorKind::Offline,
        }
    }

    pub(super) fn transient(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            retryable: true,
            kind: ChatFileFetchErrorKind::Network,
        }
    }
}

struct InFlightDownloadSlot {
    result: Mutex<Option<std::result::Result<Vec<u8>, ChatFileFetchError>>>,
    ready: std::sync::Condvar,
}

impl InFlightDownloadSlot {
    fn new() -> Self {
        Self {
            result: Mutex::new(None),
            ready: std::sync::Condvar::new(),
        }
    }
}

#[derive(Default)]
struct InFlightChatDownloads {
    entries: Mutex<std::collections::HashMap<(String, String), Arc<InFlightDownloadSlot>>>,
}

struct InFlightLeaderGuard<'a> {
    map: &'a InFlightChatDownloads,
    key: (String, String),
    slot: Arc<InFlightDownloadSlot>,
    completed: bool,
}

impl<'a> InFlightLeaderGuard<'a> {
    fn finish(mut self, outcome: std::result::Result<Vec<u8>, ChatFileFetchError>) -> std::result::Result<Vec<u8>, ChatFileFetchError> {
        self.completed = true;
        if let Ok(mut entries) = self.map.entries.lock() {
            entries.remove(&self.key);
        }
        if let Ok(mut guard) = self.slot.result.lock() {
            *guard = Some(outcome.clone());
            self.slot.ready.notify_all();
        }
        outcome
    }
}

impl Drop for InFlightLeaderGuard<'_> {
    fn drop(&mut self) {
        if self.completed {
            return;
        }
        if let Ok(mut entries) = self.map.entries.lock() {
            entries.remove(&self.key);
        }
        if let Ok(mut guard) = self.slot.result.lock() {
            if guard.is_none() {
                *guard = Some(Err(ChatFileFetchError::transient("附件下载被中断，请重试")));
            }
            self.slot.ready.notify_all();
        }
    }
}

impl InFlightChatDownloads {
    fn run_singleflight<F>(
        &self,
        profile: &str,
        path: &str,
        fetch_fn: F,
    ) -> std::result::Result<Vec<u8>, ChatFileFetchError>
    where
        F: FnOnce() -> std::result::Result<Vec<u8>, ChatFileFetchError>,
    {
        let key = (profile.to_owned(), path.to_owned());
        let (slot, is_leader) = {
            let mut entries = self
                .entries
                .lock()
                .map_err(|_| ChatFileFetchError::transient("下载去重表状态异常，请重试"))?;
            if let Some(existing) = entries.get(&key) {
                (Arc::clone(existing), false)
            } else {
                let created = Arc::new(InFlightDownloadSlot::new());
                entries.insert(key.clone(), Arc::clone(&created));
                (created, true)
            }
        };
        if is_leader {
            let guard = InFlightLeaderGuard {
                map: self,
                key,
                slot,
                completed: false,
            };
            let outcome = fetch_fn();
            return guard.finish(outcome);
        }
        let mut guard = slot
            .result
            .lock()
            .map_err(|_| ChatFileFetchError::transient("等待附件下载状态异常，请重试"))?;
        while guard.is_none() {
            guard = slot
                .ready
                .wait(guard)
                .map_err(|_| ChatFileFetchError::transient("等待附件下载被中断，请重试"))?;
        }
        guard
            .clone()
            .unwrap_or_else(|| Err(ChatFileFetchError::transient("附件下载未返回结果，请重试")))
    }
}

static INFLIGHT_CHAT_DOWNLOADS: std::sync::LazyLock<Arc<InFlightChatDownloads>> =
    std::sync::LazyLock::new(|| Arc::new(InFlightChatDownloads::default()));

struct BatchPendingCacheWrite {
    cache_key: String,
    content_disposition: String,
    content_type: String,
    bytes: Vec<u8>,
}

pub(super) struct ChatFileBatchSession {
    state: State,
    root: PathBuf,
    profile: String,
    cookies: Arc<reqwest::cookie::Jar>,
    client: Option<Client>,
    client_version: String,
    media_epoch: u64,
    cached_entries: std::collections::HashMap<String, (PathBuf, String)>,
    pending_writes: Mutex<Vec<BatchPendingCacheWrite>>,
    stale_keys: Mutex<Vec<String>>,
}

impl ChatFileBatchSession {
    pub(super) fn uncached_paths(&self, paths: &[String]) -> Vec<String> {
        paths
            .iter()
            .filter(|path| !self.cached_entries.contains_key(*path))
            .cloned()
            .collect()
    }

    fn read_cached(&self, path: &str) -> Option<Vec<u8>> {
        let (file_path, expected_sha) = self.cached_entries.get(path)?;
        if let Some((len, modified_nanos)) = VerifiedMediaCache::file_meta(file_path) {
            if let Ok(bytes) = fs::read(file_path) {
                if bytes.len() as u64 == len && !bytes.is_empty() {
                    if VERIFIED_MEDIA_CACHE.is_verified(
                        &self.profile,
                        expected_sha,
                        len,
                        modified_nanos,
                        self.media_epoch,
                    ) {
                        return Some(bytes);
                    }
                    if hash(&bytes) == *expected_sha {
                        VERIFIED_MEDIA_CACHE.record(
                            &self.profile,
                            expected_sha,
                            len,
                            modified_nanos,
                            self.media_epoch,
                        );
                        return Some(bytes);
                    }
                }
            }
        }
        if let Ok(mut stale) = self.stale_keys.lock() {
            stale.push(path.to_owned());
        }
        None
    }

    pub(super) fn fetch_bytes(
        &self,
        path: &str,
    ) -> std::result::Result<Vec<u8>, ChatFileFetchError> {
        if !chat_file_path(path) {
            return Err(ChatFileFetchError::permanent("附件地址无效"));
        }
        if let Some(bytes) = self.read_cached(path) {
            return Ok(bytes);
        }
        let client = self
            .client
            .as_ref()
            .ok_or_else(|| ChatFileFetchError::offline("当前处于离线状态，附件待联网后自动同步"))?;
        let dest = tauri::Url::parse(&format!("https://wao.wayuwa.cn{path}"))
            .map_err(|_| ChatFileFetchError::permanent("附件地址无效"))?;
        let mut recorded_write: Option<BatchPendingCacheWrite> = None;
        let result = INFLIGHT_CHAT_DOWNLOADS.run_singleflight(&self.profile, path, || {
            let response = client
                .get(dest)
                .header("X-WAO-Client-Version", &self.client_version)
                .header("X-WAO-Client-Platform", client_platform())
                .timeout(Duration::from_secs(120))
                .send()
                .map_err(|err| ChatFileFetchError::transient(format!("网络请求失败：{err}")))?;
            let status = response.status();
            let status_code = status.as_u16();
            if matches!(status_code, 403 | 404) {
                return Err(ChatFileFetchError::permanent("附件已撤回或访问权限已变化"));
            }
            if status_code == 408 || status_code == 429 || status_code >= 500 {
                return Err(ChatFileFetchError::transient(format!(
                    "服务端暂不可用（HTTP {status_code}）"
                )));
            }
            let content_type = response
                .headers()
                .get("content-type")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("application/octet-stream")
                .to_owned();
            let content_disposition = response
                .headers()
                .get("content-disposition")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_owned();
            let has_content_disposition = !content_disposition.is_empty();
            let bytes = response
                .bytes()
                .map_err(|err| ChatFileFetchError::transient(format!("读取附件流失败：{err}")))?
                .to_vec();
            if status_code != 200 || bytes.is_empty() || !has_content_disposition {
                return Err(ChatFileFetchError::permanent(
                    "未取得附件原件，请检查登录和网络后重试",
                ));
            }
            if !self.state.is_session_matching(&self.profile, &self.cookies) {
                return Err(ChatFileFetchError::permanent("账号已切换"));
            }
            let lower_ct = content_type.trim().to_ascii_lowercase();
            let should_cache = bytes.len() <= MAX_CACHEABLE_MEDIA_BYTES
                && !lower_ct.starts_with("application/json")
                && !(content_disposition.is_empty() && lower_ct.starts_with("text/html"));
            if should_cache {
                recorded_write = Some(BatchPendingCacheWrite {
                    cache_key: path.to_owned(),
                    content_disposition,
                    content_type,
                    bytes: bytes.clone(),
                });
            }
            Ok(bytes)
        });
        if let Some(write) = recorded_write {
            if let Ok(mut pending) = self.pending_writes.lock() {
                pending.push(write);
            }
        }
        result
    }

    pub(super) fn flush_cache_writes_async(self) {
        let writes = self
            .pending_writes
            .into_inner()
            .unwrap_or_default();
        let stale = self.stale_keys.into_inner().unwrap_or_default();
        if writes.is_empty() && stale.is_empty() {
            return;
        }
        let state = self.state;
        let root = self.root;
        let profile = self.profile;
        let cookies = self.cookies;
        let epoch = self.media_epoch;
        tauri::async_runtime::spawn_blocking(move || {
            use std::sync::atomic::Ordering;
            if MEDIA_CACHE_EPOCH.load(Ordering::Acquire) != epoch
                || !state.is_session_matching(&profile, &cookies)
            {
                return;
            }
            let mut claims = Vec::with_capacity(writes.len());
            let mut ready = Vec::with_capacity(writes.len());
            for item in writes {
                let Some(claim) = INFLIGHT_MEDIA_WRITES.try_claim(&profile, &item.cache_key) else {
                    continue;
                };
                if let Ok(sha) = write_media_blob(&root, &profile, &item.bytes) {
                    ready.push((item, sha));
                    claims.push(claim);
                }
            }
            if ready.is_empty() && stale.is_empty() {
                return;
            }
            let Ok(guard) = state.lock_vault() else {
                return;
            };
            let Some(v) = guard
                .as_ref()
                .filter(|v| v.profile == profile && Arc::ptr_eq(&v.cookies, &cookies))
            else {
                return;
            };
            for key in stale {
                let _ = v.db.execute("DELETE FROM media_cache WHERE path=?", [key]);
            }
            if MEDIA_CACHE_EPOCH.load(Ordering::Acquire) != epoch {
                let dir = media_cache_dir(&root, &profile);
                for (_, sha) in ready {
                    let remaining: i64 = v
                        .db
                        .query_row(
                            "SELECT COUNT(*) FROM media_cache WHERE sha256=?",
                            [&sha],
                            |r| r.get(0),
                        )
                        .unwrap_or(0);
                    if remaining == 0 {
                        let _ = fs::remove_file(dir.join(&sha));
                    }
                }
                drop(claims);
                return;
            }
            for (item, sha) in ready {
                let _ = media_cache_upsert(
                    &v.db,
                    &item.cache_key,
                    &item.content_disposition,
                    &item.content_type,
                    item.bytes.len(),
                    &sha,
                );
            }
            drop(claims);
        });
    }
}

pub(super) fn prepare_chat_file_batch(
    app: &tauri::AppHandle,
    label: &str,
    paths: &[String],
) -> Result<ChatFileBatchSession> {
    for path in paths {
        if !chat_file_path(path) {
            return Err("附件地址无效".into());
        }
    }
    let state = app.state::<State>().inner().clone();
    let session = state.http_session().ok_or("请先解锁当前工作区")?;
    if label != "main" && label != communication_label(&session.profile) {
        return Err("工作区已切换".into());
    }
    for path in paths {
        INFLIGHT_MEDIA_WRITES.wait_if_inflight(&session.profile, path, Duration::from_millis(500));
    }
    let media_epoch = MEDIA_CACHE_EPOCH.load(std::sync::atomic::Ordering::Acquire);
    let mut cached_entries = std::collections::HashMap::new();
    if !paths.is_empty() {
        let dir = media_cache_dir(&session.root, &session.profile);
        let guard = state.lock_vault().map_err(|_| "工作区锁定")?;
        if let Some(v) = guard
            .as_ref()
            .filter(|v| v.profile == session.profile && Arc::ptr_eq(&v.cookies, &session.cookies))
        {
            for path in paths {
                if let Ok(Some((sha, _, _))) = media_cache_lookup(&v.db, path) {
                    cached_entries.insert(path.clone(), (dir.join(&sha), sha));
                }
            }
        }
    }
    Ok(ChatFileBatchSession {
        state,
        root: session.root,
        profile: session.profile,
        cookies: session.cookies,
        client: session.client,
        client_version: app.package_info().version.to_string(),
        media_epoch,
        cached_entries,
        pending_writes: Mutex::new(Vec::new()),
        stale_keys: Mutex::new(Vec::new()),
    })
}

pub(super) fn warm_chat_files_background(
    app: &tauri::AppHandle,
    label: &str,
    paths: &[String],
) -> Result<u64> {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let generation = WARM_GENERATION.fetch_add(1, Ordering::AcqRel) + 1;
    if paths.is_empty() {
        return Ok(generation);
    }
    let batch = prepare_chat_file_batch(app, label, paths)?;
    let uncached = batch.uncached_paths(paths);
    if uncached.is_empty() || batch.client.is_none() {
        return Ok(generation);
    }
    let _ = std::thread::Builder::new()
        .name("wao-orca-warm".into())
        .spawn(move || {
            let worker_count = 4usize.min(uncached.len());
            let next_idx = AtomicUsize::new(0);
            let run_worker = || loop {
                if WARM_GENERATION.load(Ordering::Acquire) != generation {
                    break;
                }
                let idx = next_idx.fetch_add(1, Ordering::Relaxed);
                if idx >= uncached.len() {
                    break;
                }
                let _ = batch.fetch_bytes(&uncached[idx]);
            };
            std::thread::scope(|scope| {
                for _ in 0..worker_count.saturating_sub(1) {
                    scope.spawn(run_worker);
                }
                run_worker();
            });
            batch.flush_cache_writes_async();
        });
    Ok(generation)
}

pub(super) fn cancel_warm_chat_files(generation: Option<u64>) {
    use std::sync::atomic::Ordering;
    match generation {
        Some(gen) => {
            let _ = WARM_GENERATION.compare_exchange(
                gen,
                gen.wrapping_add(1),
                Ordering::AcqRel,
                Ordering::Relaxed,
            );
        }
        None => {
            WARM_GENERATION.fetch_add(1, Ordering::AcqRel);
        }
    }
}

struct PendingMediaWrite {
    state: State,
    root: PathBuf,
    profile: String,
    cookies: Arc<reqwest::cookie::Jar>,
    cache_key: String,
    content_disposition: String,
    content_type: String,
    bytes: Vec<u8>,
    epoch: u64,
    _claim: MediaWriteClaim,
}

fn write_media_blob(root: &Path, profile: &str, bytes: &[u8]) -> Result<String> {
    use std::io::Write;
    let dir = media_cache_dir(root, profile);
    fs::create_dir_all(&dir)?;
    let sha = hash(bytes);
    let target = dir.join(&sha);
    if target.try_exists()? {
        return Ok(sha);
    }
    let mut temp = tempfile::NamedTempFile::new_in(&dir)?;
    temp.write_all(bytes)?;
    temp.flush()?;
    if let Err(err) = temp.persist_noclobber(&target) {
        if err.error.kind() != std::io::ErrorKind::AlreadyExists {
            return Err(err.error.into());
        }
    }
    Ok(sha)
}

fn persist_media_cache_entry(write: &PendingMediaWrite) -> Result<Option<String>> {
    use std::sync::atomic::Ordering;
    if MEDIA_CACHE_EPOCH.load(Ordering::Acquire) != write.epoch
        || !write.state.is_session_matching(&write.profile, &write.cookies)
    {
        return Ok(None);
    }
    let sha = write_media_blob(&write.root, &write.profile, &write.bytes)?;
    let guard = write.state.lock_vault().map_err(|_| "工作区锁定")?;
    let Some(v) = guard
        .as_ref()
        .filter(|v| v.profile == write.profile && Arc::ptr_eq(&v.cookies, &write.cookies))
    else {
        return Ok(None);
    };
    if MEDIA_CACHE_EPOCH.load(Ordering::Acquire) != write.epoch {
        let remaining: i64 = v
            .db
            .query_row(
                "SELECT COUNT(*) FROM media_cache WHERE sha256=?",
                [&sha],
                |r| r.get(0),
            )
            .unwrap_or(0);
        if remaining == 0 {
            let _ = fs::remove_file(media_cache_dir(&write.root, &write.profile).join(&sha));
        }
        return Ok(None);
    }
    media_cache_upsert(
        &v.db,
        &write.cache_key,
        &write.content_disposition,
        &write.content_type,
        write.bytes.len(),
        &sha,
    )?;
    Ok(Some(sha))
}

fn spawn_media_cache_write(write: PendingMediaWrite) {
    tauri::async_runtime::spawn_blocking(move || {
        let _ = persist_media_cache_entry(&write);
    });
}

fn media_cache_upsert(
    db: &Connection,
    path: &str,
    content_disposition: &str,
    content_type: &str,
    byte_size: usize,
    sha256: &str,
) -> Result<()> {
    let clean_disp: String = content_disposition
        .chars()
        .filter(|ch| *ch != '\r' && *ch != '\n')
        .take(512)
        .collect();
    db.execute(
        "INSERT OR REPLACE INTO media_cache (path, file_name, content_type, byte_size, sha256, last_accessed) VALUES (?,?,?,?,?,?)",
        params![path, clean_disp, content_type, byte_size as i64, sha256, now()],
    )?;
    Ok(())
}

pub(super) fn evict_media_paths(
    root: &Path,
    profile: &str,
    db: &Connection,
    paths: &[String],
) -> Result<()> {
    if paths.is_empty() {
        return Ok(());
    }
    MEDIA_CACHE_EPOCH.fetch_add(1, std::sync::atomic::Ordering::AcqRel);
    let dir = media_cache_dir(root, profile);
    for path in paths {
        let sha: Option<String> = db
            .query_row("SELECT sha256 FROM media_cache WHERE path=?", [path], |r| r.get(0))
            .optional()?;
        db.execute("DELETE FROM media_cache WHERE path=?", [path])?;
        if let Some(sha) = sha {
            if super::valid(&sha) {
                let remaining: i64 = db.query_row(
                    "SELECT COUNT(*) FROM media_cache WHERE sha256=?",
                    [&sha],
                    |r| r.get(0),
                )?;
                if remaining == 0 {
                    let _ = fs::remove_file(dir.join(&sha));
                }
            }
        }
    }
    Ok(())
}

pub(super) fn media_cache_stats(root: &Path, profile: &str, db: &Connection) -> Result<Value> {
    let (count, total_bytes): (i64, i64) = db.query_row(
        "SELECT COUNT(*), COALESCE(SUM(byte_size), 0) FROM media_cache",
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let dir = media_cache_dir(root, profile);
    let mut disk_bytes: u64 = 0;
    if dir.try_exists()? {
        for entry in fs::read_dir(&dir)? {
            let entry = match entry {
                Ok(entry) => entry,
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
                Err(err) => return Err(err.into()),
            };
            if entry
                .file_name()
                .to_str()
                .is_some_and(|name| name.starts_with('.'))
            {
                continue;
            }
            let is_file = match entry.file_type() {
                Ok(ft) => ft.is_file(),
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
                Err(err) => return Err(err.into()),
            };
            if is_file {
                match entry.metadata() {
                    Ok(meta) => disk_bytes = disk_bytes.saturating_add(meta.len()),
                    Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
                    Err(err) => return Err(err.into()),
                }
            }
        }
    }
    Ok(json!({
        "count": count,
        "totalBytes": total_bytes,
        "diskBytes": disk_bytes,
        "dir": dir.to_string_lossy(),
    }))
}

pub(super) fn clear_media_cache(root: &Path, profile: &str, db: &Connection) -> Result<Value> {
    MEDIA_CACHE_EPOCH.fetch_add(1, std::sync::atomic::Ordering::AcqRel);
    let stats = media_cache_stats(root, profile, db)?;
    db.execute("DELETE FROM media_cache", [])?;
    let dir = media_cache_dir(root, profile);
    if dir.try_exists()? {
        fs::remove_dir_all(&dir)?;
    }
    Ok(json!({
        "clearedCount": stats["count"],
        "clearedBytes": stats["diskBytes"],
    }))
}

fn collect_chat_attachment(method: &str, path: &str) -> bool {
    let parts: Vec<_> = path.split('/').collect();
    let ["", "api", "materials", "chat", room, seq, idx] = parts.as_slice() else {
        return false;
    };
    method == "PUT" && room.len() == 32 && room.bytes().all(|b| b.is_ascii_hexdigit())
        && seq.bytes().all(|b| b.is_ascii_digit()) && seq.parse::<u64>().is_ok_and(|n| n > 0)
        && idx.bytes().all(|b| b.is_ascii_digit()) && idx.parse::<u32>().is_ok_and(|n| n <= 10000)
}

fn upload_chat_image(method: &str, path: &str) -> bool {
    method == "POST" && path == "/api/images"
}

fn create_chat_note(method: &str, path: &str) -> bool {
    let parts: Vec<_> = path.split('/').collect();
    let ["", "api", "docs", "notes", id] = parts.as_slice() else {
        return false;
    };
    method == "PUT"
        && !id.is_empty()
        && id.len() <= 32
        && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn create_chat_task_operation(method: &str, path: &str) -> bool {
    if method != "GET" && method != "PUT" {
        return false;
    }
    let parts: Vec<_> = path.split('/').collect();
    let ["", "api", "tasks", task_id, "operations", op_id] = parts.as_slice() else {
        return false;
    };
    let valid_part = |s: &str| {
        !s.is_empty()
            && s.len() <= 64
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    };
    valid_part(task_id) && valid_part(op_id)
}

pub(super) fn allowed_chat_orca_path(method: &str, path: &str) -> bool {
    if path.contains('%') || path.contains("..") {
        return false;
    }
    if method == "GET"
        && (path == "/api/orca/nodes" || path == "/api/orca/bots" || path == "/api/orca/dispatches")
    {
        return true;
    }
    if method == "POST" && path == "/api/orca/dispatches" {
        return true;
    }
    let parts: Vec<_> = path.split('/').collect();
    if method == "POST" {
        if let ["", "api", "orca", "dispatches", id, "cancel"] = parts.as_slice() {
            return id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit());
        }
    }
    false
}

pub(super) struct FetchedChatFile {
    pub(super) bytes: Vec<u8>,
    pub(super) content_disposition: String,
    #[allow(dead_code)]
    pub(super) from_local_cache: bool,
}

pub(super) fn fetch_chat_file_entry(
    app: &tauri::AppHandle,
    label: &str,
    path: &str,
) -> Result<FetchedChatFile> {
    if !chat_file_path(path) {
        return Err("附件地址无效".into());
    }
    let state = app.state::<State>();
    let cookies = {
        let session = state.http_session().ok_or("请先解锁当前工作区")?;
        if label != "main" && label != communication_label(&session.profile) {
            return Err("工作区已切换".into());
        }
        session.cookies
    };
    let reply = forward(app, label, Request::get(path).body(Vec::new())?)?;
    if matches!(reply.status().as_u16(), 403 | 404) {
        return Err("附件已撤回或访问权限已变化".into());
    }
    let from_local_cache = reply
        .headers()
        .get("x-wao-local-cache")
        .and_then(|v| v.to_str().ok())
        == Some("hit");
    let has_content_disposition = reply.headers().contains_key("content-disposition");
    if reply.status().as_u16() != 200
        || reply.body().is_empty()
        || (!from_local_cache && !has_content_disposition)
    {
        return Err("未取得附件原件，请检查登录和网络后重试".into());
    }
    if !state
        .http_session()
        .is_some_and(|session| Arc::ptr_eq(&cookies, &session.cookies))
    {
        return Err("账号已切换".into());
    }
    let content_disposition = reply
        .headers()
        .get("content-disposition")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_owned();
    Ok(FetchedChatFile {
        bytes: reply.into_body(),
        content_disposition,
        from_local_cache,
    })
}

#[allow(dead_code)]
pub(super) fn fetch_chat_file_bytes(
    app: &tauri::AppHandle,
    label: &str,
    path: &str,
) -> Result<Vec<u8>> {
    fetch_chat_file_entry(app, label, path).map(|entry| entry.bytes)
}

pub(super) fn save_chat_file(app: &tauri::AppHandle, label: &str, args: &Value) -> Result<bool> {
    let path = text(args, "path")?;
    if !(chat_file_path(path) || (label == "main" && private_version_path(path))) {
        return Err("附件地址无效".into());
    }
    let name: String = text(args, "name")?
        .chars()
        .map(|ch| if ch.is_control() || "/\\:*?\"<>|".contains(ch) { '_' } else { ch })
        .take(255)
        .collect();
    let name = name.trim_matches(&[' ', '.'][..]);
    let state = app.state::<State>();
    let (cookies, root) = {
        let session = state.http_session().ok_or("请先解锁当前工作区")?;
        if label != "main" && label != communication_label(&session.profile) {
            return Err("工作区已切换".into());
        }
        (session.cookies, session.root)
    };
    // Ask for a destination immediately. The user may keep the panel open for
    // a while, so check membership and recall after they choose a file.
    let Some(destination) = rfd::FileDialog::new()
        .set_file_name(if name.is_empty() { "聊天附件" } else { name })
        .save_file()
    else {
        return Ok(false);
    };
    let protected_root = root.canonicalize()?;
    let parent = destination.parent().ok_or("请选择文件保存位置")?.canonicalize()?;
    if parent.starts_with(&protected_root)
        || destination.canonicalize().is_ok_and(|target| target.starts_with(&protected_root))
    {
        return Err("不能覆盖工作区".into());
    }
    if !state
        .http_session()
        .is_some_and(|session| Arc::ptr_eq(&cookies, &session.cookies))
    {
        return Err("账号已切换".into());
    }
    // Reuse the normal session proxy and the server's membership and recall checks.
    let reply = forward(app, label, Request::get(path).body(Vec::new())?)?;
    if matches!(reply.status().as_u16(), 403 | 404) {
        return Err("文件已撤回或访问权限已变化".into());
    }
    if reply.status().as_u16() != 200 || reply.body().is_empty()
        || !reply.headers().contains_key("content-disposition")
    {
        return Err("未取得附件原件，请检查登录和网络后重试".into());
    }
    if !state
        .http_session()
        .is_some_and(|session| Arc::ptr_eq(&cookies, &session.cookies))
    {
        return Err("账号已切换".into());
    }
    // Replace the selected file atomically without following a destination symlink.
    let mut temp = tempfile::NamedTempFile::new_in(&parent)?;
    std::io::Write::write_all(&mut temp, reply.body())?;
    temp.persist(destination)?;
    Ok(true)
}

pub(super) fn is_legacy_asset_path(path: &str) -> bool {
    let parts: Vec<_> = path.split('/').collect();
    match parts.as_slice() {
        ["", "api", "images", id, "raw"] => valid_media_id(id),
        ["", "api", "files", id, "download"] => valid_media_id(id),
        _ => false,
    }
}

fn ensure_asset_refs_backfilled(db: &Connection) -> bool {
    let done = db
        .query_row("SELECT v FROM settings WHERE id='asset_refs_v1'", [], |r| {
            r.get::<_, String>(0)
        })
        .optional()
        .ok()
        .flatten();
    if done.as_deref() == Some("1") {
        return true;
    }
    let has_table = db
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='asset_refs'",
            [],
            |_| Ok(()),
        )
        .optional()
        .ok()
        .flatten()
        .is_some();
    if !has_table {
        return false;
    }
    let is_ro: i64 = db
        .query_row("PRAGMA query_only", [], |r| r.get(0))
        .unwrap_or(0);
    if is_ro != 0 {
        return false;
    }
    let backfill = (|| -> Result<()> {
        db.execute_batch("BEGIN IMMEDIATE;")?;
        let res = (|| -> Result<()> {
            let mut stmt = db.prepare(
                "SELECT id, payload FROM records WHERE instr(payload, '\"files\":[{') > 0",
            )?;
            let mut rows = stmt.query([])?;
            let mut insert = db.prepare(
                "INSERT OR REPLACE INTO asset_refs (path, record_id, hash) VALUES (?,?,?)",
            )?;
            while let Some(row) = rows.next()? {
                let record_id: String = row.get(0)?;
                let raw: String = row.get(1)?;
                let Ok(item) = serde_json::from_str::<Value>(&raw) else {
                    continue;
                };
                if item["deleted"] == true {
                    continue;
                }
                if let Some(files) = item["files"].as_array() {
                    for f in files {
                        if let (Some(p), Some(h)) = (f["path"].as_str(), f["hash"].as_str()) {
                            if !p.is_empty() && !h.is_empty() {
                                insert.execute(params![p, &record_id, h])?;
                            }
                        }
                    }
                }
            }
            drop(insert);
            drop(rows);
            drop(stmt);
            db.execute(
                "INSERT OR REPLACE INTO settings VALUES ('asset_refs_v1', '1')",
                [],
            )?;
            Ok(())
        })();
        if res.is_ok() {
            db.execute_batch("COMMIT;")?;
        } else {
            let _ = db.execute_batch("ROLLBACK;");
        }
        res
    })();
    backfill.is_ok()
}

fn build_asset_reply(db: &Connection, id: &str) -> Result<Reply> {
    let bytes: Vec<u8> = db.query_row("SELECT data FROM assets WHERE hash=?", [id], |r| r.get(0))?;
    if hash(&bytes) != id {
        return Err("附件校验失败".into());
    }
    let mime = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        "image/png"
    } else if bytes.starts_with(&[255, 216, 255]) {
        "image/jpeg"
    } else if bytes.starts_with(b"GIF8") {
        "image/gif"
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        "image/webp"
    } else {
        "application/octet-stream"
    };
    Ok(Response::builder()
        .header("Content-Type", mime)
        .header("Content-Security-Policy", "default-src 'none'; sandbox")
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .body(bytes)?)
}

// Resolve cached attachments only via a currently readable record, never by bare hash.
// Fast-exits when the `assets` table is empty and uses the indexed `asset_refs` table
// to avoid full-table SQLCipher decryption scans of multi-GB `records` tables.
fn cached_asset(db: &Connection, path: &str) -> Result<Option<Reply>> {
    if !is_legacy_asset_path(path) {
        return Ok(None);
    }
    let has_any_asset = db
        .query_row("SELECT 1 FROM assets LIMIT 1", [], |_| Ok(()))
        .optional()?
        .is_some();
    if !has_any_asset {
        return Ok(None);
    }
    if ensure_asset_refs_backfilled(db) {
        let mut stmt = db.prepare(
            "SELECT r.payload, a.hash FROM asset_refs a \
             JOIN records r ON r.id = a.record_id \
             WHERE a.path = ? AND (r.deadline = 0 OR r.deadline > ?)",
        )?;
        let mut rows = stmt.query(params![path, now()])?;
        while let Some(row) = rows.next()? {
            let item: Value = serde_json::from_str(&row.get::<_, String>(0)?)?;
            if item["deleted"] == true {
                continue;
            }
            let expected_hash: String = row.get(1)?;
            let matched = item["files"]
                .as_array()
                .and_then(|files| files.iter().find(|f| f["path"] == path))
                .and_then(|f| f["hash"].as_str())
                .filter(|h| *h == expected_hash);
            if let Some(id) = matched {
                return Ok(Some(build_asset_reply(db, id)?));
            }
        }
        return Ok(None);
    }
    let mut stmt = db.prepare(
        "SELECT payload FROM records WHERE (deadline=0 OR deadline>?) AND instr(payload,?)>0",
    )?;
    let mut rows = stmt.query(params![now(), path])?;
    while let Some(row) = rows.next()? {
        let item: Value = serde_json::from_str(&row.get::<_, String>(0)?)?;
        if item["deleted"] == true {
            continue;
        }
        let Some(id) = item["files"]
            .as_array()
            .and_then(|files| files.iter().find(|f| f["path"] == path))
            .and_then(|f| f["hash"].as_str())
        else {
            continue;
        };
        return Ok(Some(build_asset_reply(db, id)?));
    }
    Ok(None)
}

fn is_versioned_avatar_request(method: &str, raw_path: &str, dest: &tauri::Url) -> bool {
    if method != "GET" {
        return false;
    }
    let normalized_path = dest.path();
    if raw_path.contains("..")
        || raw_path.contains('%')
        || normalized_path.contains("..")
        || normalized_path.contains('%')
    {
        return false;
    }
    let has_valid_version = dest.query_pairs().any(|(k, v)| {
        k == "v"
            && !v.is_empty()
            && v.bytes().all(|b| b.is_ascii_digit())
            && v.parse::<u64>().is_ok_and(|n| n > 0)
    });
    if !has_valid_version {
        return false;
    }
    let segments: Vec<&str> = normalized_path.trim_start_matches('/').split('/').collect();
    if segments.iter().any(|s| s.is_empty()) {
        return false;
    }
    matches!(
        segments.as_slice(),
        ["api", "conversations", "avatars", _]
            | ["api", "conversations", _, "profile", "avatar"]
            | ["api", "conversations", _, "bots", _, "avatar"]
    )
}

pub(super) fn forward(app: &tauri::AppHandle, label: &str, req: Request<Vec<u8>>) -> Result<Reply> {
    let (reply, pending_write) = forward_request(app, label, req)?;
    if let Some(write) = pending_write {
        spawn_media_cache_write(write);
    }
    Ok(reply)
}

fn forward_request(
    app: &tauri::AppHandle,
    label: &str,
    req: Request<Vec<u8>>,
) -> Result<(Reply, Option<PendingMediaWrite>)> {
    let path = req.uri().path_and_query().ok_or("缺少路径")?.as_str().to_owned();
    let dest = tauri::Url::parse(&format!("https://wao.wayuwa.cn{path}"))?;
    if dest.host_str() != Some("wao.wayuwa.cn") || !dest.path().starts_with("/api/") {
        return Ok((error(400, "路径无效"), None));
    }
    let chat = label.starts_with("chat-");
    let dictionary = label.starts_with("lookup-");
    let lookup_request = (chat || dictionary) && lookup::allowed(req.method().as_str(), dest.path());
    let state = app.state::<State>();
    let note = label.starts_with("quick-note-");
    let method_is_get = req.method() == "GET";
    let method_is_head = req.method() == "HEAD";
    let range_header = req
        .headers()
        .get("range")
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let media_cache_key = if method_is_get || method_is_head {
        cacheable_media_key(&dest)
    } else {
        None
    };
    let http_session = state.http_session();
    let note_image = note
        && http_session.as_ref().is_some_and(|session| {
            quick_note::permits_image(label, &session.profile, req.method().as_str(), dest.path())
        });
    if label != "main"
        && !note_image
        && !lookup_request
        && !(chat
            && !dest.path().contains('%')
            && ((method_is_get && dest.path() == "/api/auth/session")
                || collect_chat_attachment(req.method().as_str(), dest.path())
                || upload_chat_image(req.method().as_str(), dest.path())
                || create_chat_note(req.method().as_str(), dest.path())
                || create_chat_task_operation(req.method().as_str(), dest.path())
                || allowed_chat_orca_path(req.method().as_str(), dest.path())
                || dest.path() == "/api/conversations"
                || dest.path().starts_with("/api/conversations/")))
    {
        return Ok((error(403, "此窗口无权访问该资源"), None));
    }
    if let (Some(ref key), Some(ref session)) = (&media_cache_key, &http_session) {
        INFLIGHT_MEDIA_WRITES.wait_if_inflight(
            &session.profile,
            key,
            Duration::from_millis(1500),
        );
    }
    let is_legacy_asset_get = method_is_get && is_legacy_asset_path(dest.path());
    let media_hit = if media_cache_key.is_some() || is_legacy_asset_get {
        let guard = state.lock_vault().map_err(|_| "工作区锁定")?;
        // Re-verify quick-note window ownership under the vault lock before reading offline bytes.
        if note
            && !guard.as_ref().is_some_and(|v| {
                quick_note::permits_image(label, &v.profile, req.method().as_str(), dest.path())
            })
        {
            return Ok((error(403, "此窗口无权访问该资源"), None));
        }
        let media_hit = if let Some(ref key) = media_cache_key {
            if let Some(v) = guard.as_ref() {
                media_cache_lookup(&v.db, key)?
                    .map(|(sha, ct, disp)| (v.root.clone(), v.profile.clone(), sha, ct, disp))
            } else {
                None
            }
        } else {
            None
        };
        if media_hit.is_none() && is_legacy_asset_get {
            if let Some(v) = guard.as_ref() {
                if let Some(asset) = cached_asset(&v.db, dest.path())? {
                    return Ok((asset, None));
                }
            }
        }
        media_hit
    } else {
        None
    };
    if let Some((cache_root, cache_profile, sha, ct, disp)) = media_hit {
        let file_path = media_cache_dir(&cache_root, &cache_profile).join(&sha);
        let epoch = MEDIA_CACHE_EPOCH.load(std::sync::atomic::Ordering::Acquire);
        if let Some((reply, _, _)) = read_verified_cached_media_with_cache(
            &VERIFIED_MEDIA_CACHE,
            &cache_profile,
            &file_path,
            &sha,
            epoch,
            dest.path(),
            &ct,
            &disp,
            range_header.as_deref(),
            method_is_head,
        )? {
            return Ok((reply, None));
        }
        if let Some(ref key) = media_cache_key {
            if let Ok(guard) = state.lock_vault() {
                if let Some(v) = guard.as_ref().filter(|v| v.profile == cache_profile) {
                    let _ = v.db.execute("DELETE FROM media_cache WHERE path=?", [key]);
                }
            }
        }
    }
    let Some(HttpSession {
        profile,
        root,
        cookies,
        client: Some(client),
    }) = http_session
    else {
        return Ok((
            if dest.path() == "/api/auth/session" {
                error(401, "请登录")
            } else {
                error(503, "离线工作中，此功能需要联网登录")
            },
            None,
        ));
    };
    if (dictionary && !lookup::owns(label, &profile)) || (chat && label != communication_label(&profile)) {
        return Ok((error(403, "工作区已切换"), None));
    }
    // A session-changing request must go through open(), which switches the encrypted vault, too.
    if dest.path().starts_with("/api/auth/")
        && !matches!(dest.path(), "/api/auth/session" | "/api/auth/logout")
    {
        return Ok((error(403, "桌面端请使用现有邮箱登录"), None));
    }
    let versioned_avatar = is_versioned_avatar_request(req.method().as_str(), req.uri().path(), &dest);
    if versioned_avatar {
        if let Some(bytes) = state.get_avatar(&profile, &path) {
            return Ok((
                Response::builder()
                    .status(200)
                    .header("Content-Type", "image/png")
                    .header("Cache-Control", "no-store")
                    .header("X-Content-Type-Options", "nosniff")
                    .header("Content-Security-Policy", "default-src 'none'; sandbox")
                    .body(bytes)?,
                None,
            ));
        }
    }
    let media_epoch = MEDIA_CACHE_EPOCH.load(std::sync::atomic::Ordering::Acquire);
    let asset_path = dest.path().to_owned();
    let is_delete = req.method() == "DELETE";
    if req.method() == "POST" && asset_path == "/api/auth/logout" {
        state.clear_presence_context();
    } else if presence_offline::should_capture_presence_path(&asset_path) {
        if let Some(device_id) = req
            .headers()
            .get("x-wao-device-id")
            .and_then(|v| v.to_str().ok())
        {
            let origin = dest.origin().ascii_serialization();
            state.capture_presence_context(
                &profile,
                &origin,
                device_id,
                client_platform(),
                &asset_path,
                req.method().as_str(),
                cookies.clone(),
                client.clone(),
            );
        }
    }
    let mut remote = client.request(req.method().clone(), dest);
    for (name, value) in req.headers() {
        let lower = name.as_str();
        if matches!(
            lower,
            "content-type"
                | "accept"
                | "range"
                | "if-range"
                | "if-match"
                | "if-none-match"
                | "if-modified-since"
                | "idempotency-key"
        ) || (lower.starts_with("x-wao-")
            && lower != "x-wao-client-version"
            && lower != "x-wao-client-platform")
        {
            remote = remote.header(name, value);
        }
    }
    remote = remote
        .header("X-WAO-Client-Version", app.package_info().version.to_string())
        .header("X-WAO-Client-Platform", client_platform());
    let asset = method_is_get && is_legacy_asset_path(&asset_path);
    if asset_path.starts_with("/api/materials/files") || asset_path.starts_with("/api/files/") {
        remote = remote.timeout(Duration::from_secs(300));
    } else if (method_is_get || method_is_head) && chat_file_path(&asset_path) {
        remote = remote.timeout(Duration::from_secs(120));
    }
    let method_name = req.method().as_str().to_owned();
    let response = match remote.body(req.into_body()).send() {
        Ok(response) => response,
        Err(e) => {
            if asset {
                let guard = state.lock_vault().map_err(|_| "工作区锁定")?;
                if let Some(v) = guard.as_ref().filter(|v| v.profile == profile) {
                    if let Some(reply) = cached_asset(&v.db, &asset_path)? {
                        return Ok((reply, None));
                    }
                }
            }
            return Err(e.into());
        }
    };
    let mut out = Response::builder()
        .status(response.status())
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Security-Policy", "default-src 'none'; sandbox");
    for (name, value) in response.headers() {
        if matches!(
            name.as_str(),
            "content-type"
                | "content-range"
                | "content-disposition"
                | "accept-ranges"
                | "etag"
                | "last-modified"
        ) || (method_is_head && name.as_str() == "content-length")
        {
            out = out.header(name, value);
        }
    }
    let cacheable_avatar = versioned_avatar
        && response.status() == reqwest::StatusCode::OK
        && response
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|ct| ct.to_ascii_lowercase().starts_with("image/png"));
    let resp_status = response.status();
    let resp_content_type = response
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();
    let resp_content_disposition = response
        .headers()
        .get("content-disposition")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    if is_unsupported_buffered_sse_response(&method_name, &resp_content_type) {
        return Ok((sse_unsupported_reply(), None));
    }
    let bytes = response.bytes()?.to_vec();
    if !method_is_head && !matches!(resp_status.as_u16(), 204 | 304) {
        out = out.header("Content-Length", bytes.len().to_string());
    }
    let is_image_path = asset_path.starts_with("/api/images/")
        || asset_path.starts_with("/api/reference-images/");
    let lower_ct = resp_content_type.trim().to_ascii_lowercase();
    let should_cache_media = method_is_get
        && media_cache_key.is_some()
        && resp_status == reqwest::StatusCode::OK
        && !bytes.is_empty()
        && bytes.len() <= MAX_CACHEABLE_MEDIA_BYTES
        && !lower_ct.starts_with("application/json")
        && !(is_image_path && lower_ct.starts_with("text/html"))
        && !(chat_file_path(&asset_path)
            && resp_content_disposition.is_empty()
            && lower_ct.starts_with("text/html"));
    let delete_evictions = if is_delete && resp_status.is_success() {
        eviction_paths_for_delete(&asset_path)
    } else {
        vec![]
    };
    if !state.is_session_matching(&profile, &cookies) {
        return Ok((error(409, "工作区已切换"), None));
    }
    if !delete_evictions.is_empty() {
        let guard = state.lock_vault().map_err(|_| "工作区锁定")?;
        let Some(v) = guard
            .as_ref()
            .filter(|v| v.profile == profile && Arc::ptr_eq(&v.cookies, &cookies))
        else {
            return Ok((error(409, "工作区已切换"), None));
        };
        let _ = evict_media_paths(&v.root, &profile, &v.db, &delete_evictions);
    }
    if cacheable_avatar && !bytes.is_empty() && bytes.len() <= 512 * 1024 {
        state.put_avatar(&profile, &cookies, path, bytes.clone());
    }
    let pending_write = if should_cache_media {
        if let Some(key) = media_cache_key {
            if MEDIA_CACHE_EPOCH.load(std::sync::atomic::Ordering::Acquire) == media_epoch {
                INFLIGHT_MEDIA_WRITES
                    .try_claim(&profile, &key)
                    .map(|claim| PendingMediaWrite {
                        state: state.inner().clone(),
                        root,
                        profile,
                        cookies,
                        cache_key: key,
                        content_disposition: resp_content_disposition,
                        content_type: resp_content_type,
                        bytes: bytes.clone(),
                        epoch: media_epoch,
                        _claim: claim,
                    })
            } else {
                None
            }
        } else {
            None
        }
    } else {
        None
    };
    Ok((out.body(bytes)?, pending_write))
}
fn client_platform() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        "mac"
    }
    #[cfg(windows)]
    {
        "windows"
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        "desktop"
    }
}

#[cfg(feature = "live-dev")]
fn dev_resource(app: &tauri::AppHandle, req: &Request<Vec<u8>>) -> Result<Reply> {
    use tauri::http::header::{CACHE_CONTROL, CONTENT_SECURITY_POLICY, CONTENT_TYPE};
    static VITE: std::sync::OnceLock<Client> = std::sync::OnceLock::new();
    let path = req.uri().path_and_query().ok_or("缺少开发资源路径")?.as_str();
    if req.method() != "GET" || !path.starts_with('/') {
        return Ok(error(404, "开发资源不存在"));
    }
    let client = VITE.get_or_init(|| {
        Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(15))
            .build()
            .expect("无法初始化开发资源客户端")
    });
    let response = client
        .get(format!("http://127.0.0.1:1430{path}"))
        .header("accept", req.headers().get("accept").and_then(|v| v.to_str().ok()).unwrap_or("*/*"))
        .send()?;
    let mut out = Response::builder()
        .status(response.status())
        .header(CACHE_CONTROL, "no-store");
    if let Some(kind) = response.headers().get(CONTENT_TYPE) {
        out = out.header(CONTENT_TYPE, kind);
        if kind.as_bytes().starts_with(b"text/html") {
            if let Some(csp) = &app.config().app.security.dev_csp {
                out = out.header(CONTENT_SECURITY_POLICY, csp.to_string());
            }
        }
    }
    Ok(out.body(response.bytes()?.to_vec())?)
}

pub(super) fn static_asset_content_type(path: &str) -> Option<&'static str> {
    let clean = path.split('?').next().unwrap_or(path);
    let file_name = clean.rsplit('/').next().unwrap_or(clean);
    if file_name.eq_ignore_ascii_case("license") {
        return Some("text/plain; charset=utf-8");
    }
    let (_, ext) = file_name.rsplit_once('.')?;
    match ext.to_ascii_lowercase().as_str() {
        "html" | "htm" => Some("text/html; charset=utf-8"),
        "js" | "mjs" => Some("application/javascript; charset=utf-8"),
        "css" => Some("text/css; charset=utf-8"),
        "svg" => Some("image/svg+xml"),
        "png" => Some("image/png"),
        "gif" => Some("image/gif"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "ico" | "cur" => Some("image/x-icon"),
        "txt" => Some("text/plain; charset=utf-8"),
        "xml" => Some("application/xml; charset=utf-8"),
        "json" | "webmanifest" => Some("application/json; charset=utf-8"),
        "woff" => Some("font/woff"),
        "woff2" => Some("font/woff2"),
        "ttf" => Some("font/ttf"),
        "otf" => Some("font/otf"),
        "eot" => Some("application/vnd.ms-fontobject"),
        "wasm" => Some("application/wasm"),
        _ => None,
    }
}

pub(super) fn resource(app: &tauri::AppHandle, label: &str, req: &Request<Vec<u8>>, path: String) -> Reply {
    if path == "/_wao/chat-html-frame" && (label == "main" || label.starts_with("chat-")) && req.method() == "GET" {
        // Unlike drawing embeds, chat attachments may never load remote frames.
        return Response::builder()
            .header("Content-Type", "text/html; charset=utf-8")
            .header("Cache-Control", "no-store")
            .header("Content-Security-Policy", concat!(
                "sandbox allow-scripts; default-src 'none'; base-uri 'none'; form-action 'none'; ",
                "script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:"))
            .body(include_bytes!("drawing-frame.html").to_vec())
            .unwrap();
    }
    #[cfg(feature = "live-dev")]
    if label == "main" || label.starts_with("drawing-") || label.starts_with("floating-") || label.starts_with("quick-note-") || label.starts_with("lookup-") || label.starts_with("chat-") || label.starts_with("reader-") || label.starts_with("screenshot-") || label.starts_with("orca-picker-") {
        return dev_resource(app, req).unwrap_or_else(|_| error(503, "开发资源不可用，请检查 Vite"));
    }
    #[cfg(not(feature = "live-dev"))]
    let _ = req;
    if let Some(result) = ui_update::resource(app, &path) {
        result.unwrap_or_else(|_| error(404, "界面资源不可用"))
    } else {
        let asset_path = if label.starts_with("chat-") && path == "/communication/window" {
            "/index.html".into()
        } else {
            path
        };
        if let Some(asset) = app.asset_resolver().get(asset_path.clone()) {
            let content_type = static_asset_content_type(&asset_path)
                .unwrap_or_else(|| asset.mime_type());
            let mut out = Response::builder().header("Content-Type", content_type);
            if let Some(csp) = asset.csp_header() {
                out = out.header("Content-Security-Policy", csp);
            }
            out.body(asset.bytes().to_vec()).unwrap()
        } else {
            error(404, "本机资源不存在")
        }
    }
}

pub(super) fn serve(
    ctx: tauri::UriSchemeContext<'_, tauri::Wry>,
    req: Request<Vec<u8>>,
    reply: tauri::UriSchemeResponder,
) {
    let app = ctx.app_handle().clone();
    let path = req.uri().path().to_owned();
    let label = ctx.webview_label().to_owned();
    let main = label == "main";
    // Fixed, sandboxed shell only. No user HTML, session or filesystem access here.
    if (main || label.starts_with("drawing-")) && path == "/_wao/drawing-frame" && req.method() == "GET" {
        reply.respond(Response::builder()
            .header("Content-Type", "text/html; charset=utf-8")
            .header("Cache-Control", "no-store")
            .header("Content-Security-Policy", concat!(
                "sandbox allow-scripts; default-src 'none'; base-uri 'none'; form-action 'none'; ",
                "script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; ",
                "font-src data:; frame-src https: http:"))
            .body(include_bytes!("drawing-frame.html").to_vec())
            .unwrap());
        return;
    }
    if label.starts_with("screenshot-") && req.method() == "GET" {
        if let Some(rest) = path.strip_prefix("/_wao/screenshot/") {
            if let Some((session_id, file)) = rest.split_once('/') {
                if let Some(idx_str) = file.strip_suffix(".png") {
                    if let Ok(idx) = idx_str.parse::<usize>() {
                        if label != format!("screenshot-overlay-{session_id}-{idx}") {
                            reply.respond(error(403, "无权读取其他屏幕"));
                            return;
                        }
                        if let Some(bytes) = super::screenshot::serve_capture_png(
                            &app.state::<super::screenshot::ScreenshotState>(),
                            session_id,
                            idx,
                        ) {
                            reply.respond(
                                Response::builder()
                                    .header("Content-Type", "image/png")
                                    .header("Cache-Control", "no-store")
                                    .header("X-Content-Type-Options", "nosniff")
                                    .body(bytes)
                                    .unwrap(),
                            );
                            return;
                        }
                    }
                }
            }
            reply.respond(error(404, "截图资源不存在"));
            return;
        }
        if let Some(rest) = path.strip_prefix("/_wao/screenshot-pin/") {
            if let Some(pin_id) = rest.strip_suffix(".png") {
                if label != format!("screenshot-pin-{pin_id}") {
                    reply.respond(error(403, "无权读取其他贴图"));
                    return;
                }
                if let Some(bytes) = super::screenshot::serve_pin_png(
                    &app.state::<super::screenshot::ScreenshotState>(),
                    pin_id,
                ) {
                    reply.respond(
                        Response::builder()
                            .header("Content-Type", if super::screenshot::region::is_gif(&bytes) {"image/gif"}else{"image/png"})
                            .header("Cache-Control", "no-store")
                            .header("X-Content-Type-Options", "nosniff")
                            .body(bytes)
                            .unwrap(),
                    );
                    return;
                }
            }
            reply.respond(error(404, "贴图资源不存在"));
            return;
        }
    }
    // WebView2 frame navigation is independent of the top-level navigation
    // handler. Never forward a cross-site or frame request with vault cookies.
    #[cfg(windows)]
    if path.starts_with("/api/") && (
        req.headers().get("sec-fetch-site").is_some_and(|v| v != "same-origin" && v != "none")
        || req.headers().get("sec-fetch-dest").is_some_and(|v| v == "iframe" || v == "document")
        || req.headers().get("origin").is_some_and(|v| v != "http://tauri.localhost")
    ) {
        reply.respond(error(403, "仅限本机工作区访问"));
        return;
    }
    if path.starts_with("/api/") {
        if !(main
            || label.starts_with("quick-note-")
            || label.starts_with("lookup-")
            || label.starts_with("chat-"))
        {
            reply.respond(error(403, "无权访问此资源"));
            return;
        }
        let accept = req.headers().get("accept").and_then(|v| v.to_str().ok());
        if is_unsupported_buffered_sse_request(req.method().as_str(), &path, accept) {
            reply.respond(sse_unsupported_reply());
            return;
        }
        api_forward_pool().execute(move || {
            let (response, pending_write) = forward_request(&app, &label, req)
                .unwrap_or_else(|_| (error(503, "网络不可用，请稍后重试"), None));
            reply.respond(response);
            if let Some(write) = pending_write {
                spawn_media_cache_write(write);
            }
        });
        return;
    }
    tauri::async_runtime::spawn_blocking(move || {
        let response = resource(&app, &label, &req, path);
        reply.respond(response);
    });
}

#[cfg(test)]
mod tests {
    use super::is_versioned_avatar_request;

    #[test]
    fn recognizes_valid_versioned_avatar_requests() {
        for url in [
            "https://wao.wayuwa.cn/api/conversations/avatars/m1?v=3",
            "https://wao.wayuwa.cn/api/conversations/room1/profile/avatar?v=12",
            "https://wao.wayuwa.cn/api/conversations/room1/bots/b1/avatar?v=1",
        ] {
            let parsed = tauri::Url::parse(url).unwrap();
            assert!(
                is_versioned_avatar_request("GET", parsed.path(), &parsed),
                "expected valid: {url}"
            );
        }
    }

    #[test]
    fn rejects_invalid_or_unversioned_avatar_requests() {
        for (method, raw_path, url) in [
            ("POST", "/api/conversations/avatars/m1", "https://wao.wayuwa.cn/api/conversations/avatars/m1?v=3"),
            ("GET", "/api/conversations/avatars/m1", "https://wao.wayuwa.cn/api/conversations/avatars/m1"),
            ("GET", "/api/conversations/avatars/m1", "https://wao.wayuwa.cn/api/conversations/avatars/m1?v=0"),
            ("GET", "/api/conversations/avatars/m1", "https://wao.wayuwa.cn/api/conversations/avatars/m1?v=abc"),
            ("GET", "/api/conversations/avatars/%2e%2e", "https://wao.wayuwa.cn/api/conversations/avatars/%2e%2e?v=1"),
            ("GET", "/api/conversations/avatars/a/../b", "https://wao.wayuwa.cn/api/conversations/avatars/a/../b?v=1"),
            ("GET", "/api/conversations/avatars/", "https://wao.wayuwa.cn/api/conversations/avatars/?v=1"),
            ("GET", "/api/conversations/room1/messages", "https://wao.wayuwa.cn/api/conversations/room1/messages?v=1"),
            ("GET", "/api/conversations/room1/files/1", "https://wao.wayuwa.cn/api/conversations/room1/files/1?v=1"),
        ] {
            let parsed = tauri::Url::parse(url).unwrap();
            assert!(
                !is_versioned_avatar_request(method, raw_path, &parsed),
                "expected reject: {method} {raw_path} {url}"
            );
        }
    }
}

#[cfg(test)]
mod chat_file_tests {
    use super::{chat_file_path, collect_chat_attachment, create_chat_note, private_version_path};

    #[test]
    fn material_paths_keep_private_versions_out_of_chat() {
        let id = "b38ea07402954070bbbe50dcbdf0d985";
        let version = format!("/api/materials/files/{id}/versions/2");
        assert!(private_version_path(&version));
        assert!(!private_version_path(&format!("{version}?x=1")));
        assert!(!chat_file_path(&version));
        assert!(!collect_chat_attachment("PUT", &version));
        let collect = format!("/api/materials/chat/{id}/7/0");
        assert!(collect_chat_attachment("PUT", &collect));
        assert!(collect_chat_attachment("PUT", &format!("/api/materials/chat/{id}/7/20")));
        assert!(collect_chat_attachment("PUT", &format!("/api/materials/chat/{id}/7/10000")));
        assert!(!collect_chat_attachment("PUT", &format!("/api/materials/chat/{id}/7/10001")));
        assert!(!collect_chat_attachment("GET", &collect));
        assert!(!collect_chat_attachment("PUT", "/api/materials/chat"));
        assert!(!collect_chat_attachment("PUT", &format!("{collect}/../1")));
    }

    #[test]
    fn chat_window_only_allows_valid_task_operations() {
        let task_op = "/api/tasks/t_123-abc/operations/op-0123456789";
        assert!(super::create_chat_task_operation("GET", task_op));
        assert!(super::create_chat_task_operation("PUT", task_op));
        assert!(!super::create_chat_task_operation("POST", task_op));
        assert!(!super::create_chat_task_operation("DELETE", task_op));
        assert!(!super::create_chat_task_operation("GET", "/api/tasks"));
        assert!(!super::create_chat_task_operation("PUT", "/api/tasks/t_123"));
        assert!(!super::create_chat_task_operation("PUT", "/api/tasks/../operations/op1"));
        assert!(!super::create_chat_task_operation("PUT", "/api/tasks/t1/operations/"));
        let too_long = format!("/api/tasks/{}/operations/op1", "a".repeat(65));
        assert!(!super::create_chat_task_operation("PUT", &too_long));
    }

    #[test]
    fn chat_window_only_uploads_images_with_exact_post() {
        assert!(super::upload_chat_image("POST", "/api/images"));
        assert!(!super::upload_chat_image("GET", "/api/images"));
        assert!(!super::upload_chat_image("PUT", "/api/images"));
        assert!(!super::upload_chat_image("DELETE", "/api/images"));
        assert!(!super::upload_chat_image("POST", "/api/images/"));
        assert!(!super::upload_chat_image("POST", "/api/images/1/raw"));
        assert!(!super::upload_chat_image("POST", "/api/images/../vault"));
    }

    #[test]
    fn chat_window_only_creates_valid_notes_with_put() {
        let note_id = "0123456789abcdef0123456789abcdef";
        let note_path = format!("/api/docs/notes/{note_id}");
        assert!(create_chat_note("PUT", &note_path));
        assert!(create_chat_note("PUT", "/api/docs/notes/note_1-a"));
        assert!(!create_chat_note("GET", &note_path));
        assert!(!create_chat_note("POST", &note_path));
        assert!(!create_chat_note("DELETE", &note_path));
        assert!(!create_chat_note("PUT", "/api/docs/notes/"));
        assert!(!create_chat_note("PUT", "/api/docs/notes"));
        assert!(!create_chat_note("PUT", "/api/docs/notes/.."));
        assert!(!create_chat_note("PUT", &format!("/api/docs/notes/{note_id}x")));
        assert!(!create_chat_note("PUT", &format!("{note_path}/extra")));
        assert!(!create_chat_note("PUT", &format!("/api/docs/{note_id}")));
    }

    #[test]
    fn only_chat_attachments_can_use_the_save_dialog() {
        let room = "b38ea07402954070bbbe50dcbdf0d985";
        assert!(chat_file_path(&format!("/api/conversations/{room}/files/1")));
        assert!(chat_file_path(&format!("/api/conversations/{room}/files/2/19")));
        assert!(chat_file_path(&format!("/api/conversations/{room}/files/2/20")));
        assert!(chat_file_path(&format!("/api/conversations/{room}/files/2/10000")));
        for suffix in ["files/0", "files/1/0", "files/1/10001", "files/1?x=1", "files/1/../2", "messages/1"] {
            assert!(!chat_file_path(&format!("/api/conversations/{room}/{suffix}")));
        }
        assert!(!chat_file_path("/api/vault/files/1"));
    }

    #[test]
    fn media_cache_paths_and_disk_roundtrip() -> super::super::Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let profile = "a".repeat(64);
        let db = super::super::connect(&root.join("w.db"), &super::super::random()?, false)?;

        assert!(super::is_cacheable_media_path("/api/images/img_1-a/raw"));
        assert!(super::is_cacheable_media_path("/api/images/img_1-a/preview"));
        assert!(super::is_cacheable_media_path("/api/reference-images/ref1/raw"));
        assert!(super::is_cacheable_media_path("/api/files/file_1/download"));
        let hex32 = "b38ea07402954070bbbe50dcbdf0d985";
        assert!(super::is_cacheable_media_path(&format!("/api/materials/files/{hex32}/versions/3")));
        assert!(super::is_cacheable_media_path(&format!("/api/conversations/{hex32}/files/1/2")));
        assert_eq!(
            super::cacheable_media_key(&tauri::Url::parse(&format!(
                "https://wao.wayuwa.cn/api/conversations/{hex32}/files/1/2?preview=true"
            ))?)
            .as_deref(),
            Some(format!("/api/conversations/{hex32}/files/1/2?preview=true").as_str())
        );
        assert!(super::cacheable_media_key(&tauri::Url::parse(&format!(
            "https://wao.wayuwa.cn/api/conversations/{hex32}/files/1/2?preview=false"
        ))?)
        .is_none());
        assert!(super::cacheable_media_key(&tauri::Url::parse(
            "https://wao.wayuwa.cn/api/images/img_1/preview?x=1"
        )?)
        .is_none());
        assert!(!super::is_cacheable_media_path("/api/files/file_1/preview"));
        assert!(!super::is_cacheable_media_path("/api/vault"));

        let bytes = b"fake-png-bytes-123";
        let sha = super::write_media_blob(root, &profile, bytes)?;
        let path = "/api/images/img_1/raw";
        super::media_cache_upsert(&db, path, "inline; filename=\"a.png\"", "image/png", bytes.len(), &sha)?;

        let hit = super::media_cache_lookup(&db, path)?.unwrap();
        assert_eq!(hit.0, sha);
        assert_eq!(hit.1, "image/png");
        let reply = super::build_media_response(
            path,
            std::fs::read(super::media_cache_dir(root, &profile).join(&hit.0))?,
            &hit.1,
            &hit.2,
            None,
            false,
        )?;
        assert_eq!(reply.status().as_u16(), 200);
        assert_eq!(reply.headers().get("x-wao-local-cache").unwrap(), "hit");
        assert_eq!(reply.headers().get("accept-ranges").unwrap(), "bytes");
        assert_eq!(
            reply.headers().get("content-length").unwrap(),
            bytes.len().to_string().as_str()
        );
        assert_eq!(reply.body(), bytes);

        let stats = super::media_cache_stats(root, &profile, &db)?;
        assert_eq!(stats["count"], 1);
        assert_eq!(stats["diskBytes"], bytes.len() as u64);

        super::evict_media_paths(root, &profile, &db, &[path.to_string()])?;
        assert!(super::media_cache_lookup(&db, path)?.is_none());
        assert!(!super::media_cache_dir(root, &profile).join(&sha).exists());

        super::media_cache_upsert(&db, path, "", "image/png", bytes.len(), &super::write_media_blob(root, &profile, bytes)?)?;
        let cleared = super::clear_media_cache(root, &profile, &db)?;
        assert_eq!(cleared["clearedCount"], 1);
        assert!(!super::media_cache_dir(root, &profile).exists());
        Ok(())
    }

    #[test]
    fn concurrent_write_media_blob_is_atomic_and_leaves_no_temp_files() -> super::super::Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().to_path_buf();
        let profile = "c".repeat(64);
        let payload = vec![0x5Au8; 256 * 1024];
        let expected_sha = super::super::hash(&payload);

        let barrier = std::sync::Arc::new(std::sync::Barrier::new(8));
        let mut handles = Vec::new();
        for _ in 0..8 {
            let root = root.clone();
            let profile = profile.clone();
            let payload = payload.clone();
            let barrier = barrier.clone();
            handles.push(std::thread::spawn(move || {
                barrier.wait();
                super::write_media_blob(&root, &profile, &payload)
            }));
        }
        for handle in handles {
            let sha = handle.join().expect("blob writer panicked")?;
            assert_eq!(sha, expected_sha);
        }

        let cache_dir = super::media_cache_dir(&root, &profile);
        let entries: Vec<_> = std::fs::read_dir(&cache_dir)?
            .collect::<std::io::Result<Vec<_>>>()?;
        assert_eq!(entries.len(), 1, "expected only target blob, no leaked temp files");
        assert_eq!(entries[0].file_name().to_string_lossy(), expected_sha);
        assert_eq!(std::fs::read(cache_dir.join(&expected_sha))?, payload);
        Ok(())
    }

    #[test]
    fn media_write_tracker_deduplicates_inflight_and_releases_on_drop() {
        let tracker = std::sync::Arc::new(super::MediaWriteTracker::default());
        let claim1 = tracker.try_claim("p1", "/api/images/a/raw");
        assert!(claim1.is_some());
        // Duplicate claim for the same (profile, key) is rejected while in flight.
        assert!(tracker.try_claim("p1", "/api/images/a/raw").is_none());
        // Independent keys and profiles are not blocked.
        let claim2 = tracker.try_claim("p1", "/api/images/b/raw");
        let claim3 = tracker.try_claim("p2", "/api/images/a/raw");
        assert!(claim2.is_some());
        assert!(claim3.is_some());

        drop(claim1);
        assert!(tracker.try_claim("p1", "/api/images/a/raw").is_some());
    }

    #[test]
    fn async_media_persist_writes_blob_and_respects_eviction_and_session_switch() -> super::super::Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().to_path_buf();
        let profile = "e".repeat(64);
        let cookies = std::sync::Arc::new(reqwest::cookie::Jar::default());
        let db = super::super::connect(&root.join("e.db"), &super::super::random()?, false)?;
        let state = super::super::State::default();
        state.replace_vault(super::super::OpenedVault {
            vault: super::super::Vault {
                #[cfg(target_os = "macos")]
                files: Default::default(),
                cookies: cookies.clone(),
                prepared: None,
                profile: profile.clone(),
                db,
                screenshot_key: super::super::hash(b"media-test"),
                root: root.clone(),
                preview: None,
                search_docs_cache: None,
            },
            client: None,
        })?;

        let tracker = std::sync::Arc::new(super::MediaWriteTracker::default());
        let path = "/api/images/async_1/raw";
        let bytes = b"async-image-bytes".to_vec();
        let epoch = super::MEDIA_CACHE_EPOCH.load(std::sync::atomic::Ordering::Acquire);
        let claim = tracker.try_claim(&profile, path).expect("initial claim");
        let pending = super::PendingMediaWrite {
            state: state.clone(),
            root: root.clone(),
            profile: profile.clone(),
            cookies: cookies.clone(),
            cache_key: path.to_owned(),
            content_disposition: "inline; filename=\"async.png\"".to_owned(),
            content_type: "image/png".to_owned(),
            bytes: bytes.clone(),
            epoch,
            _claim: claim,
        };
        let written = std::thread::spawn(move || super::persist_media_cache_entry(&pending))
            .join()
            .expect("persist thread panicked")?;
        let sha = written.expect("expected blob sha");
        assert_eq!(sha, super::super::hash(&bytes));
        assert!(tracker.try_claim(&profile, path).is_some(), "claim released after task completes");
        {
            let guard = state.lock_vault().unwrap();
            let v = guard.as_ref().unwrap();
            let hit = super::media_cache_lookup(&v.db, path)?.expect("metadata upserted");
            assert_eq!(hit.0, sha);
            assert_eq!(hit.1, "image/png");
        }

        // Stale epoch (simulating concurrent clear_media_cache / evict) skips re-inserting cache row.
        let stale_epoch = super::MEDIA_CACHE_EPOCH.load(std::sync::atomic::Ordering::Acquire);
        {
            let guard = state.lock_vault().unwrap();
            let v = guard.as_ref().unwrap();
            super::clear_media_cache(&v.root, &v.profile, &v.db)?;
        }
        let claim = tracker.try_claim(&profile, path).expect("claim after clear");
        let stale_pending = super::PendingMediaWrite {
            state: state.clone(),
            root: root.clone(),
            profile: profile.clone(),
            cookies: cookies.clone(),
            cache_key: path.to_owned(),
            content_disposition: String::new(),
            content_type: "image/png".to_owned(),
            bytes: bytes.clone(),
            epoch: stale_epoch,
            _claim: claim,
        };
        assert!(super::persist_media_cache_entry(&stale_pending)?.is_none());
        drop(stale_pending);
        {
            let guard = state.lock_vault().unwrap();
            let v = guard.as_ref().unwrap();
            assert!(super::media_cache_lookup(&v.db, path)?.is_none());
        }

        // Stale session cookies (simulating account switch / lock) skips writing.
        let current_epoch = super::MEDIA_CACHE_EPOCH.load(std::sync::atomic::Ordering::Acquire);
        let foreign_cookies = std::sync::Arc::new(reqwest::cookie::Jar::default());
        let claim = tracker.try_claim(&profile, path).expect("claim for foreign session");
        let foreign_pending = super::PendingMediaWrite {
            state: state.clone(),
            root: root.clone(),
            profile: profile.clone(),
            cookies: foreign_cookies,
            cache_key: path.to_owned(),
            content_disposition: String::new(),
            content_type: "image/png".to_owned(),
            bytes,
            epoch: current_epoch,
            _claim: claim,
        };
        assert!(super::persist_media_cache_entry(&foreign_pending)?.is_none());
        Ok(())
    }

    #[test]
    fn cached_media_supports_byte_ranges_head_and_video_mime_resolution() -> super::super::Result<()> {
        assert_eq!(super::parse_byte_range("bytes=0-0", 16), Ok((0, 0)));
        assert_eq!(super::parse_byte_range("bytes=0-1", 16), Ok((0, 1)));
        assert_eq!(super::parse_byte_range("BYTES = 5-10", 16), Ok((5, 10)));
        assert_eq!(super::parse_byte_range("bytes=10-", 16), Ok((10, 15)));
        assert_eq!(super::parse_byte_range("bytes=0-999", 16), Ok((0, 15)));
        assert_eq!(super::parse_byte_range("bytes=-4", 16), Ok((12, 15)));
        assert_eq!(super::parse_byte_range("bytes=-99", 16), Ok((0, 15)));
        for invalid in [
            "bytes=16-",
            "bytes=10-5",
            "bytes=-0",
            "bytes=-",
            "bytes=0-1,2-3",
            "items=0-1",
            "bytes=abc-1",
        ] {
            assert!(super::parse_byte_range(invalid, 16).is_err(), "expected invalid: {invalid}");
        }
        assert!(super::parse_byte_range("bytes=0-0", 0).is_err());

        let bytes = b"0123456789abcdef".to_vec();
        let chat_path = "/api/conversations/b38ea07402954070bbbe50dcbdf0d985/files/1";
        let disp = "attachment; filename=\"clip.mov\"";

        let probe = super::build_media_response(
            chat_path,
            bytes.clone(),
            "application/octet-stream",
            disp,
            Some("bytes=0-1"),
            false,
        )?;
        assert_eq!(probe.status().as_u16(), 206);
        assert_eq!(probe.headers().get("content-type").unwrap(), "video/quicktime");
        assert_eq!(probe.headers().get("content-range").unwrap(), "bytes 0-1/16");
        assert_eq!(probe.headers().get("accept-ranges").unwrap(), "bytes");
        assert_eq!(probe.headers().get("content-length").unwrap(), "2");
        assert!(probe
            .headers()
            .get("content-disposition")
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("inline;"));
        assert_eq!(probe.body(), b"01");

        let partial = super::build_media_response(
            chat_path,
            bytes.clone(),
            "application/octet-stream",
            "attachment; filename*=UTF-8''%E6%BC%94%E7%A4%BA.mp4",
            Some("bytes=5-10"),
            false,
        )?;
        assert_eq!(partial.status().as_u16(), 206);
        assert_eq!(partial.headers().get("content-type").unwrap(), "video/mp4");
        assert_eq!(partial.headers().get("content-range").unwrap(), "bytes 5-10/16");
        assert_eq!(partial.headers().get("content-length").unwrap(), "6");
        assert_eq!(partial.body(), b"56789a");

        let head = super::build_media_response(
            chat_path,
            bytes.clone(),
            "video/mp4",
            disp,
            Some("bytes=0-0"),
            true,
        )?;
        assert_eq!(head.status().as_u16(), 206);
        assert_eq!(head.headers().get("content-length").unwrap(), "1");
        assert!(head.body().is_empty());

        let invalid = super::build_media_response(
            chat_path,
            bytes.clone(),
            "video/mp4",
            disp,
            Some("bytes=16-"),
            false,
        )?;
        assert_eq!(invalid.status().as_u16(), 416);
        assert_eq!(invalid.headers().get("content-range").unwrap(), "bytes */16");
        assert_eq!(invalid.headers().get("accept-ranges").unwrap(), "bytes");
        assert!(invalid.body().is_empty());

        let full = super::build_media_response(
            chat_path,
            bytes.clone(),
            "application/octet-stream",
            disp,
            None,
            false,
        )?;
        assert_eq!(full.status().as_u16(), 200);
        assert_eq!(full.headers().get("content-type").unwrap(), "video/quicktime");
        assert_eq!(full.headers().get("accept-ranges").unwrap(), "bytes");
        assert_eq!(full.headers().get("content-length").unwrap(), "16");
        assert!(full
            .headers()
            .get("content-disposition")
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("attachment;"));
        assert_eq!(full.body(), &bytes);

        let private_path = "/api/materials/files/b38ea07402954070bbbe50dcbdf0d985/versions/1";
        let private_full = super::build_media_response(
            private_path,
            bytes,
            "application/octet-stream",
            disp,
            None,
            false,
        )?;
        assert_eq!(
            private_full.headers().get("content-type").unwrap(),
            "application/octet-stream"
        );
        Ok(())
    }

    #[test]
    fn chat_orca_path_whitelist_allows_and_blocks_strictly() {
        let valid_id = "0123456789abcdef0123456789abcdef";
        assert!(super::allowed_chat_orca_path("GET", "/api/orca/nodes"));
        assert!(super::allowed_chat_orca_path("GET", "/api/orca/bots"));
        assert!(super::allowed_chat_orca_path("GET", "/api/orca/dispatches"));
        assert!(super::allowed_chat_orca_path("POST", "/api/orca/dispatches"));
        assert!(super::allowed_chat_orca_path(
            "POST",
            &format!("/api/orca/dispatches/{valid_id}/cancel")
        ));

        for (method, path) in [
            ("PUT", "/api/orca/nodes/heartbeat"),
            ("POST", "/api/orca/nodes/heartbeat"),
            ("POST", "/api/orca/dispatches/claim"),
            ("POST", &format!("/api/orca/dispatches/{valid_id}/complete")),
            ("GET", &format!("/api/orca/dispatches/{valid_id}/cancel")),
            ("POST", "/api/orca/dispatches/short/cancel"),
            ("DELETE", "/api/orca/dispatches"),
            ("PUT", "/api/orca/nodes"),
            ("POST", "/api/orca/dispatches/../claim"),
            ("GET", "/api/orca/nodes%2fheartbeat"),
        ] {
            assert!(
                !super::allowed_chat_orca_path(method, path),
                "expected blocked: {method} {path}"
            );
        }
    }

    #[test]
    fn extract_disposition_filename_handles_ascii_utf8_and_invalid() {
        assert_eq!(
            super::extract_disposition_filename("attachment; filename=\"shot.png\"").as_deref(),
            Some("shot.png")
        );
        assert_eq!(
            super::extract_disposition_filename(
                "attachment; filename=\"fallback.png\"; filename*=UTF-8''%E6%88%AA%E5%9B%BE%2020.png"
            )
            .as_deref(),
            Some("截图 20.png")
        );
        assert_eq!(super::extract_disposition_filename(""), None);
        assert_eq!(super::extract_disposition_filename("inline; filename=\"\""), None);
        assert_eq!(super::extract_disposition_filename("attachment"), None);
    }

    #[test]
    fn media_write_tracker_wait_if_inflight_wakes_on_drop_and_respects_timeout() {
        let tracker = std::sync::Arc::new(super::MediaWriteTracker::default());
        let claim = tracker.try_claim("p1", "/api/conversations/r/files/1").unwrap();
        let waiter_tracker = std::sync::Arc::clone(&tracker);
        let started = std::time::Instant::now();
        let releaser = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(60));
            drop(claim);
        });
        waiter_tracker.wait_if_inflight(
            "p1",
            "/api/conversations/r/files/1",
            std::time::Duration::from_millis(1500),
        );
        releaser.join().unwrap();
        let elapsed = started.elapsed();
        assert!(elapsed >= std::time::Duration::from_millis(40));
        assert!(elapsed < std::time::Duration::from_millis(1000));

        // Timeout returns cleanly without deadlocking if claim stays held.
        let held = tracker.try_claim("p2", "/api/conversations/r/files/2").unwrap();
        let timeout_start = std::time::Instant::now();
        tracker.wait_if_inflight(
            "p2",
            "/api/conversations/r/files/2",
            std::time::Duration::from_millis(40),
        );
        assert!(timeout_start.elapsed() < std::time::Duration::from_millis(500));
        drop(held);
    }

    #[test]
    fn offline_chat_media_cache_hit_serves_bytes_even_with_empty_disposition() -> super::super::Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().to_path_buf();
        let profile = "d".repeat(64);
        let cookies = std::sync::Arc::new(reqwest::cookie::Jar::default());
        let db = super::super::connect(&root.join("d.db"), &super::super::random()?, false)?;
        let state = super::super::State::default();
        state.replace_vault(super::super::OpenedVault {
            vault: super::super::Vault {
                #[cfg(target_os = "macos")]
                files: Default::default(),
                cookies,
                prepared: None,
                profile: profile.clone(),
                db,
                screenshot_key: super::super::hash(b"offline-chat-test"),
                root: root.clone(),
                preview: None,
                search_docs_cache: None,
            },
            client: None,
        })?;

        let chat_path = "/api/conversations/0123456789abcdef0123456789abcdef/files/20";
        let bytes = b"\x89PNG\r\n\x1a\noffline-shot".to_vec();
        let sha = super::write_media_blob(&root, &profile, &bytes)?;
        {
            let guard = state.lock_vault().unwrap();
            let v = guard.as_ref().unwrap();
            super::media_cache_upsert(&v.db, chat_path, "", "image/png", bytes.len(), &sha)?;
            let hit = super::media_cache_lookup(&v.db, chat_path)?.expect("expected cache hit");
            let file_bytes = std::fs::read(super::media_cache_dir(&v.root, &v.profile).join(&hit.0))?;
            assert_eq!(super::super::hash(&file_bytes), sha);
            let reply = super::build_media_response(
                chat_path,
                file_bytes,
                &hit.1,
                &hit.2,
                None,
                false,
            )?;
            assert_eq!(reply.status().as_u16(), 200);
            assert_eq!(reply.headers().get("x-wao-local-cache").unwrap(), "hit");
            assert!(reply.headers().get("content-disposition").is_none());
            assert_eq!(reply.body(), &bytes);
        }
        assert!(state.client_for(&profile).is_none());
        Ok(())
    }

    #[test]
    fn static_asset_content_type_covers_all_embedded_drawio_files() {
        for (path, expected) in [
            ("/drawio/index.html", "text/html; charset=utf-8"),
            ("/drawio/wao-editor.css", "text/css; charset=utf-8"),
            ("/drawio/wao-preconfig.js?v=1", "application/javascript; charset=utf-8"),
            ("/drawio/styles/grapheditor.css", "text/css; charset=utf-8"),
            ("/drawio/img/lib/azure2/databases/Data_Factory.svg", "image/svg+xml"),
            ("/drawio/images/help.png", "image/png"),
            ("/drawio/mxgraph/images/maximize.gif", "image/gif"),
            ("/drawio/resources/dia_zh.txt", "text/plain; charset=utf-8"),
            ("/drawio/styles/default.xml", "application/xml; charset=utf-8"),
            ("/drawio/config.json", "application/json; charset=utf-8"),
            ("/drawio/styles/fonts/ArchitectsDaughter-Regular.ttf", "font/ttf"),
            ("/drawio/font.woff", "font/woff"),
            ("/drawio/font.woff2", "font/woff2"),
            ("/drawio/LICENSE", "text/plain; charset=utf-8"),
        ] {
            assert_eq!(
                super::static_asset_content_type(path),
                Some(expected),
                "unexpected MIME for {path}"
            );
        }

        let drawio_root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../wao-web/public/drawio");
        assert!(
            drawio_root.is_dir(),
            "expected embedded drawio assets directory at {}",
            drawio_root.display()
        );
        let drawio_html = std::fs::read_to_string(drawio_root.join("index.html"))
            .expect("missing wao-web/public/drawio/index.html");
        let drawio_html_lower = drawio_html.to_ascii_lowercase();
        assert!(
            !drawio_html_lower.contains("<style"),
            "drawio/index.html must not contain inline <style> tags (Tauri injects style-src nonce that disables unsafe-inline in WKWebView)"
        );
        assert!(
            drawio_html.contains("wao-editor.css"),
            "drawio/index.html must load external wao-editor.css"
        );
        assert!(
            drawio_root.join("wao-editor.css").is_file(),
            "missing wao-web/public/drawio/wao-editor.css"
        );
        let mut stack = vec![drawio_root];
        let mut checked = 0usize;
        while let Some(dir) = stack.pop() {
            for entry in std::fs::read_dir(&dir).unwrap() {
                let entry = entry.unwrap();
                let path = entry.path();
                if path.is_dir() {
                    stack.push(path);
                } else if path.is_file() {
                    let rel = path.to_string_lossy();
                    let mime = super::static_asset_content_type(&rel);
                    assert!(
                        mime.is_some(),
                        "missing static MIME mapping for embedded drawio file: {rel}"
                    );
                    checked += 1;
                }
            }
        }
        assert!(checked > 100, "expected >100 drawio assets checked, got {checked}");
    }

    #[cfg(not(feature = "live-dev"))]
    #[test]
    fn bundled_tauri_drawio_html_has_no_style_nonce_and_all_runtime_assets_exist() {
        use tauri::utils::assets::{AssetKey, CspHash};

        let context = super::super::app_context();
        let assets = context.assets();

        for required in [
            "drawio/index.html",
            "drawio/wao-editor.css",
            "drawio/wao-preconfig.js",
            "drawio/wao-postconfig.js",
            "drawio/js/app.min.js",
            "drawio/js/shapes-14-6-5.min.js",
            "drawio/js/stencils.min.js",
            "drawio/resources/dia_zh.txt",
            "drawio/styles/grapheditor.css",
        ] {
            let bytes = assets
                .get(&AssetKey::from(required))
                .unwrap_or_else(|| panic!("missing bundled asset in wao-client/dist: {required}"));
            assert!(!bytes.is_empty(), "bundled asset is empty: {required}");
        }

        let html_key = AssetKey::from("drawio/index.html");
        let html_bytes = assets.get(&html_key).expect("drawio/index.html must be bundled");
        let html = std::str::from_utf8(&html_bytes).expect("drawio/index.html must be UTF-8");
        assert!(
            !html.contains("__TAURI_STYLE_NONCE__"),
            "Tauri injected __TAURI_STYLE_NONCE__ into drawio/index.html, which disables style-src unsafe-inline in WKWebView"
        );
        assert!(
            !html.contains("__TAURI_SCRIPT_NONCE__"),
            "unexpected __TAURI_SCRIPT_NONCE__ in drawio/index.html"
        );
        assert!(
            !html.to_ascii_lowercase().contains("<style"),
            "bundled drawio/index.html must not contain inline <style>"
        );
        assert!(
            !assets
                .csp_hashes(&html_key)
                .any(|hash| matches!(hash, CspHash::Style(_))),
            "bundled drawio/index.html must not emit style CSP hashes that disable unsafe-inline"
        );
    }

    #[test]
    fn inflight_chat_downloads_deduplicates_concurrent_requests_and_recovers_on_error() {
        use std::sync::{
            atomic::{AtomicUsize, Ordering},
            Arc, Barrier,
        };
        use std::thread;
        use std::time::Duration;

        let tracker = Arc::new(super::InFlightChatDownloads::default());
        let calls = Arc::new(AtomicUsize::new(0));
        let barrier = Arc::new(Barrier::new(2));
        let t1 = Arc::clone(&tracker);
        let t2 = Arc::clone(&tracker);
        let c1 = Arc::clone(&calls);
        let c2 = Arc::clone(&calls);
        let b1 = Arc::clone(&barrier);
        let b2 = Arc::clone(&barrier);

        let h1 = thread::spawn(move || {
            b1.wait();
            t1.run_singleflight("prof", "/api/conversations/a/files/1", || {
                c1.fetch_add(1, Ordering::AcqRel);
                thread::sleep(Duration::from_millis(40));
                Ok(b"payload-ok".to_vec())
            })
        });
        let h2 = thread::spawn(move || {
            b2.wait();
            t2.run_singleflight("prof", "/api/conversations/a/files/1", || {
                c2.fetch_add(1, Ordering::AcqRel);
                thread::sleep(Duration::from_millis(40));
                Ok(b"payload-ok".to_vec())
            })
        });
        let r1 = h1.join().unwrap().unwrap();
        let r2 = h2.join().unwrap().unwrap();
        assert_eq!(r1, b"payload-ok");
        assert_eq!(r2, b"payload-ok");
        assert_eq!(calls.load(Ordering::Acquire), 1);

        // Error propagates cleanly and releases waiters without deadlock.
        let err = tracker
            .run_singleflight("prof", "/api/conversations/a/files/2", || {
                Err(super::ChatFileFetchError::transient("boom"))
            })
            .unwrap_err();
        assert!(err.retryable);
        assert_eq!(err.message, "boom");

        // Subsequent request after error executes freshly.
        let ok = tracker
            .run_singleflight("prof", "/api/conversations/a/files/2", || {
                Ok(b"recovered".to_vec())
            })
            .unwrap();
        assert_eq!(ok, b"recovered");
    }

    #[test]
    fn rejects_get_sse_requests_and_allows_post_streams_and_normal_api() {
        assert!(super::is_unsupported_buffered_sse_request(
            "GET",
            "/api/task-changes",
            Some("text/event-stream"),
        ));
        assert!(super::is_unsupported_buffered_sse_request(
            "GET",
            "/api/task-changes?since=1",
            None,
        ));
        assert!(super::is_unsupported_buffered_sse_request(
            "GET",
            "/api/conversations/events?deviceId=mac-1",
            Some("text/event-stream"),
        ));
        assert!(super::is_unsupported_buffered_sse_request(
            "GET",
            "/api/custom-events",
            Some("text/event-stream, */*"),
        ));
        assert!(super::is_unsupported_buffered_sse_request(
            "HEAD",
            "/api/task-changes",
            None,
        ));

        // Bounded POST AI/Tianren streaming endpoints must remain allowed.
        assert!(!super::is_unsupported_buffered_sse_request(
            "POST",
            "/api/assistant/chat/stream",
            Some("text/event-stream"),
        ));
        assert!(!super::is_unsupported_buffered_sse_request(
            "POST",
            "/api/tianren/readings/today/interpret/stream",
            None,
        ));
        assert!(!super::is_unsupported_buffered_sse_request(
            "GET",
            "/api/tasks",
            Some("application/json"),
        ));
        assert!(!super::is_unsupported_buffered_sse_request(
            "GET",
            "/api/conversations",
            Some("application/json"),
        ));
    }

    #[test]
    fn rejects_get_sse_response_content_type_and_allows_post_sse() {
        assert!(super::is_unsupported_buffered_sse_response(
            "GET",
            "text/event-stream; charset=utf-8",
        ));
        assert!(super::is_unsupported_buffered_sse_response(
            "HEAD",
            "TEXT/EVENT-STREAM",
        ));
        assert!(!super::is_unsupported_buffered_sse_response(
            "POST",
            "text/event-stream; charset=utf-8",
        ));
        assert!(!super::is_unsupported_buffered_sse_response(
            "GET",
            "application/json",
        ));
        let reply = super::sse_unsupported_reply();
        assert_eq!(reply.status(), 204);
        assert_eq!(
            reply.headers().get("cache-control").and_then(|v| v.to_str().ok()),
            Some("no-store")
        );
        assert!(reply.body().is_empty());
    }

    #[test]
    fn api_forward_pool_caps_peak_concurrency_and_completes_all_jobs() {
        use std::sync::{
            atomic::{AtomicUsize, Ordering},
            Arc,
        };
        use std::time::Duration;

        let max_workers = 4usize;
        let active = Arc::new(AtomicUsize::new(0));
        let peak = Arc::new(AtomicUsize::new(0));
        let completed = Arc::new(AtomicUsize::new(0));

        {
            let pool = super::ApiForwardPool::new(max_workers);
            for _ in 0..24 {
                let active = Arc::clone(&active);
                let peak = Arc::clone(&peak);
                let completed = Arc::clone(&completed);
                pool.execute(move || {
                    let now = active.fetch_add(1, Ordering::AcqRel) + 1;
                    peak.fetch_max(now, Ordering::AcqRel);
                    std::thread::sleep(Duration::from_millis(12));
                    active.fetch_sub(1, Ordering::AcqRel);
                    completed.fetch_add(1, Ordering::AcqRel);
                });
            }
        }

        assert_eq!(completed.load(Ordering::Acquire), 24);
        assert_eq!(active.load(Ordering::Acquire), 0);
        assert!(
            peak.load(Ordering::Acquire) <= max_workers,
            "peak concurrency {} exceeded worker cap {}",
            peak.load(Ordering::Acquire),
            max_workers
        );
    }

    #[test]
    fn legacy_asset_path_matches_only_exact_raw_and_download() {
        assert!(super::is_legacy_asset_path("/api/images/abc123/raw"));
        assert!(super::is_legacy_asset_path("/api/files/file_01-a/download"));
        assert!(!super::is_legacy_asset_path("/api/images/abc123/preview"));
        assert!(!super::is_legacy_asset_path("/api/images/abc123/raw?w=100"));
        assert!(!super::is_legacy_asset_path("/api/images/../raw"));
        assert!(!super::is_legacy_asset_path("/api/files/abc123/meta"));
        assert!(!super::is_legacy_asset_path("/api/images"));
    }

    #[test]
    fn cached_asset_fast_exits_when_empty_and_backfills_asset_refs_once() {
        use rusqlite::{params, Connection};
        use serde_json::json;

        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE records(id TEXT PRIMARY KEY, payload TEXT NOT NULL, deadline INTEGER NOT NULL);
             CREATE TABLE settings(id TEXT PRIMARY KEY, v TEXT NOT NULL);
             CREATE TABLE assets(hash TEXT PRIMARY KEY, data BLOB NOT NULL);
             CREATE TABLE asset_refs(path TEXT NOT NULL, record_id TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY(path, record_id));",
        )
        .unwrap();

        let png = b"\x89PNG\r\n\x1a\nfake-image".to_vec();
        let digest = super::hash(&png);
        let path = "/api/images/img1/raw";
        let payload = json!({
            "key": "rec1",
            "deleted": false,
            "files": [{ "name": "a.png", "hash": digest, "path": path }]
        })
        .to_string();
        db.execute(
            "INSERT INTO records VALUES (?,?,0)",
            params!["rec1", payload],
        )
        .unwrap();

        // Empty assets table fast-exits without backfilling or scanning records.
        assert!(super::cached_asset(&db, path).unwrap().is_none());
        let flag_before: Option<String> = db
            .query_row("SELECT v FROM settings WHERE id='asset_refs_v1'", [], |r| {
                r.get(0)
            })
            .ok();
        assert!(flag_before.is_none());

        // Once assets exist, backfill populates asset_refs and sets marker once.
        db.execute("INSERT INTO assets VALUES (?,?)", params![&digest, &png])
            .unwrap();
        let hit = super::cached_asset(&db, path).unwrap().expect("should hit");
        assert_eq!(
            hit.headers().get("content-type").and_then(|v| v.to_str().ok()),
            Some("image/png")
        );
        assert_eq!(hit.body(), &png);
        let flag_after: String = db
            .query_row("SELECT v FROM settings WHERE id='asset_refs_v1'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(flag_after, "1");
        let ref_count: i64 = db
            .query_row(
                "SELECT COUNT(*) FROM asset_refs WHERE path=? AND record_id='rec1'",
                [path],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(ref_count, 1);
    }

    #[test]
    fn chat_file_batch_prefers_local_media_cache_when_offline_and_marks_miss_offline() {
        let dir = tempfile::tempdir().unwrap();
        let cached_path = "/api/conversations/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/files/10";
        let miss_path = "/api/conversations/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/files/11";
        let payload = b"local-cached-image-bytes".to_vec();
        let sha = super::hash(&payload);
        let blob_path = dir.path().join(&sha);
        std::fs::write(&blob_path, &payload).unwrap();

        let mut cached_entries = std::collections::HashMap::new();
        cached_entries.insert(cached_path.to_owned(), (blob_path, sha));

        let session = super::ChatFileBatchSession {
            state: super::State::default(),
            root: dir.path().to_path_buf(),
            profile: "offline-test".to_owned(),
            cookies: std::sync::Arc::default(),
            client: None,
            client_version: "test".to_owned(),
            media_epoch: super::MEDIA_CACHE_EPOCH.load(std::sync::atomic::Ordering::Acquire),
            cached_entries,
            pending_writes: std::sync::Mutex::new(Vec::new()),
            stale_keys: std::sync::Mutex::new(Vec::new()),
        };

        let bytes = session.fetch_bytes(cached_path).expect("cached media must succeed offline");
        assert_eq!(bytes, payload);

        let err = session
            .fetch_bytes(miss_path)
            .expect_err("uncached media offline must return Offline error kind");
        assert_eq!(err.kind, super::ChatFileFetchErrorKind::Offline);
        assert!(!err.retryable);
    }
}
