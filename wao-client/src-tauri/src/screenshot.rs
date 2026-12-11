use super::{json, random, Value, Engine, STANDARD};
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::{Emitter, LogicalPosition, LogicalSize, Manager};

#[cfg(target_os = "macos")]
extern "C" {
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
    fn wao_screenshot_hit_element(global_x: f64, global_y: f64) -> *mut std::ffi::c_char;
    fn wao_screenshot_ocr_png(bytes: *const u8, len: usize) -> *mut std::ffi::c_char;
    fn wao_screenshot_copy_png(bytes: *const u8, len: usize) -> i32;
    fn wao_screenshot_copy_text(utf8: *const std::ffi::c_char) -> i32;
    fn wao_screenshot_read_clipboard(
        out_png: *mut *mut u8,
        out_len: *mut usize,
        out_text: *mut *mut std::ffi::c_char,
    ) -> i32;
    fn wao_screenshot_configure_overlay_window(ns_window: *mut std::ffi::c_void);
    fn wao_screenshot_configure_pin_window(
        ns_window: *mut std::ffi::c_void,
        all_spaces: i32,
        has_shadow: i32,
    );
}

#[derive(Clone)]
pub(crate) struct DisplayCapture {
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
    pub id: String,
    pub target_mode: String,
    pub caller_label: String,
    pub displays: Vec<DisplayCapture>,
}

pub(crate) struct PinRecord {
    pub id: String,
    pub kind: String,
    pub png: Option<Vec<u8>>,
    pub text: Option<String>,
    pub width: f64,
    pub height: f64,
    pub always_on_top: bool,
    pub all_spaces: bool,
}

#[derive(Default)]
struct Inner {
    active: Option<ActiveSession>,
    generation: u64,
    pins: HashMap<String, PinRecord>,
    results: HashMap<String, (String, Vec<u8>)>,
}

#[derive(Default)]
pub struct ScreenshotState(Mutex<Inner>, Mutex<()>);

impl Inner {
    fn take_result(&mut self, caller: &str, id: &str) -> Option<Vec<u8>> {
        if self.results.get(id).is_some_and(|(owner, _)| owner == caller) {
            self.results.remove(id).map(|(_, image)| image)
        } else {
            None
        }
    }
}

#[cfg(target_os = "macos")]
pub(super) enum BridgeScreenshot {
    Pending,
    Cancelled,
    Image(Vec<u8>),
}

#[cfg(target_os = "macos")]
pub(super) fn start_bridge_capture(app: &tauri::AppHandle, label: &str) -> Result<String, String> {
    start_capture_internal(app, format!("bridge-{label}"), "return".into(), 0)
}

#[cfg(target_os = "macos")]
pub(super) fn poll_bridge_capture(
    app: &tauri::AppHandle, label: &str, id: &str,
) -> Result<BridgeScreenshot, String> {
    let owner = format!("bridge-{label}");
    let state = app.state::<ScreenshotState>();
    let mut guard = state.0.lock().map_err(|_| "截图结果锁定".to_owned())?;
    if let Some(image) = guard.take_result(&owner, id) {
        return Ok(BridgeScreenshot::Image(image));
    }
    if guard.active.as_ref().is_some_and(|s| s.id == id && s.caller_label == owner) {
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

fn platform_request_permission(kind: &str) -> std::result::Result<(), String> {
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
            return Err("SCREEN_PERMISSION_REQUIRED:请先在系统设置中允许 WAO 录屏权限后再截图".into());
        }
        if rc != 0 {
            wao_screenshot_free_capture(json_ptr, pngs_ptr, lens_ptr, count);
            return Err(format!("屏幕采集失败 ({rc})"));
        }
        let json_str = std::ffi::CStr::from_ptr(json_ptr)
            .to_string_lossy()
            .into_owned();
        let meta: Vec<Value> = serde_json::from_str(&json_str)
            .map_err(|_| "屏幕元数据解析失败".to_owned())?;
        let pngs_slice = std::slice::from_raw_parts(pngs_ptr, count);
        let lens_slice = std::slice::from_raw_parts(lens_ptr, count);
        let mut out = Vec::with_capacity(count);
        for (i, m) in meta.into_iter().enumerate() {
            if i >= count || pngs_slice[i].is_null() || lens_slice[i] == 0 {
                continue;
            }
            let png = std::slice::from_raw_parts(pngs_slice[i], lens_slice[i]).to_vec();
            out.push(DisplayCapture {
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

fn platform_hit_element(global_x: f64, global_y: f64, scale: f64) -> Option<Value> {
    #[cfg(target_os = "macos")]
    unsafe {
        let _ = scale;
        let raw = take_c_string(wao_screenshot_hit_element(global_x, global_y))?;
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
        if let Some(err) = val.get("error").and_then(Value::as_str).filter(|s| !s.is_empty()) {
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

fn configure_overlay_native(w: &tauri::WebviewWindow) {
    #[cfg(target_os = "macos")]
    if let Ok(ns) = w.ns_window() {
        unsafe { wao_screenshot_configure_overlay_window(ns) };
    }
    #[cfg(windows)]
    if let Ok(hwnd) = w.hwnd() {
        super::windows_screenshot::configure_overlay_window(hwnd.0 as isize);
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    let _ = w;
}

fn configure_pin_native(w: &tauri::WebviewWindow, all_spaces: bool, always_on_top: bool) {
    #[cfg(target_os = "macos")]
    {
        let _ = always_on_top;
        if let Ok(ns) = w.ns_window() {
            unsafe { wao_screenshot_configure_pin_window(ns, i32::from(all_spaces), 1) };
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

pub(crate) fn lock_cleanup(app: &tauri::AppHandle) {
    let state = app.state::<ScreenshotState>();
    if let Ok(mut guard) = state.0.lock() {
        guard.generation = guard.generation.wrapping_add(1);
        guard.active = None;
        guard.results.clear();
    }
    close_overlay_windows(app, None);
}

pub(crate) fn serve_capture_png(state: &ScreenshotState, session_id: &str, index: usize) -> Option<Vec<u8>> {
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

pub(crate) fn start_capture_internal(
    app: &tauri::AppHandle,
    caller_label: String,
    target_mode: String,
    delay_ms: u64,
) -> std::result::Result<String, String> {
    let state = app.state::<ScreenshotState>();
    let _starting = state.1.lock().map_err(|_| "截图状态锁定".to_owned())?;
    let (old, generation) = {
        let mut guard = state.0.lock().map_err(|_| "截图状态锁定".to_owned())?;
        // A bridge only needs the latest result for its caller.
        if caller_label.starts_with("bridge-") {
            guard.results.retain(|_, (owner, _)| owner != &caller_label);
        }
        (guard.active.take(), guard.generation)
    };
    if let Some(old) = old {
        close_overlay_windows(app, Some(&old.id));
        if let Some(w) = app.get_webview_window(&old.caller_label) {
            let _ = w.emit("screenshot-cancelled", json!({ "sessionId": old.id }));
        }
    }
    if delay_ms > 0 {
        std::thread::sleep(std::time::Duration::from_millis(delay_ms.min(5000)));
    }

    let displays = platform_capture_displays()?;
    let session_id = random().map_err(|e| e.to_string())?;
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
            id: session_id.clone(),
            target_mode,
            caller_label,
            displays,
        });
    }

    let mut focus_target: Option<tauri::WebviewWindow> = None;
    for (idx, x, y, w, h, is_cursor) in metas {
        let label = format!("screenshot-overlay-{session_id}-{idx}");
        let url = format!("index.html?screenshotOverlay=1&session={session_id}&display={idx}");
        let win = tauri::WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::App(url.into()))
            .title("WAO · 截图")
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .resizable(false)
            .skip_taskbar(true)
            .always_on_top(true)
            .visible(false)
            .position(x, y)
            .inner_size(w, h)
            .build();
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
        configure_overlay_native(&win);
        let _ = win.show();
        if is_cursor || focus_target.is_none() {
            focus_target = Some(win);
        }
    }
    if let Some(w) = focus_target {
        let _ = w.set_focus();
    }
    Ok(session_id)
}

fn spawn_pin_window(
    app: &tauri::AppHandle,
    kind: String,
    png: Option<Vec<u8>>,
    text: Option<String>,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> std::result::Result<String, String> {
    let pin_id = random().map_err(|e| e.to_string())?[..16].to_owned();
    let w = width.clamp(120.0, 2400.0);
    let h = height.clamp(80.0, 1600.0);
    {
        let state = app.state::<ScreenshotState>();
        let mut guard = state.0.lock().map_err(|_| "贴图状态锁定".to_owned())?;
        guard.pins.insert(
            pin_id.clone(),
            PinRecord {
                id: pin_id.clone(),
                kind,
                png,
                text,
                width: w,
                height: h,
                always_on_top: true,
                all_spaces: false,
            },
        );
    }
    let label = format!("screenshot-pin-{pin_id}");
    let url = format!("index.html?screenshotPin=1&pinId={pin_id}");
    let win = tauri::WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::App(url.into()))
        .title("WAO · 贴图")
        .decorations(false)
        .transparent(true)
        .shadow(true)
        .resizable(true)
        .skip_taskbar(true)
        .always_on_top(true)
        .visible(false)
        .position(x, y)
        .inner_size(w, h)
        .build()
        .map_err(|e| format!("创建贴图窗口失败: {e}"))?;
    let _ = win.set_position(LogicalPosition::new(x, y));
    let _ = win.set_size(LogicalSize::new(w, h));
    configure_pin_native(&win, false, true);
    let _ = win.show();
    let _ = win.set_focus();
    Ok(pin_id)
}

pub(crate) fn trigger_from_tray(app: &tauri::AppHandle, action: &str) {
    let handle = app.clone();
    let act = action.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let res = match act.as_str() {
            "screenshot" => start_capture_internal(&handle, "main".into(), "free".into(), 160).map(|_| ()),
            "pin-clipboard" => create_pin_from_clipboard(&handle).map(|_| ()),
            _ => Ok(()),
        };
        if let Err(err) = res {
            if let Some(w) = handle.get_webview_window("main") {
                let _ = w.show();
                let _ = w.set_focus();
                let _ = w.emit("screenshot-error", err);
            }
        }
    });
}

fn create_pin_from_clipboard(app: &tauri::AppHandle) -> std::result::Result<String, String> {
    match platform_read_clipboard()? {
        ClipboardPayload::Png(bytes) => {
            let (pw, ph) = read_png_dimensions(&bytes).unwrap_or((360, 240));
            let scale = app
                .primary_monitor()
                .ok()
                .flatten()
                .map(|m| m.scale_factor())
                .unwrap_or(2.0);
            let w = ((pw as f64) / scale).clamp(160.0, 900.0);
            let h = ((ph as f64) / scale).clamp(100.0, 700.0);
            let (cx, cy) = centered_position(app, w, h);
            spawn_pin_window(app, "image".into(), Some(bytes), None, cx, cy, w, h)
        }
        ClipboardPayload::Text(text) => {
            let lines = text.lines().count().clamp(2, 16) as f64;
            let w = 360.0;
            let h = (64.0 + lines * 24.0).clamp(120.0, 480.0);
            let (cx, cy) = centered_position(app, w, h);
            spawn_pin_window(app, "text".into(), None, Some(text), cx, cy, w, h)
        }
        ClipboardPayload::Empty => Err("剪贴板中没有可贴图的图片或文字".into()),
    }
}

fn centered_position(app: &tauri::AppHandle, w: f64, h: f64) -> (f64, f64) {
    if let Ok(Some(mon)) = app.primary_monitor() {
        let s = mon.scale_factor();
        let mw = (mon.size().width as f64) / s;
        let mh = (mon.size().height as f64) / s;
        let mx = (mon.position().x as f64) / s;
        let my = (mon.position().y as f64) / s;
        return (mx + (mw - w).max(0.0) / 2.0, my + (mh - h).max(0.0) / 2.0);
    }
    (120.0, 120.0)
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
) -> std::result::Result<(), String> {
    if !is_caller_label(window.label()) {
        return Err("当前窗口无权发起截图".into());
    }
    let caller = window.label().to_owned();
    let opts = args.unwrap_or_else(|| json!({}));
    let target_mode = opts
        .get("target")
        .and_then(Value::as_str)
        .unwrap_or("free")
        .to_owned();
    let delay_ms = opts.get("delayMs").and_then(Value::as_u64).unwrap_or(0);
    tauri::async_runtime::spawn_blocking(move || {
        start_capture_internal(&app, caller, target_mode, delay_ms).map(|_| ())
    })
    .await
    .map_err(|_| "截图任务被取消".to_owned())?
}

#[tauri::command]
pub fn screenshot_session(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    session_id: String,
    display_index: usize,
) -> std::result::Result<Value, String> {
    if !is_overlay_label(window.label()) {
        return Err("仅截图覆盖层可读取会话".into());
    }
    let perms = platform_permission_status();
    let state = app.state::<ScreenshotState>();
    let guard = state.0.lock().map_err(|_| "截图状态锁定".to_owned())?;
    let session = guard.active.as_ref().ok_or("截图会话已结束")?;
    if session.id != session_id {
        return Err("截图会话不匹配".into());
    }
    let d = session
        .displays
        .get(display_index)
        .ok_or("屏幕索引无效")?;
    Ok(json!({
        "sessionId": session.id,
        "displayIndex": d.index,
        "targetMode": session.target_mode,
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
    let (dx, dy, dw, dh, scale) = {
        let state = app.state::<ScreenshotState>();
        let guard = state.0.lock().map_err(|_| "截图状态锁定".to_owned())?;
        let Some(session) = guard.active.as_ref().filter(|s| s.id == session_id) else {
            return Ok(Value::Null);
        };
        let Some(d) = session.displays.get(display_index) else {
            return Ok(Value::Null);
        };
        (d.x, d.y, d.width, d.height, d.scale)
    };
    let gx = dx + x;
    let gy = dy + y;
    let hit = tauri::async_runtime::spawn_blocking(move || platform_hit_element(gx, gy, scale))
        .await
        .ok()
        .flatten();
    let Some(val) = hit else {
        return Ok(Value::Null);
    };
    let Some(rect) = clip_rect_to_display(
        val["x"].as_f64().unwrap_or(0.0),
        val["y"].as_f64().unwrap_or(0.0),
        val["width"].as_f64().unwrap_or(0.0),
        val["height"].as_f64().unwrap_or(0.0),
        dx,
        dy,
        dw,
        dh,
    ) else {
        return Ok(Value::Null);
    };
    Ok(json!({
        "x": rect.0,
        "y": rect.1,
        "width": rect.2,
        "height": rect.3,
        "role": val["role"].as_str().unwrap_or(""),
    }))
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
    let mut png = decode_png_base64(args["pngBase64"].as_str().ok_or("缺少图像数据")?)?;
    let sx = args["screenX"].as_f64().unwrap_or(100.0);
    let sy = args["screenY"].as_f64().unwrap_or(100.0);
    let sw = args["width"].as_f64().unwrap_or(320.0);
    let sh = args["height"].as_f64().unwrap_or(200.0);

    if !matches!(action.as_str(), "copy" | "save" | "pin" | "return" | "reference" | "note") {
        return Err("不支持的截图完成动作".into());
    }
    let (caller_label, target_mode, display_origin, bridge_return) = {
        let state = app.state::<ScreenshotState>();
        let mut guard = state.0.lock().map_err(|_| "截图状态锁定".to_owned())?;
        let session = guard.active.as_ref().ok_or("截图会话已过期")?;
        if session.id != session_id {
            return Err("截图会话不匹配".into());
        }
        let idx = args["displayIndex"].as_u64().unwrap_or(0) as usize;
        let origin = session
            .displays
            .get(idx)
            .map(|d| (d.x, d.y))
            .unwrap_or((0.0, 0.0));
        let session = guard.active.take().expect("session was matched");
        let bridge_return = action == "return" && session.caller_label.starts_with("bridge-");
        if bridge_return {
            guard.results.insert(session_id.clone(), (session.caller_label.clone(), std::mem::take(&mut png)));
        }
        (session.caller_label, session.target_mode, origin, bridge_return)
    };

    close_overlay_windows(&app, Some(&session_id));
    if bridge_return {
        focus_caller_window(&app, &caller_label);
        return Ok(json!({ "ok": true }));
    }
    if target_mode == "return" && action != "return" {
        if let Some(w) = app.get_webview_window(&caller_label) {
            let _ = w.emit("screenshot-cancelled", json!({ "sessionId": session_id }));
        }
    }

    match action.as_str() {
        "copy" => {
            tauri::async_runtime::spawn_blocking(move || platform_copy_png(&png))
                .await
                .map_err(|_| "写入剪贴板中断".to_owned())??;
            Ok(json!({ "ok": true }))
        }
        "save" => {
            let saved = tauri::async_runtime::spawn_blocking(move || -> std::result::Result<bool, String> {
                let name = format!("WAO截图-{}.png", chrono::Local::now().format("%Y%m%d-%H%M%S"));
                let Some(path) = rfd::FileDialog::new()
                    .set_file_name(&name)
                    .add_filter("PNG 图片", &["png"])
                    .save_file()
                else {
                    return Ok(false);
                };
                std::fs::write(path, png).map_err(|e| format!("保存图片失败: {e}"))?;
                Ok(true)
            })
            .await
            .map_err(|_| "保存对话框中断".to_owned())??;
            Ok(json!({ "ok": saved }))
        }
        "pin" => {
            let pin_id = spawn_pin_window(
                &app,
                "image".into(),
                Some(png),
                None,
                display_origin.0 + sx,
                display_origin.1 + sy,
                sw,
                sh,
            )?;
            Ok(json!({ "ok": true, "pinId": pin_id }))
        }
        "return" | "reference" | "note" => {
            let result_id = random().map_err(|e| e.to_string())?[..16].to_owned();
            let target_label = if action == "return" { caller_label } else { "main".to_owned() };
            if let Some(target_win) = focus_caller_window(&app, &target_label) {
                let state = app.state::<ScreenshotState>();
                let mut guard = state.0.lock().map_err(|_| "截图结果锁定".to_owned())?;
                guard.results.insert(result_id.clone(), (target_win.label().to_owned(), png));
                drop(guard);
                let _ = target_win.emit(
                    "screenshot-result",
                    json!({
                        "resultId": result_id,
                        "action": action,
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
        if guard.active.as_ref().is_some_and(|s| s.id == session_id) {
            guard.active.take().map(|s| s.caller_label)
        } else {
            None
        }
    };
    if let Some(caller_label) = caller {
        close_overlay_windows(&app, Some(&session_id));
        if caller_label.starts_with("bridge-") {
            focus_caller_window(&app, &caller_label);
        }
        if let Some(w) = app.get_webview_window(&caller_label) {
            let _ = w.emit("screenshot-cancelled", json!({ "sessionId": session_id }));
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
    if !is_pin_label(window.label()) {
        return Err("仅贴图窗口可读取贴图信息".into());
    }
    let state = app.state::<ScreenshotState>();
    let guard = state.0.lock().map_err(|_| "贴图状态锁定".to_owned())?;
    let p = guard.pins.get(&pin_id).ok_or("贴图不存在")?;
    Ok(json!({
        "pinId": p.id,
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
    let action = args["action"].as_str().ok_or("缺少贴图动作")?.to_owned();
    match action.as_str() {
        "copy" => {
            let (png, text) = {
                let state = app.state::<ScreenshotState>();
                let guard = state.0.lock().map_err(|_| "贴图状态锁定".to_owned())?;
                let p = guard.pins.get(&pin_id).ok_or("贴图不存在")?;
                (p.png.clone(), p.text.clone())
            };
            tauri::async_runtime::spawn_blocking(move || {
                if let Some(bytes) = png {
                    platform_copy_png(&bytes)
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
            let saved = tauri::async_runtime::spawn_blocking(move || -> std::result::Result<bool, String> {
                let name = format!("WAO贴图-{}.png", chrono::Local::now().format("%Y%m%d-%H%M%S"));
                let Some(path) = rfd::FileDialog::new()
                    .set_file_name(&name)
                    .add_filter("PNG 图片", &["png"])
                    .save_file()
                else {
                    return Ok(false);
                };
                std::fs::write(path, png).map_err(|e| format!("保存图片失败: {e}"))?;
                Ok(true)
            })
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
        "send-reference" | "send-note" => {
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
                guard.results.insert(result_id.clone(), ("main".into(), png));
            }
            let target = if action == "send-reference" { "reference" } else { "note" };
            if let Some(main_win) = focus_caller_window(&app, "main") {
                let _ = main_win.emit(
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
        "set-always-on-top" => {
            let enabled = args["enabled"].as_bool().unwrap_or(true);
            let all_spaces = {
                let state = app.state::<ScreenshotState>();
                let mut guard = state.0.lock().map_err(|_| "贴图状态锁定".to_owned())?;
                let p = guard.pins.get_mut(&pin_id).ok_or("贴图不存在")?;
                p.always_on_top = enabled;
                p.all_spaces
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
                p.always_on_top
            };
            configure_pin_native(&window, enabled, always_on_top);
            Ok(json!({ "allSpaces": enabled }))
        }
        "close" => {
            if let Ok(mut guard) = app.state::<ScreenshotState>().0.lock() {
                guard.pins.remove(&pin_id);
            }
            let _ = window.destroy();
            Ok(json!({ "ok": true }))
        }
        _ => Err("不支持的贴图操作".into()),
    }
}

#[tauri::command]
pub fn screenshot_permission_status(window: tauri::WebviewWindow) -> std::result::Result<Value, String> {
    if !is_caller_label(window.label()) && !is_overlay_label(window.label()) {
        return Err("无权读取权限状态".into());
    }
    Ok(platform_permission_status())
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
        let clipped = clip_rect_to_display(-200.0, 100.0, 500.0, 400.0, -1920.0, 0.0, 1920.0, 1080.0)
            .expect("should intersect left display");
        assert_eq!(clipped, (1720.0, 100.0, 200.0, 400.0));

        // 右侧主屏 [0, 0, 1440, 900]
        let clipped_main = clip_rect_to_display(-200.0, 100.0, 500.0, 400.0, 0.0, 0.0, 1440.0, 900.0)
            .expect("should intersect main display");
        assert_eq!(clipped_main, (0.0, 100.0, 300.0, 400.0));

        // 过小或完全脱离屏幕被忽略
        assert!(clip_rect_to_display(-2000.0, 100.0, 50.0, 50.0, 0.0, 0.0, 1440.0, 900.0).is_none());
        assert!(clip_rect_to_display(10.0, 10.0, 3.0, 3.0, 0.0, 0.0, 1440.0, 900.0).is_none());
    }

    #[test]
    fn protocol_readers_return_stored_png_and_ignore_unknown_ids() {
        let state = ScreenshotState::default();
        {
            let mut guard = state.0.lock().unwrap();
            guard.active = Some(ActiveSession {
                id: "sess1".into(),
                target_mode: "free".into(),
                caller_label: "main".into(),
                displays: vec![DisplayCapture {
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
                },
            );
        }
        assert_eq!(serve_capture_png(&state, "sess1", 0), Some(vec![137, 80, 78, 71]));
        assert_eq!(serve_capture_png(&state, "other", 0), None);
        assert_eq!(serve_capture_png(&state, "sess1", 2), None);
        assert_eq!(serve_pin_png(&state, "pin1"), Some(vec![1, 2, 3, 4]));
        assert_eq!(serve_pin_png(&state, "missing"), None);
    }

    #[test]
    fn screenshot_result_can_only_be_consumed_once_by_its_caller() {
        let mut state = Inner::default();
        state.results.insert("key".into(), ("bridge-chat-a".into(), vec![1, 2]));
        assert_eq!(state.take_result("main", "key"), None);
        assert_eq!(state.take_result("bridge-chat-b", "key"), None);
        assert_eq!(state.take_result("bridge-chat-a", "key"), Some(vec![1, 2]));
        assert_eq!(state.take_result("bridge-chat-a", "key"), None);
    }

    #[test]
    fn png_header_dimensions_and_base64_decode_work() {
        let mut hdr = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, b'I', b'H', b'D', b'R'];
        hdr.extend_from_slice(&1920u32.to_be_bytes());
        hdr.extend_from_slice(&1080u32.to_be_bytes());
        assert_eq!(read_png_dimensions(&hdr), Some((1920, 1080)));
        assert_eq!(read_png_dimensions(b"not-a-png"), None);

        let b64 = format!("data:image/png;base64,{}", STANDARD.encode(&hdr));
        assert_eq!(decode_png_base64(&b64).unwrap(), hdr);
        assert!(decode_png_base64("").is_err());
    }
}
