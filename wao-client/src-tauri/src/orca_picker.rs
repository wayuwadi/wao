use serde_json::{json, Value};
use tauri::{Emitter, Manager};

use super::Result;

pub(super) const PREFIX: &str = "orca-picker-";
const LABEL: &str = "orca-picker-main";

#[cfg(target_os = "macos")]
fn panel(window: &tauri::WebviewWindow, action: &'static str) -> Result<()> {
    window.with_webview(move |view| {
        extern "C" {
            fn wao_orca_picker_panel(view: *mut std::ffi::c_void, action: *const libc::c_char);
        }
        let name = std::ffi::CString::new(action).unwrap();
        unsafe { wao_orca_picker_panel(view.inner(), name.as_ptr()) }
    })?;
    Ok(())
}

pub(super) fn hide(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window(LABEL) {
        #[cfg(target_os = "macos")]
        let _ = panel(&window, "hide");
    }
}

pub(super) fn clear(app: &tauri::AppHandle) {
    for (label, window) in app.webview_windows() {
        if label.starts_with(PREFIX) {
            #[cfg(target_os = "macos")]
            let _ = panel(&window, "dispose");
            let _ = window.destroy();
        }
    }
}

#[cfg(target_os = "macos")]
pub(super) fn show(app: &tauri::AppHandle) -> Result<()> {
    if let Some(window) = app.get_webview_window(LABEL) {
        let snap = super::orca_monitor::cached_snapshot(app);
        let _ = window.emit("orca-needs-you-updated", &snap);
        return panel(&window, "show");
    }
    let _window = tauri::WebviewWindowBuilder::new(
        app,
        LABEL,
        tauri::WebviewUrl::App("index.html?orcaPickerWindow=1".into()),
    )
    .title("Orca 待我决定")
    .inner_size(560., 440.)
    .visible(false)
    .focused(false)
    .skip_taskbar(true)
    .disable_drag_drop_handler()
    .build()?;
    Ok(())
}

#[tauri::command]
pub(super) fn orca_picker_control(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    action: String,
    args: Option<Value>,
) -> std::result::Result<Value, String> {
    if !window.label().starts_with(PREFIX) {
        return Err("仅限 Orca 选择器窗口".into());
    }
    #[cfg(target_os = "macos")]
    {
        match action.as_str() {
            "ready" => {
                panel(&window, "ready").map_err(|e| e.to_string())?;
                Ok(json!(true))
            }
            "hide" => {
                panel(&window, "hide").map_err(|e| e.to_string())?;
                Ok(json!(true))
            }
            "snapshot" => {
                let snap = super::orca_monitor::cached_snapshot(&app);
                serde_json::to_value(snap).map_err(|e| e.to_string())
            }
            "refresh" => {
                let home = app.path().home_dir().map_err(|e| e.to_string())?;
                super::orca_monitor::snapshot(&app, &home, &json!({ "forceRefresh": true }))
                    .map_err(|e| e.to_string())
            }
            "open" => {
                let payload = args.unwrap_or(Value::Null);
                let bot_id = payload["botId"].as_str().unwrap_or("").trim();
                let bot_item = payload["botItem"].as_u64();
                if bot_item.is_none() {
                    return Err("Orca 待决定编号无效".into());
                }
                super::orca_bridge::open_bot_item(&app, bot_id, bot_item)
                    .map_err(|e| e.to_string())?;
                let _ = panel(&window, "hide");
                Ok(json!(true))
            }
            _ => Err("无效的选择器操作".into()),
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, action, args);
        Err("仅支持 macOS".into())
    }
}
