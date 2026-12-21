use super::*;

const PREFIX: &str = "drawing-";

pub(super) fn clear(app: &tauri::AppHandle) {
    for (label, window) in app.webview_windows() {
        if label.starts_with(PREFIX) {
            let _ = window.destroy();
        }
    }
}

fn label_for(profile: &str, token: &str) -> Result<String> {
    if token.len() != 36 || !token.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
        return Err("草图窗口编号无效".into());
    }
    Ok(format!("{PREFIX}{}-{token}", hash(profile.as_bytes())))
}

#[cfg(any(target_os = "macos", test))]
fn download_url_allowed(url: &tauri::Url) -> bool {
    if url.scheme() == "data" {
        return true;
    }
    if url.scheme() == "blob" {
        let Ok(inner) = tauri::Url::parse(url.path()) else {
            return false;
        };
        return match inner.scheme() {
            "tauri" | "wao" => inner.host_str() == Some("localhost"),
            "https" => true,
            "http" => cfg!(debug_assertions) && matches!(inner.host_str(), Some("localhost" | "127.0.0.1")),
            _ => false,
        };
    }
    matches!(url.scheme(), "https" | "tauri")
        || (cfg!(debug_assertions) && url.scheme() == "http" && matches!(url.host_str(), Some("localhost" | "127.0.0.1")))
}

#[cfg(any(target_os = "macos", test))]
fn download_path(directory: &Path, suggested: &Path) -> PathBuf {
    let name = suggested
        .file_name()
        .unwrap_or_else(|| std::ffi::OsStr::new("WAO-drawing.excalidraw"));
    let mut path = directory.join(name);
    let stem = path
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    let extension = path
        .extension()
        .map(|value| format!(".{}", value.to_string_lossy()))
        .unwrap_or_default();
    let mut number = 1;
    while path.symlink_metadata().is_ok() {
        path = directory.join(format!("{stem} ({number}){extension}"));
        number += 1;
    }
    path
}

#[cfg(target_os = "macos")]
fn handle_download(app: &tauri::AppHandle, event: tauri::webview::DownloadEvent<'_>) -> bool {
    use tauri::webview::DownloadEvent;
    match event {
        DownloadEvent::Requested { url, destination } => {
            if !download_url_allowed(&url) {
                return false;
            }
            let Ok(directory) = app.path().download_dir() else {
                return false;
            };
            if fs::create_dir_all(&directory).is_err() {
                return false;
            }
            *destination = download_path(&directory, destination);
            true
        }
        DownloadEvent::Finished { success, .. } => success,
        _ => false,
    }
}

#[cfg_attr(not(test), allow(dead_code))]
fn should_hide_on_toggle(visible: bool, minimized: bool, focused: bool) -> bool {
    visible && !minimized && focused
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn is_valid_operation(operation: &str) -> bool {
    matches!(operation, "open" | "show" | "hide" | "toggle" | "close" | "set_floating")
}

#[cfg(target_os = "macos")]
fn set_window_floating(window: &tauri::WebviewWindow, floating: bool) -> Result<()> {
    window.with_webview(move |view| {
        extern "C" {
            fn wao_set_drawing_window_floating(view: *mut std::ffi::c_void, floating: i32);
        }
        unsafe { wao_set_drawing_window_floating(view.inner(), i32::from(floating)) }
    })?;
    Ok(())
}

#[cfg(target_os = "macos")]
fn present_window(window: &tauri::WebviewWindow) -> Result<()> {
    window.with_webview(|view| {
        extern "C" {
            fn wao_present_drawing_window(view: *mut std::ffi::c_void);
        }
        unsafe { wao_present_drawing_window(view.inner()) }
    })?;
    Ok(())
}

#[cfg(target_os = "macos")]
fn hide_window(app: &tauri::AppHandle, window: &tauri::WebviewWindow) -> Result<()> {
    let has_other_visible = i32::from(has_other_visible_wao_windows(app, window.label()));
    run_with_webview_sync(window, move |view| {
        extern "C" {
            fn wao_hide_drawing_window(view: *mut std::ffi::c_void, has_other_visible_windows: i32);
        }
        unsafe { wao_hide_drawing_window(view, has_other_visible) }
    })?;
    Ok(())
}

// Only the unlocked main window may create, raise or retire its editor.
// The WebView receives no vault commands or general network capability.
#[cfg(target_os = "macos")]
pub(super) fn control(app: &tauri::AppHandle, profile: &str, args: &Value) -> Result<()> {
    static OPENING: Mutex<()> = Mutex::new(());
    let _opening = OPENING.lock().map_err(|_| "请重试打开草图窗口")?;
    let unlocked = || {
        app.state::<State>()
            .http_session()
            .is_some_and(|session| session.profile == profile)
    };
    let label = label_for(profile, text(args, "token")?)?;
    if !unlocked() {
        return Err("工作区已切换".into());
    }
    let existing = app.get_webview_window(&label);
    let operation = text(args, "operation")?;
    let floating = args.get("floating").and_then(Value::as_bool);
    if !is_valid_operation(operation) {
        return Err("无效的草图窗口操作".into());
    }
    match operation {
        "open" => {
            if app
                .webview_windows()
                .keys()
                .any(|key| key.starts_with(PREFIX))
            {
                return Err("草图已在独立窗口打开".into());
            }
            let window = tauri::WebviewWindowBuilder::new(
                app,
                label,
                tauri::WebviewUrl::App("index.html?drawingWindow=1".into()),
            )
            .title("WAO · 草图")
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            .traffic_light_position(tauri::LogicalPosition::new(10., 16.))
            .inner_size(1180., 780.)
            .min_inner_size(480., 400.)
            .visible(false)
            .focused(false)
            .disable_drag_drop_handler()
            .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
            .on_download(|view, event| handle_download(view.app_handle(), event))
            .build()?;
            if !unlocked() {
                let _ = window.destroy();
                return Err("工作区已切换".into());
            }
            window.with_webview(|view| {
                extern "C" {
                    fn wao_install_drawing_navigation(view: *mut std::ffi::c_void);
                    fn wao_prepare_drawing_window(view: *mut std::ffi::c_void);
                }
                unsafe {
                    wao_install_drawing_navigation(view.inner());
                    wao_prepare_drawing_window(view.inner());
                }
            })?;
            if let Some(pin) = floating {
                set_window_floating(&window, pin)?;
            }
        }
        "show" => {
            let window = existing.ok_or("草图窗口已关闭")?;
            if let Some(pin) = floating {
                set_window_floating(&window, pin)?;
            }
            present_window(&window)?;
        }
        "hide" => {
            if let Some(window) = existing {
                hide_window(app, &window)?;
            }
        }
        "toggle" => {
            let window = existing.ok_or("草图窗口已关闭")?;
            let snapshot = query_window_focus_snapshot(&window);
            let paused = app
                .state::<global_shortcuts::GlobalShortcutState>()
                .is_recording_paused();
            match global_shortcuts::decide_floating_window_toggle(snapshot, paused, true) {
                global_shortcuts::FloatingWindowToggleAction::Ignore => {}
                global_shortcuts::FloatingWindowToggleAction::Hide => {
                    hide_window(app, &window)?;
                }
                global_shortcuts::FloatingWindowToggleAction::ShowAndFocus => {
                    if let Some(pin) = floating {
                        set_window_floating(&window, pin)?;
                    }
                    present_window(&window)?;
                }
            }
        }
        "set_floating" => {
            let window = existing.ok_or("草图窗口已关闭")?;
            set_window_floating(&window, floating.unwrap_or(true))?;
        }
        "close" => {
            if let Some(window) = existing {
                window.destroy()?;
            }
        }
        _ => return Err("无效的草图窗口操作".into()),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn window_is_bound_to_profile_and_opening() {
        let token = "12345678-1234-1234-1234-123456789abc";
        let label = label_for("a", token).unwrap();
        assert!(label.starts_with(PREFIX) && label.ends_with(token));
        assert_ne!(label, label_for("b", token).unwrap());
        assert!(label_for("a", "").is_err());
        assert!(label_for("a", &"/".repeat(36)).is_err());
    }

    #[test]
    fn drawing_downloads_allow_app_blobs_and_avoid_overwrite_or_traversal() {
        assert!(download_url_allowed(
            &tauri::Url::parse("blob:tauri://localhost/abc-123").unwrap()
        ));
        assert!(download_url_allowed(
            &tauri::Url::parse("blob:https://wao.wayuwa.cn/abc-123").unwrap()
        ));
        assert!(!download_url_allowed(
            &tauri::Url::parse("blob:file:///etc/passwd").unwrap()
        ));
        assert!(!download_url_allowed(
            &tauri::Url::parse("file:///etc/passwd").unwrap()
        ));
        let dir = std::env::temp_dir().join(format!("wao-drawing-dl-{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let first = download_path(&dir, Path::new("../../SAP流程.excalidraw"));
        assert_eq!(first, dir.join("SAP流程.excalidraw"));
        let _ = fs::write(&first, b"{}");
        let second = download_path(&dir, Path::new("SAP流程.excalidraw"));
        assert_eq!(second, dir.join("SAP流程 (1).excalidraw"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn toggle_hides_only_when_visible_unminimized_and_focused() {
        assert!(should_hide_on_toggle(true, false, true));
        assert!(!should_hide_on_toggle(false, false, false));
        assert!(!should_hide_on_toggle(false, false, true));
        assert!(!should_hide_on_toggle(true, true, true));
        assert!(!should_hide_on_toggle(true, false, false));
    }

    #[test]
    fn operation_whitelist_includes_hide_and_toggle() {
        for op in ["open", "show", "hide", "toggle", "close", "set_floating"] {
            assert!(is_valid_operation(op));
        }
        assert!(!is_valid_operation("destroy"));
        assert!(!is_valid_operation(""));
    }
}
