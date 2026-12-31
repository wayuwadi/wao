//! Region capture is bound to the originating overlay, display and active session.
use super::ScreenshotState;
use serde_json::Value;
use std::sync::{Arc, Mutex};
use tauri::Manager;

#[repr(C)]
struct Display {
    id: u32,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    scale: f64,
}

pub(super) struct HiddenWindows {
    pub(super) index: usize,
    labels: Vec<String>,
}

#[cfg(target_os = "macos")]
fn check_layout(layout: &[Display]) -> Result<(), String> {
    if unsafe { wao_layout_matches(layout.as_ptr(), layout.len()) } == 1 {
        Ok(())
    } else {
        Err("显示器布局已变化，采集已暂停。请退出截图后重新框选".into())
    }
}

pub(super) struct Capture {
    index: usize,
    handle: Arc<Mutex<Native>>,
}

#[cfg(target_os = "macos")]
extern "C" {
    fn wao_layout_matches(displays: *const Display, count: usize) -> i32;
    fn wao_region_open(
        window: *mut std::ffi::c_void,
        display_id: u32,
        dx: f64,
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        scale: f64,
        format: i32,
        cursor: i32,
        max_edge: i32,
        speed: f64,
        horizontal: i32,
    ) -> usize;
    fn wao_region_scroll(handle: usize, alternate: i32, step_override: i32) -> i32;
    fn wao_region_read(handle: usize, finish: i32, bytes: *mut *mut u8, size: *mut usize) -> i32;
    fn wao_region_release(handle: usize, restore: i32);
    fn wao_copy_gif(bytes: *const u8, size: usize) -> i32;
}

// Opaque retained Objective-C object, serialized by the capture mutex. AppKit
// window operations run on the main queue, including destruction on lock.
struct Native(usize, bool);
impl Drop for Native {
    fn drop(&mut self) {
        #[cfg(target_os = "macos")]
        unsafe {
            wao_region_release(self.0, self.1 as i32);
        }
    }
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const MIN_SCROLL_STEP: i32 = 12;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const MAX_SCROLL_STEP: i32 = 240;

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn deserialize_optional_scroll_step<'de, D>(deserializer: D) -> Result<Option<i32>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    struct ScrollStepVisitor;

    impl<'de> serde::de::Visitor<'de> for ScrollStepVisitor {
        type Value = Option<i32>;

        fn expecting(&self, formatter: &mut std::fmt::Formatter) -> std::fmt::Result {
            formatter.write_str("optional finite number for scrollStep")
        }

        fn visit_none<E>(self) -> Result<Self::Value, E> {
            Ok(None)
        }

        fn visit_unit<E>(self) -> Result<Self::Value, E> {
            Ok(None)
        }

        fn visit_i64<E>(self, value: i64) -> Result<Self::Value, E> {
            Ok(Some(value.clamp(i32::MIN as i64, i32::MAX as i64) as i32))
        }

        fn visit_u64<E>(self, value: u64) -> Result<Self::Value, E> {
            Ok(Some(value.min(i32::MAX as u64) as i32))
        }

        fn visit_f64<E>(self, value: f64) -> Result<Self::Value, E> {
            if !value.is_finite() {
                return Ok(None);
            }
            if value > 0.0 && value < 1.0 {
                return Ok(Some(1));
            }
            Ok(Some(value.round().clamp(i32::MIN as f64, i32::MAX as f64) as i32))
        }
    }

    deserializer.deserialize_any(ScrollStepVisitor)
}

#[derive(Debug, Default, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
struct RegionRequest {
    #[serde(default, alias = "alternate_scroll")]
    alternate_scroll: Option<bool>,
    #[serde(
        default,
        alias = "scroll_step",
        deserialize_with = "deserialize_optional_scroll_step"
    )]
    scroll_step: Option<i32>,
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn clamp_scroll_step(step: Option<i32>) -> i32 {
    match step {
        Some(v) if v > 0 => v.clamp(MIN_SCROLL_STEP, MAX_SCROLL_STEP),
        _ => 0,
    }
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn resolve_scroll_args(args: &Value) -> (i32, i32) {
    match serde_json::from_value::<RegionRequest>(args.clone()) {
        Ok(req) => (
            req.alternate_scroll.unwrap_or(false) as i32,
            clamp_scroll_step(req.scroll_step),
        ),
        Err(_) => ((args["alternateScroll"] == true) as i32, 0),
    }
}

pub(super) fn initial_mode(mode: &str) -> Option<String> {
    matches!(
        mode,
        "scroll" | "gif" | "ocr" | "active" | "last" | "history" | "size"
    )
    .then(|| mode.to_owned())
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
    if action == "back" {
        return restore_windows(&app, &window, id, index);
    }
    let layout = {
        let guard = state.0.lock().map_err(|_| expired)?;
        let session = guard
            .active
            .as_ref()
            .filter(|s| s.id == id)
            .ok_or(expired)?;
        session
            .displays
            .iter()
            .map(|d| Display {
                id: d.display_id,
                x: d.x,
                y: d.y,
                width: d.width,
                height: d.height,
                scale: d.scale,
            })
            .collect::<Vec<_>>()
    };
    if action == "begin" {
        check_layout(&layout)?;
        let (display_id, dx, scale, [x, y, w, h]) = {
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
            (d.display_id, d.x, d.scale, rect(&args, d.width, d.height)?)
        };
        let format = match args["mode"].as_str() {
            Some("gif") => 1,
            Some("mp4") => 2,
            Some("scroll") => 0,
            _ => return Err("无效模式".into()),
        };
        let win = window.ns_window().map_err(|_| expired)?;
        let raw = unsafe {
            wao_region_open(
                win,
                display_id,
                dx,
                x,
                y,
                w,
                h,
                scale,
                format,
                (args["cursor"] == true) as i32,
                args["maxEdge"]
                    .as_i64()
                    .unwrap_or(960)
                    .clamp(480, if format == 2 { 1920 } else { 1280 }) as i32,
                args["speed"].as_f64().unwrap_or(1.).clamp(0.5, 2.),
                (args["axis"] == "horizontal") as i32,
            )
        };
        if raw == 0 {
            return Err(
                "无法开始采集，请检查录屏权限、显示器连接和 macOS 版本（需 14 或更高）".into(),
            );
        }
        let capture = Capture {
            index,
            handle: Arc::new(Mutex::new(Native(raw, false))),
        };
        let others: Vec<_> = app
            .webview_windows()
            .into_iter()
            .filter(|(label, other)| {
                label != window.label()
                    && label.starts_with(&format!("screenshot-overlay-{id}-"))
                    && super::overlay_visible(other, false)
            })
            .collect();
        {
            let mut guard = state.0.lock().map_err(|_| expired)?;
            let session = guard
                .active
                .as_mut()
                .filter(|s| s.id == id && s.region.is_none())
                .ok_or(expired)?;
            session.region_windows.get_or_insert_with(|| HiddenWindows {
                index,
                labels: others.iter().map(|(label, _)| label.clone()).collect(),
            });
            session.region = Some(capture);
        }
        for (_, other) in others {
            super::hide_overlay(&other);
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
        "scroll" => {
            check_layout(&layout)?;
            let native = handle.lock().map_err(|_| expired)?;
            let (alternate, step_override) = resolve_scroll_args(&args);
            match unsafe { wao_region_scroll(native.0, alternate, step_override) } {
                1 => {}
                -1 => return Err("自动滚动需要辅助功能权限".into()),
                -2 => return Err("未找到选区中心窗口，请手动滚动".into()),
                -3 => return Err("选区中心不在正文内，请手动滚动".into()),
                _ => return Err("目标窗口变化，请重新框选".into()),
            }
        }
        "frame" | "finish" => {
            check_layout(&layout)?;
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
            drop(native);
            check_layout(&layout)?;
            match status {
                1 => {}
                2 => result.push(1),
                -2 => error = Some("录屏权限已关闭"),
                -3 => error = Some("录制过大或编码失败，请缩小选区或缩短录制"),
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
        if matches!(action, "finish" | "discard") {
            handle.lock().map_err(|_| expired)?.1 = true;
            session.region = None;
        }
    }
    drop(handle);
    if action == "discard" || (action == "finish" && error.is_some()) {
        restore_windows(&app, &window, id, index)?;
    }
    if let Some(err) = error {
        return Err(err.into());
    }
    Ok(result)
}

fn take_hidden(
    session: Option<&mut super::ActiveSession>,
    id: &str,
    index: usize,
) -> Option<HiddenWindows> {
    let session = session.filter(|s| s.id == id && s.region.is_none())?;
    session
        .region_windows
        .as_ref()
        .filter(|w| w.index == index)?;
    session.region_windows.take()
}

// A successful finish still owns its preview. Restore peers only on failure
// or explicit return to selection, never from Drop during cancellation/lock.
#[cfg(target_os = "macos")]
fn restore_windows(
    app: &tauri::AppHandle,
    window: &tauri::WebviewWindow,
    id: &str,
    index: usize,
) -> Result<Vec<u8>, String> {
    let app = app.clone();
    let window = window.clone();
    let id = id.to_owned();
    let main = app.clone();
    app.run_on_main_thread(move || {
        let state = main.state::<ScreenshotState>();
        let hidden = {
            let Ok(mut guard) = state.0.lock() else {
                return;
            };
            take_hidden(guard.active.as_mut(), &id, index)
        };
        if let Some(hidden) = hidden {
            for label in hidden.labels {
                if let Some(peer) = main.get_webview_window(&label) {
                    super::show_overlay(&peer);
                }
            }
            super::focus_overlay(&window);
        }
    })
    .map_err(|_| "无法恢复截图窗口")?;
    Ok(vec![])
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
    fn only_original_owner_can_restore_its_hidden_peers_once() {
        let mut session = super::super::ActiveSession {
            id: "current".into(),
            caller_label: "main".into(),
            target_mode: "free".into(),
            region: None,
            delivery: None,
            initial_mode: None,
            displays: vec![],
            region_windows: Some(HiddenWindows {
                index: 1,
                labels: vec!["original-peer".into()],
            }),
        };
        assert!(take_hidden(None, "current", 1).is_none()); // cancelled or locked
        assert!(take_hidden(Some(&mut session), "old", 1).is_none());
        assert!(take_hidden(Some(&mut session), "current", 0).is_none());
        assert_eq!(
            take_hidden(Some(&mut session), "current", 1)
                .unwrap()
                .labels,
            vec!["original-peer"]
        );
        assert!(take_hidden(Some(&mut session), "current", 1).is_none());
    }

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

    #[test]
    fn scroll_step_clamping_rules() {
        assert_eq!(clamp_scroll_step(None), 0);
        assert_eq!(clamp_scroll_step(Some(0)), 0);
        assert_eq!(clamp_scroll_step(Some(-1)), 0);
        assert_eq!(clamp_scroll_step(Some(-240)), 0);
        assert_eq!(clamp_scroll_step(Some(i32::MIN)), 0);
        for v in 1..12 {
            assert_eq!(clamp_scroll_step(Some(v)), 12, "value {v} should clamp up to 12");
        }
        for v in 12..=240 {
            assert_eq!(clamp_scroll_step(Some(v)), v, "value {v} should pass through");
        }
        for v in [241, 242, 500, i32::MAX] {
            assert_eq!(clamp_scroll_step(Some(v)), 240, "value {v} should clamp down to 240");
        }
    }

    #[test]
    fn region_request_deserializes_scroll_step_variants() {
        let omitted: RegionRequest = serde_json::from_value(json!({"action": "scroll"})).unwrap();
        assert_eq!(omitted.scroll_step, None);
        assert_eq!(resolve_scroll_args(&json!({"action": "scroll"})), (0, 0));

        let null_val: RegionRequest =
            serde_json::from_value(json!({"action": "scroll", "scrollStep": null})).unwrap();
        assert_eq!(null_val.scroll_step, None);
        assert_eq!(
            resolve_scroll_args(&json!({"action": "scroll", "scrollStep": null})),
            (0, 0)
        );

        let camel: RegionRequest = serde_json::from_value(json!({
            "action": "scroll",
            "alternateScroll": true,
            "scrollStep": 128
        }))
        .unwrap();
        assert_eq!(camel.alternate_scroll, Some(true));
        assert_eq!(camel.scroll_step, Some(128));
        assert_eq!(
            resolve_scroll_args(&json!({"alternateScroll": true, "scrollStep": 128})),
            (1, 128)
        );

        let snake: RegionRequest = serde_json::from_value(json!({
            "action": "scroll",
            "alternate_scroll": true,
            "scroll_step": 96
        }))
        .unwrap();
        assert_eq!(snake.alternate_scroll, Some(true));
        assert_eq!(snake.scroll_step, Some(96));
        assert_eq!(
            resolve_scroll_args(&json!({"alternate_scroll": true, "scroll_step": 96})),
            (1, 96)
        );

        assert_eq!(resolve_scroll_args(&json!({"scrollStep": 0})), (0, 0));
        assert_eq!(resolve_scroll_args(&json!({"scrollStep": -40})), (0, 0));
        assert_eq!(resolve_scroll_args(&json!({"scrollStep": 1})), (0, 12));
        assert_eq!(resolve_scroll_args(&json!({"scrollStep": 11})), (0, 12));
        assert_eq!(resolve_scroll_args(&json!({"scrollStep": 12})), (0, 12));
        assert_eq!(resolve_scroll_args(&json!({"scrollStep": 240})), (0, 240));
        assert_eq!(resolve_scroll_args(&json!({"scrollStep": 241})), (0, 240));

        assert_eq!(resolve_scroll_args(&json!({"scrollStep": 84.6})), (0, 85));
        assert_eq!(resolve_scroll_args(&json!({"scrollStep": 0.4})), (0, 12));
        assert_eq!(resolve_scroll_args(&json!({"scrollStep": -0.4})), (0, 0));
        assert_eq!(resolve_scroll_args(&json!({"scrollStep": 5_000_000_000u64})), (0, 240));

        let full_payload = json!({
            "action": "scroll",
            "sessionId": "s1",
            "displayIndex": 0,
            "mode": "scroll",
            "alternateScroll": false,
            "scrollStep": 180,
            "axis": "vertical",
            "maxEdge": 960,
            "speed": 1,
            "rect": {"x": 10, "y": 20, "width": 400, "height": 500},
            "cursor": false
        });
        assert_eq!(resolve_scroll_args(&full_payload), (0, 180));

        assert!(serde_json::from_value::<RegionRequest>(json!({"scrollStep": "abc"})).is_err());
        assert_eq!(
            resolve_scroll_args(&json!({"alternateScroll": true, "scrollStep": "abc"})),
            (1, 0)
        );
    }
}
