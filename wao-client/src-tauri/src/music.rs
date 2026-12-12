use super::{hash, Result, State};
use serde_json::Value;
use std::ffi::{c_char, CStr, CString};
use std::sync::{mpsc, Arc};
use std::time::Duration;

extern "C" {
    fn wao_music_action(owner: *const c_char, operation: *const c_char) -> *mut c_char;
    fn wao_music_clear();
}

// WebKit's persistent website data stores are identified by UUID, never by a member name.
fn store_id(profile: &str) -> String {
    let key = hash(format!("wao-netease-web-v1/{profile}").as_bytes());
    format!(
        "{}-{}-4{}-8{}-{}",
        &key[..8],
        &key[8..12],
        &key[13..16],
        &key[17..20],
        &key[20..32]
    )
}

fn operation(args: &Value) -> Result<CString> {
    match args["op"].as_str() {
        Some(op @ ("open" | "status" | "prev" | "toggle" | "next" | "close")) => {
            Ok(CString::new(op)?)
        }
        _ => Err("不支持此音乐操作".into()),
    }
}

pub fn run(
    app: &tauri::AppHandle,
    state: State,
    session: Arc<reqwest::cookie::Jar>,
    profile: &str,
    args: &Value,
) -> Result<Value> {
    let op = operation(args)?;
    let owner = CString::new(store_id(profile))?;
    let (tx, rx) = mpsc::channel();
    app.run_on_main_thread(move || {
        // Don't block the app event loop on another workspace operation.
        let active = state.try_lock().ok().is_some_and(|guard| {
            guard
                .as_ref()
                .is_some_and(|v| Arc::ptr_eq(&v.cookies, &session))
        });
        if !active {
            return;
        }
        // Native code copies the two strings synchronously and returns malloc-owned JSON.
        let raw = unsafe { wao_music_action(owner.as_ptr(), op.as_ptr()) };
        if !raw.is_null() {
            let bytes = unsafe { CStr::from_ptr(raw) }.to_bytes().to_owned();
            unsafe { libc::free(raw.cast()) };
            let _ = tx.send(bytes);
        }
    })?;
    let bytes = rx
        .recv_timeout(Duration::from_secs(5))
        .map_err(|_| "播放器暂不可用，请在解锁后重试")?;
    Ok(serde_json::from_slice(&bytes)?)
}

pub fn clear(app: &tauri::AppHandle) {
    let _ = app.run_on_main_thread(|| unsafe { wao_music_clear() });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn separate_persistent_stores() {
        let id = store_id("test-account");
        assert_eq!(id, store_id("test-account"));
        assert_ne!(id, store_id("another-account"));
        assert_eq!(
            id.split('-').map(str::len).collect::<Vec<_>>(),
            [8, 4, 4, 4, 12]
        );
        assert!(id.chars().all(|c| c.is_ascii_hexdigit() || c == '-'));
    }
    #[test]
    fn only_fixed_ui_controls_are_available() {
        for op in ["open", "status", "prev", "toggle", "next", "close"] {
            assert_eq!(operation(&json!({"op":op})).unwrap().to_str().unwrap(), op);
        }
        for op in ["url", "login", "configure", "run", "eval", "open\0"] {
            assert!(operation(&json!({"op":op})).is_err());
        }
    }
}
