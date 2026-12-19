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

fn chat_file_path(path: &str) -> bool {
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

fn build_media_response(
    bytes: Vec<u8>,
    content_type: &str,
    content_disposition: &str,
) -> Result<Reply> {
    let mut builder = Response::builder()
        .status(200)
        .header("Content-Type", if content_type.is_empty() { "application/octet-stream" } else { content_type })
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Security-Policy", "default-src 'none'; sandbox")
        .header("X-WAO-Local-Cache", "hit");
    if !content_disposition.is_empty() {
        builder = builder.header("Content-Disposition", content_disposition);
    }
    Ok(builder.body(bytes)?)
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
    temp.as_file().sync_all()?;
    if let Err(err) = temp.persist_noclobber(&target) {
        if err.error.kind() != std::io::ErrorKind::AlreadyExists {
            return Err(err.error.into());
        }
    }
    Ok(sha)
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
            let entry = entry?;
            if entry.file_type()?.is_file() {
                disk_bytes = disk_bytes.saturating_add(entry.metadata()?.len());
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
        let guard = state.lock().map_err(|_| "工作区已锁定")?;
        let vault = guard.as_ref().ok_or("请先解锁当前工作区")?;
        if label != "main" && label != communication_label(&vault.profile) {
            return Err("工作区已切换".into());
        }
        (vault.cookies.clone(), vault.root.clone())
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
    if !state.lock().map_err(|_| "工作区已锁定")?.as_ref()
        .is_some_and(|v| Arc::ptr_eq(&cookies, &v.cookies)) {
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
    let guard = state.lock().map_err(|_| "工作区已锁定")?;
    if !guard.as_ref().is_some_and(|v| Arc::ptr_eq(&cookies, &v.cookies)) {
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
    let path = req.uri().path_and_query().ok_or("缺少路径")?.as_str().to_owned();
    let dest = tauri::Url::parse(&format!("https://wao.wayuwa.cn{path}"))?;
    if dest.host_str() != Some("wao.wayuwa.cn") || !dest.path().starts_with("/api/") {
        return Ok(error(400, "路径无效"));
    }
    let chat = label.starts_with("chat-");
    let dictionary = label.starts_with("lookup-");
    let lookup_request = (chat || dictionary) && lookup::allowed(req.method().as_str(), dest.path());
    let state = app.state::<State>();
    let note = label.starts_with("quick-note-");
    let media_cache_key = if req.method() == "GET" {
        cacheable_media_key(&dest)
    } else {
        None
    };
    let (session, media_hit) = {
        let guard = state.lock().map_err(|_| "工作区锁定")?;
        // Check the owner and read any offline bytes under the same vault lock.
        let note_image = note && guard.as_ref().is_some_and(|v|
            quick_note::permits_image(label, &v.profile, req.method().as_str(), dest.path()));
        if label != "main" && !note_image && !lookup_request && !(chat && !dest.path().contains('%') && (
            (req.method() == "GET" && dest.path() == "/api/auth/session")
            || collect_chat_attachment(req.method().as_str(), dest.path())
            || dest.path() == "/api/conversations" || dest.path().starts_with("/api/conversations/")
        )) {
            return Ok(error(403, "此窗口无权访问该资源"));
        }
        let media_hit = if let Some(ref key) = media_cache_key {
            if let Some(v) = guard.as_ref() {
                if let Some((sha, ct, disp)) = media_cache_lookup(&v.db, key)? {
                    Some((v.root.clone(), v.profile.clone(), sha, ct, disp))
                } else {
                    None
                }
            } else {
                None
            }
        } else {
            None
        };
        if media_hit.is_none()
            && req.method() == "GET"
            && (dest.path().starts_with("/api/images/") || dest.path().starts_with("/api/files/"))
        {
            if let Some(v) = guard.as_ref() {
                if let Some(asset) = cached_asset(&v.db, dest.path())? {
                    return Ok(asset);
                }
            }
        }
        (
            guard.as_ref().and_then(|v| v.client.clone().map(|c| (v.profile.clone(), c))),
            media_hit,
        )
    };
    if let Some((cache_root, cache_profile, sha, ct, disp)) = media_hit {
        let file_path = media_cache_dir(&cache_root, &cache_profile).join(&sha);
        if let Ok(bytes) = fs::read(&file_path) {
            if !bytes.is_empty() && hash(&bytes) == sha {
                return build_media_response(bytes, &ct, &disp);
            }
        }
        if let Some(ref key) = media_cache_key {
            if let Ok(guard) = state.lock() {
                if let Some(v) = guard.as_ref().filter(|v| v.profile == cache_profile) {
                    let _ = v.db.execute("DELETE FROM media_cache WHERE path=?", [key]);
                }
            }
        }
    }
    let Some((profile, client)) = session else {
        return Ok(if dest.path() == "/api/auth/session" {
            error(401, "请登录")
        } else {
            error(503, "离线工作中，此功能需要联网登录")
        });
    };
    if (dictionary && !lookup::owns(label, &profile)) || (chat && label != communication_label(&profile)) {
        return Ok(error(403, "工作区已切换"));
    }
    // A session-changing request must go through open(), which switches the encrypted vault, too.
    if dest.path().starts_with("/api/auth/")
        && !matches!(dest.path(), "/api/auth/session" | "/api/auth/logout")
    {
        return Ok(error(403, "桌面端请使用现有邮箱登录"));
    }
    let versioned_avatar = is_versioned_avatar_request(req.method().as_str(), req.uri().path(), &dest);
    if versioned_avatar {
        let guard = state.lock().map_err(|_| "工作区锁定")?;
        if let Some(bytes) = guard
            .as_ref()
            .filter(|v| v.profile == profile)
            .and_then(|v| v.avatar_cache.get(&path))
            .cloned()
        {
            return Ok(Response::builder()
                .status(200)
                .header("Content-Type", "image/png")
                .header("Cache-Control", "no-store")
                .header("X-Content-Type-Options", "nosniff")
                .header("Content-Security-Policy", "default-src 'none'; sandbox")
                .body(bytes)?);
        }
    }
    let asset_path = dest.path().to_owned();
    let is_delete = req.method() == "DELETE";
    let mut remote = client.request(req.method().clone(), dest);
    for (name, value) in req.headers() {
        let lower = name.as_str();
        if matches!(
            lower,
            "content-type"
                | "accept"
                | "range"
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
    let asset = req.method() == "GET"
        && (path.starts_with("/api/images/") || path.starts_with("/api/files/"));
    if path.starts_with("/api/materials/files") {
        remote = remote.timeout(Duration::from_secs(300));
    } else if req.method() == "GET" && chat_file_path(&path) {
        remote = remote.timeout(Duration::from_secs(120));
    }
    let response = match remote.body(req.into_body()).send() {
        Ok(response) => response,
        Err(e) => {
            if asset {
                let guard = state.lock().map_err(|_| "工作区锁定")?;
                if let Some(v) = guard.as_ref().filter(|v| v.profile == profile) {
                    if let Some(reply) = cached_asset(&v.db, &asset_path)? {
                        return Ok(reply);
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
        ) {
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
    let is_image_path = asset_path.starts_with("/api/images/")
        || asset_path.starts_with("/api/reference-images/");
    let lower_ct = resp_content_type.trim().to_ascii_lowercase();
    let should_cache_media = media_cache_key.is_some()
        && resp_status == reqwest::StatusCode::OK
        && !bytes.is_empty()
        && bytes.len() <= MAX_CACHEABLE_MEDIA_BYTES
        && !lower_ct.starts_with("application/json")
        && !(is_image_path && lower_ct.starts_with("text/html"));
    let delete_evictions = if is_delete && resp_status.is_success() {
        eviction_paths_for_delete(&asset_path)
    } else {
        vec![]
    };
    let cached_root = if should_cache_media {
        let guard = state.lock().map_err(|_| "工作区锁定")?;
        guard
            .as_ref()
            .filter(|v| v.profile == profile)
            .map(|v| v.root.clone())
    } else {
        None
    };
    let written_sha = match cached_root {
        Some(ref root) => write_media_blob(root, &profile, &bytes).ok(),
        None => None,
    };
    {
        let mut guard = state.lock().map_err(|_| "工作区锁定")?;
        let Some(v) = guard.as_mut().filter(|v| v.profile == profile) else {
            return Ok(error(409, "工作区已切换"));
        };
        if let (Some(key), Some(sha)) = (&media_cache_key, written_sha) {
            let _ = media_cache_upsert(
                &v.db,
                key,
                &resp_content_disposition,
                &resp_content_type,
                bytes.len(),
                &sha,
            );
        }
        if !delete_evictions.is_empty() {
            let _ = evict_media_paths(&v.root, &profile, &v.db, &delete_evictions);
        }
        if cacheable_avatar && !bytes.is_empty() && bytes.len() <= 512 * 1024 {
            if v.avatar_cache.len() >= 256 && !v.avatar_cache.contains_key(&path) {
                v.avatar_cache.clear();
            }
            v.avatar_cache.insert(path, bytes.clone());
        }
    }
    Ok(out.body(bytes)?)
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
    if label == "main" || label.starts_with("drawing-") || label.starts_with("quick-note-") || label.starts_with("lookup-") || label.starts_with("chat-") || label.starts_with("reader-") || label.starts_with("screenshot-") {
        return dev_resource(app, req).unwrap_or_else(|_| error(503, "开发资源不可用，请检查 Vite"));
    }
    #[cfg(not(feature = "live-dev"))]
    let _ = req;
    if let Some(result) = ui_update::resource(app, &path) {
        result.unwrap_or_else(|_| error(404, "界面资源不可用"))
    } else if let Some(asset) = app.asset_resolver().get(if label.starts_with("chat-") && path == "/communication/window" {
        "/index.html".into()
    } else {
        path
    }) {
        let mut out = Response::builder().header("Content-Type", asset.mime_type());
        if let Some(csp) = asset.csp_header() {
            out = out.header("Content-Security-Policy", csp);
        }
        out.body(asset.bytes().to_vec()).unwrap()
    } else {
        error(404, "本机资源不存在")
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
        let response = if path.starts_with("/api/") {
            if main || label.starts_with("quick-note-") || label.starts_with("lookup-") || label.starts_with("chat-") {
                forward(&app, &label, req).unwrap_or_else(|_| error(503, "网络不可用，请稍后重试"))
            } else {
                error(403, "无权访问此资源")
            }
        } else {
            resource(&app, &label, &req, path)
        };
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
    use super::{chat_file_path, collect_chat_attachment, private_version_path};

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
            std::fs::read(super::media_cache_dir(root, &profile).join(&hit.0))?,
            &hit.1,
            &hit.2,
        )?;
        assert_eq!(reply.status().as_u16(), 200);
        assert_eq!(reply.headers().get("x-wao-local-cache").unwrap(), "hit");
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
}
