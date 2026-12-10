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

fn forward(app: &tauri::AppHandle, label: &str, req: Request<Vec<u8>>) -> Result<Reply> {
    let path = req.uri().path_and_query().ok_or("缺少路径")?.as_str().to_owned();
    let dest = tauri::Url::parse(&format!("https://wao.wayuwa.cn{path}"))?;
    if dest.host_str() != Some("wao.wayuwa.cn") || !dest.path().starts_with("/api/") {
        return Ok(error(400, "路径无效"));
    }
    let chat = label.starts_with("chat-");
    if label != "main" && !(chat && !dest.path().contains('%') && (
        (req.method() == "GET" && dest.path() == "/api/auth/session")
        || dest.path() == "/api/conversations" || dest.path().starts_with("/api/conversations/")
    )) {
        return Ok(error(403, "此窗口仅用于消息"));
    }
    let state = app.state::<State>();
    if req.method() == "GET"
        && (dest.path().starts_with("/api/images/") || dest.path().starts_with("/api/files/"))
    {
        if let Some(v) = state.lock().map_err(|_| "工作区锁定")?.as_ref() {
            if v.client.is_none() {
                if let Some(asset) = cached_asset(&v.db, dest.path())? {
                    return Ok(asset);
                }
            }
        }
    }
    let Some((profile, client)) = state
        .lock()
        .map_err(|_| "工作区锁定")?
        .as_ref()
        .and_then(|v| v.client.clone().map(|c| (v.profile.clone(), c)))
    else {
        return Ok(if dest.path() == "/api/auth/session" {
            error(401, "请登录")
        } else {
            error(503, "离线工作中，此功能需要联网登录")
        });
    };
    if chat && label != communication_label(&profile) {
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
    let asset_path = req.uri().path().to_owned();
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
    let bytes = response.bytes()?.to_vec();
    {
        let mut guard = state.lock().map_err(|_| "工作区锁定")?;
        let Some(v) = guard.as_mut().filter(|v| v.profile == profile) else {
            return Ok(error(409, "工作区已切换"));
        };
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

fn resource(app: &tauri::AppHandle, label: &str, req: &Request<Vec<u8>>, path: String) -> Reply {
    #[cfg(feature = "live-dev")]
    if label == "main" || label.starts_with("chat-") || label.starts_with("reader-") {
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
    if main && path == "/_wao/drawing-frame" && req.method() == "GET" {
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
            if main || label.starts_with("chat-") {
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
