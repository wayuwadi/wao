use super::*;

const PREFIX: &str = "quick-note-";

#[cfg(target_os = "macos")]
fn panel(window: &tauri::WebviewWindow, action: &'static str) -> Result<()> {
    window.with_webview(move |view| {
        extern "C" {
            fn wao_note_panel(view: *mut std::ffi::c_void, action: *const libc::c_char);
        }
        let name = std::ffi::CString::new(action).unwrap();
        unsafe { wao_note_panel(view.inner(), name.as_ptr()) }
    })?;
    Ok(())
}

#[cfg(target_os = "macos")]
pub(super) fn reset_focus(window: &tauri::WebviewWindow) {
    let _ = panel(window, "reset");
}

#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
fn map_control_action(action: &str) -> Option<&'static str> {
    match action {
        "ready" => Some("ready"),
        "hide" => Some("hide"),
        "saved" => Some("saved"),
        _ => None,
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
pub(super) fn toggle(app: &tauri::AppHandle, profile: &str, token: &str) -> Result<()> {
    if app
        .state::<global_shortcuts::GlobalShortcutState>()
        .is_recording_paused()
    {
        return Ok(());
    }
    let unlocked = || {
        app.state::<State>()
            .http_session()
            .is_some_and(|session| session.profile == profile)
    };
    if !unlocked()
        || token.len() != 36
        || !token.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
    {
        return Err("请先解锁工作区".into());
    }
    let label = format!("{PREFIX}{}-{token}", hash(profile.as_bytes()));
    if let Some(window) = app.get_webview_window(&label) {
        return panel(&window, "toggle");
    }
    clear(app);
    // Tauri owns the WebView and local protocol. Only its non-activating NSPanel is shown.
    let window = tauri::WebviewWindowBuilder::new(
        app,
        label,
        tauri::WebviewUrl::App("index.html?quickNoteWindow=1".into()),
    )
    .title("WAO · 快速小记")
    .inner_size(600., 300.)
    .visible(false)
    .focused(false)
    .skip_taskbar(true)
    .disable_drag_drop_handler()
    .build()?;
    if !unlocked() {
        let _ = panel(&window, "dispose");
        let _ = window.destroy();
        return Err("账号已切换".into());
    }
    panel(&window, "prepare")?;
    Ok(())
}

#[tauri::command]
pub(super) fn quick_note_control(
    window: tauri::WebviewWindow,
    action: String,
) -> std::result::Result<(), String> {
    if !window.label().starts_with(PREFIX) {
        return Err("仅限快速小记窗口".into());
    }
    #[cfg(target_os = "macos")]
    {
        let Some(native_action) = map_control_action(action.as_str()) else {
            return Err("无效的小记操作".into());
        };
        panel(&window, native_action).map_err(|error| error.to_string())
    }
    #[cfg(windows)]
    Err("不支持快速小记".into())
}

pub(super) fn permits_image(label: &str, profile: &str, method: &str, path: &str) -> bool {
    if method != "GET" || !label.starts_with(&format!("{PREFIX}{}-", hash(profile.as_bytes()))) {
        return false;
    }
    let Some((id, variant)) = path
        .strip_prefix("/api/images/")
        .and_then(|v| v.split_once('/'))
    else {
        return false;
    };
    matches!(variant, "raw" | "preview")
        && !id.is_empty()
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_own_workspace_image_previews() {
        let label = format!("{PREFIX}{}-nonce", hash(b"alice"));
        let allowed = |profile, method, path| permits_image(&label, profile, method, path);
        assert!(allowed("alice", "GET", "/api/images/img-1/raw"));
        assert!(allowed("alice", "GET", "/api/images/img-1/preview"));
        assert!(!allowed("bob", "GET", "/api/images/img-1/raw"));
        assert!(!allowed("alice", "POST", "/api/images/img-1/raw"));
        assert!(!allowed("alice", "GET", "/api/images/%2e%2e/raw"));
        assert!(!allowed("alice", "GET", "/api/auth/session"));
    }

    #[test]
    fn quick_note_control_only_exposes_frontend_actions() {
        assert_eq!(map_control_action("ready"), Some("ready"));
        assert_eq!(map_control_action("hide"), Some("hide"));
        assert_eq!(map_control_action("saved"), Some("saved"));
        for internal_or_invalid in ["prepare", "dispose", "reset", "toggle", "", "unknown"] {
            assert_eq!(map_control_action(internal_or_invalid), None);
        }
    }
}
