use super::*;

#[derive(Default)]
pub(super) struct LookupState(Mutex<Option<(String, Value)>>);

fn label_prefix(profile: &str) -> String {
    format!("lookup-{}-", hash(profile.as_bytes()))
}

pub(super) fn owns(label: &str, profile: &str) -> bool {
    label.starts_with(&label_prefix(profile))
}

pub(super) fn allowed(method: &str, path: &str) -> bool {
    if method != "POST" {
        return false;
    }
    if matches!(path, "/api/lookup" | "/api/lookup/bookmark") {
        return true;
    }
    let Some(id) = path
        .strip_prefix("/api/lookup/")
        .and_then(|s| s.strip_suffix("/retry"))
    else {
        return false;
    };
    id.len() == 36
        && id.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
}

pub(super) fn clear(app: &tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    toolbar::configure(None);
    close_window(app);
}

fn close_window(app: &tauri::AppHandle) {
    if let Ok(mut pending) = app.state::<LookupState>().0.lock() {
        *pending = None;
    }
    for (label, window) in app.webview_windows() {
        if label.starts_with("lookup-") {
            let _ = window.destroy();
        }
    }
}

#[cfg(target_os = "macos")]
fn selection() -> Value {
    extern "C" {
        fn wao_lookup_selection() -> *mut libc::c_char;
    }
    // The native side returns a strdup buffer, or NULL if AX permission is missing.
    unsafe {
        let ptr = wao_lookup_selection();
        if ptr.is_null() {
            return json!({"permission":false,"text":""});
        }
        let text = std::ffi::CStr::from_ptr(ptr).to_string_lossy().into_owned();
        libc::free(ptr.cast());
        json!({"permission":true,"text":text})
    }
}

#[cfg(target_os = "macos")]
pub(super) fn open_or_toggle(app: &tauri::AppHandle, profile: &str, toggle: bool) -> Result<()> {
    let paused = app
        .state::<global_shortcuts::GlobalShortcutState>()
        .is_recording_paused();
    if toggle && paused {
        return Ok(());
    }
    if toggle {
        let existing = app
            .webview_windows()
            .into_iter()
            .find(|(label, _)| owns(label, profile));
        if let Some((label, window)) = existing {
            let snapshot = query_window_focus_snapshot(&window);
            if matches!(
                global_shortcuts::decide_floating_window_toggle(snapshot, paused, true),
                global_shortcuts::FloatingWindowToggleAction::Hide
            ) {
                let has_other_visible = has_other_visible_wao_windows(app, &label);
                hide_window_and_restore_focus(&window, false, has_other_visible);
                close_window(app);
                return Ok(());
            }
        }
    }
    open_with(app, profile, selection)
}

#[cfg(target_os = "macos")]
pub(super) fn open_with(
    app: &tauri::AppHandle,
    profile: &str,
    input: impl FnOnce() -> Value,
) -> Result<()> {
    let valid = || {
        app.state::<State>().has_client(profile)
    };
    if !valid() {
        return Err("请先解锁并联网登录".into());
    }
    let payload = input();
    if !valid() {
        return Err("账号已切换".into());
    }
    let prev_external_pid = unsafe {
        extern "C" {
            fn wao_capture_external_frontmost_pid() -> i32;
        }
        wao_capture_external_frontmost_pid()
    };
    close_window(app);
    let label = format!("{}{}", label_prefix(profile), &random()?[..12]);
    *app.state::<LookupState>()
        .0
        .lock()
        .map_err(|_| "查词窗口不可用")? = Some((label.clone(), payload));
    let built = tauri::WebviewWindowBuilder::new(
        app,
        label.clone(),
        tauri::WebviewUrl::App("index.html?lookupWindow=1".into()),
    )
    .title("WAO · 查词")
    .inner_size(440.0, 410.0)
    .min_inner_size(340.0, 280.0)
    .always_on_top(true)
    .center()
    .focused(true)
    .build();
    match built {
        Ok(w) if valid() => {
            let _ = w.with_webview(move |view| {
                extern "C" {
                    fn wao_set_window_return_pid(view: *mut std::ffi::c_void, pid: i32);
                    fn wao_configure_lookup_window(view: *mut std::ffi::c_void);
                    fn wao_activate_window(view: *mut std::ffi::c_void);
                    fn wao_install_lookup_escape(view: *mut std::ffi::c_void);
                }
                unsafe {
                    if prev_external_pid > 0 {
                        wao_set_window_return_pid(view.inner(), prev_external_pid);
                    }
                    wao_configure_lookup_window(view.inner());
                    wao_activate_window(view.inner());
                    wao_install_lookup_escape(view.inner());
                }
            });
            let handle = app.clone();
            w.on_window_event(move |event| {
                if matches!(event, tauri::WindowEvent::Destroyed) {
                    if let Ok(mut pending) = handle.state::<LookupState>().0.lock() {
                        if pending.as_ref().is_some_and(|(id, _)| *id == label) {
                            *pending = None;
                        }
                    }
                }
            });
            Ok(())
        }
        _ => {
            close_window(app);
            Err("无法打开查词窗口，请重试".into())
        }
    }
}

const UPGRADE_DRAFT: &str = "lookup-upgrade-draft";

#[tauri::command]
pub(super) fn lookup_save_draft(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, State>,
    draft: String,
) -> std::result::Result<(), String> {
    let guard = state.lock_vault().map_err(|_| "工作区已锁定")?;
    let vault = guard
        .as_ref()
        .filter(|v| owns(window.label(), &v.profile))
        .ok_or("查词窗口已过期")?;
    set(&vault.db, UPGRADE_DRAFT, &draft).map_err(|_| "无法保存查词输入".to_owned())
}

#[tauri::command]
pub(super) fn lookup_input(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> std::result::Result<Value, String> {
    let state = app.state::<LookupState>();
    let mut pending = state.0.lock().map_err(|_| "选区不可用")?;
    if pending.as_ref().is_some_and(|(id, _)| id == window.label()) {
        let mut input = pending.take().unwrap().1;
        drop(pending);
        let state = app.state::<State>();
        let guard = state.lock_vault().map_err(|_| "工作区已锁定")?;
        let vault = guard
            .as_ref()
            .filter(|v| owns(window.label(), &v.profile))
            .ok_or("查词窗口已过期")?;
        let identity = info(vault, state.has_client(&vault.profile)).map_err(|_| "无法读取查词偏好")?;
        input["owner"] = json!(json!([identity["account"], identity["member"]]).to_string());
        if input["screenshot"] != true && input["action"].is_null() {
            if let Ok(Some(draft)) = read(&vault.db, UPGRADE_DRAFT) {
                if !draft.is_empty() {
                    input["draft"] = json!(draft);
                    set(&vault.db, UPGRADE_DRAFT, "").map_err(|_| "无法恢复查词输入")?;
                }
            }
        }
        return Ok(input);
    }
    Err("选区已过期，请重新选择或粘贴".into())
}

const OPEN_PANEL_EVENT: &str = "lookup-open-panel";
const MAIN_WINDOW_LABEL: &str = "main";

#[derive(Debug, Clone, PartialEq, Eq)]
struct OpenPanelPlan {
    target_window: &'static str,
    event: &'static str,
    payload: Value,
    close_self: bool,
}

fn verify_lookup_owner(
    label: &str,
    active_profile: Option<&str>,
) -> std::result::Result<(), String> {
    active_profile
        .filter(|profile| owns(label, profile))
        .map(|_| ())
        .ok_or_else(|| "查词窗口已过期".to_owned())
}

fn plan_open_panel(
    window_label: &str,
    active_profile: Option<&str>,
    text: String,
    close_self: bool,
) -> std::result::Result<OpenPanelPlan, String> {
    verify_lookup_owner(window_label, active_profile)?;
    Ok(OpenPanelPlan {
        target_window: MAIN_WINDOW_LABEL,
        event: OPEN_PANEL_EVENT,
        payload: json!({ "text": text }),
        close_self,
    })
}

fn authorize_open_panel(
    state: &State,
    window_label: &str,
    text: String,
    close_self: bool,
) -> std::result::Result<OpenPanelPlan, String> {
    let guard = state.lock_vault().map_err(|_| "工作区已锁定")?;
    let active_profile = guard.as_ref().map(|v| v.profile.as_str());
    plan_open_panel(window_label, active_profile, text, close_self)
}

#[tauri::command]
pub(super) async fn lookup_open_panel(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    state: tauri::State<'_, State>,
    text: String,
    close_self: bool,
) -> std::result::Result<(), String> {
    let state = state.inner().clone();
    let caller_label = window.label().to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let plan = authorize_open_panel(&state, &caller_label, text, close_self)?;
        let Some(main_window) = app.get_webview_window(plan.target_window) else {
            return Err("主窗口不可用".to_owned());
        };
        let _ = main_window.unminimize();
        let _ = main_window.show();
        let _ = main_window.set_focus();
        #[cfg(target_os = "macos")]
        show_main_window_native(&main_window);
        app.emit_to(plan.target_window, plan.event, plan.payload)
            .map_err(|_| "无法通知主查词面板".to_owned())?;
        if plan.close_self {
            close_window(&app);
        }
        Ok(())
    })
    .await
    .map_err(|_| "无法打开主查词面板".to_owned())?
}

#[cfg(target_os = "macos")]
pub(super) mod toolbar {
    use super::*;
    use std::ffi::{c_char, CStr};
    use std::sync::atomic::{AtomicU64, Ordering};

    type Callback = extern "C" fn(u64, *const c_char, *const c_char);
    extern "C" {
        fn wao_lookup_monitor(token: u64, callback: Callback);
    }

    // An old panel must never submit to another login, even when re-opening the same profile.
    static ACTIVE: Mutex<Option<(u64, tauri::AppHandle, String)>> = Mutex::new(None);
    static NEXT: AtomicU64 = AtomicU64::new(1);
    pub(crate) fn configure(session: Option<(tauri::AppHandle, String)>) {
        let Ok(mut active) = ACTIVE.lock() else {
            return;
        };
        *active =
            session.map(|(app, profile)| (NEXT.fetch_add(1, Ordering::Relaxed), app, profile));
        let token = active.as_ref().map_or(0, |entry| entry.0);
        unsafe { wao_lookup_monitor(token, clicked) };
    }
    extern "C" fn clicked(token: u64, action: *const c_char, text: *const c_char) {
        if action.is_null() || text.is_null() {
            return;
        }
        // AppKit owns these two buffers only for the duration of this callback.
        let action = unsafe { CStr::from_ptr(action) }
            .to_string_lossy()
            .into_owned();
        let text = unsafe { CStr::from_ptr(text) }
            .to_string_lossy()
            .into_owned();
        if !matches!(action.as_str(), "translate" | "explain" | "save")
            || text.trim().is_empty()
            || text.encode_utf16().count() > 4000
        {
            return;
        }
        tauri::async_runtime::spawn_blocking(move || {
            let Some((_, app, profile)) = ACTIVE
                .lock()
                .ok()
                .and_then(|s| s.as_ref().filter(|v| v.0 == token).cloned())
            else {
                return;
            };
            if let Err(e) = open_with(&app, &profile, || {
                json!({
                    "permission": true, "text": text, "action": action
                })
            }) {
                let _ = app.emit_to("main", "lookup-error", e.to_string());
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn confined_to_lookup_and_current_profile() {
        let label = format!("{}window", label_prefix("a"));
        assert!(owns(&label, "a"));
        assert!(!owns(&label, "b"));
        assert!(allowed("POST", "/api/lookup"));
        assert!(allowed("POST", "/api/lookup/bookmark"));
        assert!(!allowed("GET", "/api/lookup/bookmark"));
        assert!(allowed(
            "POST",
            "/api/lookup/abcd1234-1234-1234-1234-123456789abc/retry"
        ));
        assert!(!allowed("POST", "/api/wordbook/search"));
        assert!(!allowed("GET", "/api/lookup"));
        assert!(!allowed("POST", "/api/lookup/../vault/retry"));
    }

    #[test]
    fn lookup_capability_is_registered_and_scoped_to_lookup_windows() {
        let config: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let capabilities = config["app"]["security"]["capabilities"]
            .as_array()
            .expect("app.security.capabilities must be an array");
        assert!(
            capabilities.iter().any(|item| item.as_str() == Some("lookup")),
            "tauri.conf.json must include the lookup capability"
        );

        let lookup_cap: Value =
            serde_json::from_str(include_str!("../capabilities/lookup.json")).unwrap();
        assert_eq!(lookup_cap["identifier"], json!("lookup"));
        assert_eq!(lookup_cap["webviews"], json!(["lookup-*"]));
        let permissions = lookup_cap["permissions"]
            .as_array()
            .expect("lookup.json permissions must be an array");
        assert!(permissions.iter().any(|p| p.as_str() == Some("core:window:allow-close")));
        assert!(permissions
            .iter()
            .any(|p| p.as_str() == Some("core:window:allow-set-always-on-top")));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn excludes_all_wao_desktop_apps_and_keeps_external_apps() {
        use std::ffi::{c_char, CString};
        use std::ptr;

        extern "C" {
            fn wao_lookup_is_own_app(
                bundle_id: *const c_char,
                own_bundle_id: *const c_char,
                exec_name: *const c_char,
            ) -> bool;
        }

        let check = |bundle: Option<&str>, own: Option<&str>, exec: Option<&str>| {
            let bundle = bundle.map(|s| CString::new(s).unwrap());
            let own = own.map(|s| CString::new(s).unwrap());
            let exec = exec.map(|s| CString::new(s).unwrap());
            unsafe {
                wao_lookup_is_own_app(
                    bundle.as_ref().map_or(ptr::null(), |s| s.as_ptr()),
                    own.as_ref().map_or(ptr::null(), |s| s.as_ptr()),
                    exec.as_ref().map_or(ptr::null(), |s| s.as_ptr()),
                )
            }
        };

        for id in [
            "cn.wayuwa.wao.mac",
            "cn.wayuwa.wao.mac.chat",
            "cn.wayuwa.wao.livedev",
            "cn.wayuwa.wao.livedev.chat",
            "cn.wayuwa.wao.client",
            "cn.wayuwa.wao.client.chat",
            "cn.wayuwa.wao",
            "CN.WAYUWA.WAO.MAC.CHAT",
        ] {
            assert!(check(Some(id), Some("cn.wayuwa.wao.mac"), None), "expected own app for {id}");
        }
        assert!(check(Some("com.custom.wao"), Some("com.custom.wao"), None));
        assert!(check(Some("com.custom.wao.chat"), Some("com.custom.wao"), None));
        assert!(check(None, Some("cn.wayuwa.wao.mac"), Some("wao-chat-helper")));
        assert!(check(Some(""), Some("cn.wayuwa.wao.mac"), Some("wao-client")));

        for id in [
            "com.google.Chrome",
            "com.apple.Safari",
            "com.apple.Preview",
            "com.apple.Notes",
            "cn.wayuwa.wao2",
            "com.custom.wao2",
        ] {
            assert!(!check(Some(id), Some("com.custom.wao"), Some("other")), "unexpected own app for {id}");
        }
        assert!(!check(None, Some("cn.wayuwa.wao.mac"), Some("Google Chrome")));
        assert!(!check(None, Some("cn.wayuwa.wao.mac"), None));
    }

    #[test]
    fn open_panel_plan_validates_owner_builds_payload_and_preserves_close_self() {
        let label_a = format!("{}abc123", label_prefix("profile-a"));
        let close_plan = plan_open_panel(
            &label_a,
            Some("profile-a"),
            "take for granted".to_owned(),
            true,
        )
        .expect("matching profile should succeed");
        assert_eq!(close_plan.target_window, "main");
        assert_eq!(close_plan.event, "lookup-open-panel");
        assert_eq!(close_plan.payload, json!({ "text": "take for granted" }));
        assert!(close_plan.close_self);

        for sample in ["", "你好，世界\n第二行", "  keep spaces  "] {
            let pinned_plan = plan_open_panel(
                &label_a,
                Some("profile-a"),
                sample.to_owned(),
                false,
            )
            .expect("pinned lookup window should succeed");
            assert_eq!(pinned_plan.target_window, "main");
            assert_eq!(pinned_plan.event, "lookup-open-panel");
            assert_eq!(pinned_plan.payload, json!({ "text": sample }));
            assert!(!pinned_plan.close_self);
        }

        assert_eq!(
            plan_open_panel(&label_a, Some("profile-b"), "word".to_owned(), true),
            Err("查词窗口已过期".to_owned())
        );
        assert_eq!(
            plan_open_panel(&label_a, None, "word".to_owned(), true),
            Err("查词窗口已过期".to_owned())
        );
        for non_lookup in ["main", "floating-todo-abc", "chat-abc", "lookup-"] {
            assert_eq!(
                plan_open_panel(non_lookup, Some("profile-a"), "word".to_owned(), false),
                Err("查词窗口已过期".to_owned()),
                "expected non-lookup label {non_lookup} to be rejected"
            );
        }
    }

    #[test]
    fn authorize_open_panel_enforces_state_vault_isolation_across_switch_and_lock() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().to_path_buf();
        let profile_a = "a".repeat(64);
        let profile_b = "b".repeat(64);
        let label_a = format!("{}abc", label_prefix(&profile_a));
        let label_b = format!("{}xyz", label_prefix(&profile_b));

        let state = State::default();
        assert_eq!(
            authorize_open_panel(&state, &label_a, "hello".to_owned(), true),
            Err("查词窗口已过期".to_owned())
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
            },
            client: None,
        })?;

        let plan_close = authorize_open_panel(&state, &label_a, "phrase".to_owned(), true)
            .expect("profile A lookup window should be authorized with close_self=true");
        assert!(plan_close.close_self);
        assert_eq!(plan_close.payload, json!({ "text": "phrase" }));

        let plan_pin = authorize_open_panel(&state, &label_a, "pinned".to_owned(), false)
            .expect("profile A lookup window should be authorized with close_self=false");
        assert!(!plan_pin.close_self);
        assert_eq!(plan_pin.payload, json!({ "text": "pinned" }));

        assert_eq!(
            authorize_open_panel(&state, &label_b, "cross".to_owned(), true),
            Err("查词窗口已过期".to_owned())
        );
        assert_eq!(
            authorize_open_panel(&state, "main", "spoof".to_owned(), false),
            Err("查词窗口已过期".to_owned())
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
            },
            client: None,
        })?;

        assert_eq!(
            authorize_open_panel(&state, &label_a, "stale".to_owned(), true),
            Err("查词窗口已过期".to_owned())
        );
        let plan_b = authorize_open_panel(&state, &label_b, "fresh".to_owned(), true)
            .expect("profile B lookup window should be authorized after switch");
        assert_eq!(plan_b.payload, json!({ "text": "fresh" }));

        {
            let mut guard = state.lock_vault().unwrap();
            *guard = None;
        }
        assert_eq!(
            authorize_open_panel(&state, &label_b, "locked".to_owned(), false),
            Err("查词窗口已过期".to_owned())
        );
        Ok(())
    }

    #[test]
    fn main_and_lookup_capabilities_support_open_panel_ipc() {
        let config: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let capabilities = config["app"]["security"]["capabilities"]
            .as_array()
            .expect("app.security.capabilities must be an array");
        assert!(capabilities.iter().any(|item| item.as_str() == Some("shell")));
        assert!(capabilities.iter().any(|item| item.as_str() == Some("lookup")));

        let shell_cap: Value =
            serde_json::from_str(include_str!("../capabilities/shell.json")).unwrap();
        assert_eq!(shell_cap["identifier"], json!("shell"));
        assert_eq!(shell_cap["webviews"], json!(["main"]));
        let shell_perms = shell_cap["permissions"]
            .as_array()
            .expect("shell.json permissions must be an array");
        for required in [
            "core:default",
            "core:window:allow-show",
            "core:window:allow-unminimize",
            "core:window:allow-set-focus",
        ] {
            assert!(
                shell_perms.iter().any(|p| p.as_str() == Some(required)),
                "shell.json must include {required}"
            );
        }

        let lookup_cap: Value =
            serde_json::from_str(include_str!("../capabilities/lookup.json")).unwrap();
        assert_eq!(lookup_cap["identifier"], json!("lookup"));
        assert_eq!(lookup_cap["webviews"], json!(["lookup-*"]));
    }
}
