use super::*;

const PREFIX: &str = "floating-";

pub(super) fn clear(app: &tauri::AppHandle) {
    for (label, window) in app.webview_windows() {
        if label.starts_with(PREFIX) {
            let _ = window.destroy();
        }
    }
}

fn is_valid_module(module: &str) -> bool {
    matches!(module, "todo" | "calendar" | "vault")
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn is_valid_operation(operation: &str) -> bool {
    matches!(
        operation,
        "open" | "show" | "hide" | "toggle" | "close" | "set_floating"
    )
}

#[cfg_attr(not(test), allow(dead_code))]
fn should_hide_on_toggle(visible: bool, minimized: bool, focused: bool) -> bool {
    visible && !minimized && focused
}

fn label_for(module: &str, profile: &str, token: &str) -> Result<String> {
    if !is_valid_module(module) {
        return Err("无效的悬浮模块".into());
    }
    if token.len() != 36 || !token.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
        return Err("悬浮窗口编号无效".into());
    }
    Ok(format!("{PREFIX}{module}-{}-{token}", hash(profile.as_bytes())))
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn window_title(module: &str) -> &'static str {
    match module {
        "todo" => "WAO · 待办",
        "calendar" => "WAO · 日程",
        "vault" => "WAO · 密码本",
        _ => "WAO",
    }
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn default_size(module: &str) -> (f64, f64) {
    match module {
        "todo" => (980.0, 680.0),
        "calendar" => (1020.0, 700.0),
        "vault" => (860.0, 620.0),
        _ => (920.0, 660.0),
    }
}

#[cfg(target_os = "macos")]
fn present_window(window: &tauri::WebviewWindow, module: &str, floating: bool) -> Result<()> {
    let key = std::ffi::CString::new(module)?;
    window.with_webview(move |view| {
        extern "C" {
            fn wao_present_floating_window(
                view: *mut std::ffi::c_void,
                key: *const libc::c_char,
                floating: i32,
            );
        }
        unsafe { wao_present_floating_window(view.inner(), key.as_ptr(), i32::from(floating)) }
    })?;
    Ok(())
}

#[cfg(target_os = "macos")]
fn hide_window(
    app: &tauri::AppHandle,
    window: &tauri::WebviewWindow,
    module: &str,
) -> Result<()> {
    let key = std::ffi::CString::new(module)?;
    let has_other_visible = i32::from(has_other_visible_wao_windows(app, window.label()));
    run_with_webview_sync(window, move |view| {
        extern "C" {
            fn wao_hide_floating_window(
                view: *mut std::ffi::c_void,
                key: *const libc::c_char,
                has_other_visible_windows: i32,
            );
        }
        unsafe { wao_hide_floating_window(view, key.as_ptr(), has_other_visible) }
    })?;
    Ok(())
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

/// Controls unified macOS floating module windows (`todo`, `calendar`, `vault`).
/// Only the unlocked main workspace may create, show, hide, toggle, or close these windows.
/// All data requests travel through the main window's scoped BroadcastChannel bridge so
/// vault/session isolation and local-first storage remain owned by the main window.
#[cfg(target_os = "macos")]
pub(super) fn control(app: &tauri::AppHandle, profile: &str, args: &Value) -> Result<()> {
    static OPENING: Mutex<()> = Mutex::new(());
    let _opening = OPENING.lock().map_err(|_| "请重试打开悬浮窗口")?;
    let unlocked = || {
        app.state::<State>()
            .http_session()
            .is_some_and(|session| session.profile == profile)
    };
    let module = text(args, "module")?;
    let token = text(args, "token")?;
    let operation = text(args, "operation")?;
    let floating = args.get("floating").and_then(Value::as_bool).unwrap_or(true);
    let label = label_for(module, profile, token)?;
    if !is_valid_operation(operation) {
        return Err("无效的悬浮窗口操作".into());
    }
    if !unlocked() {
        return Err("请先解锁当前工作区".into());
    }
    let existing = app.get_webview_window(&label);
    let module_prefix = format!("{PREFIX}{module}-");

    match operation {
        "open" => {
            if let Some(window) = existing {
                present_window(&window, module, floating)?;
                return Ok(());
            }
            for (other_label, window) in app.webview_windows() {
                if other_label.starts_with(&module_prefix) {
                    let _ = window.destroy();
                }
            }
            let (width, height) = default_size(module);
            let url = format!("index.html?floatingModuleWindow=1&module={module}");
            let window = tauri::WebviewWindowBuilder::new(
                app,
                label,
                tauri::WebviewUrl::App(url.into()),
            )
            .title(window_title(module))
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            .traffic_light_position(tauri::LogicalPosition::new(10., 14.))
            .inner_size(width, height)
            .min_inner_size(480., 400.)
            .visible(false)
            .focused(false)
            .disable_drag_drop_handler()
            .build()?;
            if !unlocked() {
                let _ = window.destroy();
                return Err("工作区已切换".into());
            }
            let key = std::ffi::CString::new(module)?;
            window.with_webview(move |view| {
                extern "C" {
                    fn wao_prepare_floating_window(
                        view: *mut std::ffi::c_void,
                        key: *const libc::c_char,
                        floating: i32,
                    );
                }
                unsafe { wao_prepare_floating_window(view.inner(), key.as_ptr(), i32::from(floating)) }
            })?;
        }
        "show" => {
            let window = existing.ok_or("悬浮窗口已关闭")?;
            present_window(&window, module, floating)?;
        }
        "hide" => {
            if let Some(window) = existing {
                hide_window(app, &window, module)?;
            }
        }
        "toggle" => {
            let window = existing.ok_or("悬浮窗口已关闭")?;
            let snapshot = query_window_focus_snapshot(&window);
            let paused = app
                .state::<global_shortcuts::GlobalShortcutState>()
                .is_recording_paused();
            match global_shortcuts::decide_floating_window_toggle(snapshot, paused, true) {
                global_shortcuts::FloatingWindowToggleAction::Ignore => {}
                global_shortcuts::FloatingWindowToggleAction::Hide => {
                    hide_window(app, &window, module)?;
                }
                global_shortcuts::FloatingWindowToggleAction::ShowAndFocus => {
                    present_window(&window, module, floating)?;
                }
            }
        }
        "set_floating" => {
            let window = existing.ok_or("悬浮窗口已关闭")?;
            set_window_floating(&window, floating)?;
        }
        "close" => {
            if let Some(window) = existing {
                window.destroy()?;
            }
        }
        _ => return Err("无效的悬浮窗口操作".into()),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn label_binds_module_profile_and_token() {
        let token = "12345678-1234-1234-1234-123456789abc";
        let todo_a = label_for("todo", "alice", token).unwrap();
        let todo_b = label_for("todo", "bob", token).unwrap();
        let vault_a = label_for("vault", "alice", token).unwrap();
        let cal_a = label_for("calendar", "alice", token).unwrap();

        assert!(todo_a.starts_with("floating-todo-"));
        assert!(vault_a.starts_with("floating-vault-"));
        assert!(cal_a.starts_with("floating-calendar-"));
        assert_ne!(todo_a, todo_b);
        assert_ne!(todo_a, vault_a);
        assert!(label_for("unknown", "alice", token).is_err());
        assert!(label_for("todo", "alice", "short").is_err());
    }

    #[test]
    fn validates_modules_operations_and_toggle_visibility() {
        for m in ["todo", "calendar", "vault"] {
            assert!(is_valid_module(m));
        }
        assert!(!is_valid_module("settings"));
        assert!(!is_valid_module(""));

        for op in ["open", "show", "hide", "toggle", "close", "set_floating"] {
            assert!(is_valid_operation(op));
        }
        assert!(!is_valid_operation("destroy"));

        assert!(should_hide_on_toggle(true, false, true));
        assert!(!should_hide_on_toggle(true, false, false));
        assert!(!should_hide_on_toggle(false, false, false));
        assert!(!should_hide_on_toggle(true, true, true));
    }
}
