use super::{active_communication_session, external_link, hash, random, screenshot, web_protocol, Result};
use serde_json::{json, Value};
use std::{
    fs,
    io::{BufRead, BufReader, Write},
    net::{TcpListener, TcpStream},
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{Arc, Condvar, Mutex, OnceLock},
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager};
use tauri_plugin_opener::OpenerExt;

const HELPER_BIN: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/wao-chat-helper"));
const CHAT_ICNS: &[u8] = include_bytes!("../icons/icon-chat-macos.icns");
const BRIDGE_HEADER: &str = "x-wao-bridge-token";
const MAX_BODY_BYTES: usize = 64 * 1024 * 1024;
const MAX_HEADER_LINES: usize = 256;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum ChatToggleOutcome {
    Hidden,
    Shown,
    Unknown,
}

#[derive(Default)]
struct ReplyWaiter {
    latest: Mutex<Option<(u64, ChatToggleOutcome)>>,
    condvar: Condvar,
}

struct HelperSession {
    label: String,
    child: Child,
    stdin: ChildStdin,
    reply: Arc<ReplyWaiter>,
    next_seq: u64,
    last_activated_at: Option<Instant>,
}

struct BridgeServer {
    port: u16,
    token: String,
    active_label: Arc<Mutex<Option<String>>>,
}

#[derive(Default)]
struct BridgeManager {
    server: Option<BridgeServer>,
    session: Option<HelperSession>,
    last_appearance: Option<String>,
    last_in_app_shortcuts: Option<String>,
}

static MANAGER: OnceLock<Mutex<BridgeManager>> = OnceLock::new();

fn manager() -> &'static Mutex<BridgeManager> {
    MANAGER.get_or_init(|| Mutex::new(BridgeManager::default()))
}

fn xml_escape(raw: &str) -> String {
    raw.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn info_plist(bundle_id: &str, version: &str) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>zh_CN</string>
  <key>CFBundleDisplayName</key><string>WAO 消息</string>
  <key>CFBundleExecutable</key><string>wao-chat-helper</string>
  <key>CFBundleIconFile</key><string>icon-chat-macos.icns</string>
  <key>CFBundleIdentifier</key><string>{}</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>WAO 消息</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>{}</string>
  <key>CFBundleVersion</key><string>{}</string>
  <key>LSMinimumSystemVersion</key><string>11.3</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSCameraUsageDescription</key><string>在你主动开启私聊伴随摄像头时使用摄像头</string>
  <key>NSMicrophoneUsageDescription</key><string>在你录制语音消息或开启私聊伴随通话时使用麦克风。</string>
</dict>
</plist>
"#,
        xml_escape(bundle_id),
        xml_escape(version),
        xml_escape(version),
    )
}

fn materialize_bundle(cache_root: &Path, bundle_id: &str, version: &str, sign: bool) -> Result<PathBuf> {
    let bundle = cache_root.join("WAO 消息.app");
    let contents = bundle.join("Contents");
    let macos = contents.join("MacOS");
    let resources = contents.join("Resources");
    // 校验标记写在 bundle 外侧，避免破坏 codesign 对 Contents 的密封资源校验。
    let stamp_path = cache_root.join(".wao-chat-stamp");
    let plist = info_plist(bundle_id, version);

    let mut digest_input = Vec::with_capacity(HELPER_BIN.len() + CHAT_ICNS.len() + plist.len());
    digest_input.extend_from_slice(HELPER_BIN);
    digest_input.extend_from_slice(CHAT_ICNS);
    digest_input.extend_from_slice(plist.as_bytes());
    let stamp = hash(&digest_input);

    let exe_path = macos.join("wao-chat-helper");
    let icns_path = resources.join("icon-chat-macos.icns");
    let plist_path = contents.join("Info.plist");

    if fs::read_to_string(&stamp_path).ok().as_deref() == Some(stamp.as_str())
        && exe_path.is_file()
        && icns_path.is_file()
        && plist_path.is_file()
    {
        return Ok(bundle);
    }

    fs::create_dir_all(&macos)?;
    fs::create_dir_all(&resources)?;
    fs::write(&exe_path, HELPER_BIN)?;
    let mut perms = fs::metadata(&exe_path)?.permissions();
    perms.set_mode(0o755);
    fs::set_permissions(&exe_path, perms)?;
    fs::write(&icns_path, CHAT_ICNS)?;
    fs::write(&plist_path, plist.as_bytes())?;

    if sign {
        let status = Command::new("/usr/bin/codesign")
            .args(["--force", "--sign", "-"])
            .arg(&bundle)
            .status()?;
        if !status.success() {
            return Err("签名独立消息应用失败".into());
        }
    }
    fs::write(&stamp_path, stamp.as_bytes())?;
    Ok(bundle)
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn read_chunked_body<R: BufRead>(reader: &mut R) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    loop {
        let mut size_line = String::new();
        if reader.read_line(&mut size_line)? == 0 {
            return Err("请求体不完整".into());
        }
        let hex_part = size_line.split(';').next().unwrap_or("").trim();
        let size = usize::from_str_radix(hex_part, 16).map_err(|_| "无效分块长度")?;
        if size == 0 {
            let mut trailer = String::new();
            loop {
                trailer.clear();
                if reader.read_line(&mut trailer)? == 0 || trailer == "\r\n" || trailer == "\n" {
                    break;
                }
            }
            break;
        }
        if out.len().saturating_add(size) > MAX_BODY_BYTES {
            return Err("请求体过大".into());
        }
        let mut chunk = vec![0u8; size];
        reader.read_exact(&mut chunk)?;
        out.extend_from_slice(&chunk);
        let mut crlf = [0u8; 2];
        reader.read_exact(&mut crlf)?;
    }
    Ok(out)
}

fn parse_http_request<R: BufRead>(reader: &mut R) -> Result<(String, String, Vec<(String, String)>, Vec<u8>)> {
    let mut request_line = String::new();
    if reader.read_line(&mut request_line)? == 0 {
        return Err("连接已关闭".into());
    }
    let mut parts = request_line.trim_end_matches(['\r', '\n']).split_whitespace();
    let method = parts.next().ok_or("缺少请求方法")?.to_ascii_uppercase();
    let target = parts.next().ok_or("缺少请求路径")?.to_owned();
    let _version = parts.next().ok_or("缺少协议版本")?;

    let mut headers = Vec::new();
    let mut content_length = 0usize;
    let mut chunked = false;
    for _ in 0..MAX_HEADER_LINES {
        let mut line = String::new();
        if reader.read_line(&mut line)? == 0 {
            return Err("请求头不完整".into());
        }
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            break;
        }
        let Some((name, val)) = trimmed.split_once(':') else {
            continue;
        };
        let lower = name.trim().to_ascii_lowercase();
        let value = val.trim().to_owned();
        if lower == "content-length" {
            content_length = value.parse::<usize>().map_err(|_| "无效内容长度")?;
            if content_length > MAX_BODY_BYTES {
                return Err("请求体过大".into());
            }
        } else if lower == "transfer-encoding" && value.to_ascii_lowercase().contains("chunked") {
            chunked = true;
        }
        headers.push((lower, value));
    }

    let body = if chunked {
        read_chunked_body(reader)?
    } else if content_length > 0 {
        let mut buf = vec![0u8; content_length];
        reader.read_exact(&mut buf)?;
        buf
    } else {
        Vec::new()
    };
    Ok((method, target, headers, body))
}

fn write_reply(stream: &mut TcpStream, is_head: bool, reply: tauri::http::Response<Vec<u8>>) -> Result<()> {
    let status = reply.status();
    let reason = status.canonical_reason().unwrap_or("OK");
    let mut head = format!("HTTP/1.1 {} {}\r\n", status.as_u16(), reason);
    let mut upstream_length: Option<String> = None;
    for (name, value) in reply.headers() {
        let lower = name.as_str().to_ascii_lowercase();
        if lower == "content-length" {
            if let Ok(text) = value.to_str() {
                upstream_length = Some(text.to_owned());
            }
            continue;
        }
        if matches!(lower.as_str(), "connection" | "transfer-encoding") {
            continue;
        }
        if let Ok(text) = value.to_str() {
            head.push_str(&format!("{}: {}\r\n", name.as_str(), text));
        }
    }
    let body = reply.body();
    let content_length = if is_head {
        upstream_length.unwrap_or_else(|| "0".to_owned())
    } else {
        body.len().to_string()
    };
    head.push_str(&format!("Content-Length: {content_length}\r\nConnection: close\r\n\r\n"));
    stream.write_all(head.as_bytes())?;
    if !is_head {
        stream.write_all(body)?;
    }
    stream.flush()?;
    Ok(())
}

fn json_reply(status: u16, value: Value) -> tauri::http::Response<Vec<u8>> {
    tauri::http::Response::builder()
        .status(status)
        .header("Content-Type", "application/json; charset=utf-8")
        .header("Cache-Control", "no-store")
        .body(value.to_string().into_bytes())
        .unwrap()
}

fn text_reply(status: u16, message: &str) -> tauri::http::Response<Vec<u8>> {
    tauri::http::Response::builder()
        .status(status)
        .header("Content-Type", "text/plain; charset=utf-8")
        .header("Cache-Control", "no-store")
        .body(message.as_bytes().to_vec())
        .unwrap()
}

fn handle_bridge_action(
    app: &tauri::AppHandle,
    label: &str,
    method: &str,
    path: &str,
    body: &[u8],
) -> tauri::http::Response<Vec<u8>> {
    if method != "POST" {
        return text_reply(405, "Method Not Allowed");
    }
    if path == "/_wao_bridge/screenshot_settings" {
        return match screenshot::platform_request_permission("screen") {
            Ok(()) => text_reply(204, ""),
            Err(error) => text_reply(400, &error),
        };
    }
    if path == "/_wao_bridge/screenshot_start" {
        let args = serde_json::from_slice::<Value>(body).unwrap_or(Value::Null);
        return match screenshot::start_bridge_capture(
            app, label, args["mode"].as_str().unwrap_or(""), args["draft"] == true,
        ) {
            Ok(id) => json_reply(200, json!({ "sessionId": id })),
            Err(error) => text_reply(400, &error),
        };
    }
    if path == "/_wao_bridge/screenshot_draft" {
        let Ok(args) = serde_json::from_slice::<Value>(body) else {
            return text_reply(400, "截图会话无效");
        };
        return match screenshot::poll_draft(app, &format!("bridge-{label}"), &args) {
            Ok(bytes) => tauri::http::Response::builder()
                .header("Content-Type", "application/octet-stream")
                .header("Cache-Control", "no-store")
                .body(bytes).unwrap(),
            Err(error) => text_reply(400, &error),
        };
    }
    if path == "/_wao_bridge/screenshot_result" {
        let Ok(args) = serde_json::from_slice::<Value>(body) else {
            return text_reply(400, "截图会话无效");
        };
        let Some(id) = args["sessionId"].as_str().filter(|id| super::valid(id)) else {
            return text_reply(400, "截图会话无效");
        };
        return match screenshot::poll_bridge_capture(app, label, id) {
            Ok(screenshot::BridgeScreenshot::Pending) => text_reply(202, ""),
            Ok(screenshot::BridgeScreenshot::Cancelled) => text_reply(204, ""),
            Ok(screenshot::BridgeScreenshot::Image(bytes)) => tauri::http::Response::builder()
                .status(200)
                .header("Content-Type", if screenshot::region::is_gif(&bytes) { "image/gif" } else { "image/png" })
                .header("Cache-Control", "no-store")
                .header("X-Content-Type-Options", "nosniff")
                .body(bytes).unwrap(),
            Err(error) => text_reply(400, &error),
        };
    }
    if path == "/_wao_bridge/save_file" {
        let Ok(args) = serde_json::from_slice::<Value>(body) else {
            return text_reply(400, "参数无效");
        };
        return match web_protocol::save_chat_file(app, label, &args) {
            Ok(saved) => json_reply(200, json!({ "code": 0, "data": saved })),
            Err(error) => json_reply(400, json!({ "code": 400, "message": error.to_string() })),
        };
    }
    if path == "/_wao_bridge/chat_copy_media" {
        let Ok(args) = serde_json::from_slice::<Value>(body) else {
            return json_reply(400, json!({ "code": 400, "message": "参数无效" }));
        };
        return match super::chat_clipboard::copy_chat_media(app, label, &args) {
            Ok(data) => json_reply(200, json!({ "code": 0, "data": data })),
            Err(error) => json_reply(400, json!({ "code": 400, "message": error.to_string() })),
        };
    }
    if path == "/_wao_bridge/open_external_link" || path == "/_wao_bridge/preview_link_head" {
        let Ok(args) = serde_json::from_slice::<Value>(body) else {
            return text_reply(400, "参数无效");
        };
        let Some(raw) = args.get("url").and_then(Value::as_str) else {
            return text_reply(400, "缺少目标链接");
        };
        if path == "/_wao_bridge/preview_link_head" {
            return json_reply(200, json!({ "code": 0, "data": super::link_preview::fetch_head(raw) }));
        }
        let Some(url) = external_link(raw) else {
            return text_reply(400, "仅支持 HTTP、HTTPS 或 weread:// 链接");
        };
        return match app.opener().open_url(url.as_str(), None::<&str>) {
            Ok(()) => json_reply(200, json!({ "code": 0, "data": true })),
            Err(error) => json_reply(500, json!({ "code": 500, "message": error.to_string() })),
        };
    }
    if path == "/_wao_bridge/open_link" {
        let Ok(args) = serde_json::from_slice::<Value>(body) else {
            return text_reply(400, "参数无效");
        };
        let title = args.get("title").and_then(Value::as_str).unwrap_or("消息链接");
        let icon = args.get("icon").and_then(Value::as_str).unwrap_or("ri-links-line");
        let target = if args.get("kind").and_then(Value::as_str) == Some("preview")
            || (args.get("kind").is_none() && args.get("url").is_some())
        {
            let Some(raw) = args.get("url").and_then(Value::as_str) else {
                return text_reply(400, "缺少预览地址");
            };
            let Some(url) = external_link(raw).filter(|u| matches!(u.scheme(), "http" | "https")) else {
                return text_reply(400, "仅支持 HTTP 和 HTTPS 链接");
            };
            json!({ "kind": "preview", "url": url.as_str(), "title": title, "icon": icon })
        } else {
            let Some(link_path) = args.get("path").and_then(Value::as_str) else {
                return text_reply(400, "缺少目标地址");
            };
            if !link_path.starts_with('/') || link_path.starts_with("//") {
                return text_reply(400, "地址无效");
            }
            json!({ "kind": "workspace", "path": link_path, "title": title, "icon": icon })
        };
        if let Some(main) = app.get_webview_window("main") {
            let detail = target.to_string();
            let _ = main.eval(&format!(
                "window.dispatchEvent(new CustomEvent('wao-bridge-chat-link', {{ detail: {detail} }}));"
            ));
            let _ = main.show();
            let _ = main.unminimize();
            let _ = main.set_focus();
        }
        return json_reply(200, json!({ "code": 0, "data": true }));
    }
    if path == "/_wao_bridge/emoji_history" {
        if body.len() > 48 * 1024 {
            return text_reply(413, "表情记录过大");
        }
        let Ok(args) = serde_json::from_slice::<Value>(body) else {
            return text_reply(400, "参数无效");
        };
        return match super::chat_emoji::history(app, label, &args) {
            Ok(entries) => json_reply(200, entries),
            Err(_) => text_reply(400, "无法读取表情记录"),
        };
    }
    if path == "/_wao_bridge/chat_conversions" {
        if body.len() > 128 * 1024 {
            return text_reply(413, "转存记录过大");
        }
        let Ok(args) = serde_json::from_slice::<Value>(body) else {
            return text_reply(400, "参数无效");
        };
        return match super::chat_conversions::handle(app, label, &args) {
            Ok(entries) => json_reply(200, entries),
            Err(error) => json_reply(400, json!({ "code": 400, "message": error.to_string() })),
        };
    }
    if path == "/_wao_bridge/orca_bots" {
        let args = serde_json::from_slice::<Value>(body).unwrap_or(Value::Null);
        return match super::orca_bridge::list_bots(app, &args) {
            Ok(data) => json_reply(200, json!({ "code": 0, "data": data })),
            Err(error) => json_reply(400, json!({ "code": 400, "message": error.to_string() })),
        };
    }
    if path == "/_wao_bridge/orca_handoff_queue_list" {
        return match super::orca_handoff_queue::list_queued_handoffs_value(app) {
            Ok(data) => json_reply(200, json!({ "code": 0, "data": data })),
            Err(error) => json_reply(400, json!({ "code": 400, "message": error.to_string() })),
        };
    }
    if path == "/_wao_bridge/orca_handoff_queue_retry" {
        let Ok(args) = serde_json::from_slice::<Value>(body) else {
            return json_reply(400, json!({ "code": 400, "message": "参数无效" }));
        };
        return match super::orca_handoff_queue::retry_queued_handoff_value(app, &args) {
            Ok(data) => json_reply(200, json!({ "code": 0, "data": data })),
            Err(error) => json_reply(400, json!({ "code": 400, "message": error.to_string() })),
        };
    }
    if path == "/_wao_bridge/orca_handoff_queue_cancel" {
        let Ok(args) = serde_json::from_slice::<Value>(body) else {
            return json_reply(400, json!({ "code": 400, "message": "参数无效" }));
        };
        return match super::orca_handoff_queue::cancel_queued_handoff_value(app, &args) {
            Ok(data) => json_reply(200, json!({ "code": 0, "data": data })),
            Err(error) => json_reply(400, json!({ "code": 400, "message": error.to_string() })),
        };
    }
    if path == "/_wao_bridge/orca_handoff_queue_kick" {
        super::orca_handoff_queue::notify_online(app);
        return json_reply(200, json!({ "code": 0, "data": true }));
    }
    if path == "/_wao_bridge/orca_send" {
        let Ok(args) = serde_json::from_slice::<Value>(body) else {
            return json_reply(400, json!({ "code": 400, "message": "参数无效" }));
        };
        return match super::orca_bridge::send_to_orca(app, label, &args) {
            Ok(data) => json_reply(200, json!({ "code": 0, "data": data })),
            Err(error) => json_reply(400, json!({ "code": 400, "message": error.to_string() })),
        };
    }
    if path == "/_wao_bridge/orca_open_bot" {
        let Ok(args) = serde_json::from_slice::<Value>(body) else {
            return json_reply(400, json!({ "code": 400, "message": "参数无效" }));
        };
        return match super::orca_bridge::open_bot(app, &args) {
            Ok(data) => json_reply(200, json!({ "code": 0, "data": data })),
            Err(error) => json_reply(400, json!({ "code": 400, "message": error.to_string() })),
        };
    }
    if path == "/_wao_bridge/orca_open_worker" {
        let Ok(args) = serde_json::from_slice::<Value>(body) else {
            return json_reply(400, json!({ "code": 400, "message": "参数无效" }));
        };
        return match super::orca_bridge::open_worker(app, &args) {
            Ok(data) => json_reply(200, json!({ "code": 0, "data": data })),
            Err(error) => json_reply(400, json!({ "code": 400, "message": error.to_string() })),
        };
    }
    if path == "/_wao_bridge/orca_warm_attachments" {
        let Ok(args) = serde_json::from_slice::<Value>(body) else {
            return json_reply(400, json!({ "code": 400, "message": "参数无效" }));
        };
        return match super::orca_bridge::warm_attachments(app, label, &args) {
            Ok(data) => json_reply(200, json!({ "code": 0, "data": data })),
            Err(error) => json_reply(400, json!({ "code": 400, "message": error.to_string() })),
        };
    }
    if path == "/_wao_bridge/orca_cancel_warm_attachments" {
        let args = serde_json::from_slice::<Value>(body).unwrap_or(Value::Null);
        return match super::orca_bridge::cancel_warm_attachments(&args) {
            Ok(data) => json_reply(200, json!({ "code": 0, "data": data })),
            Err(error) => json_reply(400, json!({ "code": 400, "message": error.to_string() })),
        };
    }
    if path == "/_wao_bridge/receipt_confirmed" {
        if let Some(main) = app.get_webview_window("main") {
            let _ = main.emit("quick", "chat-receipt-confirmed");
        }
        return json_reply(200, json!({ "code": 0, "data": true }));
    }
    if path == "/_wao_bridge/sync_appearance" {
        if body.len() > 4096 {
            return text_reply(413, "外观参数过大");
        }
        let Ok(args) = serde_json::from_slice::<Value>(body) else {
            return text_reply(400, "参数无效");
        };
        let Some((sanitized, json_str)) = sanitize_appearance(&args) else {
            return text_reply(400, "外观参数不合法");
        };
        if let Ok(mut mgr) = manager().lock() {
            mgr.last_appearance = Some(json_str.clone());
        }
        if args.get("propagate").and_then(Value::as_bool) == Some(true) {
            super::apply_main_window_appearance(app, &sanitized);
            if let Some(main) = app.get_webview_window("main") {
                let _ = main.eval(&format!(
                    "window.dispatchEvent(new CustomEvent('wao-appearance-sync', {{ detail: {json_str} }}));"
                ));
            }
        }
        return json_reply(200, json!({ "code": 0, "data": true }));
    }
    if path == "/_wao_bridge/direct_media_capabilities" {
        let caps = super::direct_media::get_capabilities_native();
        return json_reply(200, json!({ "code": 0, "data": caps }));
    }
    if path == "/_wao_bridge/direct_media_list_sources" {
        return match super::direct_media::list_screen_sources_native() {
            Ok(sources) => json_reply(200, json!({ "code": 0, "data": sources })),
            Err(error) => json_reply(400, json!({ "code": 400, "message": error })),
        };
    }
    if path == "/_wao_bridge/direct_media_start_capture" {
        let Ok(req) = serde_json::from_slice::<super::direct_media::StartScreenCaptureRequest>(body) else {
            return json_reply(400, json!({ "code": 400, "message": "无效的屏幕采集参数" }));
        };
        return match super::direct_media::start_screen_capture_native(&req) {
            Ok(resp) => json_reply(200, json!({ "code": 0, "data": resp })),
            Err(error) => json_reply(400, json!({ "code": 400, "message": error })),
        };
    }
    if path == "/_wao_bridge/direct_media_stop_capture" {
        let args = serde_json::from_slice::<Value>(body).unwrap_or(Value::Null);
        let capture_id = args.get("captureId").and_then(Value::as_str);
        return match super::direct_media::stop_screen_capture_native(capture_id) {
            Ok(()) => json_reply(200, json!({ "code": 0, "data": true })),
            Err(error) => json_reply(400, json!({ "code": 400, "message": error })),
        };
    }
    if path == "/_wao_bridge/direct_media_open_privacy_settings" {
        let Ok(args) = serde_json::from_slice::<Value>(body) else {
            return json_reply(400, json!({ "code": 400, "message": "参数无效" }));
        };
        let kind = args.get("kind").and_then(Value::as_str).unwrap_or("");
        return match super::direct_media::open_privacy_settings_native(kind) {
            Ok(()) => json_reply(200, json!({ "code": 0, "data": true })),
            Err(error) => json_reply(400, json!({ "code": 400, "message": error })),
        };
    }
    if path == "/_wao_bridge/direct_media_next_frame" {
        let args = serde_json::from_slice::<Value>(body).unwrap_or(Value::Null);
        let after_seq = args.get("afterSeq").and_then(Value::as_u64).unwrap_or(0);
        return match super::direct_media::wait_next_frame(after_seq, Duration::from_millis(500)) {
            Some((seq, frame)) => json_reply(200, json!({ "code": 0, "data": { "seq": seq, "frame": frame } })),
            None => text_reply(204, ""),
        };
    }
    if path == "/_wao_bridge/direct_media_window_closed" {
        super::direct_media::on_system_stop(super::direct_media::SystemStopReason::WindowClose);
        return json_reply(200, json!({ "code": 0, "data": true }));
    }
    if path == "/_wao_bridge/direct_media_set_fullscreen" {
        let Ok(args) = serde_json::from_slice::<Value>(body) else {
            return json_reply(400, json!({ "code": 400, "message": "参数无效" }));
        };
        let fullscreen = args.get("fullscreen").and_then(Value::as_bool).unwrap_or(false);
        notify_direct_media_fullscreen(fullscreen);
        return json_reply(200, json!({ "code": 0, "data": fullscreen }));
    }
    if path == "/_wao_bridge/direct_media_pip_sync" {
        if body.len() > 8192 {
            return text_reply(413, "悬浮窗状态参数过大");
        }
        let Ok(state) = serde_json::from_slice::<super::direct_media::DirectMediaPipSyncState>(body) else {
            return json_reply(400, json!({ "code": 400, "message": "悬浮窗状态参数无效" }));
        };
        return match super::direct_media::sync_floating_pip_native("chat-helper", &state) {
            Ok(shown) => json_reply(200, json!({ "code": 0, "data": shown })),
            Err(error) => json_reply(400, json!({ "code": 400, "message": error })),
        };
    }
    if path == "/_wao_bridge/direct_media_pip_frame" {
        if body.len() > super::direct_media::MAX_PIP_FRAME_BASE64_BYTES + 1024 {
            return text_reply(413, "悬浮窗视频帧过大");
        }
        let Ok(args) = serde_json::from_slice::<Value>(body) else {
            return json_reply(400, json!({ "code": 400, "message": "悬浮窗视频帧参数无效" }));
        };
        let slot = args.get("slot").and_then(Value::as_str).unwrap_or("");
        let data_base64 = args.get("dataBase64").and_then(Value::as_str).unwrap_or("");
        let epoch = args.get("epoch").and_then(Value::as_u64);
        return match super::direct_media::push_floating_pip_frame_native(slot, data_base64, epoch) {
            Ok(()) => json_reply(200, json!({ "code": 0, "data": true })),
            Err(error) => json_reply(400, json!({ "code": 400, "message": error })),
        };
    }
    if path == "/_wao_bridge/direct_media_pip_close" {
        let epoch = serde_json::from_slice::<Value>(body)
            .ok()
            .and_then(|v| v.get("epoch").and_then(Value::as_u64));
        super::direct_media::close_floating_pip_native(epoch);
        return json_reply(200, json!({ "code": 0, "data": true }));
    }
    text_reply(404, "Not Found")
}

fn handle_connection(
    app: &tauri::AppHandle,
    expected_token: &str,
    active_label: &Arc<Mutex<Option<String>>>,
    mut stream: TcpStream,
) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(30)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(30)));
    let cloned = match stream.try_clone() {
        Ok(s) => s,
        Err(_) => return,
    };
    let mut reader = BufReader::new(cloned);
    let (method, target, headers, body) = match parse_http_request(&mut reader) {
        Ok(parsed) => parsed,
        Err(error) => {
            let _ = write_reply(&mut stream, false, text_reply(400, &error.to_string()));
            return;
        }
    };
    let token = headers
        .iter()
        .find(|(k, _)| k == BRIDGE_HEADER)
        .map(|(_, v)| v.as_bytes())
        .unwrap_or_default();
    if !constant_time_eq(token, expected_token.as_bytes()) {
        let _ = write_reply(&mut stream, false, text_reply(403, "Forbidden"));
        return;
    }

    let label = active_label.lock().ok().and_then(|g| g.clone());
    let Some(label) = label else {
        let _ = write_reply(&mut stream, false, text_reply(403, "消息会话未激活"));
        return;
    };
    if !active_communication_session(app).is_some_and(|(active, _)| active == label) {
        let _ = write_reply(&mut stream, false, text_reply(403, "工作区已切换"));
        return;
    }

    let path_only = target.split('?').next().unwrap_or("/");
    if path_only.starts_with("/_wao_bridge/") {
        let reply = handle_bridge_action(app, &label, &method, path_only, &body);
        let _ = write_reply(&mut stream, false, reply);
        return;
    }

    let is_head = method == "HEAD";
    let mut req_builder = tauri::http::Request::builder().method(method.as_str()).uri(&target);
    for (name, value) in &headers {
        if name == BRIDGE_HEADER {
            continue;
        }
        req_builder = req_builder.header(name.as_str(), value.as_str());
    }
    let Ok(req) = req_builder.body(body) else {
        let _ = write_reply(&mut stream, false, text_reply(400, "请求构建失败"));
        return;
    };

    let reply = if path_only.starts_with("/api/") {
        web_protocol::forward(app, &label, req).unwrap_or_else(|_| text_reply(503, "网络不可用，请稍后重试"))
    } else {
        let asset_path = if path_only == "/" || path_only == "/communication/window" {
            "/index.html".to_owned()
        } else {
            path_only.to_owned()
        };
        web_protocol::resource(app, &label, &req, asset_path)
    };
    let _ = write_reply(&mut stream, is_head, reply);
}

fn ensure_server(app: &tauri::AppHandle, mgr: &mut BridgeManager) -> Result<(u16, String, Arc<Mutex<Option<String>>>)> {
    if let Some(server) = &mgr.server {
        return Ok((server.port, server.token.clone(), server.active_label.clone()));
    }
    let listener = TcpListener::bind("127.0.0.1:0")?;
    let port = listener.local_addr()?.port();
    let token = random()?;
    let active_label = Arc::new(Mutex::new(None));

    let app_handle = app.clone();
    let server_token = token.clone();
    let server_label = active_label.clone();
    std::thread::Builder::new()
        .name("wao-chat-bridge".into())
        .spawn(move || {
            for incoming in listener.incoming() {
                let Ok(stream) = incoming else { break };
                let app_clone = app_handle.clone();
                let tok = server_token.clone();
                let lbl = server_label.clone();
                std::thread::spawn(move || handle_connection(&app_clone, &tok, &lbl, stream));
            }
        })?;

    mgr.server = Some(BridgeServer {
        port,
        token: token.clone(),
        active_label: active_label.clone(),
    });
    Ok((port, token, active_label))
}

fn terminate_session(mgr: &mut BridgeManager) {
    if let Some(server) = &mgr.server {
        if let Ok(mut g) = server.active_label.lock() {
            *g = None;
        }
    }
    if let Some(mut session) = mgr.session.take() {
        let _ = writeln!(session.stdin, "QUIT");
        let _ = session.stdin.flush();
        let _ = session.child.kill();
        let _ = session.child.wait();
    }
}

fn refresh_session_alive(mgr: &mut BridgeManager) -> bool {
    let alive = mgr
        .session
        .as_mut()
        .map(|s| matches!(s.child.try_wait(), Ok(None)))
        .unwrap_or(false);
    if !alive {
        if let Some(server) = &mgr.server {
            if let Ok(mut g) = server.active_label.lock() {
                *g = None;
            }
        }
        mgr.session = None;
    }
    alive
}

pub(super) fn restore_focus(label: &str) {
    if let Ok(mut mgr) = manager().lock() {
        if let Some(session) = mgr.session.as_mut().filter(|session| session.label == label) {
            let _ = writeln!(session.stdin, "RESTORE-FOCUS");
            let _ = session.stdin.flush();
        }
    }
}

pub(super) fn parse_helper_reply_line(line: &str) -> Option<(u64, ChatToggleOutcome)> {
    let rest = line
        .trim_end_matches(['\r', '\n'])
        .strip_prefix("WAO_CHAT_REPLY:")?;
    let (seq_str, status) = rest.split_once(':')?;
    let seq = seq_str.parse::<u64>().ok()?;
    let outcome = match status {
        "HIDDEN" => ChatToggleOutcome::Hidden,
        "SHOWN" => ChatToggleOutcome::Shown,
        _ => ChatToggleOutcome::Unknown,
    };
    Some((seq, outcome))
}

pub(super) fn format_toggle_command(
    seq: u64,
    return_pid: i32,
    floating_opt: Option<bool>,
) -> String {
    let safe_pid = return_pid.max(0);
    let floating_token = match floating_opt {
        Some(true) => "1",
        Some(false) => "0",
        None => "keep",
    };
    format!("TOGGLE:{seq}:{safe_pid}:{floating_token}")
}

pub(super) fn format_show_command(seq: u64, return_pid: i32) -> String {
    let safe_pid = return_pid.max(0);
    format!("SHOW:{seq}:{safe_pid}")
}

fn wait_for_reply(reply: &ReplyWaiter, seq: u64, timeout: Duration) -> ChatToggleOutcome {
    let deadline = Instant::now() + timeout;
    let Ok(mut guard) = reply.latest.lock() else {
        return ChatToggleOutcome::Unknown;
    };
    loop {
        if let Some((got_seq, outcome)) = *guard {
            if got_seq == seq {
                return outcome;
            }
            if got_seq > seq {
                return ChatToggleOutcome::Unknown;
            }
        }
        let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
            return ChatToggleOutcome::Unknown;
        };
        if remaining.is_zero() {
            return ChatToggleOutcome::Unknown;
        }
        let Ok((next_guard, _)) = reply.condvar.wait_timeout(guard, remaining) else {
            return ChatToggleOutcome::Unknown;
        };
        guard = next_guard;
    }
}

pub(super) fn is_open(label: &str) -> bool {
    let Ok(mut mgr) = manager().lock() else {
        return false;
    };
    if !refresh_session_alive(&mut mgr) {
        return false;
    }
    mgr.session.as_ref().is_some_and(|s| s.label == label)
}

pub(super) fn is_frontmost_or_activating(
    label: &str,
    frontmost_pid: i32,
    main_chat_focused: bool,
) -> bool {
    let Ok(mut mgr) = manager().lock() else {
        return false;
    };
    if !refresh_session_alive(&mut mgr) {
        return false;
    }
    let Some(session) = mgr.session.as_ref().filter(|s| s.label == label) else {
        return false;
    };
    if frontmost_pid > 0 && session.child.id() == frontmost_pid as u32 {
        return true;
    }
    !main_chat_focused
        && session
            .last_activated_at
            .is_some_and(|t| t.elapsed() < Duration::from_millis(400))
}

pub(super) fn toggle_existing(
    label: &str,
    apply_floating: Option<bool>,
    return_pid: i32,
) -> Result<ChatToggleOutcome> {
    let (seq, child_pid, reply) = {
        let mut mgr = manager().lock().map_err(|_| "消息窗口状态锁定")?;
        if !refresh_session_alive(&mut mgr) {
            return Err("独立消息窗口已关闭".into());
        }
        let Some(session) = mgr.session.as_mut().filter(|s| s.label == label) else {
            return Err("独立消息窗口已关闭".into());
        };
        let seq = session.next_seq;
        session.next_seq = session.next_seq.saturating_add(1);
        let cmd = format_toggle_command(seq, return_pid, apply_floating);
        let child_pid = session.child.id();
        let reply = Arc::clone(&session.reply);
        writeln!(session.stdin, "{cmd}")?;
        session.stdin.flush()?;
        (seq, child_pid, reply)
    };
    let outcome = wait_for_reply(&reply, seq, Duration::from_millis(600));
    if let Ok(mut mgr) = manager().lock() {
        if let Some(session) = mgr
            .session
            .as_mut()
            .filter(|s| s.label == label && s.child.id() == child_pid)
        {
            match outcome {
                ChatToggleOutcome::Hidden => session.last_activated_at = None,
                ChatToggleOutcome::Shown => session.last_activated_at = Some(Instant::now()),
                ChatToggleOutcome::Unknown => {}
            }
        }
    }
    if outcome == ChatToggleOutcome::Shown {
        super::yield_activation_to_pid(child_pid);
    }
    Ok(outcome)
}

pub(super) fn show_existing(
    label: &str,
    apply_floating: Option<bool>,
    return_pid: i32,
) -> Result<ChatToggleOutcome> {
    let (seq, child_pid, reply) = {
        let mut mgr = manager().lock().map_err(|_| "消息窗口状态锁定")?;
        if !refresh_session_alive(&mut mgr) {
            return Err("独立消息窗口已关闭".into());
        }
        let Some(session) = mgr.session.as_mut().filter(|s| s.label == label) else {
            return Err("独立消息窗口已关闭".into());
        };
        let seq = session.next_seq;
        session.next_seq = session.next_seq.saturating_add(1);
        let child_pid = session.child.id();
        let reply = Arc::clone(&session.reply);
        if let Some(floating) = apply_floating {
            let floating_cmd = if floating { "FLOATING:1" } else { "FLOATING:0" };
            writeln!(session.stdin, "{floating_cmd}")?;
        }
        let cmd = format_show_command(seq, return_pid);
        writeln!(session.stdin, "{cmd}")?;
        session.stdin.flush()?;
        session.last_activated_at = Some(Instant::now());
        (seq, child_pid, reply)
    };
    super::yield_activation_to_pid(child_pid);
    Ok(wait_for_reply(&reply, seq, Duration::from_millis(600)))
}

pub(super) fn open_or_focus(
    app: &tauri::AppHandle,
    label: &str,
    room: &str,
    message: Option<u64>,
    toggle: bool,
    floating: bool,
) -> Result<()> {
    let return_pid = super::frontmost_app_pid();
    if toggle && room.is_empty() && message.is_none() && is_open(label) {
        if toggle_existing(label, Some(floating), return_pid).is_ok() {
            return Ok(());
        }
    }
    let focus_cmd = match message {
        None if toggle && room.is_empty() => "TOGGLE".to_owned(),
        Some(seq) => format!("FOCUS:{room}:{seq}"),
        None => format!("FOCUS:{room}"),
    };
    let floating_cmd = if floating { "FLOATING:1" } else { "FLOATING:0" };
    let (port, token, exe_path, initial_appearance, initial_in_app_shortcuts) = {
        let mut mgr = manager().lock().map_err(|_| "消息窗口状态锁定")?;
        if refresh_session_alive(&mut mgr) {
            if let Some(session) = mgr.session.as_mut() {
                if session.label == label {
                    let child_pid = session.child.id();
                    if writeln!(session.stdin, "{floating_cmd}").is_ok()
                        && writeln!(session.stdin, "{focus_cmd}").is_ok()
                        && session.stdin.flush().is_ok()
                    {
                        session.last_activated_at = Some(Instant::now());
                        drop(mgr);
                        super::yield_activation_to_pid(child_pid);
                        return Ok(());
                    }
                }
            }
            terminate_session(&mut mgr);
        }
        let cache_root = app.path().app_cache_dir()?;
        let bundle_id = format!("{}.chat", app.config().identifier);
        let version = app.package_info().version.to_string();
        let bundle = materialize_bundle(&cache_root, &bundle_id, &version, true)?;
        let (port, token, active_label) = ensure_server(app, &mut mgr)?;
        if let Ok(mut g) = active_label.lock() {
            *g = Some(label.to_owned());
        }
        (
            port,
            token,
            bundle.join("Contents/MacOS/wao-chat-helper"),
            mgr.last_appearance.clone(),
            mgr.last_in_app_shortcuts.clone(),
        )
    };

    let mut command = Command::new(&exe_path);
    command
        .env("WAO_BRIDGE_PORT", port.to_string())
        .env("WAO_BRIDGE_TOKEN", token)
        .env("WAO_INITIAL_ROOM", room)
        .env("WAO_INITIAL_FLOATING", if floating { "1" } else { "0" })
        .env(
            "WAO_TRUSTED_SERVER_ORIGIN",
            super::direct_media::active_trusted_server_origin(),
        );
    if return_pid > 0 {
        command.env("WAO_INITIAL_RETURN_PID", return_pid.to_string());
    }
    if let Some(seq) = message {
        command.env("WAO_INITIAL_MESSAGE", seq.to_string());
    }
    if let Some(appearance) = initial_appearance {
        command.env("WAO_INITIAL_APPEARANCE", appearance);
    }
    let in_app_shortcuts = initial_in_app_shortcuts.unwrap_or_else(|| {
        app.state::<super::global_shortcuts::GlobalShortcutState>()
            .in_app_snapshot()
            .to_json_string()
    });
    command.env("WAO_INITIAL_IN_APP_SHORTCUTS", in_app_shortcuts);
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()?;
    let child_pid = child.id();
    let stdin = child.stdin.take().ok_or("无法建立消息进程控制通道")?;
    let reply = Arc::new(ReplyWaiter::default());
    if let Some(stdout) = child.stdout.take() {
        let reply_reader = Arc::clone(&reply);
        let _ = std::thread::Builder::new()
            .name("wao-chat-reply".into())
            .spawn(move || {
                let mut reader = BufReader::new(stdout);
                let mut line = String::new();
                loop {
                    line.clear();
                    match reader.read_line(&mut line) {
                        Ok(0) | Err(_) => {
                            super::direct_media::on_system_stop(
                                super::direct_media::SystemStopReason::WindowClose,
                            );
                            break;
                        }
                        Ok(_) => {
                            if line.trim_end_matches(['\r', '\n']) == "WAO_CHAT_CLOSED" {
                                super::direct_media::on_system_stop(
                                    super::direct_media::SystemStopReason::WindowClose,
                                );
                                continue;
                            }
                            if let Some(parsed) = parse_helper_reply_line(&line) {
                                if let Ok(mut guard) = reply_reader.latest.lock() {
                                    *guard = Some(parsed);
                                }
                                reply_reader.condvar.notify_all();
                            }
                        }
                    }
                }
            });
    }

    let mut mgr = manager().lock().map_err(|_| "消息窗口状态锁定")?;
    terminate_session(&mut mgr);
    if let Some(server) = &mgr.server {
        if let Ok(mut g) = server.active_label.lock() {
            *g = Some(label.to_owned());
        }
    }
    mgr.session = Some(HelperSession {
        label: label.to_owned(),
        child,
        stdin,
        reply,
        next_seq: 1,
        last_activated_at: Some(Instant::now()),
    });
    drop(mgr);
    super::yield_activation_to_pid(child_pid);
    Ok(())
}

pub(super) fn format_conversions_command(room_id: &str, seqs: &[u64]) -> String {
    let safe_room = if super::chat_conversions::valid_id(room_id) {
        room_id
    } else {
        ""
    };
    if safe_room.is_empty() {
        return "CONVERSIONS:".to_owned();
    }
    let clean: Vec<String> = seqs
        .iter()
        .copied()
        .filter(|seq| *seq > 0)
        .take(60)
        .map(|seq| seq.to_string())
        .collect();
    if clean.is_empty() {
        return format!("CONVERSIONS:{safe_room}");
    }
    let full = format!("CONVERSIONS:{safe_room}:{}", clean.join(","));
    if full.len() > 512 {
        format!("CONVERSIONS:{safe_room}")
    } else {
        full
    }
}

#[derive(Clone, Debug, PartialEq)]
pub(super) struct SanitizedAppearance {
    pub(super) dark: bool,
    pub(super) wao_time_cyber: bool,
    pub(super) bg_rgb: Option<(f64, f64, f64)>,
}

fn valid_hex_color(raw: &str) -> Option<&str> {
    let bytes = raw.as_bytes();
    if bytes.len() == 7 && bytes[0] == b'#' && bytes[1..].iter().all(|b| b.is_ascii_hexdigit()) {
        Some(raw)
    } else {
        None
    }
}

fn parse_hex_rgb(raw: &str) -> Option<(f64, f64, f64)> {
    let hex = valid_hex_color(raw)?;
    let r = u8::from_str_radix(&hex[1..3], 16).ok()?;
    let g = u8::from_str_radix(&hex[3..5], 16).ok()?;
    let b = u8::from_str_radix(&hex[5..7], 16).ok()?;
    Some((f64::from(r) / 255.0, f64::from(g) / 255.0, f64::from(b) / 255.0))
}

fn valid_window_key(raw: &str) -> bool {
    !raw.is_empty()
        && raw.len() <= 64
        && raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'|' | b'_'))
}

pub(super) fn sanitize_appearance(input: &Value) -> Option<(SanitizedAppearance, String)> {
    let theme = match input.get("theme").and_then(Value::as_str)? {
        "dark" => "dark",
        "light" => "light",
        _ => return None,
    };
    let wao_time_cyber = input
        .get("waoTimeCyber")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let mut map = serde_json::Map::new();
    map.insert("theme".to_owned(), json!(theme));
    map.insert("waoTimeCyber".to_owned(), json!(wao_time_cyber));

    if let Some(theme_mode) = input.get("themeMode").and_then(Value::as_str) {
        if matches!(theme_mode, "light" | "dark" | "system") {
            map.insert("themeMode".to_owned(), json!(theme_mode));
        }
    }
    if let Some(surface) = input.get("surface").and_then(Value::as_str) {
        if matches!(surface, "mist" | "neutral") {
            map.insert("surface".to_owned(), json!(surface));
        }
    }
    if let Some(ov) = input.get("manualOverride") {
        if ov.is_null() {
            map.insert("manualOverride".to_owned(), Value::Null);
        } else if let Some(mode) = ov.get("mode").and_then(Value::as_str) {
            if matches!(mode, "force-on" | "force-off") {
                let mut ov_map = serde_json::Map::new();
                ov_map.insert("mode".to_owned(), json!(mode));
                if let Some(key) = ov.get("windowKey").and_then(Value::as_str) {
                    if valid_window_key(key) {
                        ov_map.insert("windowKey".to_owned(), json!(key));
                    }
                }
                map.insert("manualOverride".to_owned(), Value::Object(ov_map));
            }
        }
    }
    let bg_hex = input
        .get("bgHex")
        .and_then(Value::as_str)
        .and_then(valid_hex_color);
    if let Some(hex) = bg_hex {
        map.insert("bgHex".to_owned(), json!(hex));
    }
    let titlebar_hex = input
        .get("titlebarHex")
        .and_then(Value::as_str)
        .and_then(valid_hex_color);
    if let Some(hex) = titlebar_hex {
        map.insert("titlebarHex".to_owned(), json!(hex));
    }

    let json_str = serde_json::to_string(&Value::Object(map)).ok()?;
    if json_str.len() > 2048 || json_str.contains('\n') || json_str.contains('\r') {
        return None;
    }
    let bg_rgb = bg_hex.or(titlebar_hex).and_then(parse_hex_rgb);
    Some((
        SanitizedAppearance {
            dark: theme == "dark",
            wao_time_cyber,
            bg_rgb,
        },
        json_str,
    ))
}

pub(super) fn format_appearance_command(json_str: &str) -> Option<String> {
    if json_str.is_empty()
        || json_str.len() > 2048
        || json_str.contains('\n')
        || json_str.contains('\r')
    {
        return None;
    }
    Some(format!("APPEARANCE:{json_str}"))
}

pub(super) fn notify_appearance(label: &str, json_str: &str) {
    let Some(cmd) = format_appearance_command(json_str) else {
        return;
    };
    let Ok(mut mgr) = manager().lock() else {
        return;
    };
    mgr.last_appearance = Some(json_str.to_owned());
    if !refresh_session_alive(&mut mgr) {
        return;
    }
    if let Some(session) = mgr.session.as_mut().filter(|s| s.label == label) {
        let _ = writeln!(session.stdin, "{cmd}");
        let _ = session.stdin.flush();
    }
}

pub(super) fn format_in_app_shortcuts_command(json_str: &str) -> Option<String> {
    if json_str.is_empty()
        || json_str.len() > 2048
        || json_str.contains('\n')
        || json_str.contains('\r')
    {
        return None;
    }
    Some(format!("IN-APP-SHORTCUTS:{json_str}"))
}

pub(super) fn notify_in_app_shortcuts(label: Option<&str>, json_str: &str) {
    let Some(cmd) = format_in_app_shortcuts_command(json_str) else {
        return;
    };
    let Ok(mut mgr) = manager().lock() else {
        return;
    };
    mgr.last_in_app_shortcuts = Some(json_str.to_owned());
    if !refresh_session_alive(&mut mgr) {
        return;
    }
    if let Some(session) = mgr
        .session
        .as_mut()
        .filter(|s| label.is_none_or(|target| s.label == target))
    {
        let _ = writeln!(session.stdin, "{cmd}");
        let _ = session.stdin.flush();
    }
}

pub(super) fn notify_conversions(label: &str, room_id: &str, seqs: &[u64]) {
    let cmd = format_conversions_command(room_id, seqs);
    let Ok(mut mgr) = manager().lock() else {
        return;
    };
    if !refresh_session_alive(&mut mgr) {
        return;
    }
    if let Some(session) = mgr.session.as_mut().filter(|s| s.label == label) {
        let _ = writeln!(session.stdin, "{cmd}");
        let _ = session.stdin.flush();
    }
}

pub(super) fn update_badge(unread: i64) {
    let Ok(mut mgr) = manager().lock() else {
        return;
    };
    if !refresh_session_alive(&mut mgr) {
        return;
    }
    if let Some(session) = mgr.session.as_mut() {
        let _ = writeln!(session.stdin, "BADGE:{unread}");
        let _ = session.stdin.flush();
    }
}

pub(super) fn notify_direct_media_fullscreen(fullscreen: bool) {
    let cmd = if fullscreen { "FULLSCREEN:1" } else { "FULLSCREEN:0" };
    let Ok(mut mgr) = manager().lock() else {
        return;
    };
    if !refresh_session_alive(&mut mgr) {
        return;
    }
    if let Some(session) = mgr.session.as_mut() {
        let _ = writeln!(session.stdin, "{cmd}");
        let _ = session.stdin.flush();
    }
}

pub(super) fn notify_direct_media_pip_action(action: &str) {
    if !super::direct_media::is_valid_pip_action(action) && action != "watchdog-closed" {
        return;
    }
    let Ok(mut mgr) = manager().lock() else {
        return;
    };
    if !refresh_session_alive(&mut mgr) {
        return;
    }
    if let Some(session) = mgr.session.as_mut() {
        let _ = writeln!(session.stdin, "DIRECT-MEDIA-PIP-ACTION:{action}");
        let _ = session.stdin.flush();
    }
}

pub(super) fn notify_direct_media_activity(active: bool) {
    let cmd = if active {
        "DIRECT-MEDIA-ACTIVITY:1"
    } else {
        "DIRECT-MEDIA-ACTIVITY:0"
    };
    let Ok(mut mgr) = manager().lock() else {
        return;
    };
    if !refresh_session_alive(&mut mgr) {
        return;
    }
    if let Some(session) = mgr.session.as_mut() {
        let _ = writeln!(session.stdin, "{cmd}");
        let _ = session.stdin.flush();
    }
}

pub(super) fn restore_chat_helper_focus() {
    let child_pid = {
        let Ok(mut mgr) = manager().lock() else {
            return;
        };
        if !refresh_session_alive(&mut mgr) {
            return;
        }
        if let Some(session) = mgr.session.as_mut() {
            let pid = session.child.id();
            let _ = writeln!(session.stdin, "RESTORE-FOCUS");
            let _ = session.stdin.flush();
            session.last_activated_at = Some(Instant::now());
            Some(pid)
        } else {
            None
        }
    };
    if let Some(pid) = child_pid {
        super::yield_activation_to_pid(pid);
    }
}

pub(super) fn notify_direct_media_stop(reason: &str) {
    if !matches!(reason, "sleep" | "lock" | "window-close" | "logout") {
        return;
    }
    let Ok(mut mgr) = manager().lock() else {
        return;
    };
    if !refresh_session_alive(&mut mgr) {
        return;
    }
    if let Some(session) = mgr.session.as_mut() {
        let _ = writeln!(session.stdin, "DIRECT-MEDIA-STOP:{reason}");
        let _ = session.stdin.flush();
    }
}

pub(super) fn notify_trusted_origin(origin: &str) {
    if origin.is_empty() || origin.contains('\n') || origin.contains('\r') {
        return;
    }
    let Ok(mut mgr) = manager().lock() else {
        return;
    };
    if !refresh_session_alive(&mut mgr) {
        return;
    }
    if let Some(session) = mgr.session.as_mut() {
        let _ = writeln!(session.stdin, "TRUSTED-ORIGIN:{origin}");
        let _ = session.stdin.flush();
    }
}

pub(super) fn close_all() {
    if let Ok(mut mgr) = manager().lock() {
        terminate_session(&mut mgr);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn materialize_bundle_writes_valid_app_metadata_and_executable() {
        let dir = tempfile::tempdir().unwrap();
        let bundle = materialize_bundle(dir.path(), "cn.wayuwa.wao.mac.chat", "2.0.0-alpha.1552", true).unwrap();
        let plist = fs::read_to_string(bundle.join("Contents/Info.plist")).unwrap();
        assert!(plist.contains("<string>cn.wayuwa.wao.mac.chat</string>"));
        assert!(plist.contains("<string>WAO 消息</string>"));
        assert!(plist.contains("<string>icon-chat-macos.icns</string>"));
        assert!(plist.contains("<key>NSCameraUsageDescription</key>"));
        assert!(plist.contains("<key>NSMicrophoneUsageDescription</key>"));
        assert!(bundle.join("Contents/Resources/icon-chat-macos.icns").is_file());
        let exe = bundle.join("Contents/MacOS/wao-chat-helper");
        assert!(exe.is_file());
        assert_ne!(fs::metadata(&exe).unwrap().permissions().mode() & 0o111, 0);

        let verify = Command::new("/usr/bin/codesign")
            .args(["--verify", "--strict"])
            .arg(&bundle)
            .status()
            .unwrap();
        assert!(verify.success(), "codesign verify failed for materialized chat bundle");
    }

    #[test]
    fn http_request_parser_handles_content_length_and_chunked_bodies() {
        let raw = concat!(
            "POST /api/conversations/r1/messages HTTP/1.1\r\n",
            "Host: 127.0.0.1\r\n",
            "X-WAO-Bridge-Token: abc\r\n",
            "Content-Length: 5\r\n",
            "\r\n",
            "hello"
        );
        let mut cursor = Cursor::new(raw.as_bytes());
        let (method, target, headers, body) = parse_http_request(&mut cursor).unwrap();
        assert_eq!(method, "POST");
        assert_eq!(target, "/api/conversations/r1/messages");
        assert!(headers.iter().any(|(k, v)| k == "x-wao-bridge-token" && v == "abc"));
        assert_eq!(body, b"hello");

        let chunked = concat!(
            "POST /_wao_bridge/save_file HTTP/1.1\r\n",
            "Transfer-Encoding: chunked\r\n",
            "\r\n",
            "5\r\nhello\r\n",
            "6\r\n world\r\n",
            "0\r\n\r\n"
        );
        let mut chunked_cursor = Cursor::new(chunked.as_bytes());
        let (_, _, _, decoded) = parse_http_request(&mut chunked_cursor).unwrap();
        assert_eq!(decoded, b"hello world");
    }

    #[test]
    fn sanitize_appearance_validates_fields_and_bounds_command() {
        let input = json!({
            "theme": "dark",
            "waoTimeCyber": true,
            "themeMode": "light",
            "surface": "mist",
            "manualOverride": { "mode": "force-on", "windowKey": "2026-12-20|1080-1440" },
            "bgHex": "#090e1d",
            "titlebarHex": "#0b1226",
            "extraIgnored": "<script>alert(1)</script>"
        });
        let (sanitized, encoded) = sanitize_appearance(&input).expect("valid appearance");
        assert!(sanitized.dark);
        assert!(sanitized.wao_time_cyber);
        assert!(sanitized.bg_rgb.is_some());
        assert!(!encoded.contains("extraIgnored"));
        assert!(!encoded.contains('\n'));
        assert!(encoded.contains("\"titlebarHex\":\"#0b1226\""));
        let cmd = format_appearance_command(&encoded).expect("valid command");
        assert!(cmd.starts_with("APPEARANCE:{"));

        assert!(sanitize_appearance(&json!({ "theme": "neon" })).is_none());
        assert!(format_appearance_command("{\"theme\":\"dark\"}\nQUIT").is_none());
    }

    #[test]
    fn format_conversions_command_bounds_line_length_and_validates_room() {
        assert_eq!(format_conversions_command("room_1", &[3251, 3252]), "CONVERSIONS:room_1:3251,3252");
        assert_eq!(format_conversions_command("room_1", &[]), "CONVERSIONS:room_1");
        assert_eq!(format_conversions_command("", &[1]), "CONVERSIONS:");
        assert_eq!(format_conversions_command("bad\nroom", &[1]), "CONVERSIONS:");
        assert_eq!(format_conversions_command("room_1", &[0, 5]), "CONVERSIONS:room_1:5");
        let huge_seqs: Vec<u64> = (1..=60).map(|i| 1_000_000_000_000u64 + i).collect();
        let bounded = format_conversions_command("room_1", &huge_seqs);
        assert_eq!(bounded, "CONVERSIONS:room_1");
        assert!(bounded.len() <= 512);
    }

    #[test]
    fn constant_time_token_check_rejects_mismatch() {
        assert!(constant_time_eq(b"secret-token-123", b"secret-token-123"));
        assert!(!constant_time_eq(b"secret-token-123", b"secret-token-124"));
        assert!(!constant_time_eq(b"short", b"longer"));
    }

    #[test]
    fn write_reply_preserves_range_and_head_content_length() {
        use std::io::Read;
        let run = |is_head: bool, reply: tauri::http::Response<Vec<u8>>| {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let addr = listener.local_addr().unwrap();
            let writer = std::thread::spawn(move || {
                let mut stream = TcpStream::connect(addr).unwrap();
                write_reply(&mut stream, is_head, reply).unwrap();
            });
            let (mut server, _) = listener.accept().unwrap();
            let mut raw = Vec::new();
            server.read_to_end(&mut raw).unwrap();
            writer.join().unwrap();
            raw
        };

        let partial = tauri::http::Response::builder()
            .status(206)
            .header("Content-Type", "video/mp4")
            .header("Content-Range", "bytes 0-1/10")
            .header("Accept-Ranges", "bytes")
            .body(b"ab".to_vec())
            .unwrap();
        let raw_partial = String::from_utf8(run(false, partial)).unwrap();
        assert!(raw_partial.starts_with("HTTP/1.1 206 Partial Content\r\n"));
        assert!(raw_partial.contains("content-range: bytes 0-1/10\r\n"));
        assert!(raw_partial.contains("Content-Length: 2\r\n"));
        assert!(raw_partial.ends_with("\r\n\r\nab"));

        let head = tauri::http::Response::builder()
            .status(200)
            .header("Content-Type", "video/mp4")
            .header("Content-Length", "100")
            .header("Accept-Ranges", "bytes")
            .body(Vec::new())
            .unwrap();
        let raw_head = String::from_utf8(run(true, head)).unwrap();
        assert!(raw_head.starts_with("HTTP/1.1 200 OK\r\n"));
        assert!(raw_head.contains("Content-Length: 100\r\n"));
        assert!(raw_head.ends_with("\r\n\r\n"));
    }

    #[test]
    fn helper_reply_parser_and_command_formatters_work() {
        assert_eq!(
            parse_helper_reply_line("WAO_CHAT_REPLY:7:HIDDEN\n"),
            Some((7, ChatToggleOutcome::Hidden))
        );
        assert_eq!(
            parse_helper_reply_line("WAO_CHAT_REPLY:12:SHOWN\r\n"),
            Some((12, ChatToggleOutcome::Shown))
        );
        assert_eq!(
            parse_helper_reply_line("WAO_CHAT_REPLY:3:OTHER"),
            Some((3, ChatToggleOutcome::Unknown))
        );
        assert_eq!(parse_helper_reply_line("WAO_CHAT_REPLY:bad:HIDDEN"), None);
        assert_eq!(parse_helper_reply_line("some debug log line"), None);

        assert_eq!(format_toggle_command(5, 1234, None), "TOGGLE:5:1234:keep");
        assert_eq!(format_toggle_command(6, 5678, Some(true)), "TOGGLE:6:5678:1");
        assert_eq!(format_toggle_command(7, -10, Some(false)), "TOGGLE:7:0:0");
        assert_eq!(format_show_command(8, 4321), "SHOW:8:4321");
        assert_eq!(format_show_command(9, -5), "SHOW:9:0");
        assert_eq!(
            format_in_app_shortcuts_command(r#"{"chat_latest":"CommandOrControl+0"}"#),
            Some(r#"IN-APP-SHORTCUTS:{"chat_latest":"CommandOrControl+0"}"#.to_owned())
        );
        assert_eq!(format_in_app_shortcuts_command(""), None);
        assert_eq!(format_in_app_shortcuts_command("{\"chat_latest\":\"a\nb\"}"), None);
    }
}
