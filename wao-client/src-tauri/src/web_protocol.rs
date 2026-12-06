// Keep executable UI local. Only the main webview can use the current account's HTTP client.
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

fn forward(app: &tauri::AppHandle, req: Request<Vec<u8>>) -> Result<Reply> {
    let path = req.uri().path_and_query().ok_or("缺少路径")?.as_str();
    let dest = tauri::Url::parse(&format!("https://wao.wayuwa.cn{path}"))?;
    if dest.host_str() != Some("wao.wayuwa.cn") || !dest.path().starts_with("/api/") {
        return Ok(error(400, "路径无效"));
    }
    let state = app.state::<State>();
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
    // A session-changing request must go through open(), which switches the encrypted vault, too.
    if dest.path().starts_with("/api/auth/")
        && !matches!(dest.path(), "/api/auth/session" | "/api/auth/logout")
    {
        return Ok(error(403, "桌面端请使用现有邮箱登录"));
    }
    let mut remote = client.request(req.method().clone(), dest);
    for (name, value) in req.headers() {
        if matches!(
            name.as_str(),
            "content-type"
                | "accept"
                | "range"
                | "if-match"
                | "if-none-match"
                | "if-modified-since"
                | "idempotency-key"
        ) || name.as_str().starts_with("x-wao-")
        {
            remote = remote.header(name, value);
        }
    }
    let response = remote.body(req.into_body()).send()?;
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
    let bytes = response.bytes()?.to_vec();
    if !state
        .lock()
        .map_err(|_| "工作区锁定")?
        .as_ref()
        .is_some_and(|v| v.profile == profile)
    {
        return Ok(error(409, "工作区已切换"));
    }
    Ok(out.body(bytes)?)
}
pub(super) fn serve(
    ctx: tauri::UriSchemeContext<'_, tauri::Wry>,
    req: Request<Vec<u8>>,
    reply: tauri::UriSchemeResponder,
) {
    let app = ctx.app_handle().clone();
    let path = req.uri().path().to_owned();
    let main = ctx.webview_label() == "main";
    tauri::async_runtime::spawn_blocking(move || {
        let response = if path.starts_with("/api/") {
            if main {
                forward(&app, req).unwrap_or_else(|_| error(503, "网络不可用，请稍后重试"))
            } else {
                error(403, "无权访问此资源")
            }
        } else if let Some(asset) = app.asset_resolver().get(path) {
            let mut out = Response::builder().header("Content-Type", asset.mime_type());
            if let Some(csp) = asset.csp_header() {
                out = out.header("Content-Security-Policy", csp);
            }
            out.body(asset.bytes().to_vec()).unwrap()
        } else {
            error(404, "本机资源不存在")
        };
        reply.respond(response);
    });
}
