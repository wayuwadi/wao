use super::*;

const PREFIX: &str = "quick-note-";
const OPEN_NOTES_EVENT: &str = "quick-note-open-notes";
const MAIN_WINDOW_LABEL: &str = "main";

fn label_prefix(profile: &str) -> String {
    format!("{PREFIX}{}-", hash(profile.as_bytes()))
}

pub(super) fn owns(label: &str, profile: &str) -> bool {
    label.starts_with(&label_prefix(profile))
}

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

#[derive(Debug, Clone, PartialEq, Eq)]
struct OpenNotesPlan {
    target_window: &'static str,
    event: &'static str,
    close_self: bool,
}

fn verify_quick_note_owner(
    label: &str,
    active_profile: Option<&str>,
) -> std::result::Result<(), String> {
    if !label.starts_with(PREFIX) {
        return Err("仅限快速小记窗口".to_owned());
    }
    active_profile
        .filter(|profile| owns(label, profile))
        .map(|_| ())
        .ok_or_else(|| "快速小记窗口已过期".to_owned())
}

fn plan_open_notes(
    window_label: &str,
    active_profile: Option<&str>,
    close_self: bool,
) -> std::result::Result<OpenNotesPlan, String> {
    verify_quick_note_owner(window_label, active_profile)?;
    Ok(OpenNotesPlan {
        target_window: MAIN_WINDOW_LABEL,
        event: OPEN_NOTES_EVENT,
        close_self,
    })
}

fn authorize_open_notes(
    state: &State,
    window_label: &str,
    close_self: bool,
) -> std::result::Result<OpenNotesPlan, String> {
    let guard = state.lock_vault().map_err(|_| "工作区已锁定")?;
    let active_profile = guard.as_ref().map(|v| v.profile.as_str());
    plan_open_notes(window_label, active_profile, close_self)
}

#[tauri::command]
pub(super) async fn quick_note_open_notes(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    state: tauri::State<'_, State>,
    close_self: bool,
) -> std::result::Result<(), String> {
    let state = state.inner().clone();
    let caller_label = window.label().to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let plan = authorize_open_notes(&state, &caller_label, close_self)?;
        let Some(main_window) = app.get_webview_window(plan.target_window) else {
            return Err("主窗口不可用".to_owned());
        };
        let _ = main_window.unminimize();
        let _ = main_window.show();
        let _ = main_window.set_focus();
        #[cfg(target_os = "macos")]
        show_main_window_native(&main_window);
        app.emit_to(plan.target_window, plan.event, ())
            .map_err(|_| "无法通知主窗口打开小记".to_owned())?;
        if plan.close_self {
            #[cfg(target_os = "macos")]
            {
                let _ = panel(&window, "hide");
            }
            #[cfg(not(target_os = "macos"))]
            {
                let _ = window.hide();
            }
        }
        Ok(())
    })
    .await
    .map_err(|_| "无法打开全部小记".to_owned())?
}

pub(super) fn permits_image(label: &str, profile: &str, method: &str, path: &str) -> bool {
    if method != "GET" || !owns(label, profile) {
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

    #[test]
    fn open_notes_plan_validates_owner_and_preserves_close_self() {
        let label_a = format!("{}token-123", label_prefix("profile-a"));
        let close_plan = plan_open_notes(&label_a, Some("profile-a"), true)
            .expect("matching profile should succeed with close_self=true");
        assert_eq!(close_plan.target_window, "main");
        assert_eq!(close_plan.event, "quick-note-open-notes");
        assert!(close_plan.close_self);

        let pinned_plan = plan_open_notes(&label_a, Some("profile-a"), false)
            .expect("matching profile should succeed with close_self=false");
        assert_eq!(pinned_plan.target_window, "main");
        assert_eq!(pinned_plan.event, "quick-note-open-notes");
        assert!(!pinned_plan.close_self);

        assert_eq!(
            plan_open_notes(&label_a, Some("profile-b"), true),
            Err("快速小记窗口已过期".to_owned())
        );
        assert_eq!(
            plan_open_notes(&label_a, None, true),
            Err("快速小记窗口已过期".to_owned())
        );
        assert_eq!(
            plan_open_notes("quick-note-", Some("profile-a"), false),
            Err("快速小记窗口已过期".to_owned())
        );
        for non_quick_note in ["main", "lookup-abc", "floating-todo-abc", "chat-abc"] {
            assert_eq!(
                plan_open_notes(non_quick_note, Some("profile-a"), false),
                Err("仅限快速小记窗口".to_owned()),
                "expected non-quick-note label {non_quick_note} to be rejected"
            );
        }
    }

    #[test]
    fn authorize_open_notes_enforces_state_vault_isolation_across_switch_and_lock() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().to_path_buf();
        let profile_a = "a".repeat(64);
        let profile_b = "b".repeat(64);
        let label_a = format!("{}abc", label_prefix(&profile_a));
        let label_b = format!("{}xyz", label_prefix(&profile_b));

        let state = State::default();
        assert_eq!(
            authorize_open_notes(&state, &label_a, true),
            Err("快速小记窗口已过期".to_owned())
        );

        let cookies_a = Arc::new(reqwest::cookie::Jar::default());
        let db_a = connect(&root.join("a.db"), &random()?, false)?;
        state.replace_vault(OpenedVault {
            vault: Vault {
                #[cfg(target_os = "macos")]
                files: Default::default(),
                cookies: cookies_a,
                prepared: None,
                profile: profile_a.clone(),
                db: db_a,
                screenshot_key: hash(b"key-a"),
                root: root.clone(),
                preview: None,
                search_docs_cache: None,
            },
            client: None,
        })?;

        let plan_close = authorize_open_notes(&state, &label_a, true)
            .expect("profile A quick-note window should be authorized with close_self=true");
        assert!(plan_close.close_self);
        assert_eq!(plan_close.event, "quick-note-open-notes");

        let plan_pin = authorize_open_notes(&state, &label_a, false)
            .expect("profile A quick-note window should be authorized with close_self=false");
        assert!(!plan_pin.close_self);

        assert_eq!(
            authorize_open_notes(&state, &label_b, true),
            Err("快速小记窗口已过期".to_owned())
        );
        assert_eq!(
            authorize_open_notes(&state, "main", false),
            Err("仅限快速小记窗口".to_owned())
        );

        let cookies_b = Arc::new(reqwest::cookie::Jar::default());
        let db_b = connect(&root.join("b.db"), &random()?, false)?;
        state.replace_vault(OpenedVault {
            vault: Vault {
                #[cfg(target_os = "macos")]
                files: Default::default(),
                cookies: cookies_b,
                prepared: None,
                profile: profile_b,
                db: db_b,
                screenshot_key: hash(b"key-b"),
                root,
                preview: None,
                search_docs_cache: None,
            },
            client: None,
        })?;

        assert_eq!(
            authorize_open_notes(&state, &label_a, true),
            Err("快速小记窗口已过期".to_owned())
        );
        let plan_b = authorize_open_notes(&state, &label_b, true)
            .expect("profile B quick-note window should be authorized after switch");
        assert!(plan_b.close_self);

        {
            let mut guard = state.lock_vault().unwrap();
            *guard = None;
        }
        assert_eq!(
            authorize_open_notes(&state, &label_b, false),
            Err("快速小记窗口已过期".to_owned())
        );
        Ok(())
    }
}
