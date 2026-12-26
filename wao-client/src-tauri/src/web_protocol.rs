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

fn build_media_response(
    path: &str,
    bytes: Vec<u8>,
    content_type: &str,
    content_disposition: &str,
    range_header: Option<&str>,
    head_only: bool,
) -> Result<Reply> {
    let total = bytes.len();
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
                    bytes[start..=end].to_vec()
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
    let body = if head_only { Vec::new() } else { bytes };
    Ok(builder.body(body)?)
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

// Resolve cached attachments only via a currently readable record, never by bare hash.
fn cached_asset(db: &Connection, path: &str) -> Result<Option<Reply>> {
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
        let bytes: Vec<u8> =
            db.query_row("SELECT data FROM assets WHERE hash=?", [id], |r| r.get(0))?;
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
        return Ok(Some(
            Response::builder()
                .header("Content-Type", mime)
                .header("Content-Security-Policy", "default-src 'none'; sandbox")
                .header("Cache-Control", "no-store")
                .header("X-Content-Type-Options", "nosniff")
                .body(bytes)?,
        ));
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
    let is_legacy_asset_get = method_is_get
        && (dest.path().starts_with("/api/images/") || dest.path().starts_with("/api/files/"));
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
        if let Ok(bytes) = fs::read(&file_path) {
            if !bytes.is_empty() && hash(&bytes) == sha {
                return Ok((
                    build_media_response(
                        dest.path(),
                        bytes,
                        &ct,
                        &disp,
                        range_header.as_deref(),
                        method_is_head,
                    )?,
                    None,
                ));
            }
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
    let asset = method_is_get
        && (asset_path.starts_with("/api/images/") || asset_path.starts_with("/api/files/"));
    if asset_path.starts_with("/api/materials/files") || asset_path.starts_with("/api/files/") {
        remote = remote.timeout(Duration::from_secs(300));
    } else if (method_is_get || method_is_head) && chat_file_path(&asset_path) {
        remote = remote.timeout(Duration::from_secs(120));
    }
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
    tauri::async_runtime::spawn_blocking(move || {
        let (response, pending_write) = if path.starts_with("/api/") {
            if main || label.starts_with("quick-note-") || label.starts_with("lookup-") || label.starts_with("chat-") {
                forward_request(&app, &label, req)
                    .unwrap_or_else(|_| (error(503, "网络不可用，请稍后重试"), None))
            } else {
                (error(403, "无权访问此资源"), None)
            }
        } else {
            (resource(&app, &label, &req, path), None)
        };
        reply.respond(response);
        if let Some(write) = pending_write {
            spawn_media_cache_write(write);
        }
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
}
