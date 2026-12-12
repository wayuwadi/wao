//! Region capture is bound to the originating overlay, display and active session.
use super::ScreenshotState;
use serde_json::Value;
use std::sync::{Arc, Mutex};
use tauri::Manager;

pub(super) struct Capture {
    index: usize,
    handle: Arc<Mutex<Native>>,
}

#[cfg(target_os = "macos")]
extern "C" {
    fn wao_region_open(
        window: *mut std::ffi::c_void,
        dx: f64,
        dy: f64,
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        scale: f64,
        gif: i32,
        cursor: i32,
    ) -> usize;
    fn wao_region_read(handle: usize, finish: i32, bytes: *mut *mut u8, size: *mut usize) -> i32;
    fn wao_region_release(handle: usize);
    fn wao_copy_gif(bytes: *const u8, size: usize) -> i32;
}

// Opaque retained Objective-C object, serialized by the capture mutex. AppKit
// window operations run on the main queue, including destruction on lock.
struct Native(usize);
impl Drop for Native {
    fn drop(&mut self) {
        #[cfg(target_os = "macos")]
        unsafe {
            wao_region_release(self.0);
        }
    }
}

pub(super) fn initial_mode(mode: &str) -> Option<String> {
    matches!(mode, "scroll" | "gif" | "ocr").then(|| mode.to_owned())
}

pub(crate) fn is_gif(data: &[u8]) -> bool {
    data.starts_with(b"GIF89a") || data.starts_with(b"GIF87a")
}

pub(super) fn copy_gif(data: &[u8]) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    if unsafe { wao_copy_gif(data.as_ptr(), data.len()) } == 1 {
        return Ok(());
    }
    Err("复制动图失败，请保存到本地".into())
}

fn rect(args: &Value, width: f64, height: f64) -> Result<[f64; 4], String> {
    let value = |key: &str| {
        args["rect"][key]
            .as_f64()
            .filter(|v| v.is_finite())
            .ok_or("缺少选区坐标")
    };
    let (x, y, w, h) = (value("x")?, value("y")?, value("width")?, value("height")?);
    if x < 0. || y < 0. || w < 32. || h < 32. || x + w > width + 0.001 || y + h > height + 0.001 {
        return Err("请在当前屏幕内选择至少 32 × 32 的区域".into());
    }
    Ok([x, y, w, h])
}

#[cfg(target_os = "macos")]
fn run(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    args: Value,
) -> Result<Vec<u8>, String> {
    let id = args["sessionId"].as_str().ok_or("缺少会话")?;
    let index = args["displayIndex"].as_u64().ok_or("缺少屏幕编号")? as usize;
    let action = args["action"].as_str().ok_or("缺少操作")?;
    if window.label() != format!("screenshot-overlay-{id}-{index}") {
        return Err("仅当前选区可以采集".into());
    }
    let state = app.state::<ScreenshotState>();
    let expired = "截图会话已结束";
    if action == "begin" {
        let (dx, dy, scale, [x, y, w, h]) = {
            let guard = state.0.lock().map_err(|_| expired)?;
            let session = guard
                .active
                .as_ref()
                .filter(|s| s.id == id)
                .ok_or(expired)?;
            if guard.saving.is_some() || session.region.is_some() {
                return Err("当前已在采集".into());
            }
            let d = session.displays.get(index).ok_or(expired)?;
            (d.x, d.y, d.scale, rect(&args, d.width, d.height)?)
        };
        let gif = match args["mode"].as_str() {
            Some("gif") => true,
            Some("scroll") => false,
            _ => return Err("无效模式".into()),
        };
        let win = window.ns_window().map_err(|_| expired)?;
        let raw = unsafe {
            wao_region_open(
                win,
                dx,
                dy,
                x,
                y,
                w,
                h,
                scale,
                gif as i32,
                (args["cursor"] == true) as i32,
            )
        };
        if raw == 0 {
            return Err(
                "无法开始采集，请检查录屏权限、显示器连接和 macOS 版本（需 14 或更高）".into(),
            );
        }
        let capture = Capture {
            index,
            handle: Arc::new(Mutex::new(Native(raw))),
        };
        {
            let mut guard = state.0.lock().map_err(|_| expired)?;
            let session = guard
                .active
                .as_mut()
                .filter(|s| s.id == id && s.region.is_none())
                .ok_or(expired)?;
            session.region = Some(capture);
        }
        for (label, other) in app.webview_windows() {
            if label != window.label() && label.starts_with(&format!("screenshot-overlay-{id}-")) {
                let _ = other.hide();
            }
        }
        return Ok(vec![]);
    }
    let handle = {
        let guard = state.0.lock().map_err(|_| expired)?;
        guard
            .active
            .as_ref()
            .filter(|s| s.id == id)
            .and_then(|s| s.region.as_ref())
            .filter(|c| c.index == index)
            .map(|c| Arc::clone(&c.handle))
            .ok_or(expired)?
    };
    let mut result = vec![];
    let mut error = None;
    match action {
        "frame" | "finish" => {
            let native = handle.lock().map_err(|_| expired)?;
            let (mut bytes, mut len) = (std::ptr::null_mut(), 0usize);
            let status = unsafe {
                wao_region_read(native.0, (action == "finish") as i32, &mut bytes, &mut len)
            };
            if !bytes.is_null() {
                unsafe {
                    result = std::slice::from_raw_parts(bytes, len).to_vec();
                    libc::free(bytes.cast());
                }
            }
            match status {
                1 => {}
                2 => result.push(1),
                -2 => error = Some("录屏权限已关闭"),
                -3 => error = Some("动图过大或编码失败，请缩小选区或缩短录制"),
                _ => error = Some("无法读取画面，请确认屏幕仍连接后重试"),
            }
        }
        "discard" => {}
        _ => return Err("未知采集操作".into()),
    }
    {
        let mut guard = state.0.lock().map_err(|_| expired)?;
        let session = guard
            .active
            .as_mut()
            .filter(|s| {
                s.id == id
                    && s.region
                        .as_ref()
                        .is_some_and(|c| Arc::ptr_eq(&handle, &c.handle))
            })
            .ok_or(expired)?;
        if action != "frame" {
            session.region = None;
        }
    }
    if let Some(err) = error {
        return Err(err.into());
    }
    Ok(result)
}

#[tauri::command]
pub async fn screenshot_region(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    args: Value,
) -> Result<tauri::ipc::Response, String> {
    #[cfg(target_os = "macos")]
    {
        let bytes = tauri::async_runtime::spawn_blocking(move || run(app, window, args))
            .await
            .map_err(|_| "采集意外中断")??;
        Ok(tauri::ipc::Response::new(bytes))
    }
    #[cfg(not(target_os = "macos"))]
    Err("仅支持 Mac".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn crop_is_bounded_by_selected_display() {
        let mut a = json!({"rect":{"x":20,"y":10,"width":180,"height":70}});
        assert!(rect(&a, 200., 80.).is_ok());
        a["rect"]["x"] = json!(21);
        assert!(rect(&a, 200., 80.).is_err());
        a["rect"]["x"] = json!(-1);
        assert!(rect(&a, 200., 80.).is_err());
        assert!(rect(&Value::Null, 200., 80.).is_err());
    }
    #[test]
    fn chat_media_keeps_format_and_destination() {
        assert_eq!(initial_mode("gif").as_deref(), Some("gif"));
        assert_eq!(initial_mode("scroll").as_deref(), Some("scroll"));
        assert!(initial_mode("unsupported").is_none());
        assert!(is_gif(b"GIF89a"));
        assert!(!is_gif(b"\x89PNG"));
    }
}
