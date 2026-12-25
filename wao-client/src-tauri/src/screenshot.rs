use super::{json, random, Engine, Value, STANDARD};
use std::collections::HashMap;
use std::sync::Mutex;
#[path = "screenshot_archive.rs"]
mod archive;
#[path = "screenshot_collection.rs"]
mod collection;
#[path = "screenshot_region.rs"]
pub(crate) mod region;
use tauri::{Emitter, LogicalPosition, LogicalSize, Manager};

#[cfg(target_os = "macos")]
extern "C" {
    fn wao_screenshot_feedback();
    fn wao_screenshot_permission_status() -> *mut std::ffi::c_char;
    fn wao_screenshot_request_permission(kind: i32) -> i32;
    fn wao_screenshot_capture_displays(
        out_json: *mut *mut std::ffi::c_char,
        out_pngs: *mut *mut *mut u8,
        out_lens: *mut *mut usize,
        out_count: *mut usize,
    ) -> i32;
    fn wao_screenshot_free_capture(
        json: *mut std::ffi::c_char,
        pngs: *mut *mut u8,
        lens: *mut usize,
        count: usize,
    );
    fn wao_screenshot_hit_element(global_x: f64, global_y: f64, pid: i32) -> *mut std::ffi::c_char;
    fn wao_screenshot_ocr_png(bytes: *const u8, len: usize) -> *mut std::ffi::c_char;
    fn wao_copy_png_file(bytes: *const u8, len: usize, file: *const std::ffi::c_char) -> i32;
    fn wao_screenshot_copy_png(bytes: *const u8, len: usize) -> i32;
    fn wao_screenshot_copy_text(utf8: *const std::ffi::c_char) -> i32;
    fn wao_screenshot_read_clipboard(
        out_png: *mut *mut u8,
        out_len: *mut usize,
        out_text: *mut *mut std::ffi::c_char,
    ) -> i32;
    fn wao_screenshot_configure_overlay_window(ns_window: *mut std::ffi::c_void, x: f64, y: f64) -> i32;
    fn wao_screenshot_show_overlay(ns_window: *mut std::ffi::c_void);
    fn wao_screenshot_focus_overlay(owner: *mut std::ffi::c_void);
    fn wao_screenshot_hide_overlay(owner: *mut std::ffi::c_void) -> i32;
    fn wao_screenshot_overlay_visible(owner: *mut std::ffi::c_void, require_key: i32) -> i32;
    fn wao_screenshot_configure_pin_window(
        ns_window: *mut std::ffi::c_void,
        all_spaces: i32,
        has_shadow: i32,
    );
}

#[derive(Clone)]
pub(crate) struct DisplayCapture {
    pub display_id: u32,
    pub index: usize,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub pixel_width: u32,
    pub pixel_height: u32,
    pub scale: f64,
    pub is_cursor_display: bool,
    pub cursor_x: f64,
    pub cursor_y: f64,
    pub windows: Vec<Value>,
    pub png: Vec<u8>,
}

pub(crate) struct ActiveSession {
    region: Option<region::Capture>,
    region_windows: Option<region::HiddenWindows>,
    delivery: Option<DraftDelivery>,
    initial_mode: Option<String>,
    pub id: String,
    pub target_mode: String,
    pub caller_label: String,
    pub displays: Vec<DisplayCapture>,
}

#[derive(Default, serde::Serialize, serde::Deserialize)]
pub(crate) struct PinRecord {
    x: f64,
    y: f64,
    opacity: f64,
    hidden: bool,
    group: String,
    #[serde(default)]
    order: i64,
    pub id: String,
    pub kind: String,
    #[serde(skip)]
    pub png: Option<Vec<u8>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    artwork: Option<Value>,
    pub text: Option<String>,
    pub width: f64,
    pub height: f64,
    pub always_on_top: bool,
    pub all_spaces: bool,
}

#[derive(Default)]
struct Inner {
    active: Option<ActiveSession>,
    last_rect: HashMap<u32, Value>,
    clipboard_dir: Option<tempfile::TempDir>,
    solo: Option<HashMap<String, bool>>,
    standby: Option<(String, usize)>,
    generation: u64,
    pins: HashMap<String, PinRecord>,
    details: HashMap<String, Value>,
    history: std::collections::VecDeque<Vec<u8>>,
    hidden: Vec<String>,
    saving: Option<String>,
    archive: Option<rusqlite::Connection>,
    archive_key: Option<(std::path::PathBuf, String)>,
    results: HashMap<String, (String, Vec<u8>)>,
}

#[derive(Default)]
pub struct ScreenshotState(Mutex<Inner>, Mutex<()>);

impl Inner {
    fn remember(&mut self, png: &[u8]) {
        let key = super::hash(png);
        let meta = self.details.entry(key).or_insert_with(|| json!({}));
        meta["date"] = json!(chrono::Local::now().format("%Y-%m-%d %H:%M").to_string());
        self.history.retain(|item| item != png);
        self.history.push_front(png.to_vec());
        let mut bytes = 0;
        self.history.truncate(10);
        self.history.retain(|image| {
            bytes += image.len();
            bytes <= 64 * 1024 * 1024
        });
        let keys = self
            .history
            .iter()
            .map(|image| super::hash(image))
            .collect::<Vec<_>>();
        self.details.retain(|k, _| keys.contains(k));
    }

    fn take_result(&mut self, caller: &str, id: &str) -> Option<Vec<u8>> {
        if self
            .results
            .get(id)
            .is_some_and(|(owner, _)| owner == caller)
        {
            self.results.remove(id).map(|(_, image)| image)
        } else {
            None
        }
    }
}

// Keep the overlay editable until its original chat confirms attachment.
// Each attempt is claimed exactly once. Late acknowledgements cannot approve a retry.
struct DraftDelivery {
    image: Option<Vec<u8>>,
    ticket: Option<String>,
    reply: std::sync::mpsc::Sender<Result<(), String>>,
}

async fn deliver_draft(state: &ScreenshotState, id: &str, image: &[u8]) -> Result<(), String> {
    if image.len() > 20 * 1024 * 1024 {
        return Err("附件超过 20 MB，请保存到本地或缩小范围重试".into());
    }
    let (reply, receipt) = std::sync::mpsc::channel();
    {
        let mut guard = state.0.lock().map_err(|_| "截图状态锁定")?;
        let session = guard
            .active
            .as_mut()
            .filter(|s| s.id == id)
            .ok_or("截图会话已结束")?;
        session.delivery = Some(DraftDelivery {
            image: Some(image.to_vec()),
            ticket: None,
            reply,
        });
    }
    tauri::async_runtime::spawn_blocking(move || {
        receipt.recv_timeout(std::time::Duration::from_secs(8))
    })
    .await
    .map_err(|_| "等待聊天确认时中断")?
    .map_err(|_| "未收到原会话确认，请检查草稿或另存为")?
}

// Empty = pending, one byte = closed, otherwise the original PNG/GIF bytes.
fn draft_request(
    session: Option<&mut ActiveSession>,
    owner: &str,
    args: &Value,
) -> Result<Vec<u8>, String> {
    let Some(session) = session.filter(|s| {
        s.id == args["sessionId"] && s.caller_label == owner && s.target_mode == "draft"
    }) else {
        return Ok(vec![0]);
    };
    let ticket = args["ticket"]
        .as_str()
        .filter(|t| !t.is_empty() && t.len() <= 64)
        .ok_or("无效的插入请求")?;
    if let Some(error) = args["error"].as_str() {
        let delivery = session
            .delivery
            .as_ref()
            .filter(|d| d.ticket.as_deref() == Some(ticket))
            .ok_or("插入请求已过期")?;
        let result = if error.is_empty() {
            Ok(())
        } else {
            Err(error.to_string())
        };
        delivery.reply.send(result).map_err(|_| "插入请求已过期")?;
        session.delivery = None;
        return Ok(vec![]);
    }
    if let Some(delivery) = session.delivery.as_mut() {
        if let Some(image) = delivery.image.take() {
            delivery.ticket = Some(ticket.to_string());
            return Ok(image);
        }
    }
    Ok(vec![])
}

pub(super) fn poll_draft(
    app: &tauri::AppHandle,
    owner: &str,
    args: &Value,
) -> Result<Vec<u8>, String> {
    let state = app.state::<ScreenshotState>();
    let mut guard = state.0.lock().map_err(|_| "截图状态锁定")?;
    draft_request(guard.active.as_mut(), owner, args)
}

#[tauri::command]
pub fn screenshot_draft(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    args: Value,
) -> Result<tauri::ipc::Response, String> {
    if !is_caller_label(window.label()) {
        return Err("无权接收截图".into());
    }
    poll_draft(&app, window.label(), &args).map(tauri::ipc::Response::new)
}

#[cfg(target_os = "macos")]
pub(super) enum BridgeScreenshot {
    Pending,
    Cancelled,
    Image(Vec<u8>),
}

#[cfg(target_os = "macos")]
pub(super) fn start_bridge_capture(
    app: &tauri::AppHandle,
    label: &str,
    mode: &str,
    draft: bool,
) -> Result<String, String> {
    start_capture_internal(
        app,
        format!("bridge-{label}"),
        if draft { "draft" } else { "return" }.into(),
        region::initial_mode(mode),
        0,
    )
}

#[cfg(target_os = "macos")]
pub(super) fn poll_bridge_capture(
    app: &tauri::AppHandle,
    label: &str,
    id: &str,
) -> Result<BridgeScreenshot, String> {
    let owner = format!("bridge-{label}");
    let state = app.state::<ScreenshotState>();
    let mut guard = state.0.lock().map_err(|_| "截图结果锁定".to_owned())?;
    if let Some(image) = guard.take_result(&owner, id) {
        return Ok(BridgeScreenshot::Image(image));
    }
    if guard
        .active
        .as_ref()
        .is_some_and(|s| s.id == id && s.caller_label == owner)
    {
        return Ok(BridgeScreenshot::Pending);
    }
    Ok(BridgeScreenshot::Cancelled)
}

fn is_caller_label(label: &str) -> bool {
    label == "main" || label.starts_with("chat-")
}

fn is_overlay_label(label: &str) -> bool {
    label.starts_with("screenshot-overlay-")
}

fn is_pin_label(label: &str) -> bool {
    label.starts_with("screenshot-pin-")
}

fn decode_png_base64(raw: &str) -> std::result::Result<Vec<u8>, String> {
    let trimmed = raw
        .trim()
        .strip_prefix("data:image/png;base64,")
        .unwrap_or(raw.trim());
    let bytes = STANDARD
        .decode(trimmed)
        .map_err(|_| "截图数据编码无效".to_owned())?;
    if bytes.is_empty() || bytes.len() > 40 * 1024 * 1024 {
        return Err("截图体积无效或超出限制".to_owned());
    }
    Ok(bytes)
}

#[cfg(target_os = "macos")]
unsafe fn take_c_string(ptr: *mut std::ffi::c_char) -> Option<String> {
    if ptr.is_null() {
        return None;
    }
    let s = std::ffi::CStr::from_ptr(ptr).to_string_lossy().into_owned();
    libc::free(ptr.cast());
    Some(s)
}

fn platform_permission_status() -> Value {
    #[cfg(target_os = "macos")]
    unsafe {
        if let Some(raw) = take_c_string(wao_screenshot_permission_status()) {
            if let Ok(v) = serde_json::from_str::<Value>(&raw) {
                return v;
            }
        }
        return json!({ "screen": false, "accessibility": false, "platform": "macos" });
    }
    #[cfg(windows)]
    {
        return super::windows_screenshot::permission_status();
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    json!({ "screen": false, "accessibility": false, "platform": "unknown" })
}

pub(super) fn platform_request_permission(kind: &str) -> std::result::Result<(), String> {
    let code = match kind {
        "screen" => 0,
        "accessibility" => 1,
        _ => return Err("未知权限类型".into()),
    };
    #[cfg(target_os = "macos")]
    unsafe {
        if wao_screenshot_request_permission(code) != 1 {
            return Err("打开系统权限设置失败".into());
        }
        Ok(())
    }
    #[cfg(windows)]
    {
        let _ = code;
        super::windows_screenshot::request_permission(code).map_err(|e| e.to_string())
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = code;
        Err("当前平台暂不支持".into())
    }
}

fn platform_capture_displays() -> std::result::Result<Vec<DisplayCapture>, String> {
    #[cfg(target_os = "macos")]
    unsafe {
        let mut json_ptr: *mut std::ffi::c_char = std::ptr::null_mut();
        let mut pngs_ptr: *mut *mut u8 = std::ptr::null_mut();
        let mut lens_ptr: *mut usize = std::ptr::null_mut();
        let mut count: usize = 0;
        let rc = wao_screenshot_capture_displays(
            &mut json_ptr,
            &mut pngs_ptr,
            &mut lens_ptr,
            &mut count,
        );
        if rc == -2 {
            let name = if cfg!(debug_assertions) {
                "WAO 开发版"
            } else {
                "WAO"
            };
            let _ = platform_request_permission("screen");
            return Err(format!("SCREEN_PERMISSION_REQUIRED:在「系统设置 → 隐私与安全性 → 屏幕与系统音频录制」中打开「{name}」，然后返回重试。如系统要求重启，请先保存工作。"));
        }
        if rc != 0 {
            wao_screenshot_free_capture(json_ptr, pngs_ptr, lens_ptr, count);
            return Err(format!("屏幕采集失败 ({rc})"));
        }
        let json_str = std::ffi::CStr::from_ptr(json_ptr)
            .to_string_lossy()
            .into_owned();
        let Ok(meta) = serde_json::from_str::<Vec<Value>>(&json_str) else {
            wao_screenshot_free_capture(json_ptr, pngs_ptr, lens_ptr, count);
            return Err("屏幕元数据解析失败".into());
        };
        let pngs_slice = std::slice::from_raw_parts(pngs_ptr, count);
        let lens_slice = std::slice::from_raw_parts(lens_ptr, count);
        let mut out = Vec::with_capacity(count);
        for (i, m) in meta.into_iter().enumerate() {
            if i >= count || pngs_slice[i].is_null() || lens_slice[i] == 0 {
                continue;
            }
            let png = std::slice::from_raw_parts(pngs_slice[i], lens_slice[i]).to_vec();
            out.push(DisplayCapture {
                display_id: m["displayId"].as_u64().unwrap_or_default() as u32,
                index: m["index"].as_u64().unwrap_or(i as u64) as usize,
                x: m["x"].as_f64().unwrap_or(0.0),
                y: m["y"].as_f64().unwrap_or(0.0),
                width: m["width"].as_f64().unwrap_or(1280.0),
                height: m["height"].as_f64().unwrap_or(800.0),
                pixel_width: m["pixelWidth"].as_u64().unwrap_or(1280) as u32,
                pixel_height: m["pixelHeight"].as_u64().unwrap_or(800) as u32,
                scale: m["scale"].as_f64().unwrap_or(1.0),
                is_cursor_display: m["isCursorDisplay"].as_bool().unwrap_or(i == 0),
                cursor_x: m["cursorX"].as_f64().unwrap_or(0.0),
                cursor_y: m["cursorY"].as_f64().unwrap_or(0.0),
                windows: m["windows"].as_array().cloned().unwrap_or_default(),
                png,
            });
        }
        wao_screenshot_free_capture(json_ptr, pngs_ptr, lens_ptr, count);
        if out.is_empty() {
            return Err("未捕获到任何可用屏幕".into());
        }
        Ok(out)
    }
    #[cfg(windows)]
    {
        let raw = super::windows_screenshot::capture_displays().map_err(|e| e.to_string())?;
        Ok(raw
            .into_iter()
            .enumerate()
            .map(|(i, d)| DisplayCapture {
                display_id: 0,
                index: i,
                x: d.x,
                y: d.y,
                width: d.width,
                height: d.height,
                pixel_width: d.pixel_width,
                pixel_height: d.pixel_height,
                scale: d.scale,
                is_cursor_display: d.is_cursor_display,
                cursor_x: d.cursor_x,
                cursor_y: d.cursor_y,
                windows: d.windows,
                png: d.png,
            })
            .collect())
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        Err("当前平台暂不支持原生截图".into())
    }
}

fn platform_hit_element(global_x: f64, global_y: f64, scale: f64, pid: i32) -> Option<Value> {
    if should_skip_native_hit_element_pid(pid, std::process::id()) {
        return None;
    }
    #[cfg(target_os = "macos")]
    unsafe {
        let _ = scale;
        let raw = take_c_string(wao_screenshot_hit_element(global_x, global_y, pid))?;
        serde_json::from_str::<Value>(&raw).ok()
    }
    #[cfg(windows)]
    {
        // Windows UIAutomation 使用物理像素坐标
        let mut hit = super::windows_screenshot::hit_element(global_x * scale, global_y * scale)?;
        if let Some(obj) = hit.as_object_mut() {
            for k in ["x", "y", "width", "height"] {
                if let Some(v) = obj.get(k).and_then(Value::as_f64) {
                    obj.insert(k.to_owned(), json!(v / scale));
                }
            }
            if let Some(parents) = obj.get_mut("parents").and_then(Value::as_array_mut) {
                for parent in parents.iter_mut() {
                    if let Some(pobj) = parent.as_object_mut() {
                        for k in ["x", "y", "width", "height"] {
                            if let Some(v) = pobj.get(k).and_then(Value::as_f64) {
                                pobj.insert(k.to_owned(), json!(v / scale));
                            }
                        }
                    }
                }
            }
        }
        Some(hit)
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = (global_x, global_y, scale);
        None
    }
}

fn platform_ocr_png(bytes: &[u8]) -> std::result::Result<Value, String> {
    #[cfg(target_os = "macos")]
    unsafe {
        let raw = take_c_string(wao_screenshot_ocr_png(bytes.as_ptr(), bytes.len()))
            .ok_or("OCR 识别未返回结果")?;
        let val: Value = serde_json::from_str(&raw).map_err(|_| "OCR 结果解析失败".to_owned())?;
        if let Some(err) = val
            .get("error")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            return Err(err.to_owned());
        }
        Ok(val)
    }
    #[cfg(windows)]
    {
        super::windows_screenshot::ocr_png(bytes).map_err(|e| e.to_string())
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = bytes;
        Err("当前平台暂不支持离线 OCR".into())
    }
}

fn platform_copy_png(bytes: &[u8]) -> std::result::Result<(), String> {
    #[cfg(target_os = "macos")]
    unsafe {
        if wao_screenshot_copy_png(bytes.as_ptr(), bytes.len()) != 1 {
            return Err("写入系统剪贴板失败".into());
        }
        Ok(())
    }
    #[cfg(windows)]
    {
        super::windows_screenshot::copy_png(bytes).map_err(|e| e.to_string())
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = bytes;
        Err("当前平台暂不支持原生剪贴板".into())
    }
}

fn platform_copy_text(text: &str) -> std::result::Result<(), String> {
    #[cfg(target_os = "macos")]
    unsafe {
        let cstr = std::ffi::CString::new(text).map_err(|_| "文本包含非法空字节".to_owned())?;
        if wao_screenshot_copy_text(cstr.as_ptr()) != 1 {
            return Err("复制文本到剪贴板失败".into());
        }
        Ok(())
    }
    #[cfg(windows)]
    {
        super::windows_screenshot::copy_text(text).map_err(|e| e.to_string())
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = text;
        Err("当前平台暂不支持原生剪贴板".into())
    }
}

enum ClipboardPayload {
    Png(Vec<u8>),
    Text(String),
    Empty,
}

fn platform_read_clipboard() -> std::result::Result<ClipboardPayload, String> {
    #[cfg(target_os = "macos")]
    unsafe {
        let mut png_ptr: *mut u8 = std::ptr::null_mut();
        let mut png_len: usize = 0;
        let mut text_ptr: *mut std::ffi::c_char = std::ptr::null_mut();
        let kind = wao_screenshot_read_clipboard(&mut png_ptr, &mut png_len, &mut text_ptr);
        if kind == 1 && !png_ptr.is_null() && png_len > 0 {
            let bytes = std::slice::from_raw_parts(png_ptr, png_len).to_vec();
            libc::free(png_ptr.cast());
            return Ok(ClipboardPayload::Png(bytes));
        }
        if kind == 2 {
            if let Some(s) = take_c_string(text_ptr) {
                if !s.trim().is_empty() {
                    return Ok(ClipboardPayload::Text(s));
                }
            }
        }
        if !png_ptr.is_null() {
            libc::free(png_ptr.cast());
        }
        if !text_ptr.is_null() {
            libc::free(text_ptr.cast());
        }
        Ok(ClipboardPayload::Empty)
    }
    #[cfg(windows)]
    {
        match super::windows_screenshot::read_clipboard().map_err(|e| e.to_string())? {
            super::windows_screenshot::ClipboardContent::Png(b) => Ok(ClipboardPayload::Png(b)),
            super::windows_screenshot::ClipboardContent::Text(t) => Ok(ClipboardPayload::Text(t)),
            super::windows_screenshot::ClipboardContent::Empty => Ok(ClipboardPayload::Empty),
        }
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        Ok(ClipboardPayload::Empty)
    }
}

fn configure_overlay_native(w: &tauri::WebviewWindow, x: f64, y: f64) -> bool {
    #[cfg(target_os = "macos")]
    {
        w.ns_window().is_ok_and(|ns| unsafe {
            wao_screenshot_configure_overlay_window(ns, x, y) == 1
        })
    }
    #[cfg(not(target_os = "macos"))]
    {
        #[cfg(windows)]
        if let Ok(hwnd) = w.hwnd() {
            super::windows_screenshot::configure_overlay_window(hwnd.0 as isize);
        }
        true
    }
}

// The hidden Tauri owner must never be activated. All macOS overlay
// operations, including F3 and restoring after a save, target the panel.
fn focus_overlay(w: &tauri::WebviewWindow) {
    #[cfg(target_os = "macos")]
    if let Ok(ns) = w.ns_window() {
        unsafe { wao_screenshot_focus_overlay(ns) };
    }
    #[cfg(not(target_os = "macos"))]
    let _ = w.set_focus();
}

fn hide_overlay(w: &tauri::WebviewWindow) -> bool {
    #[cfg(target_os = "macos")]
    return w
        .ns_window()
        .is_ok_and(|ns| unsafe { wao_screenshot_hide_overlay(ns) == 1 });
    #[cfg(not(target_os = "macos"))]
    return w.is_visible().unwrap_or(false) && w.hide().is_ok();
}

fn overlay_visible(w: &tauri::WebviewWindow, require_key: bool) -> bool {
    #[cfg(target_os = "macos")]
    return w.ns_window().is_ok_and(|ns| unsafe {
        wao_screenshot_overlay_visible(ns, require_key.into()) == 1
    });
    #[cfg(not(target_os = "macos"))]
    return w.is_visible().unwrap_or(false) && (!require_key || w.is_focused().unwrap_or(false));
}

fn show_overlay(w: &tauri::WebviewWindow) {
    #[cfg(target_os = "macos")]
    if let Ok(ns) = w.ns_window() {
        unsafe { wao_screenshot_show_overlay(ns) };
    }
    #[cfg(not(target_os = "macos"))]
    let _ = w.show();
}

fn configure_pin_native(w: &tauri::WebviewWindow, all_spaces: bool, always_on_top: bool) {
    #[cfg(target_os = "macos")]
    {
        let _ = always_on_top;
        if let Ok(ns) = w.ns_window() {
            unsafe {
                wao_screenshot_configure_pin_window(
                    ns,
                    i32::from(all_spaces),
                    i32::from(preferences(w.app_handle()).shadow),
                )
            };
        }
    }
    #[cfg(windows)]
    {
        let _ = all_spaces;
        if let Ok(hwnd) = w.hwnd() {
            super::windows_screenshot::configure_pin_window(hwnd.0 as isize, always_on_top);
        }
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    let _ = (w, all_spaces, always_on_top);
}

fn close_overlay_windows(app: &tauri::AppHandle, session: Option<&str>) {
    let prefix = session.map(|id| format!("screenshot-overlay-{id}-"));
    for (label, w) in app.webview_windows() {
        if is_overlay_label(&label) && prefix.as_ref().is_none_or(|p| label.starts_with(p)) {
            let _ = w.destroy();
        }
    }
}

// Preloaded overlay WebViews are empty and do not run a UI save listener.
// A real capture reuses the same labels, so classify against the live session
// both before confirmation and at the final activation boundary.
fn needs_save(label: &str, active: Option<&str>) -> bool {
    label != "main"
        && (!is_overlay_label(label)
            || active.is_some_and(|id| label.starts_with(&format!("screenshot-overlay-{id}-"))))
}

pub(super) fn update_windows(app: &tauri::AppHandle) -> super::Result<Vec<String>> {
    let labels = app.webview_windows();
    let state = app.state::<ScreenshotState>();
    let guard = state.0.lock().map_err(|_| "无法读取截图状态")?;
    let active = guard.active.as_ref().map(|s| s.id.as_str());
    Ok(labels
        .into_keys()
        .filter(|label| needs_save(label, active))
        .collect())
}

fn checkpoint_for_restart_best_effort(state: &Inner) -> Option<rusqlite::Connection> {
    archive::checkpoint_best_effort(state)
}

// 升级重启前限时尽力保存已有贴图；截图/贴图状态变化、锁繁忙或存档失败仅记日志，绝不阻断升级。
pub(super) fn save_for_restart(app: &tauri::AppHandle) -> Option<rusqlite::Connection> {
    let state = app.state::<ScreenshotState>();
    let deadline = std::time::Instant::now() + std::time::Duration::from_millis(300);
    loop {
        match state.0.try_lock() {
            Ok(guard) => return checkpoint_for_restart_best_effort(&guard),
            Err(std::sync::TryLockError::WouldBlock) => {
                if std::time::Instant::now() >= deadline {
                    eprintln!("wao screenshot: lock busy during save_for_restart (continuing upgrade)");
                    return None;
                }
                std::thread::sleep(std::time::Duration::from_millis(15));
            }
            Err(std::sync::TryLockError::Poisoned(_)) => {
                eprintln!("wao screenshot: lock poisoned during save_for_restart (continuing upgrade)");
                return None;
            }
        }
    }
}

pub(super) fn cancel_restart(temporary: Option<rusqlite::Connection>) {
    if let Some(db) = temporary {
        let _ = archive::disable(&db);
    }
}

pub(crate) fn lock_cleanup(app: &tauri::AppHandle) {
    let state = app.state::<ScreenshotState>();
    if let Ok(mut guard) = state.0.lock() {
        guard.generation = guard.generation.wrapping_add(1);
        guard.active = None;
        guard.saving = None;
        guard.standby = None;
        guard.pins.clear();
        guard.solo = None;
        guard.last_rect.clear();
        guard.clipboard_dir = None;
        guard.history.clear();
        guard.details.clear();
        guard.archive = None;
        guard.archive_key = None;
        guard.hidden.clear();
        guard.results.clear();
    }
    close_overlay_windows(app, None);
    for (label, win) in app.webview_windows() {
        if is_pin_label(&label) {
            let _ = win.destroy();
        }
    }
}

pub(crate) fn serve_capture_png(
    state: &ScreenshotState,
    session_id: &str,
    index: usize,
) -> Option<Vec<u8>> {
    let guard = state.0.lock().ok()?;
    let session = guard.active.as_ref()?;
    if session.id != session_id {
        return None;
    }
    session.displays.get(index).map(|d| d.png.clone())
}

pub(crate) fn serve_pin_png(state: &ScreenshotState, pin_id: &str) -> Option<Vec<u8>> {
    let guard = state.0.lock().ok()?;
    guard.pins.get(pin_id).and_then(|p| p.png.clone())
}

fn focus_caller_window(app: &tauri::AppHandle, caller_label: &str) -> Option<tauri::WebviewWindow> {
    #[cfg(target_os = "macos")]
    if let Some(label) = caller_label.strip_prefix("bridge-") {
        super::chat_bridge::restore_focus(label);
        return None;
    }
    let w = app.get_webview_window(caller_label)?;
    let _ = w.unminimize();
    let _ = w.show();
    let _ = w.set_focus();
    Some(w)
}

fn build_overlay(
    app: &tauri::AppHandle,
    id: &str,
    idx: usize,
) -> tauri::Result<tauri::WebviewWindow> {
    let label = format!("screenshot-overlay-{id}-{idx}");
    let url = format!("index.html?screenshotOverlay=1&session={id}&display={idx}");
    tauri::WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::App(url.into()))
        .title("WAO · 截图")
        .accept_first_mouse(true)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .focused(false)
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
        .visible(false)
        .inner_size(64., 64.)
        .build()
}

// Preload empty shells, never the desktop. A shell is only used once, so cancellation
// drops every pixel, undo operation and outstanding AX request with its WebView.
fn prepare_next_capture(app: &tauri::AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ScreenshotState>();
        let Ok(_starting) = state.1.try_lock() else {
            return;
        };
        let Ok(id) = random() else { return };
        let Some(count) = app.available_monitors().ok().map(|m| m.len()) else {
            return;
        };
        let generation = {
            let Ok(guard) = state.0.lock() else { return };
            if guard.active.is_some() || guard.standby.is_some() {
                return;
            }
            guard.generation
        };
        for idx in 0..count {
            if build_overlay(&app, &id, idx).is_err() {
                close_overlay_windows(&app, Some(&id));
                return;
            }
        }
        if let Ok(mut guard) = state.0.lock() {
            if generation == guard.generation {
                guard.standby = Some((id, count));
                return;
            }
        }
        close_overlay_windows(&app, Some(&id));
    });
}

pub(crate) fn start_capture_internal(
    app: &tauri::AppHandle,
    caller_label: String,
    target_mode: String,
    initial_mode: Option<String>,
    delay_ms: u64,
) -> std::result::Result<String, String> {
    let state = app.state::<ScreenshotState>();
    let _starting = state.1.lock().map_err(|_| "截图状态锁定".to_owned())?;
    let (old, generation) = {
        let mut guard = state.0.lock().map_err(|_| "截图状态锁定".to_owned())?;
        if guard
            .active
            .as_ref()
            .is_some_and(|s| s.region.is_some() || s.region_windows.is_some())
        {
            return Err("请先结束当前录屏或滚动截图".into());
        }
        if guard.saving.is_some() {
            return Err("请先完成当前截图的保存".into());
        }
        // A bridge only needs the latest result for its caller.
        if caller_label.starts_with("bridge-") {
            guard.results.retain(|_, (owner, _)| owner != &caller_label);
        }
        (guard.active.take(), guard.generation)
    };
    if let Some(old) = old {
        close_overlay_windows(app, Some(&old.id));
        if let Some(w) = app.get_webview_window(&old.caller_label) {
            let _ = w.emit_to(
                w.label(),
                "screenshot-cancelled",
                json!({ "sessionId": old.id }),
            );
        }
    }
    if delay_ms > 0 {
        std::thread::sleep(std::time::Duration::from_millis(delay_ms.min(5000)));
    }

    let mut displays = platform_capture_displays()?;
    if initial_mode.as_deref() == Some("active") {
        if let Some(front) = displays
            .iter()
            .position(|d| d.windows.iter().any(|w| w["active"] == true))
        {
            for (i, display) in displays.iter_mut().enumerate() {
                display.is_cursor_display = i == front;
            }
        }
    }
    let standby = state.0.lock().map_err(|_| "截图状态锁定")?.standby.take();
    let session_id = match standby {
        Some((id, count)) if count == displays.len() => id,
        other => {
            if let Some((id, _)) = other {
                close_overlay_windows(app, Some(&id));
            }
            random().map_err(|e| e.to_string())?
        }
    };
    let metas: Vec<(usize, f64, f64, f64, f64, bool)> = displays
        .iter()
        .map(|d| (d.index, d.x, d.y, d.width, d.height, d.is_cursor_display))
        .collect();

    {
        let state = app.state::<ScreenshotState>();
        let mut guard = state.0.lock().map_err(|_| "截图状态锁定".to_owned())?;
        if guard.generation != generation {
            return Err("截图已取消，工作区已锁定".into());
        }
        guard.active = Some(ActiveSession {
            region: None,
            region_windows: None,
            delivery: None,
            initial_mode,
            id: session_id.clone(),
            target_mode,
            caller_label,
            displays,
        });
    }

    let mut focus_target: Option<tauri::WebviewWindow> = None;
    for (idx, x, y, w, h, is_cursor) in metas {
        let label = format!("screenshot-overlay-{session_id}-{idx}");
        let win = if let Some(w) = app.get_webview_window(&label) {
            Ok(w)
        } else {
            build_overlay(app, &session_id, idx)
        };
        let win = match win {
            Ok(win) => win,
            Err(err) => {
                if let Ok(mut guard) = state.0.lock() {
                    guard.active = None;
                }
                close_overlay_windows(app, Some(&session_id));
                return Err(format!("创建截图窗口失败: {err}"));
            }
        };
        let _ = win.set_position(LogicalPosition::new(x, y));
        let _ = win.set_size(LogicalSize::new(w, h));
        if !configure_overlay_native(&win, x, y) {
            if let Ok(mut guard) = state.0.lock() {
                if guard.active.as_ref().is_some_and(|s| s.id == session_id) {
                    guard.active = None;
                }
            }
            close_overlay_windows(app, Some(&session_id));
            return Err("无法在当前显示器打开截图，请重新截图".into());
        }
        if !state
            .0
            .lock()
            .is_ok_and(|g| g.active.as_ref().is_some_and(|s| s.id == session_id))
        {
            close_overlay_windows(app, Some(&session_id));
            return Err("截图已取消".into());
        }
        show_overlay(&win);
        #[cfg(not(target_os = "macos"))]
        let _ = win.as_ref().set_focus();
        let _ = win.eval("window.dispatchEvent(new Event('wao-shot-ready'))");
        if is_cursor || focus_target.is_none() {
            focus_target = Some(win);
        }
    }
    if let Some(w) = focus_target {
        focus_overlay(&w);
    }
    Ok(session_id)
}

fn spawn_pin_window(
    app: &tauri::AppHandle,
    kind: String,
    png: Option<Vec<u8>>,
    artwork: Option<Value>,
    text: Option<String>,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> std::result::Result<String, String> {
    let pin_id = random().map_err(|e| e.to_string())?[..16].to_owned();
    create_pin(
        app,
        PinRecord {
            id: pin_id,
            kind,
            artwork,
            png,
            text,
            x,
            y,
            width,
            height,
            opacity: 1.0,
            always_on_top: true,
            ..Default::default()
        },
        false,
    )
}

pub(super) fn attach_archive(
    app: &tauri::AppHandle,
    location: (std::path::PathBuf, String),
) -> super::Result<()> {
    let db = if location.0.exists() {
        Some(archive::open(&location.0, &location.1)?)
    } else {
        None
    };
    let (pins, temporary) = {
        let state = app.state::<ScreenshotState>();
        let mut guard = state.0.lock().map_err(|_| "截图状态锁定")?;
        guard.archive_key = Some(location);
        let Some(db) = db else {
            return Ok(());
        };
        let once = super::read(&db, "restore")?.as_deref() == Some("once");
        if !once && !archive::enabled(&db)? {
            return Ok(());
        }
        let pins = archive::restore(&db, &mut guard)?;
        if once {
            (pins, Some(db))
        } else {
            guard.archive = Some(db);
            (pins, None)
        }
    };
    for pin in pins {
        create_pin(app, pin, true)?;
    }
    if let Some(db) = temporary {
        archive::disable(&db)?;
    }
    Ok(())
}

fn create_pin(
    app: &tauri::AppHandle,
    mut pin: PinRecord,
    restoring: bool,
) -> Result<String, String> {
    let pin_id = pin.id.clone();
    let w = pin.width.clamp(50.0, 4096.0);
    let h = pin.height.clamp(40.0, 4096.0);
    if restoring
        && !app
            .available_monitors()
            .unwrap_or_default()
            .iter()
            .any(|m| {
                let scale = m.scale_factor();
                let left = m.position().x as f64 / scale;
                let top = m.position().y as f64 / scale;
                pin.x + w > left + 20.0
                    && pin.x < left + m.size().width as f64 / scale - 20.0
                    && pin.y + h > top + 20.0
                    && pin.y < top + m.size().height as f64 / scale - 20.0
            })
    {
        (pin.x, pin.y) = centered_position(pin_monitor(app).as_ref(), w, h);
    }
    let (x, y, hidden, all_spaces, on_top) =
        (pin.x, pin.y, pin.hidden, pin.all_spaces, pin.always_on_top);
    let state = app.state::<ScreenshotState>();
    {
        let mut guard = state.0.lock().map_err(|_| "贴图状态锁定")?;
        if restoring && guard.archive_key.is_none() {
            return Err("工作区已锁定".into());
        }
        if hidden {
            guard.hidden.push(pin_id.clone());
        }
        guard.pins.insert(pin_id.clone(), pin);
    }
    let label = format!("screenshot-pin-{pin_id}");
    let url = format!("index.html?screenshotPin=1&pinId={pin_id}");
    let win = tauri::WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::App(url.into()))
        .title("WAO · 贴图")
        .accept_first_mouse(true)
        .disable_drag_drop_handler()
        .decorations(false)
        .transparent(true)
        .shadow(true)
        .resizable(true)
        .skip_taskbar(true)
        .always_on_top(on_top)
        .focused(false)
        .visible(false)
        .position(x, y)
        .inner_size(w, h)
        .build()
        .map_err(|e| {
            if let Ok(mut g) = state.0.lock() {
                g.pins.remove(&pin_id);
            }
            format!("创建贴图窗口失败: {e}")
        })?;
    let _ = win.set_position(LogicalPosition::new(x, y));
    let _ = win.set_size(LogicalSize::new(w, h));
    configure_pin_native(&win, all_spaces, on_top);
    if !state.0.lock().is_ok_and(|g| g.pins.contains_key(&pin_id)) {
        let _ = win.destroy();
        return Err("贴图已关闭".into());
    }
    if !hidden {
        let _ = win.show();
    }
    if !restoring {
        #[cfg(not(target_os = "macos"))]
        let _ = win.set_focus();
        let _ = win.as_ref().set_focus();
        if let Err(error) = state
            .0
            .lock()
            .map_err(|_| "贴图状态锁定")?
            .persist_pin(&pin_id, true)
        {
            if let Some(main) = app.get_webview_window("main") {
                let _ = main.emit_to("main", "screenshot-storage-error", error);
            }
        }
    }
    Ok(pin_id)
}

#[tauri::command]
pub async fn screenshot_library(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    args: Value,
) -> Result<Value, String> {
    let state = app.state::<ScreenshotState>();
    let mut guard = state.0.lock().map_err(|_| "历史记录已锁定")?;
    let session = guard
        .active
        .as_ref()
        .filter(|s| {
            window
                .label()
                .starts_with(&format!("screenshot-overlay-{}-", s.id))
        })
        .ok_or("截图已取消")?;
    if args["sessionId"] != session.id {
        return Err("历史会话无效".into());
    }
    let op = args["op"].as_str().unwrap_or("list");
    let ids = args["ids"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect::<std::collections::HashSet<_>>();
    if op == "save" {
        let mut n = 0;
        for image in &guard.history {
            if ids.contains(super::hash(image).as_str()) {
                quick_save(&app, image)?;
                n += 1;
            }
        }
        return Ok(json!({"saved":n}));
    }
    if op == "update" || op == "remove" {
        let mut details = guard.details.clone();
        let mut remove = vec![];
        for id in ids {
            if let Some(meta) = details.get_mut(id) {
                if op == "remove" {
                    remove.push(id);
                    continue;
                }
                if let Some(tag) = args["tag"].as_str() {
                    meta["tag"] = json!(tag.trim().chars().take(40).collect::<String>());
                }
                if let Some(star) = args["star"].as_bool() {
                    meta["star"] = json!(star);
                }
            }
        }
        for id in &remove {
            details.remove(*id);
        }
        if let Some(db) = &guard.archive {
            let tx = db.unchecked_transaction().map_err(|e| e.to_string())?;
            for id in &remove {
                tx.execute("DELETE FROM history WHERE digest=?1", [id])
                    .map_err(|e| e.to_string())?;
            }
            archive::details(&tx, &details).map_err(|e| e.to_string())?;
            tx.commit().map_err(|e| e.to_string())?;
        }
        guard.details = details;
        guard
            .history
            .retain(|img| !remove.contains(&super::hash(img).as_str()));
    }
    Ok(json!(guard
        .history
        .iter()
        .map(|image| {
            let key = super::hash(image);
            let (width, height) = read_png_dimensions(image).unwrap_or_default();
            json!({"id":key,"width":width,"height":height,"meta":guard.details.get(&key)})
        })
        .collect::<Vec<_>>()))
}

#[tauri::command]
pub fn screenshot_history(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    index: usize,
) -> Result<tauri::ipc::Response, String> {
    let state = app.state::<ScreenshotState>();
    let guard = state.0.lock().map_err(|_| "截图状态锁定")?;
    if !guard.active.as_ref().is_some_and(|s| {
        window
            .label()
            .starts_with(&format!("screenshot-overlay-{}-", s.id))
    }) {
        return Err("截图会话已过期".into());
    }
    let bytes = guard.history.get(index).ok_or("没有更多截图")?;
    Ok(tauri::ipc::Response::new(bytes.clone()))
}

fn manage_pins(app: &tauri::AppHandle, action: &str) -> Result<(), String> {
    let state = app.state::<ScreenshotState>();
    let ids = {
        let mut guard = state.0.lock().map_err(|_| "贴图状态锁定")?;
        if action == "togglePins" {
            guard.solo = None;
        }
        match action {
            "clearHistory" => {
                if let Some(db) = &guard.archive {
                    db.execute_batch("DELETE FROM history; DELETE FROM shot_details;")
                        .map_err(|e| e.to_string())?;
                }
                guard.history.clear();
                guard.details.clear();
                return Ok(());
            }
            "enableArchive" => {
                if guard.archive.is_some() {
                    return Ok(());
                }
                let (path, key) = guard.archive_key.as_ref().ok_or("请先解锁工作区")?;
                std::fs::create_dir_all(path.parent().ok_or("无效目录")?)
                    .map_err(|e| e.to_string())?;
                let db = archive::open(path, key).map_err(|e| e.to_string())?;
                archive::enable(&guard, &db).map_err(|e| e.to_string())?;
                guard.archive = Some(db);
                return Ok(());
            }
            "disableArchive" => {
                if let Some(db) = &guard.archive {
                    archive::disable(db).map_err(|e| e.to_string())?;
                }
                guard.archive = None;
                return Ok(());
            }
            "restoreLast" => guard.hidden.pop().into_iter().collect::<Vec<_>>(),
            "togglePins" | "recoverPins" => guard.pins.keys().cloned().collect(),
            _ if action.starts_with("group:") => guard
                .pins
                .keys()
                .filter(|id| guard.pins[*id].group.as_str() == &action[6..])
                .cloned()
                .collect(),
            _ => return Err("未知贴图操作".into()),
        }
    };
    let wins: Vec<_> = ids
        .into_iter()
        .filter_map(|id| {
            app.get_webview_window(&format!("screenshot-pin-{id}"))
                .map(|w| (id, w))
        })
        .collect();
    let hide = action != "restoreLast" && wins.iter().any(|(_, w)| w.is_visible().unwrap_or(false));
    for (id, w) in wins {
        w.set_ignore_cursor_events(false)
            .map_err(|e| e.to_string())?;
        if action == "recoverPins" {
            continue;
        }
        if hide { w.hide() } else { w.show() }.map_err(|e| e.to_string())?;
        let mut guard = state.0.lock().map_err(|_| "贴图状态锁定")?;
        guard.hidden.retain(|old| old != &id);
        if hide {
            guard.hidden.push(id.clone());
        }
        if let Some(pin) = guard.pins.get_mut(&id) {
            pin.hidden = hide;
        }
        guard.persist_pin(&id, false)?;
    }
    Ok(())
}

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(default)]
pub struct Preferences {
    prefix: String,
    directory: Option<std::path::PathBuf>,
    auto_save: bool,
    sound: bool,
    border: bool,
    shadow: bool,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            prefix: String::new(),
            directory: None,
            auto_save: false,
            sound: false,
            border: true,
            shadow: true,
        }
    }
}

fn preferences(app: &tauri::AppHandle) -> Preferences {
    app.path()
        .app_config_dir()
        .ok()
        .and_then(|dir| std::fs::read(dir.join("screenshot.json")).ok())
        .and_then(|data| serde_json::from_slice(&data).ok())
        .unwrap_or_default()
}

#[tauri::command]
pub async fn screenshot_preferences(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    change: Option<Value>,
) -> Result<Preferences, String> {
    if window.label() != "main" {
        return Err("仅主窗口可以修改截图偏好".into());
    }
    let mut prefs = preferences(&app);
    let Some(change) = change else {
        return Ok(prefs);
    };
    let prefix = change["prefix"].as_str().unwrap_or_default().trim();
    if prefix.chars().count() > 40
        || prefix
            .chars()
            .any(|c| c.is_control() || matches!(c, '/' | '\\' | ':'))
    {
        return Err("文件名前缀请使用 40 个字以内的有效文件名".into());
    }
    prefs.prefix = prefix.to_owned();
    prefs.border = change["border"].as_bool().unwrap_or(true);
    prefs.shadow = change["shadow"].as_bool().unwrap_or(true);
    prefs.auto_save = change["auto_save"] == true;
    prefs.sound = change["sound"].as_bool().unwrap_or(false);
    match change["folder"].as_str() {
        Some("choose") => {
            let picked =
                tauri::async_runtime::spawn_blocking(|| rfd::FileDialog::new().pick_folder())
                    .await
                    .map_err(|_| "目录选择中断")?;
            if picked.is_some() {
                prefs.directory = picked;
            }
        }
        Some("reset") => prefs.directory = None,
        _ => {}
    }
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let tmp = tempfile::NamedTempFile::new_in(&dir).map_err(|e| e.to_string())?;
    serde_json::to_writer(tmp.as_file(), &prefs).map_err(|e| e.to_string())?;
    tmp.persist(dir.join("screenshot.json"))
        .map_err(|e| e.to_string())?;
    Ok(prefs)
}

fn quick_save(app: &tauri::AppHandle, bytes: &[u8]) -> Result<(), String> {
    let dir = preferences(app)
        .directory
        .or_else(|| app.path().download_dir().ok())
        .ok_or("请先选择保存目录")?;
    save_download(&dir, bytes, false)
}

fn save_download(dir: &std::path::Path, bytes: &[u8], gif: bool) -> Result<(), String> {
    use std::io::Write;
    let (name, ext) = if bytes.get(4..8) == Some(b"ftyp") {
        ("WAO录屏", "mp4")
    } else if gif {
        ("WAO录屏", "gif")
    } else {
        ("WAO截图", "png")
    };
    let suffix = random().map_err(|e| e.to_string())?;
    let path = dir.join(format!(
        "{name}-{}-{}.{ext}",
        chrono::Local::now().format("%Y%m%d-%H%M%S"),
        &suffix[..8]
    ));
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .map_err(|e| format!("无法在下载目录新建文件：{e}"))?;
    if let Err(error) = file.write_all(bytes).and_then(|_| file.sync_all()) {
        let _ = std::fs::remove_file(path);
        return Err(format!("写入下载目录失败：{error}"));
    }
    Ok(())
}

fn save_path(
    prefs: Preferences,
    fallback: &str,
    format: i32,
    overlay: Option<&tauri::WebviewWindow>,
) -> Option<std::path::PathBuf> {
    let prefix = if prefs.prefix.is_empty() {
        fallback
    } else {
        &prefs.prefix
    };
    let name = format!(
        "{}-{}.{}",
        prefix,
        chrono::Local::now().format("%Y%m%d-%H%M%S"),
        match format {
            1 => "gif",
            2 => "mp4",
            _ => "png",
        }
    );
    let directory = prefs.directory.filter(|dir| dir.is_dir());
    #[cfg(target_os = "macos")]
    {
        use std::ffi::{c_char, CString};
        extern "C" {
            fn wao_screenshot_save_path(
                name: *const c_char,
                directory: *const c_char,
                gif: i32,
                overlay: *mut std::ffi::c_void,
            ) -> *mut c_char;
        }
        let owner = match overlay {
            Some(window) => window.ns_window().ok()?,
            None => std::ptr::null_mut(),
        };
        let filename = CString::new(name).ok()?;
        let dir = CString::new(directory.unwrap_or_default().to_string_lossy().as_bytes()).ok()?;
        unsafe {
            take_c_string(wao_screenshot_save_path(
                filename.as_ptr(),
                dir.as_ptr(),
                format,
                owner,
            ))
            .map(Into::into)
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let mut dialog = rfd::FileDialog::new().set_file_name(name);
        if let Some(dir) = directory {
            dialog = dialog.set_directory(dir);
        }
        dialog.save_file()
    }
}

#[tauri::command]
pub async fn screenshot_manage(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    action: String,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("仅主窗口可以管理贴图".into());
    }
    manage_pins(&app, &action)
}

pub(crate) fn trigger_from_tray(app: &tauri::AppHandle, action: &str) {
    let handle = app.clone();
    let act = action.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let res = match act.as_str() {
            "screenshot" => {
                start_capture_internal(&handle, "main".into(), "free".into(), None, 160).map(|_| ())
            }
            "togglePins" | "restoreLast" | "recoverPins" => manage_pins(&handle, &act),
            "pin-clipboard" => create_pin_from_clipboard(&handle).map(|_| ()),
            _ => Ok(()),
        };
        if let Err(err) = res {
            // Never bring the workspace into the recorded region to report a busy shortcut.
            let label = handle
                .state::<ScreenshotState>()
                .0
                .lock()
                .ok()
                .and_then(|guard| {
                    let session = guard.active.as_ref()?;
                    let index = session.region_windows.as_ref()?.index;
                    Some(format!("screenshot-overlay-{}-{index}", session.id))
                });
            if let Some(w) = label.and_then(|label| handle.get_webview_window(&label)) {
                let _ = w.eval("window.dispatchEvent(new Event('wao-capture-busy'))");
                return;
            }
            if let Some(w) = handle.get_webview_window("main") {
                let _ = w.show();
                let _ = w.set_focus();
                let _ = w.emit_to("main", "screenshot-error", err);
            }
        }
    });
}

// Tao reports the macOS cursor in the primary display's physical pixels,
// while monitor_from_point uses the global CoreGraphics coordinate space.
fn pin_monitor(app: &tauri::AppHandle) -> Option<tauri::Monitor> {
    let primary = app.primary_monitor().ok().flatten()?;
    #[cfg(target_os = "macos")]
    if let Ok(cursor) = app.cursor_position() {
        let pt = cursor.to_logical::<f64>(primary.scale_factor());
        if let Ok(Some(monitor)) = app.monitor_from_point(pt.x, pt.y) {
            return Some(monitor);
        }
    }
    Some(primary)
}

fn clipboard_image_size(pw: u32, ph: u32, scale: f64, max_w: f64, max_h: f64) -> (f64, f64) {
    let (w, h) = (pw.max(1) as f64 / scale, ph.max(1) as f64 / scale);
    let factor = 1.0_f64.min(max_w / w).min(max_h / h);
    ((w * factor).round().max(50.), (h * factor).round().max(40.))
}

fn create_pin_from_clipboard(app: &tauri::AppHandle) -> std::result::Result<String, String> {
    let monitor = pin_monitor(app);
    match platform_read_clipboard()? {
        ClipboardPayload::Png(bytes) => {
            let (pw, ph) = image_dimensions(&bytes).ok_or("图片尺寸无效")?;
            let (scale, max_w, max_h) = monitor
                .as_ref()
                .map(|m| {
                    let scale = m.scale_factor();
                    (
                        scale,
                        (m.size().width as f64 * 0.9 / scale).min(900.),
                        (m.size().height as f64 * 0.9 / scale).min(700.),
                    )
                })
                .unwrap_or((2., 900., 700.));
            let (w, h) = clipboard_image_size(pw, ph, scale, max_w, max_h);
            let (cx, cy) = centered_position(monitor.as_ref(), w, h);
            spawn_pin_window(app, "image".into(), Some(bytes), None, None, cx, cy, w, h)
        }
        ClipboardPayload::Text(text) => {
            let lines = text.lines().count().clamp(2, 16) as f64;
            let w = 360.0;
            let h = (64.0 + lines * 24.0).clamp(120.0, 480.0);
            let (cx, cy) = centered_position(monitor.as_ref(), w, h);
            spawn_pin_window(app, "text".into(), None, None, Some(text), cx, cy, w, h)
        }
        ClipboardPayload::Empty => Err("剪贴板中没有可贴图的图片或文字".into()),
    }
}

fn centered_position(monitor: Option<&tauri::Monitor>, w: f64, h: f64) -> (f64, f64) {
    if let Some(mon) = monitor {
        let s = mon.scale_factor();
        let mw = (mon.size().width as f64) / s;
        let mh = (mon.size().height as f64) / s;
        let mx = (mon.position().x as f64) / s;
        let my = (mon.position().y as f64) / s;
        return (mx + (mw - w).max(0.0) / 2.0, my + (mh - h).max(0.0) / 2.0);
    }
    (120.0, 120.0)
}

fn image_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() > 40 * 1024 * 1024 {
        return None;
    }
    if region::is_gif(bytes) {
        let w = u16::from_le_bytes(bytes.get(6..8)?.try_into().ok()?) as u32;
        let h = u16::from_le_bytes(bytes.get(8..10)?.try_into().ok()?) as u32;
        return (w > 0 && h > 0 && w * h <= 16_000_000).then_some((w, h));
    }
    read_png_dimensions(bytes)
        .filter(|(w, h)| *w > 0 && *h > 0 && (*w as u64) * (*h as u64) <= 64_000_000)
}

fn read_png_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() < 24 || !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return None;
    }
    if &bytes[12..16] != b"IHDR" {
        return None;
    }
    let w = u32::from_be_bytes(bytes[16..20].try_into().ok()?);
    let h = u32::from_be_bytes(bytes[20..24].try_into().ok()?);
    Some((w, h))
}

#[tauri::command]
pub async fn screenshot_start(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    args: Option<Value>,
) -> std::result::Result<String, String> {
    if !is_caller_label(window.label()) {
        return Err("当前窗口无权发起截图".into());
    }
    let caller = window.label().to_owned();
    let opts = args.unwrap_or_else(|| json!({}));
    let target_mode = opts["target"].as_str().unwrap_or("free").to_owned();
    let initial_mode = region::initial_mode(opts["mode"].as_str().unwrap_or(""));
    let delay_ms = opts.get("delayMs").and_then(Value::as_u64).unwrap_or(0);
    tauri::async_runtime::spawn_blocking(move || {
        start_capture_internal(&app, caller, target_mode, initial_mode, delay_ms)
    })
    .await
    .map_err(|_| "截图任务被取消".to_owned())?
}

#[tauri::command]
pub fn screenshot_ready(app: tauri::AppHandle, window: tauri::WebviewWindow) -> bool {
    let state = app.state::<ScreenshotState>();
    let Ok(guard) = state.0.lock() else {
        return false;
    };
    guard.active.as_ref().is_some_and(|session| {
        session
            .displays
            .iter()
            .any(|d| window.label() == format!("screenshot-overlay-{}-{}", session.id, d.index))
    })
}

#[tauri::command]
pub fn screenshot_session(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    session_id: String,
    display_index: usize,
) -> std::result::Result<Value, String> {
    if window.label() != format!("screenshot-overlay-{session_id}-{display_index}") {
        return Err("仅截图覆盖层可读取会话".into());
    }
    let perms = platform_permission_status();
    let state = app.state::<ScreenshotState>();
    let guard = state.0.lock().map_err(|_| "截图状态锁定".to_owned())?;
    let session = guard.active.as_ref().ok_or("截图会话已结束")?;
    if session.id != session_id {
        return Err("截图会话不匹配".into());
    }
    let d = session.displays.get(display_index).ok_or("屏幕索引无效")?;
    Ok(json!({
        "sessionId": session.id,
        "displayIndex": d.index,
        "targetMode": if session.target_mode == "draft" { "return" } else { &session.target_mode },
        "initialMode": session.initial_mode.as_deref().filter(|m| matches!(*m, "scroll" | "gif" | "ocr")),
        "preset": session.initial_mode,
        "chatDraft": session.target_mode == "draft",
        "lastRect": guard.last_rect.get(&d.display_id),
        "historyCount": guard.history.len(),
        "x": d.x,
        "y": d.y,
        "width": d.width,
        "height": d.height,
        "pixelWidth": d.pixel_width,
        "pixelHeight": d.pixel_height,
        "scale": d.scale,
        "isCursorDisplay": d.is_cursor_display,
        "cursorX": d.cursor_x,
        "cursorY": d.cursor_y,
        "windows": d.windows,
        "imageUrl": format!("/_wao/screenshot/{}/{}.png", session.id, d.index),
        "permissions": perms,
    }))
}

#[tauri::command]
pub async fn screenshot_refresh(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    session_id: String,
    display_index: usize,
    delay: u64,
) -> Result<Value, String> {
    if window.label() != format!("screenshot-overlay-{session_id}-{display_index}") {
        return Err("截图窗口无效".into());
    }
    let state = app.state::<ScreenshotState>();
    let valid = || {
        state.0.lock().is_ok_and(|g| {
            g.saving.is_none()
                && g.active
                    .as_ref()
                    .is_some_and(|s| s.id == session_id && s.region_windows.is_none())
        })
    };
    if !valid() {
        return Err("当前不可刷新".into());
    }
    if !hide_overlay(&window) {
        return Err("截图窗口不可见".into());
    }
    let app = app.clone();
    let expected = session_id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        std::thread::sleep(std::time::Duration::from_millis(delay.clamp(120, 5000)));
        let state = app.state::<ScreenshotState>();
        if !state
            .0
            .lock()
            .is_ok_and(|g| g.active.as_ref().is_some_and(|s| s.id == expected))
        {
            return Err("截图已取消".into());
        }
        platform_capture_displays()
    })
    .await;
    if !valid() {
        return Err("截图已取消".into());
    }
    show_overlay(&window);
    focus_overlay(&window);
    let mut displays = result.map_err(|_| "刷新中断")??;
    let mut guard = state.0.lock().map_err(|_| "截图状态锁定")?;
    let session = guard
        .active
        .as_mut()
        .filter(|s| s.id == session_id)
        .ok_or("截图已取消")?;
    if displays.len() != session.displays.len()
        || displays.iter().zip(&session.displays).any(|(a, b)| {
            (a.display_id, a.x, a.y, a.width, a.height, a.scale)
                != (b.display_id, b.x, b.y, b.width, b.height, b.scale)
        })
    {
        return Err("显示器已改变，请重新截图".into());
    }
    session.displays[display_index] = displays.swap_remove(display_index);
    Ok(json!(session.displays[display_index].windows))
}

fn topmost_window_pid_at(windows: &[Value], x: f64, y: f64) -> i32 {
    windows
        .iter()
        .find_map(|win| {
            let left = win["x"].as_f64()?;
            let top = win["y"].as_f64()?;
            if x >= left
                && y >= top
                && x < left + win["width"].as_f64()?
                && y < top + win["height"].as_f64()?
            {
                win["pid"].as_i64().map(|pid| pid as i32)
            } else {
                None
            }
        })
        .unwrap_or(0)
}

fn should_skip_native_hit_element_pid(pid: i32, self_pid: u32) -> bool {
    pid > 0 && (pid as u32) == self_pid
}

#[tauri::command]
pub async fn screenshot_hit_element(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    session_id: String,
    display_index: usize,
    x: f64,
    y: f64,
) -> std::result::Result<Value, String> {
    if !is_overlay_label(window.label()) {
        return Err("无权探测元素".into());
    }
    let (dx, dy, dw, dh, scale, pid) = {
        let state = app.state::<ScreenshotState>();
        let guard = state.0.lock().map_err(|_| "截图状态锁定".to_owned())?;
        let Some(session) = guard.active.as_ref().filter(|s| s.id == session_id) else {
            return Ok(Value::Null);
        };
        let Some(d) = session.displays.get(display_index) else {
            return Ok(Value::Null);
        };
        let pid = topmost_window_pid_at(&d.windows, x, y);
        (d.x, d.y, d.width, d.height, d.scale, pid)
    };
    if should_skip_native_hit_element_pid(pid, std::process::id()) {
        return Ok(Value::Null);
    }
    let gx = dx + x;
    let gy = dy + y;
    let hit =
        tauri::async_runtime::spawn_blocking(move || platform_hit_element(gx, gy, scale, pid))
            .await
            .ok()
            .flatten();
    let Some(val) = hit else {
        return Ok(Value::Null);
    };
    Ok(normalize_hit_element(&val, dx, dy, dw, dh).unwrap_or(Value::Null))
}

fn normalize_hit_element(val: &Value, dx: f64, dy: f64, dw: f64, dh: f64) -> Option<Value> {
    let rect = clip_rect_to_display(
        val["x"].as_f64().unwrap_or(0.0),
        val["y"].as_f64().unwrap_or(0.0),
        val["width"].as_f64().unwrap_or(0.0),
        val["height"].as_f64().unwrap_or(0.0),
        dx,
        dy,
        dw,
        dh,
    )?;
    let parents = val["parents"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|r| {
            let (x, y, width, height) = clip_rect_to_display(
                r["x"].as_f64()?,
                r["y"].as_f64()?,
                r["width"].as_f64()?,
                r["height"].as_f64()?,
                dx,
                dy,
                dw,
                dh,
            )?;
            Some(json!({
                "x": x,
                "y": y,
                "width": width,
                "height": height,
                "role": r["role"].as_str().unwrap_or(""),
                "subrole": r["subrole"].as_str().unwrap_or(""),
            }))
        })
        .collect::<Vec<_>>();
    Some(json!({
        "x": rect.0,
        "y": rect.1,
        "width": rect.2,
        "height": rect.3,
        "parents": parents,
        "role": val["role"].as_str().unwrap_or(""),
        "subrole": val["subrole"].as_str().unwrap_or(""),
    }))
}

fn workspace_profile(app: &tauri::AppHandle) -> Result<String, String> {
    Ok(app
        .state::<super::State>()
        .http_session()
        .ok_or("请先解锁工作区")?
        .profile)
}

#[tauri::command]
pub async fn screenshot_lookup(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    text: String,
) -> std::result::Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        if text.trim().is_empty() || text.encode_utf16().count() > 4000 {
            return Err("请选择 1 至 4000 字查询".into());
        }
        let profile = workspace_profile(&app)?;
        tauri::async_runtime::spawn_blocking(move || {
            if !screenshot_ready(app.clone(), window) {
                return Err("截图会话已结束".to_owned());
            }
            if app.webview_windows().keys().any(|key| super::lookup::owns(key, &profile)) {
                return Err("请先完成已打开的查词窗口".to_owned());
            }
            super::lookup::open_with(&app, &profile, || {
                json!({"permission":true, "text":text, "screenshot":true})
            }).map_err(|e| e.to_string())
        }).await.map_err(|_| "查词窗口无法打开".to_owned())?
    }
    #[cfg(not(target_os = "macos"))]
    Err("仅支持 Mac".into())
}

#[tauri::command]
pub async fn screenshot_ocr(
    window: tauri::WebviewWindow,
    png_base64: String,
) -> std::result::Result<Value, String> {
    if !is_overlay_label(window.label()) && !is_pin_label(window.label()) {
        return Err("当前窗口无权执行 OCR".into());
    }
    let bytes = decode_png_base64(&png_base64)?;
    tauri::async_runtime::spawn_blocking(move || platform_ocr_png(&bytes))
        .await
        .map_err(|_| "OCR 识别任务中断".to_owned())?
}

#[tauri::command]
pub async fn screenshot_copy_text(
    window: tauri::WebviewWindow,
    text: String,
) -> std::result::Result<(), String> {
    if !is_overlay_label(window.label()) && !is_pin_label(window.label()) {
        return Err("当前窗口无权复制".into());
    }
    tauri::async_runtime::spawn_blocking(move || platform_copy_text(&text))
        .await
        .map_err(|_| "复制操作中断".to_owned())?
}

#[tauri::command]
pub async fn screenshot_finish(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    args: Value,
) -> std::result::Result<Value, String> {
    if !is_overlay_label(window.label()) {
        return Err("仅截图覆盖层可提交结果".into());
    }
    let session_id = args["sessionId"]
        .as_str()
        .ok_or("缺少截图会话标识")?
        .to_owned();
    let action = args["action"].as_str().ok_or("缺少完成动作")?.to_owned();
    if matches!(action.as_str(), "ai" | "task" | "devtask" | "reference" | "note") {
        workspace_profile(&app)?;
    }
    let mut png = decode_png_base64(args["pngBase64"].as_str().ok_or("缺少图像数据")?)?;
    let gif = region::is_gif(&png);
    let movie = png.get(4..8) == Some(b"ftyp");
    if movie && !matches!(action.as_str(), "save" | "return") {
        return Err("视频请另存或插入聊天".into());
    }
    if gif && !matches!(action.as_str(), "copy" | "save" | "return" | "pin") {
        return Err("动图仅支持复制、保存或插入".into());
    }
    let sx = args["screenX"].as_f64().unwrap_or(100.0);
    let sy = args["screenY"].as_f64().unwrap_or(100.0);
    let sw = args["width"].as_f64().unwrap_or(320.0);
    let sh = args["height"].as_f64().unwrap_or(200.0);

    if !matches!(
        action.as_str(),
        "copy" | "save" | "pin" | "return" | "reference" | "note" | "task" | "ai" | "devtask"
    ) {
        return Err("不支持的截图完成动作".into());
    }
    let state = app.state::<ScreenshotState>();
    let idx = args["displayIndex"].as_u64().unwrap_or(0) as usize;
    if window.label() != format!("screenshot-overlay-{session_id}-{idx}") {
        return Err("截图窗口与会话不匹配".into());
    }
    let (caller_label, target_mode, origin) = {
        let mut guard = state.0.lock().map_err(|_| "截图状态锁定")?;
        let session = guard
            .active
            .as_ref()
            .filter(|s| s.id == session_id)
            .ok_or("截图会话已过期")?;
        let display = session.displays.get(idx).ok_or("屏幕索引无效")?;
        let data = (
            session.caller_label.clone(),
            session.target_mode.clone(),
            (display.x, display.y),
        );
        if guard.saving.is_some() || session.region.is_some() {
            return Err("当前仍在采集或提交截图".into());
        }
        guard.saving = Some(session_id.clone());
        data
    };
    // Keep the original session and its editable WebViews until an external write succeeds.
    let mut hidden = vec![];
    let quick = args["quick"] == true;
    let download = args["download"] == true || quick;
    if action == "save" && !download {
        for (label, w) in app.webview_windows() {
            // The macOS save sheet needs a visible parent on the original Space.
            if cfg!(target_os = "macos") && label == window.label() {
                continue;
            }
            if label.starts_with(&format!("screenshot-overlay-{session_id}-"))
                && hide_overlay(&w)
            {
                hidden.push(w);
            }
        }
    }
    let outcome: Result<bool, String> = match action.as_str() {
        "return" if target_mode == "draft" => {
            deliver_draft(&state, &session_id, &png).await.map(|_| true)
        }
        "copy" if gif => region::copy_gif(&png).map(|_| true),
        #[cfg(target_os = "macos")]
        "copy" if args["asFile"] == true => (|| {
            let dir = tempfile::Builder::new()
                .prefix("wao-clipboard-")
                .tempdir()
                .map_err(|e| e.to_string())?;
            let path = dir.path().join("WAO截图.png");
            std::fs::write(&path, &png).map_err(|e| e.to_string())?;
            let file = std::ffi::CString::new(path.as_os_str().as_encoded_bytes())
                .map_err(|_| "文件名无效")?;
            if unsafe { wao_copy_png_file(png.as_ptr(), png.len(), file.as_ptr()) } == 0 {
                return Err("无法复制图片文件".to_string());
            }
            state.0.lock().map_err(|_| "截图状态锁定")?.clipboard_dir = Some(dir);
            Ok(true)
        })(),
        "copy" => platform_copy_png(&png).map(|_| true),
        "save" if quick => quick_save(&app, &png).map(|_| true),
        "save" if download => app
            .path()
            .download_dir()
            .map_err(|_| "找不到下载目录".to_owned())
            .and_then(|dir| save_download(&dir, &png, gif))
            .map(|_| true),
        "save" => {
            let prefs = preferences(&app);
            let owner = window.clone();
            match tauri::async_runtime::spawn_blocking(move || {
                save_path(
                    prefs,
                    if gif || movie {
                        "WAO录屏"
                    } else {
                        "WAO截图"
                    },
                    if movie { 2 } else { gif as i32 },
                    Some(&owner),
                )
            })
            .await
            {
                Ok(Some(path))
                    if state
                        .0
                        .lock()
                        .is_ok_and(|s| s.saving.as_ref() == Some(&session_id)) =>
                {
                    std::fs::write(path, &png)
                        .map(|_| true)
                        .map_err(|e| format!("保存图片失败: {e}"))
                }
                Ok(_) => Ok(false),
                Err(_) => Err("保存对话框中断".into()),
            }
        }
        "pin" => spawn_pin_window(
            &app,
            "image".into(),
            Some(png.clone()),
            args.get("artwork").filter(|v| v.is_object()).cloned(),
            None,
            origin.0 + sx,
            origin.1 + sy,
            sw,
            sh,
        )
        .map(|_| true),
        _ => Ok(true),
    };
    let draft_return = action == "return" && target_mode == "draft";
    let bridge_return = !draft_return && action == "return" && caller_label.starts_with("bridge-");
    {
        let mut guard = state.0.lock().map_err(|_| "截图状态锁定")?;
        if guard.saving.as_ref() != Some(&session_id) {
            return Err("截图会话已结束".into());
        }
        guard.saving = None;
        if let Some(session) = guard.active.as_mut() {
            session.delivery = None;
        }
        if action == "save" && download && args["checkpoint"] == true {
            // Keep every monitor's editable overlay until the install succeeds.
            outcome?;
            return Ok(json!({"ok":true}));
        }
        if matches!(outcome, Ok(true)) {
            if !gif && !movie {
                if args["live"] == true {
                    let id = guard.active.as_ref().unwrap().displays[idx].display_id;
                    guard
                        .last_rect
                        .insert(id, json!({"x":sx,"y":sy,"width":sw,"height":sh}));
                }
                if action != "save" && preferences(&app).auto_save {
                    if let Err(error) = quick_save(&app, &png) {
                        let _ = app.emit_to(
                            "main",
                            "screenshot-storage-error",
                            format!("自动保存失败：{error}"),
                        );
                    }
                }
                guard.remember(&png);
                if let Err(error) = guard.persist_history(&png) {
                    let _ = app.emit_to(
                        "main",
                        "screenshot-storage-error",
                        format!("未能保存本机历史：{error}"),
                    );
                }
            }
            guard.active = None;
            if bridge_return {
                guard.results.insert(
                    session_id.clone(),
                    (caller_label.clone(), std::mem::take(&mut png)),
                );
            }
        }
    }
    if !matches!(outcome, Ok(true)) {
        for w in hidden {
            show_overlay(&w);
        }
        focus_overlay(&window);
        return outcome.map(|_| json!({"ok": false}));
    }
    close_overlay_windows(&app, Some(&session_id));
    prepare_next_capture(&app);
    #[cfg(target_os = "macos")]
    if preferences(&app).sound {
        unsafe {
            wao_screenshot_feedback();
        }
    }
    if bridge_return || draft_return {
        focus_caller_window(&app, &caller_label);
        return Ok(json!({ "ok": true }));
    }
    if target_mode == "return" && action != "return" {
        if let Some(w) = app.get_webview_window(&caller_label) {
            let _ = w.emit_to(
                w.label(),
                "screenshot-cancelled",
                json!({ "sessionId": session_id }),
            );
        }
    }

    match action.as_str() {
        "copy" | "save" | "pin" => Ok(json!({"ok":true})),
        "return" | "reference" | "note" | "task" | "ai" | "devtask" => {
            let result_id = random().map_err(|e| e.to_string())?[..16].to_owned();
            let target_label = if action == "return" {
                caller_label
            } else {
                "main".to_owned()
            };
            let target = if action == "reference" {
                app.get_webview_window(&target_label)
            } else {
                focus_caller_window(&app, &target_label)
            };
            if let Some(target_win) = target {
                let state = app.state::<ScreenshotState>();
                let mut guard = state.0.lock().map_err(|_| "截图结果锁定".to_owned())?;
                guard
                    .results
                    .insert(result_id.clone(), (target_win.label().to_owned(), png));
                drop(guard);
                let _ = target_win.emit_to(
                    target_win.label(),
                    "screenshot-result",
                    json!({
                        "resultId": result_id,
                        "sessionId": session_id,
                        "action": action,
                        "brief": if action == "devtask" { args["brief"].as_str().unwrap_or("").chars().take(500).collect::<String>() } else { String::new() },
                        "width": sw,
                        "height": sh,
                    }),
                );
            }
            Ok(json!({ "ok": true, "resultId": result_id }))
        }
        _ => Err("不支持的截图完成动作".into()),
    }
}

#[tauri::command]
pub fn screenshot_cancel(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    session_id: String,
) -> std::result::Result<(), String> {
    if !is_overlay_label(window.label()) {
        return Err("无权取消截图".into());
    }
    let caller = {
        let state = app.state::<ScreenshotState>();
        let mut guard = state.0.lock().map_err(|_| "截图状态锁定".to_owned())?;
        if guard.saving.is_some() {
            return Err("请先完成截图操作".into());
        }
        if guard.active.as_ref().is_some_and(|s| s.id == session_id) {
            guard.active.take().map(|s| s.caller_label)
        } else {
            None
        }
    };
    if let Some(caller_label) = caller {
        close_overlay_windows(&app, Some(&session_id));
        prepare_next_capture(&app);
        if caller_label.starts_with("bridge-") {
            focus_caller_window(&app, &caller_label);
        }
        if let Some(w) = app.get_webview_window(&caller_label) {
            let _ = w.emit_to(
                w.label(),
                "screenshot-cancelled",
                json!({ "sessionId": session_id }),
            );
        }
    }
    Ok(())
}

#[tauri::command]
pub fn screenshot_take_result(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    result_id: String,
) -> std::result::Result<tauri::ipc::Response, String> {
    if !is_caller_label(window.label()) {
        return Err("当前窗口无权读取截图结果".into());
    }
    let state = app.state::<ScreenshotState>();
    let mut guard = state.0.lock().map_err(|_| "截图结果锁定".to_owned())?;
    let bytes = guard
        .take_result(window.label(), &result_id)
        .ok_or("截图结果不存在或已被消费")?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub async fn screenshot_pin_clipboard(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> std::result::Result<Value, String> {
    if !is_caller_label(window.label()) {
        return Err("当前窗口无权贴图".into());
    }
    let active = app
        .state::<ScreenshotState>()
        .0
        .lock()
        .map_err(|_| "截图状态锁定")?
        .active
        .as_ref()
        .map(|s| s.id.clone());
    if let Some(session) = active {
        for (label, win) in app.webview_windows() {
            if label.starts_with(&format!("screenshot-overlay-{session}-"))
                && overlay_visible(&win, true)
            {
                win.eval("window.dispatchEvent(new Event('wao-pin-selection'))")
                    .map_err(|e| e.to_string())?;
                return Ok(json!({"ok":true}));
            }
        }
        return Err("请先选择截图区域".into());
    }
    let pin_id = tauri::async_runtime::spawn_blocking(move || create_pin_from_clipboard(&app))
        .await
        .map_err(|_| "贴图任务中断".to_owned())??;
    Ok(json!({ "ok": true, "pinId": pin_id }))
}

#[tauri::command]
pub fn screenshot_pin_get(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    pin_id: String,
) -> std::result::Result<Value, String> {
    if window.label() != format!("screenshot-pin-{pin_id}") {
        return Err("仅贴图窗口可读取贴图信息".into());
    }
    let state = app.state::<ScreenshotState>();
    let guard = state.0.lock().map_err(|_| "贴图状态锁定".to_owned())?;
    let p = guard.pins.get(&pin_id).ok_or("贴图不存在")?;
    Ok(json!({
        "pinId": p.id,
        "animated":p.png.as_deref().is_some_and(region::is_gif),
        "artwork": p.artwork,
        "border": preferences(&app).border,
        "opacity": p.opacity,
        "group": p.group,
        "kind": p.kind,
        "width": p.width,
        "height": p.height,
        "alwaysOnTop": p.always_on_top,
        "allSpaces": p.all_spaces,
        "text": p.text,
        "imageUrl": if p.png.is_some() { Some(format!("/_wao/screenshot-pin/{}.png", p.id)) } else { None },
        "platform": if cfg!(target_os = "macos") { "macos" } else { "windows" },
    }))
}

#[tauri::command]
pub async fn screenshot_pin_action(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    args: Value,
) -> std::result::Result<Value, String> {
    if !is_pin_label(window.label()) {
        return Err("仅贴图窗口可执行该操作".into());
    }
    let pin_id = args["pinId"].as_str().ok_or("缺少贴图标识")?.to_owned();
    if window.label() != format!("screenshot-pin-{pin_id}") {
        return Err("贴图标识不匹配".into());
    }
    let action = args["action"].as_str().ok_or("缺少贴图动作")?.to_owned();
    match action.as_str() {
        "download-image" => {
            let url = args["url"].as_str().ok_or("缺少图片链接")?.to_string();
            if !app
                .state::<ScreenshotState>()
                .0
                .lock()
                .is_ok_and(|g| g.pins.contains_key(&pin_id))
            {
                return Err("贴图已关闭".into());
            }
            tauri::async_runtime::spawn_blocking(move || collection::download(&url))
                .await
                .map_err(|_| "加载图片被中断")?
        }
        "batch" => collection::batch(&app, &pin_id, &args),
        "color" => {
            let color = args["value"].as_str().ok_or("色值无效")?;
            if !color.starts_with('#')
                || color.len() != 7
                || !color[1..].bytes().all(|b| b.is_ascii_hexdigit())
            {
                return Err("请输入六位色值".into());
            }
            let state = app.state::<ScreenshotState>();
            let mut g = state.0.lock().map_err(|_| "贴图状态锁定")?;
            let pin = g
                .pins
                .get_mut(&pin_id)
                .filter(|p| p.kind == "text")
                .ok_or("色卡已关闭")?;
            pin.text = Some(color.to_owned());
            g.persist_pin(&pin_id, false)?;
            Ok(json!({"ok":true}))
        }
        "copy" => {
            let (png, text) = {
                let state = app.state::<ScreenshotState>();
                let guard = state.0.lock().map_err(|_| "贴图状态锁定".to_owned())?;
                let p = guard.pins.get(&pin_id).ok_or("贴图不存在")?;
                (p.png.clone(), p.text.clone())
            };
            tauri::async_runtime::spawn_blocking(move || {
                if let Some(bytes) = png {
                    if region::is_gif(&bytes) {
                        region::copy_gif(&bytes)
                    } else {
                        platform_copy_png(&bytes)
                    }
                } else if let Some(t) = text {
                    platform_copy_text(&t)
                } else {
                    Err("贴图内容为空".into())
                }
            })
            .await
            .map_err(|_| "复制中断".to_owned())??;
            Ok(json!({ "ok": true }))
        }
        "save" => {
            let png = {
                let state = app.state::<ScreenshotState>();
                let guard = state.0.lock().map_err(|_| "贴图状态锁定".to_owned())?;
                guard
                    .pins
                    .get(&pin_id)
                    .and_then(|p| p.png.clone())
                    .ok_or("当前文本贴图无图片可保存")?
            };
            let prefs = preferences(&app);
            let saved = tauri::async_runtime::spawn_blocking(
                move || -> std::result::Result<bool, String> {
                    let Some(path) = save_path(prefs, "WAO贴图", region::is_gif(&png) as i32, None)
                    else {
                        return Ok(false);
                    };
                    std::fs::write(path, png).map_err(|e| format!("保存图片失败: {e}"))?;
                    Ok(true)
                },
            )
            .await
            .map_err(|_| "保存中断".to_owned())??;
            Ok(json!({ "ok": saved }))
        }
        "ocr" => {
            let png = {
                let state = app.state::<ScreenshotState>();
                let guard = state.0.lock().map_err(|_| "贴图状态锁定".to_owned())?;
                guard
                    .pins
                    .get(&pin_id)
                    .and_then(|p| p.png.clone())
                    .ok_or("仅图片贴图支持 OCR")?
            };
            tauri::async_runtime::spawn_blocking(move || platform_ocr_png(&png))
                .await
                .map_err(|_| "OCR 中断".to_owned())?
        }
        "send-reference" | "send-note" | "send-task" | "send-ai" => {
            workspace_profile(&app)?;
            let (png, width, height) = {
                let state = app.state::<ScreenshotState>();
                let guard = state.0.lock().map_err(|_| "贴图状态锁定".to_owned())?;
                let p = guard.pins.get(&pin_id).ok_or("贴图不存在")?;
                let bytes = p.png.clone().ok_or("当前贴图不含图片")?;
                (bytes, p.width, p.height)
            };
            let result_id = random().map_err(|e| e.to_string())?[..16].to_owned();
            {
                let state = app.state::<ScreenshotState>();
                let mut guard = state.0.lock().map_err(|_| "截图结果锁定".to_owned())?;
                guard
                    .results
                    .insert(result_id.clone(), ("main".into(), png));
            }
            let target = action.trim_start_matches("send-");
            let recipient = if target == "reference" {
                app.get_webview_window("main")
            } else {
                focus_caller_window(&app, "main")
            };
            if let Some(main_win) = recipient {
                let _ = main_win.emit_to(
                    "main",
                    "screenshot-result",
                    json!({
                        "resultId": result_id,
                        "action": target,
                        "width": width,
                        "height": height,
                    }),
                );
            }
            Ok(json!({ "ok": true }))
        }
        "hide" => {
            if app
                .state::<ScreenshotState>()
                .0
                .lock()
                .is_ok_and(|g| g.solo.is_some())
            {
                collection::batch(&app, &pin_id, &json!({"op":"restore"}))?;
            }
            window.hide().map_err(|e| e.to_string())?;
            let state = app.state::<ScreenshotState>();
            let mut guard = state.0.lock().map_err(|_| "贴图状态锁定")?;
            guard.hidden.retain(|id| id != &pin_id);
            guard.hidden.push(pin_id.clone());
            if let Some(pin) = guard.pins.get_mut(&pin_id) {
                pin.hidden = true;
            }
            guard.persist_pin(&pin_id, false)?;
            Ok(json!({"ok": true}))
        }
        "passthrough" => {
            window
                .set_ignore_cursor_events(true)
                .map_err(|e| e.to_string())?;
            Ok(json!({"ok": true}))
        }
        "group" => {
            let name = args["name"]
                .as_str()
                .unwrap_or("")
                .trim()
                .chars()
                .take(40)
                .collect::<String>();
            let state = app.state::<ScreenshotState>();
            let mut guard = state.0.lock().map_err(|_| "贴图状态锁定")?;
            guard.pins.get_mut(&pin_id).ok_or("贴图已关闭")?.group = name;
            guard.persist_pin(&pin_id, false)?;
            Ok(json!({"ok": true}))
        }
        "layout" => {
            let scale = window.scale_factor().map_err(|e| e.to_string())?;
            let pos = window.outer_position().map_err(|e| e.to_string())?;
            let size = window.inner_size().map_err(|e| e.to_string())?;
            let state = app.state::<ScreenshotState>();
            let mut guard = state.0.lock().map_err(|_| "贴图状态锁定")?;
            let p = guard.pins.get_mut(&pin_id).ok_or("贴图已关闭")?;
            p.x = pos.x as f64 / scale;
            p.y = pos.y as f64 / scale;
            p.width = size.width as f64 / scale;
            p.height = size.height as f64 / scale;
            p.opacity = args["opacity"].as_f64().unwrap_or(1.0).clamp(0.2, 1.0);
            guard.persist_pin(&pin_id, false)?;
            Ok(json!({"ok":true}))
        }
        "replace" => {
            let png = decode_png_base64(args["pngBase64"].as_str().ok_or("缺少图片")?)?;
            image_dimensions(&png).ok_or("图片无效")?;
            let state = app.state::<ScreenshotState>();
            let mut guard = state.0.lock().map_err(|_| "贴图状态锁定")?;
            let p = guard.pins.get_mut(&pin_id).ok_or("贴图已关闭")?;
            p.kind = "image".into();
            p.text = None;
            p.png = Some(png);
            p.artwork = args.get("artwork").filter(|v| v.is_object()).cloned();
            guard.persist_pin(&pin_id, true)?;
            Ok(json!({"ok": true}))
        }
        "set-always-on-top" => {
            let enabled = args["enabled"].as_bool().unwrap_or(true);
            let all_spaces = {
                let state = app.state::<ScreenshotState>();
                let mut guard = state.0.lock().map_err(|_| "贴图状态锁定".to_owned())?;
                let p = guard.pins.get_mut(&pin_id).ok_or("贴图不存在")?;
                p.always_on_top = enabled;
                let spaces = p.all_spaces;
                guard.persist_pin(&pin_id, false)?;
                spaces
            };
            let _ = window.set_always_on_top(enabled);
            configure_pin_native(&window, all_spaces, enabled);
            Ok(json!({ "alwaysOnTop": enabled }))
        }
        "set-all-spaces" => {
            let enabled = args["enabled"].as_bool().unwrap_or(false);
            let always_on_top = {
                let state = app.state::<ScreenshotState>();
                let mut guard = state.0.lock().map_err(|_| "贴图状态锁定".to_owned())?;
                let p = guard.pins.get_mut(&pin_id).ok_or("贴图不存在")?;
                p.all_spaces = enabled;
                let top = p.always_on_top;
                guard.persist_pin(&pin_id, false)?;
                top
            };
            configure_pin_native(&window, enabled, always_on_top);
            Ok(json!({ "allSpaces": enabled }))
        }
        "close" => {
            if app
                .state::<ScreenshotState>()
                .0
                .lock()
                .is_ok_and(|g| g.solo.is_some())
            {
                collection::batch(&app, &pin_id, &json!({"op":"restore"}))?;
            }
            if let Ok(mut guard) = app.state::<ScreenshotState>().0.lock() {
                guard.pins.remove(&pin_id);
                guard.hidden.retain(|id| id != &pin_id);
                guard.persist_pin(&pin_id, false)?;
            }
            let _ = window.destroy();
            Ok(json!({ "ok": true }))
        }
        _ => Err("不支持的贴图操作".into()),
    }
}

#[tauri::command]
pub fn screenshot_permission_status(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> std::result::Result<Value, String> {
    if !is_caller_label(window.label()) && !is_overlay_label(window.label()) {
        return Err("无权读取权限状态".into());
    }
    let mut status = platform_permission_status();
    if window.label() == "main" {
        let state = app.state::<ScreenshotState>();
        let guard = state.0.lock().map_err(|_| "贴图状态锁定")?;
        status["archive"] = json!(guard.archive.is_some());
        status["historyCount"] = json!(guard.history.len());
        let groups = guard
            .pins
            .values()
            .map(|p| p.group.as_str())
            .filter(|name| !name.is_empty())
            .collect::<std::collections::BTreeSet<_>>();
        status["groups"] = json!(groups);
    }
    Ok(status)
}

#[tauri::command]
pub fn screenshot_open_permission_settings(
    window: tauri::WebviewWindow,
    kind: String,
) -> std::result::Result<(), String> {
    if !is_caller_label(window.label()) && !is_overlay_label(window.label()) {
        return Err("无权打开权限设置".into());
    }
    platform_request_permission(&kind)
}

pub(crate) fn clip_rect_to_display(
    wx: f64,
    wy: f64,
    ww: f64,
    wh: f64,
    dx: f64,
    dy: f64,
    dw: f64,
    dh: f64,
) -> Option<(f64, f64, f64, f64)> {
    let left = wx.max(dx);
    let top = wy.max(dy);
    let right = (wx + ww).min(dx + dw);
    let bottom = (wy + wh).min(dy + dh);
    let cw = right - left;
    let ch = bottom - top;
    if cw < 4.0 || ch < 4.0 {
        return None;
    }
    Some((left - dx, top - dy, cw, ch))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn upgrade_ignores_only_empty_overlays() {
        assert!(!needs_save("main", None));
        assert!(!needs_save("screenshot-overlay-standby-0", None));
        assert!(!needs_save("screenshot-overlay-old-1", Some("new")));
        assert!(needs_save("screenshot-overlay-new-1", Some("new")));
        for label in ["lookup-window", "screenshot-pin-123", "chat-a", "reader-a"] {
            assert!(needs_save(label, None));
        }
    }

    #[test]
    fn restart_checkpoint_is_best_effort_with_active_capture_and_unwritable_archive() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("shots/pins.db");
        let key = crate::mac::hash(b"restart-test");
        let mut state = Inner {
            archive_key: Some((path.clone(), key.clone())),
            saving: Some("active-capture".into()),
            ..Default::default()
        };
        state.pins.insert(
            "pin-new".into(),
            PinRecord {
                id: "pin-new".into(),
                text: Some("preserve me".into()),
                ..Default::default()
            },
        );
        // 即使存在进行中的截图保存与新贴图，仍尽力写入临时存档且绝不报错阻断升级。
        let temp = checkpoint_for_restart_best_effort(&state);
        assert!(temp.is_some());
        drop(temp);
        assert!(path.is_file());

        // 存档路径不可写时仅记录告警并返回 None，不阻断升级。
        let blocker = dir.path().join("not-a-dir");
        std::fs::write(&blocker, "blocked").unwrap();
        let mut broken = Inner {
            archive_key: Some((blocker.join("pins.db"), key)),
            ..Default::default()
        };
        broken.pins.insert(
            "pin-err".into(),
            PinRecord {
                id: "pin-err".into(),
                text: Some("cannot save".into()),
                ..Default::default()
            },
        );
        assert!(checkpoint_for_restart_best_effort(&broken).is_none());
    }

    #[test]
    fn label_gates_enforce_least_privilege() {
        assert!(is_caller_label("main"));
        assert!(is_caller_label("chat-abc123"));
        assert!(!is_caller_label("screenshot-overlay-0"));
        assert!(!is_caller_label("screenshot-pin-abc"));

        assert!(is_overlay_label("screenshot-overlay-0"));
        assert!(!is_overlay_label("main"));
        assert!(!is_overlay_label("screenshot-pin-abc"));

        assert!(is_pin_label("screenshot-pin-deadbeef"));
        assert!(!is_pin_label("screenshot-overlay-1"));
        assert!(!is_pin_label("main"));
    }

    #[test]
    fn clip_rect_translates_multi_display_coordinates() {
        // 副屏位于左侧 [-1920, 0, 1920, 1080]，窗口跨屏从 -200 到 +300
        let clipped =
            clip_rect_to_display(-200.0, 100.0, 500.0, 400.0, -1920.0, 0.0, 1920.0, 1080.0)
                .expect("should intersect left display");
        assert_eq!(clipped, (1720.0, 100.0, 200.0, 400.0));

        // 右侧主屏 [0, 0, 1440, 900]
        let clipped_main =
            clip_rect_to_display(-200.0, 100.0, 500.0, 400.0, 0.0, 0.0, 1440.0, 900.0)
                .expect("should intersect main display");
        assert_eq!(clipped_main, (0.0, 100.0, 300.0, 400.0));

        // 过小或完全脱离屏幕被忽略
        assert!(
            clip_rect_to_display(-2000.0, 100.0, 50.0, 50.0, 0.0, 0.0, 1440.0, 900.0).is_none()
        );
        assert!(clip_rect_to_display(10.0, 10.0, 3.0, 3.0, 0.0, 0.0, 1440.0, 900.0).is_none());
    }

    #[test]
    fn normalize_hit_element_clips_negative_display_and_preserves_parent_roles() {
        let raw = json!({
            "x": -1800.0,
            "y": 40.0,
            "width": 160.0,
            "height": 80.0,
            "role": "AXGroup",
            "subrole": "AXDocumentArticle",
            "parents": [
                { "x": -1850.0, "y": -20.0, "width": 400.0, "height": 500.0, "role": "AXScrollArea", "subrole": "" },
                { "x": -2200.0, "y": -200.0, "width": 600.0, "height": 900.0, "role": "AXWindow", "subrole": "AXStandardWindow" },
                { "x": 100.0, "y": 100.0, "width": 300.0, "height": 200.0, "role": "AXGroup", "subrole": "" }
            ]
        });
        let out = normalize_hit_element(&raw, -1920.0, -120.0, 1920.0, 1080.0).unwrap();
        assert_eq!(out["x"], 120.0);
        assert_eq!(out["y"], 160.0);
        assert_eq!(out["width"], 160.0);
        assert_eq!(out["height"], 80.0);
        assert_eq!(out["role"], "AXGroup");
        assert_eq!(out["subrole"], "AXDocumentArticle");
        let parents = out["parents"].as_array().unwrap();
        assert_eq!(parents.len(), 2);
        assert_eq!(parents[0]["x"], 70.0);
        assert_eq!(parents[0]["y"], 100.0);
        assert_eq!(parents[0]["role"], "AXScrollArea");
        assert_eq!(parents[0]["subrole"], "");
        assert_eq!(parents[1]["x"], 0.0);
        assert_eq!(parents[1]["y"], 0.0);
        assert_eq!(parents[1]["width"], 320.0);
        assert_eq!(parents[1]["height"], 820.0);
        assert_eq!(parents[1]["role"], "AXWindow");
        assert_eq!(parents[1]["subrole"], "AXStandardWindow");
    }

    #[test]
    fn normalize_hit_element_defaults_missing_optional_fields() {
        let raw = json!({ "x": 20.0, "y": 30.0, "width": 100.0, "height": 40.0 });
        let out = normalize_hit_element(&raw, 0.0, 0.0, 1440.0, 900.0).unwrap();
        assert_eq!(out["role"], "");
        assert_eq!(out["subrole"], "");
        assert_eq!(out["parents"], json!([]));
    }

    #[test]
    fn hit_element_skips_self_process_topmost_window_and_keeps_external_processes() {
        let self_pid = std::process::id();
        let external_pid = self_pid.wrapping_add(10) as i32;
        let helper_pid = self_pid.wrapping_add(20) as i32;
        let windows = vec![
            json!({ "x": 100.0, "y": 100.0, "width": 400.0, "height": 300.0, "pid": self_pid }),
            json!({ "x": 50.0, "y": 50.0, "width": 800.0, "height": 600.0, "pid": external_pid }),
            json!({ "x": 900.0, "y": 100.0, "width": 320.0, "height": 480.0, "pid": helper_pid }),
        ];

        let over_self = topmost_window_pid_at(&windows, 200.0, 200.0);
        assert_eq!(over_self, self_pid as i32);
        assert!(should_skip_native_hit_element_pid(over_self, self_pid));

        let over_external = topmost_window_pid_at(&windows, 70.0, 70.0);
        assert_eq!(over_external, external_pid);
        assert!(!should_skip_native_hit_element_pid(over_external, self_pid));

        let over_helper = topmost_window_pid_at(&windows, 1000.0, 200.0);
        assert_eq!(over_helper, helper_pid);
        assert!(!should_skip_native_hit_element_pid(over_helper, self_pid));

        let over_empty = topmost_window_pid_at(&windows, 10.0, 10.0);
        assert_eq!(over_empty, 0);
        assert!(!should_skip_native_hit_element_pid(over_empty, self_pid));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn capture_window_filter_includes_self_floating_lookup_and_excludes_overlays() {
        use std::ffi::{c_char, CString};

        extern "C" {
            fn wao_screenshot_should_include_window(
                layer: i32,
                alpha: f64,
                owner_pid: i32,
                self_pid: i32,
                title: *const c_char,
                window_number: u32,
                excluded_numbers: *const u32,
                excluded_count: usize,
                width: f64,
                height: f64,
            ) -> bool;
        }

        let self_pid = std::process::id() as i32;
        let other_pid = self_pid.wrapping_add(42);
        let lookup_title = CString::new("WAO · 查词").unwrap();
        let main_title = CString::new("WAO · 工作区").unwrap();
        let overlay_title = CString::new("WAO · 截图").unwrap();
        let empty_title = CString::new("").unwrap();
        let excluded: [u32; 2] = [9001, 9002];

        let check = |layer: i32,
                     alpha: f64,
                     owner_pid: i32,
                     title: &CString,
                     window_number: u32,
                     width: f64,
                     height: f64| unsafe {
            wao_screenshot_should_include_window(
                layer,
                alpha,
                owner_pid,
                self_pid,
                title.as_ptr(),
                window_number,
                excluded.as_ptr(),
                excluded.len(),
                width,
                height,
            )
        };

        // 本进程「WAO · 查词」浮窗在普通层 (0)、AppKit 浮层 (3)、tao always_on_top (5) 与模态面板层 (8) 均可命中
        for layer in [0, 3, 5, 8] {
            assert!(
                check(layer, 1.0, self_pid, &lookup_title, 1001, 440.0, 410.0),
                "expected self lookup window included at layer {layer}"
            );
        }
        // 本进程主窗与外部窗口保留
        for layer in [0, 3] {
            assert!(check(layer, 1.0, self_pid, &main_title, 1002, 1280.0, 800.0));
            assert!(check(layer, 1.0, other_pid, &empty_title, 2001, 800.0, 600.0));
        }
        // 本进程截图遮罩 overlay 按标题或 window_number 精准排除
        for layer in [0, 3, 5, 26] {
            assert!(!check(layer, 1.0, self_pid, &overlay_title, 1003, 1440.0, 900.0));
        }
        assert!(!check(5, 1.0, self_pid, &empty_title, 9001, 1440.0, 900.0));
        assert!(!check(0, 1.0, self_pid, &lookup_title, 9002, 440.0, 410.0));
        // 外部进程即使 window_number 与本地测试值撞号也不受本进程排除表影响
        assert!(check(0, 1.0, other_pid, &empty_title, 9001, 800.0, 600.0));
        // 桌面层、Dock、菜单栏、状态栏、截图遮罩层与弹出菜单排除
        for layer in [-2147483623, -1, 20, 24, 25, 26, 101] {
            assert!(
                !check(layer, 1.0, other_pid, &empty_title, 3001, 800.0, 600.0),
                "expected layer {layer} excluded"
            );
        }
        // 透明、过小或 NaN 参数排除
        assert!(!check(3, 0.01, self_pid, &lookup_title, 1004, 440.0, 410.0));
        assert!(!check(3, 0.0, self_pid, &lookup_title, 1004, 440.0, 410.0));
        assert!(!check(3, f64::NAN, self_pid, &lookup_title, 1004, 440.0, 410.0));
        assert!(!check(3, 1.0, self_pid, &lookup_title, 1004, 7.9, 410.0));
        assert!(!check(3, 1.0, self_pid, &lookup_title, 1004, 440.0, 7.9));
        assert!(!check(3, 1.0, self_pid, &lookup_title, 1004, f64::NAN, 410.0));
    }

    #[test]
    fn floating_self_lookup_window_takes_z_order_priority_and_skips_ax_on_background_thread() {
        let self_pid = std::process::id();
        let external_pid = self_pid.wrapping_add(50) as i32;
        let windows = vec![
            json!({
                "x": 240.0,
                "y": 180.0,
                "width": 440.0,
                "height": 410.0,
                "pid": self_pid,
                "layer": 5,
                "title": "WAO · 查词",
                "owner": "WAO"
            }),
            json!({
                "x": 40.0,
                "y": 40.0,
                "width": 1200.0,
                "height": 800.0,
                "pid": external_pid,
                "layer": 0,
                "title": "Browser",
                "owner": "Google Chrome"
            }),
        ];

        // 浮层上的「WAO · 查词」优先于后方更大外部窗口命中，且严格拦截本进程后台 AX 调用
        let over_lookup = topmost_window_pid_at(&windows, 360.0, 300.0);
        assert_eq!(over_lookup, self_pid as i32);
        assert!(should_skip_native_hit_element_pid(over_lookup, self_pid));

        let handle = std::thread::spawn(move || {
            assert!(platform_hit_element(360.0, 300.0, 2.0, over_lookup).is_none());
            #[cfg(target_os = "macos")]
            unsafe {
                assert!(wao_screenshot_hit_element(360.0, 300.0, over_lookup).is_null());
            }
        });
        handle.join().unwrap();

        // 浮窗外暴露的背景窗口仍命中外部进程并允许 AX 探测
        let over_external = topmost_window_pid_at(&windows, 100.0, 100.0);
        assert_eq!(over_external, external_pid);
        assert!(!should_skip_native_hit_element_pid(over_external, self_pid));
    }

    #[test]
    fn platform_hit_element_and_native_ffi_skip_self_pid_on_background_thread() {
        let self_pid = std::process::id() as i32;
        assert!(platform_hit_element(120.0, 120.0, 2.0, self_pid).is_none());
        let handle = std::thread::spawn(move || {
            assert!(platform_hit_element(120.0, 120.0, 2.0, self_pid).is_none());
            assert!(platform_hit_element(-500.0, 200.0, 2.0, self_pid).is_none());
            #[cfg(target_os = "macos")]
            unsafe {
                assert!(wao_screenshot_hit_element(120.0, 120.0, self_pid).is_null());
                assert!(wao_screenshot_hit_element(-500.0, 200.0, self_pid).is_null());
            }
        });
        handle.join().unwrap();
    }

    #[test]
    fn draft_delivery_is_bound_to_owner_session_and_attempt() {
        let mut session = ActiveSession {
            id: "session".into(),
            caller_label: "bridge-test".into(),
            target_mode: "draft".into(),
            region: None,
            region_windows: None,
            initial_mode: None,
            displays: vec![],
            delivery: None,
        };
        for (ticket, error) in [("first", "附件总量超限"), ("retry", "")] {
            let (reply, receipt) = std::sync::mpsc::channel();
            session.delivery = Some(DraftDelivery {
                image: Some(b"GIF89a".to_vec()),
                ticket: None,
                reply,
            });
            let args = json!({"sessionId":"session","ticket":ticket});
            let mut request =
                |owner: &str, args: &Value| draft_request(Some(&mut session), owner, args);
            assert_eq!(request("other", &args).unwrap(), vec![0]);
            assert_eq!(
                request("bridge-test", &json!({"sessionId":"old"})).unwrap(),
                vec![0]
            );
            assert_eq!(request("bridge-test", &args).unwrap(), b"GIF89a");
            assert!(request("bridge-test", &args).unwrap().is_empty());
            assert!(request(
                "bridge-test",
                &json!({"sessionId":"session","ticket":"late","error":""})
            )
            .is_err());
            assert!(receipt.try_recv().is_err());
            request(
                "bridge-test",
                &json!({"sessionId":"session","ticket":ticket,"error":error}),
            )
            .unwrap();
            assert_eq!(receipt.try_recv().unwrap().is_ok(), error.is_empty());
            assert!(session.delivery.is_none());
        }
    }

    #[test]
    fn protocol_readers_return_stored_png_and_ignore_unknown_ids() {
        let state = ScreenshotState::default();
        {
            let mut guard = state.0.lock().unwrap();
            guard.active = Some(ActiveSession {
                region: None,
                region_windows: None,
                delivery: None,
                initial_mode: None,
                id: "sess1".into(),
                target_mode: "free".into(),
                caller_label: "main".into(),
                displays: vec![DisplayCapture {
                    display_id: 1,
                    index: 0,
                    x: 0.0,
                    y: 0.0,
                    width: 100.0,
                    height: 100.0,
                    pixel_width: 200,
                    pixel_height: 200,
                    scale: 2.0,
                    is_cursor_display: true,
                    cursor_x: 10.0,
                    cursor_y: 10.0,
                    windows: vec![],
                    png: vec![137, 80, 78, 71],
                }],
            });
            guard.pins.insert(
                "pin1".into(),
                PinRecord {
                    id: "pin1".into(),
                    kind: "image".into(),
                    png: Some(vec![1, 2, 3, 4]),
                    text: None,
                    width: 100.0,
                    height: 100.0,
                    always_on_top: true,
                    all_spaces: false,
                    ..Default::default()
                },
            );
        }
        assert_eq!(
            serve_capture_png(&state, "sess1", 0),
            Some(vec![137, 80, 78, 71])
        );
        assert_eq!(serve_capture_png(&state, "other", 0), None);
        assert_eq!(serve_capture_png(&state, "sess1", 2), None);
        assert_eq!(serve_pin_png(&state, "pin1"), Some(vec![1, 2, 3, 4]));
        assert_eq!(serve_pin_png(&state, "missing"), None);
    }

    #[test]
    fn screenshot_result_can_only_be_consumed_once_by_its_caller() {
        let mut state = Inner::default();
        state
            .results
            .insert("key".into(), ("bridge-chat-a".into(), vec![1, 2]));
        assert_eq!(state.take_result("main", "key"), None);
        assert_eq!(state.take_result("bridge-chat-b", "key"), None);
        assert_eq!(state.take_result("bridge-chat-a", "key"), Some(vec![1, 2]));
        assert_eq!(state.take_result("bridge-chat-a", "key"), None);
    }

    #[test]
    fn fit_clipboard_image_to_cursor_screen_preserves_ratio() {
        assert_eq!(
            clipboard_image_size(1200, 600, 2., 900., 700.),
            (600., 300.)
        );
        assert_eq!(
            clipboard_image_size(1200, 600, 1., 900., 700.),
            (900., 450.)
        );
        assert_eq!(
            clipboard_image_size(1200, 2400, 1., 900., 700.),
            (350., 700.)
        );
        assert_eq!(clipboard_image_size(0, 1, 2., 900., 700.), (50., 40.));
    }

    #[test]
    fn png_header_dimensions_and_base64_decode_work() {
        let mut hdr = vec![
            0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, b'I', b'H', b'D', b'R',
        ];
        hdr.extend_from_slice(&1920u32.to_be_bytes());
        hdr.extend_from_slice(&1080u32.to_be_bytes());
        assert_eq!(read_png_dimensions(&hdr), Some((1920, 1080)));
        assert_eq!(read_png_dimensions(b"not-a-png"), None);

        let b64 = format!("data:image/png;base64,{}", STANDARD.encode(&hdr));
        assert_eq!(decode_png_base64(&b64).unwrap(), hdr);
        assert!(decode_png_base64("").is_err());
    }
}
