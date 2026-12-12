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
    if path == "/api/lookup" {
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
pub(super) fn open(app: &tauri::AppHandle, profile: &str) -> Result<()> {
    open_with(app, profile, selection)
}

#[cfg(target_os = "macos")]
pub(super) fn open_with(
    app: &tauri::AppHandle,
    profile: &str,
    input: impl FnOnce() -> Value,
) -> Result<()> {
    let valid = || {
        app.state::<State>().lock().ok().is_some_and(|guard| {
            guard
                .as_ref()
                .is_some_and(|v| v.profile == profile && v.client.is_some())
        })
    };
    if !valid() {
        return Err("请先解锁并联网登录".into());
    }
    let payload = input();
    if !valid() {
        return Err("账号已切换".into());
    }
    clear(app);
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
    .center()
    .focused(true)
    .build();
    match built {
        Ok(w) if valid() => {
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
            clear(app);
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
    let guard = state.lock().map_err(|_| "工作区已锁定")?;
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
        let guard = state.lock().map_err(|_| "工作区已锁定")?;
        let vault = guard
            .as_ref()
            .filter(|v| owns(window.label(), &v.profile))
            .ok_or("查词窗口已过期")?;
        if input["screenshot"] != true {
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

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn confined_to_lookup_and_current_profile() {
        let label = format!("{}window", label_prefix("a"));
        assert!(owns(&label, "a"));
        assert!(!owns(&label, "b"));
        assert!(allowed("POST", "/api/lookup"));
        assert!(allowed(
            "POST",
            "/api/lookup/abcd1234-1234-1234-1234-123456789abc/retry"
        ));
        assert!(!allowed("POST", "/api/wordbook/search"));
        assert!(!allowed("GET", "/api/lookup"));
        assert!(!allowed("POST", "/api/lookup/../vault/retry"));
    }
}
