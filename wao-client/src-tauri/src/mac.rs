use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::blocking::Client;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::time::Duration;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, RwLock},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{Emitter, Manager};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_opener::OpenerExt;

#[cfg_attr(all(target_os = "macos", feature = "live-dev"), path = "dev_login.rs")]
#[cfg_attr(not(all(target_os = "macos", feature = "live-dev")), path = "saved_login.rs")]
mod saved_login;

#[path = "ui_update.rs"]
mod ui_update;

#[path = "lookup.rs"]
mod lookup;

#[path = "drawing_window.rs"]
mod drawing_window;

#[path = "floating_window.rs"]
mod floating_window;

#[path = "global_shortcuts.rs"]
mod global_shortcuts;

#[path = "quick_note.rs"]
mod quick_note;

#[path = "link_preview.rs"]
mod link_preview;

#[path = "web_protocol.rs"]
mod web_protocol;

#[path = "presence_offline.rs"]
mod presence_offline;

#[path = "screenshot.rs"]
mod screenshot;

#[path = "eventkit.rs"]
mod eventkit;

#[path = "direct_media.rs"]
mod direct_media;

#[path = "notification_sound.rs"]
mod notification_sound;

#[path = "app_icon.rs"]
mod app_icon;

#[path = "weread_reader.rs"]
mod weread_reader;

#[cfg(windows)]
#[path = "windows_screenshot.rs"]
mod windows_screenshot;

#[cfg(target_os = "macos")]
#[path = "chat_bridge.rs"]
mod chat_bridge;

#[cfg(target_os = "macos")]
#[path = "chat_emoji.rs"]
mod chat_emoji;

#[cfg(target_os = "macos")]
#[path = "chat_conversions.rs"]
mod chat_conversions;

#[cfg(target_os = "macos")]
#[path = "chat_clipboard.rs"]
mod chat_clipboard;

#[cfg(target_os = "macos")]
#[path = "cli_grant.rs"]
mod cli_grant;
#[cfg(target_os = "macos")]
#[path = "local_files.rs"]
mod local_files;

#[cfg(target_os = "macos")]
#[path = "agy_quota.rs"]
mod agy_quota;

#[cfg(target_os = "macos")]
#[path = "orca_bridge.rs"]
mod orca_bridge;

#[cfg(target_os = "macos")]
#[path = "orca_handoff_queue.rs"]
mod orca_handoff_queue;

#[cfg(target_os = "macos")]
#[path = "orca_handoff_tracker.rs"]
mod orca_handoff_tracker;

#[cfg(target_os = "macos")]
#[path = "orca_monitor.rs"]
mod orca_monitor;

#[cfg(target_os = "macos")]
#[path = "orca_regia.rs"]
mod orca_regia;

#[cfg(target_os = "macos")]
#[path = "orca_relay.rs"]
mod orca_relay;

#[cfg(target_os = "macos")]
#[path = "auto_evolve_relay.rs"]
mod auto_evolve_relay;

#[cfg(target_os = "macos")]
#[path = "tray_hub.rs"]
mod tray_hub;

#[cfg(target_os = "macos")]
#[path = "orca_picker.rs"]
mod orca_picker;

#[cfg(target_os = "macos")]
#[path = "wetype_voice_sync.rs"]
mod wetype_voice_sync;

#[cfg(test)]
#[path = "perf_guards.rs"]
mod perf_guards;

#[cfg(windows)]
#[path = "windows_chat_window.rs"]
mod windows_chat_window;

#[cfg(windows)]
#[path = "windows_alarm.rs"]
mod windows_alarm;
#[cfg(windows)]
#[path = "windows_vault.rs"]
mod windows_vault;
#[cfg(not(all(target_os = "macos", feature = "live-dev")))]
#[path = "keychain.rs"]
mod keychain;
#[cfg(not(all(target_os = "macos", feature = "live-dev")))]
use keychain::Keychain;
#[cfg(all(target_os = "macos", feature = "live-dev"))]
use saved_login::Keychain;
#[cfg(windows)]
fn cloud_status(_: &Path) -> Result<i32> {
    Ok(0)
}

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
#[cfg(target_os = "macos")]
#[cfg(not(feature = "live-dev"))]
const SERVICE: &str = "cn.wayuwa.wao.mac.v1";
const HOST: &str = "https://wao.wayuwa.cn/api";
#[cfg(target_os = "macos")]
extern "C" {
    fn wao_alarm_setup();
    fn wao_chat_badge(unread: i64);
    fn wao_chat_alert(scope: *const libc::c_char, room: *const libc::c_char, title: *const libc::c_char) -> i32;
    fn wao_task_alarm(scope: *const libc::c_char, args: *const libc::c_char) -> *mut libc::c_char;
    fn wao_unlock() -> i32;
    fn wao_upgrade_prompt(window: *mut std::ffi::c_void, show: i32);
    fn wao_cloud_status(path: *const std::ffi::c_char) -> i32;
    fn wao_set_window_appearance(
        view: *mut std::ffi::c_void,
        dark: i32,
        r: f64,
        g: f64,
        b: f64,
        has_bg: i32,
    );
    fn wao_install_focus_tracker();
    fn wao_record_frontmost_external_app();
    fn wao_remember_window_return_app(view: *mut std::ffi::c_void);
    fn wao_activate_window(view: *mut std::ffi::c_void);
    fn wao_yield_activation_to_pid(pid: i32);
    fn wao_frontmost_app_pid() -> i32;
    fn wao_window_focus_state(view: *mut std::ffi::c_void) -> i32;
    fn wao_has_other_visible_appkit_panels(exclude_view: *mut std::ffi::c_void) -> i32;
    fn wao_show_main_window(view: *mut std::ffi::c_void);
    fn wao_hide_window_and_restore_focus(
        view: *mut std::ffi::c_void,
        is_main: i32,
        has_other_visible_windows: i32,
    );
    fn wao_install_custom_undo(view: *mut std::ffi::c_void);
    fn wao_reset_custom_undo_focus(view: *mut std::ffi::c_void);
    fn wao_install_presence_power_observer(cb: extern "C" fn(libc::c_int));
}

#[cfg(target_os = "macos")]
extern "C" fn on_mac_power_event(event_kind: libc::c_int) {
    let Some(app) = CHAT_APP.get() else {
        return;
    };
    match event_kind {
        1 => {
            app.state::<State>().trigger_presence_offline(
                presence_offline::OfflineReason::SystemSleep,
                app.package_info().version.to_string(),
            );
        }
        2 => {
            app.state::<State>().reset_presence_offline_dedup();
            orca_relay::notify_system_wake();
            orca_monitor::notify_system_wake(app);
            orca_handoff_queue::notify_online(app);
            orca_handoff_tracker::on_online(app);
            if let Some(main) = app.get_webview_window("main") {
                let _ = main.eval(
                    "if (!document.hidden && navigator.onLine) { \
                        window.dispatchEvent(new Event('online')); \
                        window.dispatchEvent(new CustomEvent('wao-presence-wake')); \
                    }",
                );
            }
        }
        _ => {}
    }
}

#[cfg(target_os = "macos")]
pub(super) fn yield_activation_to_pid(pid: u32) {
    if let Ok(pid) = i32::try_from(pid) {
        unsafe { wao_yield_activation_to_pid(pid) };
    }
}

#[cfg(target_os = "macos")]
pub(super) fn frontmost_app_pid() -> i32 {
    unsafe { wao_frontmost_app_pid() }
}

#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
struct FocusSnapshotProbe {
    bits: i32,
    snapshot: global_shortcuts::MainWindowSnapshot,
    query_failed: bool,
}

#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
fn window_label_kind(label: &str) -> &'static str {
    if label == "main" {
        "main"
    } else if label.starts_with("chat-") {
        "chat"
    } else if label.starts_with("lookup-") {
        "lookup"
    } else if label.starts_with("floating-") {
        "floating"
    } else if label.starts_with("drawing-") {
        "drawing"
    } else if label.starts_with("reader-") {
        "reader"
    } else if label.starts_with("screenshot-pin-") {
        "screenshot-pin"
    } else {
        "other"
    }
}

#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
fn focus_probe_from_result(
    label: &str,
    result: Result<i32>,
) -> FocusSnapshotProbe {
    match result {
        Ok(bits) => FocusSnapshotProbe {
            bits,
            snapshot: global_shortcuts::MainWindowSnapshot::from_focus_bits(bits),
            query_failed: false,
        },
        Err(err) => {
            eprintln!(
                "[wao-focus] query_window_focus_snapshot failed kind={} err={err}",
                window_label_kind(label)
            );
            FocusSnapshotProbe {
                bits: 0,
                snapshot: global_shortcuts::MainWindowSnapshot::default(),
                query_failed: true,
            }
        }
    }
}

#[cfg(target_os = "macos")]
fn run_with_webview_sync<T, F>(window: &tauri::WebviewWindow, task: F) -> Result<T>
where
    T: Send + 'static,
    F: FnOnce(*mut std::ffi::c_void) -> T + Send + 'static,
{
    if unsafe { libc::pthread_main_np() != 0 } {
        return Err("原生窗口状态同步不能在主线程阻塞调用".into());
    }
    let (tx, rx) = std::sync::mpsc::sync_channel::<T>(1);
    window.with_webview(move |view| {
        let _ = tx.send(task(view.inner()));
    })?;
    rx.recv_timeout(Duration::from_secs(2))
        .map_err(|err| match err {
            std::sync::mpsc::RecvTimeoutError::Timeout => "原生窗口状态同步超时".into(),
            std::sync::mpsc::RecvTimeoutError::Disconnected => "原生窗口状态同步通道已断开".into(),
        })
}

#[cfg(target_os = "macos")]
fn query_window_focus_probe(window: &tauri::WebviewWindow) -> FocusSnapshotProbe {
    let result = run_with_webview_sync(window, |view| unsafe { wao_window_focus_state(view) });
    focus_probe_from_result(window.label(), result)
}

#[cfg(target_os = "macos")]
fn query_window_focus_snapshot(
    window: &tauri::WebviewWindow,
) -> global_shortcuts::MainWindowSnapshot {
    query_window_focus_probe(window).snapshot
}

#[cfg(not(target_os = "macos"))]
#[allow(dead_code)]
fn query_window_focus_snapshot(
    window: &tauri::WebviewWindow,
) -> global_shortcuts::MainWindowSnapshot {
    let visible = window.is_visible().unwrap_or(false);
    let minimized = window.is_minimized().unwrap_or(false);
    let focused = window.is_focused().unwrap_or(false);
    global_shortcuts::MainWindowSnapshot {
        app_active: focused,
        visible,
        minimized,
        key_window: focused,
        full_screen: window.is_fullscreen().unwrap_or(false),
        has_attached_sheet: false,
        on_active_space: true,
    }
}

fn is_visible_other_window_label(label: &str, exclude_label: &str) -> bool {
    if label == exclude_label {
        return false;
    }
    label == "main"
        || label.starts_with("screenshot-pin-")
        || label.starts_with("floating-")
        || label.starts_with("drawing-")
        || label.starts_with("lookup-")
        || label.starts_with("reader-")
        || label.starts_with("chat-")
}

#[cfg(target_os = "macos")]
fn has_other_visible_wao_windows(app: &tauri::AppHandle, exclude_label: &str) -> bool {
    for (label, window) in app.webview_windows() {
        if !is_visible_other_window_label(&label, exclude_label) {
            continue;
        }
        let visible = window.is_visible().unwrap_or(false);
        if !visible {
            continue;
        }
        if label.starts_with("screenshot-pin-") {
            return true;
        }
        if !window.is_minimized().unwrap_or(false) {
            return true;
        }
    }
    if let Some(exclude_window) = app.get_webview_window(exclude_label) {
        let has_panel = match run_with_webview_sync(&exclude_window, |view| unsafe {
            wao_has_other_visible_appkit_panels(view) == 1
        }) {
            Ok(found) => found,
            Err(err) => {
                eprintln!(
                    "[wao-focus] has_other_visible_appkit_panels failed kind={} err={err}",
                    window_label_kind(exclude_label)
                );
                false
            }
        };
        if has_panel {
            return true;
        }
    } else if unsafe { wao_has_other_visible_appkit_panels(std::ptr::null_mut()) == 1 } {
        return true;
    }
    false
}

#[cfg(target_os = "macos")]
fn show_main_window_native(window: &tauri::WebviewWindow) {
    let _ = run_with_webview_sync(window, |view| unsafe {
        wao_show_main_window(view);
    });
}

#[cfg(target_os = "macos")]
pub(super) fn show_main_window_for_direct_media(app: &tauri::AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        show_main_window_native(&main);
    }
}

#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
fn supports_custom_undo_reset(label: &str) -> bool {
    label == "main"
        || label.starts_with("drawing-")
        || label.starts_with("floating-")
        || label.starts_with("chat-")
}

#[cfg(target_os = "macos")]
fn reset_custom_undo_focus(window: &tauri::WebviewWindow) {
    if !supports_custom_undo_reset(window.label()) {
        return;
    }
    let _ = window.with_webview(|view| unsafe {
        wao_reset_custom_undo_focus(view.inner());
    });
}

#[cfg(target_os = "macos")]
fn hide_window_and_restore_focus(
    window: &tauri::WebviewWindow,
    is_main: bool,
    has_other_visible_windows: bool,
) {
    let is_main_flag = i32::from(is_main);
    let other_flag = i32::from(has_other_visible_windows);
    let _ = run_with_webview_sync(window, move |view| unsafe {
        wao_reset_custom_undo_focus(view);
        wao_hide_window_and_restore_focus(view, is_main_flag, other_flag);
    });
}

#[cfg(target_os = "macos")]
fn apply_main_window_appearance(
    app: &tauri::AppHandle,
    appearance: &chat_bridge::SanitizedAppearance,
) {
    if let Some(main) = app.get_webview_window("main") {
        let dark = i32::from(appearance.dark);
        let (has_bg, r, g, b) = match appearance.bg_rgb {
            Some((r, g, b)) => (1, r, g, b),
            None => (0, 0.0, 0.0, 0.0),
        };
        let _ = main.with_webview(move |view| unsafe {
            wao_set_window_appearance(view.inner(), dark, r, g, b, has_bg);
        });
    }
}

fn show_main_for_quick_action(app: &tauri::AppHandle, action: &str) {
    if let Some(window) = app.get_webview_window("main") {
        #[cfg(target_os = "macos")]
        {
            let config = app.state::<global_shortcuts::GlobalShortcutState>().snapshot();
            if !global_shortcuts::should_focus_main_window(action, &config) {
                let _ = window.emit("quick", action);
                return;
            }
            unsafe { wao_record_frontmost_external_app() };
        }
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        let _ = window.emit("quick", action);
    }
}

fn communication_label(profile: &str) -> String {
    format!("chat-{}", hash(profile.as_bytes()))
}

fn active_communication_session(app: &tauri::AppHandle) -> Option<(String, bool)> {
    app.state::<State>()
        .http_session()
        .map(|session| (communication_label(&session.profile), session.client.is_some()))
}

fn is_communication_window_open(app: &tauri::AppHandle, label: &str) -> bool {
    #[cfg(target_os = "macos")]
    if chat_bridge::is_open(label) {
        return true;
    }
    app.get_webview_window(label)
        .is_some_and(|w| w.is_visible().unwrap_or(false))
}

#[cfg(windows)]
const CHAT_WINDOW_ICON: tauri::image::Image<'static> =
    tauri::include_image!("icons/icon-chat-macos.png");

#[cfg(windows)]
fn apply_windows_chat_identity(window: &tauri::WebviewWindow) {
    let _ = window.set_icon(CHAT_WINDOW_ICON.clone());
    if let Err(error) = windows_chat_window::apply_chat_taskbar_identity(window) {
        eprintln!("设置 Windows 消息任务栏标识失败: {error}");
    }
}

fn is_valid_weread_deep_link(raw: &str, url: &tauri::Url) -> bool {
    if raw.len() <= "weread://".len()
        || raw.len() > 2048
        || !raw
            .get(.."weread://".len())
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case("weread://"))
    {
        return false;
    }
    if url.scheme() != "weread"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
    {
        return false;
    }
    // Reject whitespace, control characters, and shell/command injection metacharacters
    // on the raw string before WHATWG URL normalization can strip tabs/newlines.
    let bytes = raw.as_bytes();
    for (idx, &b) in bytes.iter().enumerate() {
        let allowed = b.is_ascii_alphanumeric()
            || matches!(
                b,
                b'-' | b'.' | b'_' | b'~' | b':' | b'/' | b'?' | b'#' | b'=' | b'&' | b'%' | b',' | b'+'
            );
        if !allowed {
            return false;
        }
        if b == b'%' {
            let Some(&h1) = bytes.get(idx + 1) else {
                return false;
            };
            let Some(&h2) = bytes.get(idx + 2) else {
                return false;
            };
            if !h1.is_ascii_hexdigit() || !h2.is_ascii_hexdigit() {
                return false;
            }
            let hi = (h1 as char).to_digit(16).unwrap_or(0);
            let lo = (h2 as char).to_digit(16).unwrap_or(0);
            let decoded = (hi << 4) | lo;
            if decoded == 0x00 || decoded == 0x0a || decoded == 0x0d {
                return false;
            }
        }
    }
    let has_valid_host = match url.host_str() {
        Some(host) => {
            !host.is_empty()
                && !host.starts_with('.')
                && !host.ends_with('.')
                && !host.contains("..")
                && host
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
        }
        None => false,
    };
    if url.host_str().is_some() && !has_valid_host {
        return false;
    }
    let after_scheme = &raw["weread://".len()..];
    let raw_authority_and_path = after_scheme
        .split(['?', '#'])
        .next()
        .unwrap_or("");
    if raw_authority_and_path.split('/').any(|seg| seg == "..")
        || url.path().split('/').any(|seg| seg == "..")
    {
        return false;
    }
    let has_non_empty_path = url.path().split('/').any(|seg| !seg.is_empty());
    has_valid_host || has_non_empty_path
}

pub(super) fn external_link(raw: &str) -> Option<tauri::Url> {
    let url = tauri::Url::parse(raw).ok()?;
    if matches!(url.scheme(), "http" | "https") {
        return (url.has_host() && url.username().is_empty() && url.password().is_none())
            .then_some(url);
    }
    if url.scheme() == "weread" && is_valid_weread_deep_link(raw, &url) {
        return Some(url);
    }
    None
}

#[cfg(windows)]
#[derive(Clone)]
struct TrayChatTarget {
    label: String,
    room: String,
    message: Option<u64>,
}

#[cfg(windows)]
static TRAY_CHAT_TARGET: Mutex<Option<TrayChatTarget>> = Mutex::new(None);

fn valid_communication_room(room: &str) -> bool {
    room.len() == 32 && room.bytes().all(|b| b.is_ascii_hexdigit())
}

fn communication_message(args: &Value) -> Option<u64> {
    args["message"]
        .as_u64()
        .filter(|seq| (1..=9_007_199_254_740_991u64).contains(seq))
}

const CHAT_JUMP_LATEST_SCRIPT: &str =
    "window.waoPendingChatJumpLatest = true; window.dispatchEvent(new CustomEvent('wao-chat-jump-latest'));";

fn build_chat_in_app_shortcut_init_script(in_app_json: &str) -> String {
    format!(
        r#"(function(){{
window.__WAO_IN_APP_SHORTCUTS__={in_app_json};
if(window.__WAO_IN_APP_SHORTCUT_LISTENER__)return;
window.__WAO_IN_APP_SHORTCUT_LISTENER__=true;
var isMac=!/Windows/i.test(navigator.userAgent||'');
function matchCombo(e,raw){{
if(!raw||typeof raw!=='string')return false;
var parts=raw.trim().split('+').map(function(p){{return p.trim();}}).filter(Boolean);
if(parts.length<2)return false;
var key=parts.pop().toLowerCase();
var needMeta=false,needCtrl=false,needAlt=false,needShift=false;
for(var i=0;i<parts.length;i++){{
var m=parts[i].toLowerCase();
if(m==='commandorcontrol'||m==='cmdorctrl'){{if(isMac)needMeta=true;else needCtrl=true;}}
else if(m==='command'||m==='cmd'||m==='super'||m==='meta')needMeta=true;
else if(m==='control'||m==='ctrl')needCtrl=true;
else if(m==='alt'||m==='option')needAlt=true;
else if(m==='shift')needShift=true;
else return false;
}}
if(!(needMeta||needCtrl||needAlt))return false;
if(!!e.metaKey!==needMeta||!!e.ctrlKey!==needCtrl||!!e.altKey!==needAlt||!!e.shiftKey!==needShift)return false;
var code=e.code||'';
if(/^[a-z]$/.test(key))return code==='Key'+key.toUpperCase();
if(/^[0-9]$/.test(key))return code==='Digit'+key;
if(key==='slash'||key==='/'||key==='?')return code==='Slash';
if(/^f([1-9]|1[0-9]|20)$/.test(key))return code.toLowerCase()===key;
return false;
}}
window.addEventListener('keydown',function(e){{
if(e.defaultPrevented||e.repeat||e.isComposing||e.keyCode===229)return;
var cfg=window.__WAO_IN_APP_SHORTCUTS__;
var combo=cfg&&typeof cfg.chat_latest==='string'?cfg.chat_latest:'';
if(!combo||!matchCombo(e,combo))return;
e.preventDefault();e.stopPropagation();
window.waoPendingChatJumpLatest=true;
window.dispatchEvent(new CustomEvent('wao-chat-jump-latest',{{detail:{{source:'in-app-shortcut',id:'chat_latest'}}}}));
}},true);
}})();"#,
    )
}

fn sync_in_app_shortcuts_to_chat_windows(app: &tauri::AppHandle, json_str: &str) {
    let active_label = active_communication_session(app).map(|(label, _)| label);
    #[cfg(target_os = "macos")]
    chat_bridge::notify_in_app_shortcuts(active_label.as_deref(), json_str);

    let update_script = format!(
        "window.__WAO_IN_APP_SHORTCUTS__ = {json_str}; window.dispatchEvent(new CustomEvent('wao-in-app-shortcuts-changed', {{ detail: {json_str} }}));"
    );
    if let Some(target_label) = active_label {
        if let Some(chat_win) = app.get_webview_window(&target_label) {
            let _ = chat_win.eval(&update_script);
        }
    }
    for (win_label, win) in app.webview_windows() {
        if win_label.starts_with("chat-") {
            let _ = win.eval(&update_script);
        }
    }
}

fn open_communication_window(
    app: &tauri::AppHandle,
    label: &str,
    room: &str,
    message: Option<u64>,
    toggle: bool,
    floating: bool,
) -> Result<()> {
    if !room.is_empty() && !valid_communication_room(room) {
        return Err("会话编号无效".into());
    }
    static OPENING: Mutex<()> = Mutex::new(());
    let _opening = OPENING.lock().map_err(|_| "请重试打开消息窗口")?;
    let Some((active_label, connected)) = active_communication_session(app) else {
        return Err("请先解锁当前工作区".into());
    };
    if active_label != label {
        return Err("工作区已切换，请重试".into());
    }
    if !connected {
        return Err("登录并联网后即可使用消息".into());
    }
    // A fallback window may already own a draft. Reuse it on subsequent presses.
    if toggle {
        if app
            .state::<global_shortcuts::GlobalShortcutState>()
            .is_recording_paused()
        {
            return Ok(());
        }
        if let Some(window) = app.get_webview_window(label) {
            #[cfg(target_os = "macos")]
            {
                let snapshot = query_window_focus_snapshot(&window);
                if matches!(
                    global_shortcuts::decide_floating_window_toggle(snapshot, false, true),
                    global_shortcuts::FloatingWindowToggleAction::Hide
                ) {
                    let has_other_visible = has_other_visible_wao_windows(app, label);
                    hide_window_and_restore_focus(&window, false, has_other_visible);
                    app.state::<global_shortcuts::GlobalShortcutState>()
                        .set_last_hidden_chat_surface(Some(
                            global_shortcuts::ChatSurface::DetachedWindow,
                        ));
                    return Ok(());
                }
            }
            #[cfg(not(target_os = "macos"))]
            if window.is_visible()? && !window.is_minimized()? && window.is_focused()? {
                window.hide()?;
                return Ok(());
            }
        }
    }
    if !toggle {
        app.state::<global_shortcuts::GlobalShortcutState>()
            .set_last_hidden_chat_surface(None);
    }
    #[cfg(target_os = "macos")]
    if app.get_webview_window(label).is_none() {
        match chat_bridge::open_or_focus(app, label, room, message, toggle, floating) {
            Ok(()) => return Ok(()),
            Err(error) => eprintln!("启动独立消息子应用失败，回退内置窗口: {error}"),
        }
    }
    if let Some(window) = app.get_webview_window(label) {
        app.state::<global_shortcuts::GlobalShortcutState>()
            .set_last_hidden_chat_surface(None);
        let message = message.map_or_else(|| "undefined".to_owned(), |seq| seq.to_string());
        let notify = || window.eval(&format!(
            "window.waoPendingChatRoom = '{room}'; window.waoPendingChatMessage = {message}; window.dispatchEvent(new CustomEvent('wao-open-room', {{ detail: '{room}' }}));"
        ));
        if !room.is_empty() {
            notify()?;
        }
        #[cfg(windows)]
        apply_windows_chat_identity(&window);
        let _ = window.set_always_on_top(floating);
        #[cfg(target_os = "macos")]
        {
            let _ = run_with_webview_sync(&window, |view| unsafe {
                wao_remember_window_return_app(view);
                wao_activate_window(view);
            });
        }
        #[cfg(not(target_os = "macos"))]
        {
            window.show()?;
            window.unminimize()?;
            window.set_focus()?;
        }
        if room.is_empty() && !toggle {
            notify()?;
        } else if room.is_empty() && toggle {
            let _ = window.eval(CHAT_JUMP_LATEST_SCRIPT);
        }
    } else {
        #[cfg(target_os = "macos")]
        let prev_external_pid = unsafe {
            extern "C" {
                fn wao_capture_external_frontmost_pid() -> i32;
            }
            wao_capture_external_frontmost_pid()
        };
        let mut path = format!("index.html?communicationWindow=1&room={room}");
        if let Some(seq) = message {
            path.push_str(&format!("&message={seq}"));
        }
        let url = tauri::WebviewUrl::App(path.into());
        let in_app_init = build_chat_in_app_shortcut_init_script(
            &app.state::<global_shortcuts::GlobalShortcutState>()
                .in_app_snapshot()
                .to_json_string(),
        );
        let window = tauri::WebviewWindowBuilder::new(app, label, url)
            .title("WAO · 消息")
            .inner_size(1040., 760.)
            .min_inner_size(480., 400.)
            .always_on_top(floating)
            .initialization_script(&in_app_init)
            .build()?;
        if !active_communication_session(app).is_some_and(|(active, connected)| active == label && connected) {
            let _ = window.destroy();
            return Err("工作区已切换，请重试".into());
        }
        #[cfg(target_os = "macos")]
        let _ = window.with_webview(move |view| unsafe {
            extern "C" {
                fn wao_set_window_return_pid(view: *mut std::ffi::c_void, pid: i32);
            }
            wao_install_custom_undo(view.inner());
            direct_media::install_main_ui_delegate(view.inner());
            if prev_external_pid > 0 {
                wao_set_window_return_pid(view.inner(), prev_external_pid);
            }
            wao_activate_window(view.inner());
        });
        #[cfg(windows)]
        apply_windows_chat_identity(&window);
    }
    Ok(())
}

fn show_communication_window(
    app: &tauri::AppHandle,
    label: String,
    room: String,
    message: Option<u64>,
    floating: bool,
) {
    let app = app.clone();
    // On Windows, create the WebView outside the native event callback.
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(error) = open_communication_window(&app, &label, &room, message, false, floating) {
            eprintln!("打开消息窗口失败: {error}");
        }
    });
}

#[cfg(windows)]
fn open_windows_tray(app: &tauri::AppHandle) {
    let target = TRAY_CHAT_TARGET.lock().ok().and_then(|target| target.clone());
    if let Some(TrayChatTarget { label, room, message }) = target {
        if active_communication_session(app).is_some_and(|(active, connected)| active == label && connected)
            && is_communication_window_open(app, &label)
        {
            let floating = app
                .state::<global_shortcuts::GlobalShortcutState>()
                .snapshot()
                .is_floating(global_shortcuts::QuickOpenModule::Chat);
            show_communication_window(app, label, room, message, floating);
            return;
        }
    }
    // Older bundled interfaces still handle tray clicks through the main window.
    show_main_for_quick_action(app, "tray-click");
}

#[cfg(target_os = "macos")]
static CHAT_APP: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();

#[cfg(target_os = "macos")]
#[no_mangle]
extern "C" fn wao_open_orca_item(bot_id: *const libc::c_char, bot_item: u64) {
    let Some(app) = CHAT_APP.get() else { return };
    if bot_id.is_null() { return }
    let bot_id = unsafe { std::ffi::CStr::from_ptr(bot_id) }.to_string_lossy().into_owned();
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(error) = orca_bridge::open_bot_item(&app, &bot_id, (bot_item > 0).then_some(bot_item)) {
            eprintln!("打开 Orca 待决定卡片失败: {error}");
        }
    });
}

#[cfg(target_os = "macos")]
#[no_mangle]
extern "C" fn wao_open_chat_alert(scope: *const libc::c_char, room: *const libc::c_char) {
    let Some(app) = CHAT_APP.get() else { return };
    if scope.is_null() || room.is_null() { return }
    let scope = unsafe { std::ffi::CStr::from_ptr(scope) }.to_string_lossy();
    let room = unsafe { std::ffi::CStr::from_ptr(room) }.to_string_lossy();
    focus_message(app, &scope, &room);
}

fn focus_message(app: &tauri::AppHandle, scope: &str, room: &str) {
    if !active_communication_session(app).is_some_and(|(active, _)| active == scope) {
        return;
    }
    if room == "mentions" {
        show_main_for_quick_action(app, "comment-mentions");
    } else if is_communication_window_open(app, scope) {
        let floating = app
            .state::<global_shortcuts::GlobalShortcutState>()
            .snapshot()
            .is_floating(global_shortcuts::QuickOpenModule::Chat);
        show_communication_window(app, scope.to_owned(), room.to_owned(), None, floating);
    } else {
        show_main_for_quick_action(app, &format!("communication/{room}"));
    }
}

fn random() -> Result<String> {
    let mut b = [0; 32];
    getrandom::fill(&mut b).map_err(|_| "无法生成安全密钥")?;
    Ok(hex::encode(b))
}
fn hash(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}
fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}
fn valid(key: &str) -> bool {
    key.len() == 64 && key.bytes().all(|b| b.is_ascii_hexdigit())
}
fn connect(path: &Path, key: &str, readonly: bool) -> Result<Connection> {
    if !valid(key) {
        return Err("密钥格式错误".into());
    }
    let db = if readonly {
        Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?
    } else {
        Connection::open(path)?
    };
    db.pragma_update(None, "key", key)?;
    let cipher: String = db.query_row("PRAGMA cipher_version", [], |r| r.get(0))?;
    if cipher.is_empty() {
        return Err("本机加密组件不可用".into());
    }
    db.execute_batch(
        "PRAGMA temp_store=MEMORY; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=5000;",
    )?;
    let version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version > 1 || (readonly && version != 1) {
        return Err("不支持的资料版本".into());
    }
    if !readonly {
        db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;")?;
    }
    if !readonly && version == 0 {
        db.execute_batch(
            "BEGIN IMMEDIATE;
        CREATE TABLE records(id TEXT PRIMARY KEY,payload TEXT NOT NULL,deadline INTEGER NOT NULL);
        CREATE TABLE settings(id TEXT PRIMARY KEY,v TEXT NOT NULL);
        CREATE TABLE assets(hash TEXT PRIMARY KEY,data BLOB NOT NULL);
        CREATE VIRTUAL TABLE search USING fts5(id UNINDEXED,content,tokenize='trigram');
        PRAGMA user_version=1; COMMIT;",
        )?;
    }
    if !readonly {
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS domain_cache(
                cache_key TEXT PRIMARY KEY,
                payload TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS local_outbox(
                id TEXT PRIMARY KEY,
                domain TEXT NOT NULL,
                method TEXT NOT NULL,
                path TEXT NOT NULL,
                query TEXT NOT NULL DEFAULT '',
                body TEXT,
                created_at INTEGER NOT NULL,
                attempts INTEGER NOT NULL DEFAULT 0,
                last_error TEXT
            );
            CREATE TABLE IF NOT EXISTS media_cache(
                path TEXT PRIMARY KEY,
                file_name TEXT NOT NULL,
                content_type TEXT NOT NULL,
                byte_size INTEGER NOT NULL,
                sha256 TEXT NOT NULL,
                last_accessed INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS asset_refs(
                path TEXT NOT NULL,
                record_id TEXT NOT NULL,
                hash TEXT NOT NULL,
                PRIMARY KEY(path, record_id)
            );
            CREATE INDEX IF NOT EXISTS idx_records_deadline_nonzero ON records(deadline) WHERE deadline <> 0;
            CREATE INDEX IF NOT EXISTS idx_media_cache_sha256 ON media_cache(sha256);",
        )?;
    }
    Ok(db)
}

fn text<'a>(v: &'a Value, k: &str) -> Result<&'a str> {
    v[k].as_str().ok_or_else(|| format!("缺少 {k}").into())
}
fn read(db: &Connection, key: &str) -> Result<Option<String>> {
    Ok(db
        .query_row("SELECT v FROM settings WHERE id=?", [key], |r| r.get(0))
        .optional()?)
}
fn set(db: &Connection, key: &str, val: &str) -> Result<()> {
    db.execute("INSERT OR REPLACE INTO settings VALUES (?,?)", (key, val))?;
    Ok(())
}
const OVERSIZED_NOTE_DEFER_BYTES: usize = 256 * 1024;
const NOTE_PREVIEW_MAX_CHARS: usize = 500;
const MAX_DEFERRED_ASSET_REFS: usize = 500;

fn strip_base64_data_urls(input: &str) -> String {
    if !input.contains(";base64,") {
        return input.to_owned();
    }
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(pos) = rest.find("data:") {
        out.push_str(&rest[..pos]);
        let tail = &rest[pos..];
        let Some(marker) = tail.find(";base64,") else {
            out.push_str("data:");
            rest = &tail["data:".len()..];
            continue;
        };
        let header = &tail["data:".len()..marker];
        let valid_header = !header.is_empty()
            && header
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'+' | b'.' | b'-'));
        if !valid_header {
            out.push_str("data:");
            rest = &tail["data:".len()..];
            continue;
        }
        let after_marker = &tail[marker + ";base64,".len()..];
        let end = after_marker
            .find(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '+' | '/' | '=')))
            .unwrap_or(after_marker.len());
        rest = &after_marker[end..];
    }
    out.push_str(rest);
    out
}

fn strip_markdown_code_for_refs(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut in_fence: Option<(char, usize)> = None;
    for line in text.split_inclusive('\n') {
        let trimmed = line.trim_start_matches([' ', '\t']);
        if let Some((fc, flen)) = in_fence {
            let count = trimmed.chars().take_while(|&c| c == fc).count();
            if count >= flen && trimmed[count..].trim().is_empty() {
                in_fence = None;
            }
            continue;
        }
        let fence_char = trimmed.chars().next();
        if matches!(fence_char, Some('`' | '~')) {
            let fc = fence_char.unwrap();
            let count = trimmed.chars().take_while(|&c| c == fc).count();
            let lead_ws = line.len() - trimmed.len();
            if lead_ws <= 3 && count >= 3 {
                in_fence = Some((fc, count));
                continue;
            }
        }
        let mut chars = line.chars().peekable();
        while let Some(c) = chars.next() {
            if c == '`' {
                let mut closed = false;
                let mut buf = String::new();
                while let Some(nc) = chars.next() {
                    if nc == '`' {
                        closed = true;
                        break;
                    }
                    buf.push(nc);
                }
                if !closed {
                    out.push('`');
                    out.push_str(&buf);
                }
            } else {
                out.push(c);
            }
        }
    }
    out
}

fn collect_asset_paths_in_text(text: &str, found: &mut std::collections::BTreeSet<String>) {
    let mut rest = text;
    while let Some(pos) = rest.find("/api/") {
        let candidate = &rest[pos..];
        let end = candidate
            .find(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '/' | '_' | '-')))
            .unwrap_or(candidate.len());
        let token = &candidate[..end];
        if web_protocol::is_legacy_asset_path(token) {
            found.insert(token.to_owned());
        }
        rest = &candidate[end.max(5)..];
    }
}

fn collect_asset_paths_in_value(value: &Value, found: &mut std::collections::BTreeSet<String>) {
    match value {
        Value::String(s) => collect_asset_paths_in_text(s, found),
        Value::Array(arr) => {
            for item in arr {
                collect_asset_paths_in_value(item, found);
            }
        }
        Value::Object(map) => {
            for v in map.values() {
                collect_asset_paths_in_value(v, found);
            }
        }
        _ => {}
    }
}

fn collect_asset_paths_in_tiptap(node: &Value, found: &mut std::collections::BTreeSet<String>) {
    match node {
        Value::Array(arr) => {
            for child in arr {
                collect_asset_paths_in_tiptap(child, found);
            }
        }
        Value::Object(map) => {
            if map.get("type").and_then(Value::as_str) == Some("codeBlock") {
                return;
            }
            if map
                .get("marks")
                .and_then(Value::as_array)
                .is_some_and(|marks| {
                    marks
                        .iter()
                        .any(|m| m.get("type").and_then(Value::as_str) == Some("code"))
                })
            {
                return;
            }
            if let Some(attrs) = map.get("attrs") {
                collect_asset_paths_in_value(attrs, found);
            }
            if let Some(marks) = map.get("marks").and_then(Value::as_array) {
                for mark in marks {
                    if let Some(attrs) = mark.get("attrs") {
                        collect_asset_paths_in_value(attrs, found);
                    }
                }
            }
            if let Some(text) = map.get("text").and_then(Value::as_str) {
                let stripped = strip_markdown_code_for_refs(text);
                collect_asset_paths_in_text(&stripped, found);
            }
            if let Some(content) = map.get("content") {
                collect_asset_paths_in_tiptap(content, found);
            }
        }
        _ => {}
    }
}

fn extract_asset_refs_from_row(row: &Value) -> Vec<String> {
    let mut found = std::collections::BTreeSet::new();
    if let Some(body) = row["value"]["body"].as_str() {
        if !body.is_empty() {
            let stripped = strip_markdown_code_for_refs(body);
            collect_asset_paths_in_text(&stripped, &mut found);
        }
    }
    if let Some(md) = row["value"]["rich"]["markdown"].as_str() {
        if !md.is_empty() {
            let stripped = strip_markdown_code_for_refs(md);
            collect_asset_paths_in_text(&stripped, &mut found);
        }
    }
    if let Some(doc) = row["value"]["rich"].get("document") {
        collect_asset_paths_in_tiptap(doc, &mut found);
    }
    if let Some(files) = row["files"].as_array() {
        for f in files {
            if let Some(path) = f["path"].as_str() {
                if !path.is_empty() {
                    found.insert(path.to_owned());
                }
            }
        }
    }
    found.into_iter().take(MAX_DEFERRED_ASSET_REFS).collect()
}

fn infer_drawing_engine(row: &Value) -> &'static str {
    let candidate = row["web"]["engine"]
        .as_str()
        .or_else(|| row["value"]["engine"].as_str());
    match candidate {
        Some("drawio") => return "drawio",
        Some("excalidraw") => return "excalidraw",
        _ => {}
    }
    let scene = row["value"]["body"]
        .as_str()
        .or_else(|| row["web"]["sceneJson"].as_str());
    if let Some(s) = scene {
        if s.contains("\"wao-drawio\"") {
            if let Ok(parsed) = serde_json::from_str::<Value>(s) {
                if parsed["type"].as_str() == Some("wao-drawio") {
                    return "drawio";
                }
            }
        }
    }
    "excalidraw"
}

fn extract_plain_text_from_tiptap(node: &Value, out: &mut String, limit: Option<usize>) {
    if let Some(max) = limit {
        if out.chars().count() >= max {
            return;
        }
    }
    match node {
        Value::Array(arr) => {
            for child in arr {
                extract_plain_text_from_tiptap(child, out, limit);
                if let Some(max) = limit {
                    if out.chars().count() >= max {
                        break;
                    }
                }
            }
        }
        Value::Object(map) => {
            if let Some(text) = map.get("text").and_then(Value::as_str) {
                let clean = strip_base64_data_urls(text);
                if let Some(max) = limit {
                    let rem = max.saturating_sub(out.chars().count());
                    out.extend(clean.chars().take(rem));
                } else {
                    out.push_str(&clean);
                }
                return;
            }
            let kind = map.get("type").and_then(Value::as_str);
            if kind == Some("hardBreak") {
                out.push('\n');
                return;
            }
            if let Some(content) = map.get("content") {
                extract_plain_text_from_tiptap(content, out, limit);
                let within_limit = limit.is_none_or(|max| out.chars().count() < max);
                if within_limit
                    && matches!(kind, Some("paragraph" | "heading" | "listItem"))
                {
                    out.push('\n');
                }
            }
        }
        _ => {}
    }
}

fn json_len_hint(v: &Value) -> usize {
    match v {
        Value::Null => 0,
        Value::String(s) => s.len(),
        _ => v.to_string().len(),
    }
}

fn estimate_row_heavy_bytes(row: &Value) -> usize {
    row["value"]["body"].as_str().map_or(0, str::len)
        + row["base"]["body"].as_str().map_or(0, str::len)
        + json_len_hint(&row["value"]["rich"])
        + json_len_hint(&row["web"]["content"])
        + row["web"]["blocks"]
            .as_array()
            .filter(|b| !b.is_empty())
            .map_or(0, |b| Value::Array(b.clone()).to_string().len())
        + row["web"]["sceneJson"].as_str().map_or(0, str::len)
}

fn is_clean_deferrable_row(row: &Value) -> bool {
    if row["bodyDeferred"] == true
        || row["dirty"] == true
        || row["deleted"] == true
        || row["purge"] == true
        || row.get("flight").is_some_and(|v| !v.is_null())
        || row.get("taskFlight").is_some_and(|v| !v.is_null())
        || row.get("conflict").is_some_and(|v| !v.is_null())
        || row.get("blocked").is_some_and(|v| !v.is_null())
        || row["copies"].as_array().is_some_and(|c| !c.is_empty())
    {
        return false;
    }
    matches!(
        row["value"]["kind"].as_str(),
        Some("doc" | "drawing" | "note")
    )
}

fn slim_record_for_snapshot(row: &Value) -> Option<Value> {
    if !is_clean_deferrable_row(row) {
        return None;
    }
    let kind = row["value"]["kind"].as_str()?;
    let has_heavy = row["value"]["body"].as_str().is_some_and(|s| !s.is_empty())
        || row["value"].get("rich").is_some_and(|v| !v.is_null())
        || row["web"].get("content").is_some_and(|v| !v.is_null())
        || row["web"]["blocks"]
            .as_array()
            .is_some_and(|b| !b.is_empty())
        || row["web"]["sceneJson"]
            .as_str()
            .is_some_and(|s| !s.is_empty())
        || row["base"]["body"].as_str().is_some_and(|s| !s.is_empty())
        || row["base"].get("rich").is_some_and(|v| !v.is_null());
    if !has_heavy {
        return None;
    }
    if kind == "note" && estimate_row_heavy_bytes(row) <= OVERSIZED_NOTE_DEFER_BYTES {
        return None;
    }

    let mut slim = row.clone();
    let drawing_engine = (kind == "drawing").then(|| infer_drawing_engine(row));
    let note_preview = if kind == "note" {
        let mut preview = String::new();
        if let Some(doc) = row["value"]["rich"].get("document") {
            if !doc.is_null() {
                extract_plain_text_from_tiptap(doc, &mut preview, Some(NOTE_PREVIEW_MAX_CHARS));
            }
        }
        let trimmed = preview.trim().to_owned();
        if !trimmed.is_empty() {
            trimmed
        } else {
            let fallback = row["value"]["rich"]["markdown"]
                .as_str()
                .filter(|s| !s.is_empty())
                .or_else(|| row["value"]["body"].as_str())
                .unwrap_or("");
            strip_base64_data_urls(fallback)
                .chars()
                .take(NOTE_PREVIEW_MAX_CHARS)
                .collect()
        }
    } else {
        String::new()
    };

    if let Some(val) = slim.get_mut("value").and_then(Value::as_object_mut) {
        val.insert("body".into(), json!(note_preview));
        val.insert("rich".into(), Value::Null);
        if let Some(engine) = drawing_engine {
            val.insert("engine".into(), json!(engine));
        }
    }
    if let Some(base) = slim.get_mut("base").and_then(Value::as_object_mut) {
        base.insert("body".into(), json!(""));
        base.insert("rich".into(), Value::Null);
        if let Some(engine) = drawing_engine {
            base.insert("engine".into(), json!(engine));
        }
    }
    if let Some(web) = slim.get_mut("web").and_then(Value::as_object_mut) {
        web.remove("content");
        web.remove("blocks");
        web.remove("sceneJson");
        if let Some(engine) = drawing_engine {
            web.insert("engine".into(), json!(engine));
        }
    }
    let refs = if kind == "drawing" {
        Vec::new()
    } else {
        extract_asset_refs_from_row(row)
    };
    if let Some(obj) = slim.as_object_mut() {
        obj.insert("bodyDeferred".into(), json!(true));
        if refs.is_empty() {
            obj.remove("deferredAssetRefs");
        } else {
            obj.insert("deferredAssetRefs".into(), json!(refs));
        }
    }
    Some(slim)
}

fn merge_deferred_row(incoming: &Value, existing: &Value) -> Value {
    let mut merged = incoming.clone();
    if let (Some(dst), Some(src)) = (
        merged.get_mut("value").and_then(Value::as_object_mut),
        existing.get("value").and_then(Value::as_object),
    ) {
        if let Some(body) = src.get("body") {
            dst.insert("body".into(), body.clone());
        }
        if let Some(rich) = src.get("rich") {
            dst.insert("rich".into(), rich.clone());
        }
        if !dst.contains_key("engine") {
            if let Some(engine) = src.get("engine") {
                dst.insert("engine".into(), engine.clone());
            }
        }
    }
    if let (Some(dst), Some(src)) = (
        merged.get_mut("base").and_then(Value::as_object_mut),
        existing.get("base").and_then(Value::as_object),
    ) {
        if let Some(body) = src.get("body") {
            dst.insert("body".into(), body.clone());
        }
        if let Some(rich) = src.get("rich") {
            dst.insert("rich".into(), rich.clone());
        }
        if !dst.contains_key("engine") {
            if let Some(engine) = src.get("engine") {
                dst.insert("engine".into(), engine.clone());
            }
        }
    }
    if let (Some(dst), Some(src)) = (
        merged.get_mut("web").and_then(Value::as_object_mut),
        existing.get("web").and_then(Value::as_object),
    ) {
        for field in ["content", "blocks", "sceneJson"] {
            if !dst.contains_key(field) {
                if let Some(val) = src.get(field) {
                    dst.insert(field.into(), val.clone());
                }
            }
        }
    }
    if let Some(obj) = merged.as_object_mut() {
        obj.remove("bodyDeferred");
        obj.remove("deferredAssetRefs");
    }
    merged
}

fn sync_asset_refs(tx: &rusqlite::Transaction<'_>, id: &str, row: &Value) -> Result<()> {
    tx.execute("DELETE FROM asset_refs WHERE record_id=?", [id])?;
    if row["deleted"] == true || row["deadline"].as_i64().unwrap_or(0) < 0 {
        return Ok(());
    }
    if let Some(files) = row["files"].as_array() {
        for f in files {
            if let (Some(path), Some(h)) = (f["path"].as_str(), f["hash"].as_str()) {
                if !path.is_empty() && !h.is_empty() {
                    tx.execute(
                        "INSERT OR REPLACE INTO asset_refs (path, record_id, hash) VALUES (?,?,?)",
                        params![path, id, h],
                    )?;
                }
            }
        }
    }
    Ok(())
}

fn record_get(db: &Connection, key: &str) -> Result<Value> {
    let raw: Option<String> = db
        .query_row(
            "SELECT payload FROM records WHERE id=? AND (deadline=0 OR deadline>?)",
            params![key, now()],
            |r| r.get(0),
        )
        .optional()?;
    match raw {
        Some(payload) => Ok(serde_json::from_str(&payload)?),
        None => Ok(Value::Null),
    }
}

pub(super) fn may_be_doc_or_note_record(raw: &str) -> bool {
    raw.contains("\"kind\":\"doc\"")
        || raw.contains("\"kind\":\"note\"")
        || raw.contains("\"kind\": \"doc\"")
        || raw.contains("\"kind\": \"note\"")
}

fn commit_touches_search_docs(rows: &Value) -> bool {
    let Some(items) = rows.as_array() else {
        return true;
    };
    items.iter().any(|row| {
        if row["purge"] == true {
            return true;
        }
        match row["value"]["kind"].as_str() {
            Some("doc" | "note") | None => true,
            Some(_) => false,
        }
    })
}

fn search_docs_snapshot_with_deadline(db: &Connection) -> Result<(Vec<Value>, Option<i64>)> {
    let mut stmt = db.prepare(
        "SELECT payload, deadline FROM records WHERE deadline=0 OR deadline>? ORDER BY rowid DESC",
    )?;
    let mut rows = stmt.query([now()])?;
    let mut out = Vec::new();
    let mut earliest_deadline: Option<i64> = None;
    while let Some(r) = rows.next()? {
        let deadline: i64 = r.get(1)?;
        if deadline > 0 {
            earliest_deadline = Some(match earliest_deadline {
                Some(prev) => prev.min(deadline),
                None => deadline,
            });
        }
        let raw = r.get_ref(0)?.as_str()?;
        if !may_be_doc_or_note_record(raw) {
            continue;
        }
        let Ok(row) = serde_json::from_str::<Value>(raw) else {
            continue;
        };
        if row["deleted"] == true {
            continue;
        }
        let kind = row["value"]["kind"].as_str().unwrap_or("");
        if kind != "doc" && kind != "note" {
            continue;
        }
        if row["web"]["archived"] == true {
            continue;
        }
        let v = &row["value"];
        let raw_web = &row["web"];
        let mut plain = String::new();
        if let Some(doc) = v["rich"].get("document") {
            if !doc.is_null() {
                extract_plain_text_from_tiptap(doc, &mut plain, None);
            }
        }
        let body = if !plain.trim().is_empty() {
            plain
        } else {
            let fallback = v["rich"]["markdown"]
                .as_str()
                .filter(|s| !s.is_empty())
                .or_else(|| v["body"].as_str())
                .unwrap_or("");
            strip_base64_data_urls(fallback)
        };
        let kb_id = if kind == "note" {
            json!("kb-notes")
        } else {
            v["parent"].clone()
        };
        let folder_id = if let Some(folder) = v["folder"].as_str().filter(|s| !s.is_empty()) {
            json!(folder)
        } else if kind == "note" {
            json!("kb-notes-f")
        } else {
            json!(format!("f-{}", v["parent"].as_str().unwrap_or("")))
        };
        let updated = raw_web["updated"].as_str().unwrap_or("");
        let created = raw_web["created"].as_str().unwrap_or(updated);
        let rev = raw_web["rev"]
            .as_i64()
            .or_else(|| {
                v["version"]
                    .as_str()
                    .and_then(|s| s.split(':').next())
                    .and_then(|s| s.parse::<i64>().ok())
            })
            .unwrap_or(1);
        let mut item = json!({
            "id": v["id"],
            "title": v["title"].as_str().unwrap_or(""),
            "kbId": kb_id,
            "folderId": folder_id,
            "author": raw_web["author"].as_str().unwrap_or(""),
            "created": created,
            "updated": updated,
            "rev": rev,
            "tags": raw_web["tags"].as_array().cloned().unwrap_or_default(),
            "links": raw_web["links"].as_array().cloned().unwrap_or_default(),
            "backlinks": raw_web["backlinks"].as_array().cloned().unwrap_or_default(),
            "archived": false,
            "blocks": [],
            "content": { "version": 1, "document": null, "markdown": body },
            "bodyLoaded": true,
            "detailLoaded": false,
        });
        if let Some(obj) = item.as_object_mut() {
            if let Some(page_type) = raw_web.get("pageType") {
                obj.insert("pageType".into(), page_type.clone());
            }
            if let Some(drawing_id) = raw_web.get("drawingId") {
                obj.insert("drawingId".into(), drawing_id.clone());
            }
        }
        out.push(item);
    }
    Ok((out, earliest_deadline))
}

#[cfg(test)]
fn search_docs_snapshot(db: &Connection) -> Result<Vec<Value>> {
    search_docs_snapshot_with_deadline(db).map(|(docs, _)| docs)
}

fn commit(db: &mut Connection, rows: &Value) -> Result<()> {
    let tx = db.transaction()?;
    for row in rows.as_array().ok_or("资料格式错误")? {
        let id = text(row, "key")?;
        if row["purge"] == true {
            tx.execute("DELETE FROM search WHERE id=?", [id])?;
            tx.execute("DELETE FROM records WHERE id=?", [id])?;
            tx.execute("DELETE FROM asset_refs WHERE record_id=?", [id])?;
            continue;
        }
        let existing_raw: Option<String> = if row["bodyDeferred"] == true {
            tx.query_row("SELECT payload FROM records WHERE id=?", [id], |r| r.get(0))
                .optional()?
        } else {
            None
        };
        let owned_row = if let Some(raw) = existing_raw {
            let existing: Value = serde_json::from_str(&raw)?;
            merge_deferred_row(row, &existing)
        } else if row["bodyDeferred"] == true {
            let mut stripped = row.clone();
            if let Some(obj) = stripped.as_object_mut() {
                obj.remove("bodyDeferred");
                obj.remove("deferredAssetRefs");
            }
            stripped
        } else {
            row.clone()
        };
        let v = &owned_row["value"];
        let deadline = owned_row["deadline"].as_i64().unwrap_or(0);
        if v["shared"] == true && deadline == 0 {
            return Err("缺少共享授权".into());
        }
        tx.execute("DELETE FROM search WHERE id=?", [id])?;
        tx.execute("DELETE FROM records WHERE id=?", [id])?;
        tx.execute(
            "INSERT INTO records VALUES (?,?,?)",
            params![id, owned_row.to_string(), deadline],
        )?;
        if owned_row["deleted"] != true && deadline >= 0 {
            let content = format!(
                "{}\n{}",
                text(v, "title")?,
                if v["kind"] == "drawing" {
                    ""
                } else {
                    v["body"].as_str().unwrap_or("")
                }
            );
            tx.execute("INSERT INTO search VALUES (?,?)", (id, content))?;
        }
        sync_asset_refs(&tx, id, &owned_row)?;
    }
    tx.commit()?;
    Ok(())
}
fn list(db: &Connection, q: &str) -> Result<Vec<Value>> {
    let trigram = q.chars().count() >= 3;
    let mut stmt = db.prepare(if trigram {
        "SELECT payload FROM records WHERE (deadline=0 OR deadline>?) AND
      (?='' OR id IN (SELECT id FROM search WHERE content MATCH ?)) ORDER BY rowid DESC"
    } else {
        "SELECT payload FROM records WHERE (deadline=0 OR deadline>?) AND
      (?='' OR id IN (SELECT id FROM search WHERE content LIKE ? ESCAPE '\\')) ORDER BY rowid DESC"
    })?;
    let pattern = format!(
        "%{}%",
        q.replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_")
    );
    let pattern = if trigram {
        format!("\"{}\"", q.replace('"', "\"\""))
    } else {
        pattern
    };
    let mut rows = stmt.query(params![now(), q, pattern])?;
    let mut result = vec![];
    while let Some(r) = rows.next()? {
        result.push(serde_json::from_str(&r.get::<_, String>(0)?)?)
    }
    Ok(result)
}

// Return an expired draft only after the authenticated server has returned the matching item.
fn renewed(db: &Connection, items: &[Value]) -> Result<Vec<Value>> {
    let mut stmt = db.prepare("SELECT payload FROM records WHERE deadline<>0 AND deadline<=?")?;
    let mut rows = stmt.query([now()])?;
    let mut result = vec![];
    while let Some(r) = rows.next()? {
        let mut row: Value = serde_json::from_str(&r.get::<_, String>(0)?)?;
        if items
            .iter()
            .any(|item| item["kind"] == row["value"]["kind"] && item["id"] == row["value"]["id"])
        {
            if row["blocked"] == "权限待复核" {
                row["blocked"] = Value::Null
            }
            result.push(row);
        }
    }
    Ok(result)
}

// Retain the newest representative of each period for this installation only.
fn retained(stamps: &mut [i64]) -> std::collections::HashSet<i64> {
    use chrono::{DateTime, Datelike};
    use std::collections::HashSet;
    stamps.sort_unstable_by(|a, b| b.cmp(a));
    let (mut days, mut weeks, mut months) = (HashSet::new(), HashSet::new(), HashSet::new());
    let mut keep = HashSet::new();
    for &stamp in stamps.iter() {
        let Some(date) = DateTime::from_timestamp(stamp, 0) else {
            continue;
        };
        let d = days.len() < 30 && days.insert(date.date_naive());
        let w = weeks.len() < 12 && weeks.insert(date.iso_week());
        let m = months.len() < 12 && months.insert((date.year(), date.month()));
        if d || w || m {
            keep.insert(stamp);
        }
    }
    keep
}
fn rotate(dir: &Path, device: &str) -> Result<()> {
    let prefix = format!("WAO-{device}-");
    let mut files = vec![];
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        if !entry.file_type()?.is_file() {
            continue;
        }
        let name = entry.file_name();
        let Some((ts, digest)) = name
            .to_str()
            .and_then(|n| n.strip_prefix(&prefix))
            .and_then(|n| n.strip_suffix(".waobak"))
            .and_then(|n| n.split_once('-'))
        else {
            continue;
        };
        if let Ok(t) = ts.parse::<i64>() {
            if valid(digest) {
                files.push((t, digest.to_owned(), entry.path()));
            }
        }
    }
    let keep = retained(&mut files.iter().map(|f| f.0).collect::<Vec<_>>());
    for (ts, digest, path) in files {
        if !keep.contains(&ts) && file_hash(&path)? == digest {
            fs::remove_file(path)?
        }
    }
    Ok(())
}

const PART: u64 = 1024 * 1024;
struct Scratch(PathBuf);
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}
fn file_hash(path: &Path) -> Result<String> {
    let mut sha = Sha256::new();
    std::io::copy(&mut fs::File::open(path)?, &mut sha)?;
    Ok(hex::encode(sha.finalize()))
}
fn cloud_copy(temp: &Path, dir: &Path, device: &str, digest: &str) -> Result<PathBuf> {
    let target = dir.join(format!("WAO-{device}-{}-{digest}.waobak", now()));
    let partial = Scratch(target.with_extension("partial"));
    let mut out = fs::File::create_new(&partial.0)?;
    std::io::copy(&mut fs::File::open(temp)?, &mut out)?;
    out.sync_all()?;
    drop(out);
    if file_hash(&partial.0)? != digest {
        return Err("备份副本校验失败".into());
    }
    fs::rename(&partial.0, &target)?;
    Ok(target)
}
#[cfg(target_os = "macos")]
fn cloud_status(path: &Path) -> Result<i32> {
    use std::os::unix::ffi::OsStrExt;
    let path = std::ffi::CString::new(path.as_os_str().as_bytes())?;
    Ok(unsafe { wao_cloud_status(path.as_ptr()) })
}
fn backup_payload(id: &Value, digest: &str) -> Value {
    json!({"account":id["account"],"member":id["member"],"device":id["device"],"digest":digest})
}
fn upload(c: &Client, id: &Value, path: &Path, digest: &str) -> Result<()> {
    use std::io::Read;
    let mut input = fs::File::open(path)?;
    let size = input.metadata()?.len();
    if size > PART * 16384 {
        return Err("备份超过服务器 16 GiB 限制".into());
    }
    let mut payload = backup_payload(id, digest);
    for index in 0..size.div_ceil(PART) {
        let mut bytes = vec![0; (size - index * PART).min(PART) as usize];
        input.read_exact(&mut bytes)?;
        payload["index"] = json!(index);
        payload["data"] = json!(STANDARD.encode(bytes));
        let result = request(c, "backups/put", &payload)?;
        if result == digest {
            return Ok(());
        }
        if result != index {
            return Err("分片回执无效".into());
        }
    }
    payload["data"] = Value::Null;
    if request(c, "backups/finish", &payload)? != digest {
        return Err("服务器摘要不匹配".into());
    }
    Ok(())
}
fn download(c: &Client, id: &Value, path: &Path, args: &Value) -> Result<()> {
    use std::io::Write;
    let digest = text(args, "digest")?;
    let size = args["size"]
        .as_u64()
        .filter(|s| (4096..=16384 * PART).contains(s))
        .ok_or("备份大小无效")?;
    let mut payload = backup_payload(id, digest);
    let mut file = fs::File::create_new(path)?;
    let chunks = args["chunked"] == true || args["chunked"] == 1;
    for index in 0..if chunks { size.div_ceil(PART) } else { 1 } {
        payload["index"] = json!(index);
        let response = request(c, if chunks { "backups/get" } else { "backups" }, &payload)?;
        let bytes = STANDARD.decode(response.as_str().ok_or("备份数据无效")?)?;
        file.write_all(&bytes)?;
    }
    file.sync_all()?;
    if file.metadata()?.len() != size || file_hash(path)? != digest {
        return Err("服务端备份校验失败".into());
    }
    Ok(())
}

fn snapshot(db: &Connection, dest: &Path, password: &str) -> Result<()> {
    if !valid(password) || dest.exists() {
        return Err("恢复密钥无效或备份已存在".into());
    }
    db.execute(
        "ATTACH DATABASE ? AS snapshot KEY ?",
        (dest.to_str().ok_or("路径无效")?, password),
    )?;
    let res =
        db.execute_batch("SELECT sqlcipher_export('snapshot'); PRAGMA snapshot.user_version=1;");
    db.execute_batch("DETACH DATABASE snapshot;")?;
    res?;
    let copy = connect(dest, password, true)?;
    let check: String = copy.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
    if check != "ok" {
        return Err("备份校验失败".into());
    }
    Ok(())
}

#[cfg(target_os = "macos")]
#[path = "local_update.rs"]
mod local_update;
#[cfg(target_os = "macos")]
#[path = "main_update.rs"]
mod main_update;

enum PreparedUpdate {
    Server(Box<tauri_plugin_updater::Update>, Vec<u8>),
    #[cfg(target_os = "macos")]
    Local(local_update::Release, Vec<u8>),
}

impl PreparedUpdate {
    fn version(&self) -> &str {
        match self {
            Self::Server(u, _) => &u.version,
            #[cfg(target_os = "macos")]
            Self::Local(u, _) => &u.version,
        }
    }

    fn metadata(&self) -> Value {
        match self {
            Self::Server(u, _) => json!({"version":u.version, "notes":u.body}),
            #[cfg(target_os = "macos")]
            Self::Local(u, _) => json!({"version":u.version, "notes":u.notes}),
        }
    }
}
struct SearchDocsCache {
    docs: Arc<Value>,
    earliest_deadline: Option<i64>,
}

struct Vault {
    #[cfg(target_os = "macos")]
    files: Arc<Mutex<local_files::Files>>,
    cookies: Arc<reqwest::cookie::Jar>,
    prepared: Option<PreparedUpdate>,
    profile: String,
    db: Connection,
    screenshot_key: String,
    root: PathBuf,
    preview: Option<Connection>,
    search_docs_cache: Option<SearchDocsCache>,
}

impl Vault {
    fn search_docs_cached(&mut self) -> Result<Value> {
        let current = now();
        if let Some(cached) = &self.search_docs_cache {
            if cached.earliest_deadline.is_none_or(|d| d > current) {
                return Ok((*cached.docs).clone());
            }
        }
        let (docs, earliest_deadline) = search_docs_snapshot_with_deadline(&self.db)?;
        let value = Arc::new(Value::Array(docs));
        let cloned = (*value).clone();
        self.search_docs_cache = Some(SearchDocsCache {
            docs: value,
            earliest_deadline,
        });
        Ok(cloned)
    }

    fn invalidate_search_docs_cache(&mut self) {
        self.search_docs_cache = None;
    }
}

struct OpenedVault {
    vault: Vault,
    client: Option<Client>,
}

#[derive(Clone)]
struct HttpSession {
    profile: String,
    root: PathBuf,
    cookies: Arc<reqwest::cookie::Jar>,
    client: Option<Client>,
}

#[derive(Default)]
struct AvatarCache {
    profile: String,
    entries: std::collections::HashMap<String, Vec<u8>>,
}

// Strict lock hierarchy to prevent deadlocks:
// 1. `vault` (SQLCipher DB & workspace state)
// 2. `http` (session identity & thread-safe reqwest::Client)
// 3. `avatars` (versioned avatar memory cache)
#[derive(Clone, Default)]
struct State {
    vault: Arc<Mutex<Option<Vault>>>,
    http: Arc<RwLock<Option<HttpSession>>>,
    avatars: Arc<RwLock<AvatarCache>>,
    presence: Arc<presence_offline::PresenceOfflineStore>,
}

impl State {
    fn lock_vault(&self) -> std::sync::LockResult<std::sync::MutexGuard<'_, Option<Vault>>> {
        self.vault.lock()
    }

    fn http_session(&self) -> Option<HttpSession> {
        self.http.read().ok().and_then(|guard| guard.clone())
    }

    fn client_for(&self, profile: &str) -> Option<Client> {
        self.http.read().ok().and_then(|guard| {
            guard
                .as_ref()
                .filter(|session| session.profile == profile)
                .and_then(|session| session.client.clone())
        })
    }

    fn has_client(&self, profile: &str) -> bool {
        self.http.read().ok().is_some_and(|guard| {
            guard
                .as_ref()
                .is_some_and(|session| session.profile == profile && session.client.is_some())
        })
    }

    fn is_session_matching(
        &self,
        profile: &str,
        cookies: &Arc<reqwest::cookie::Jar>,
    ) -> bool {
        self.http.read().ok().is_some_and(|guard| {
            guard
                .as_ref()
                .is_some_and(|session| session.profile == profile && Arc::ptr_eq(&session.cookies, cookies))
        })
    }

    fn get_avatar(&self, profile: &str, path: &str) -> Option<Vec<u8>> {
        self.avatars
            .read()
            .ok()
            .filter(|cache| cache.profile == profile)
            .and_then(|cache| cache.entries.get(path).cloned())
    }

    fn put_avatar(
        &self,
        profile: &str,
        cookies: &Arc<reqwest::cookie::Jar>,
        path: String,
        bytes: Vec<u8>,
    ) -> bool {
        // Follows lock order: http.read (2) -> avatars.write (3); never acquires vault (1).
        let Ok(http) = self.http.read() else {
            return false;
        };
        if !http
            .as_ref()
            .is_some_and(|session| session.profile == profile && Arc::ptr_eq(&session.cookies, cookies))
        {
            return false;
        }
        let Ok(mut cache) = self.avatars.write() else {
            return false;
        };
        if cache.profile != profile {
            cache.entries.clear();
            cache.profile = profile.to_owned();
        }
        if cache.entries.len() >= 256 && !cache.entries.contains_key(&path) {
            cache.entries.clear();
        }
        cache.entries.insert(path, bytes);
        true
    }

    fn replace_vault(&self, opened: OpenedVault) -> Result<()> {
        let session = HttpSession {
            profile: opened.vault.profile.clone(),
            root: opened.vault.root.clone(),
            cookies: opened.vault.cookies.clone(),
            client: opened.client,
        };
        let mut vault_guard = self.vault.lock().map_err(|_| "工作区已锁定")?;
        let mut http_guard = self.http.write().map_err(|_| "工作区已锁定")?;
        let mut avatar_guard = self.avatars.write().map_err(|_| "工作区已锁定")?;
        if avatar_guard.profile != session.profile {
            avatar_guard.entries.clear();
            avatar_guard.profile = session.profile.clone();
        }
        *http_guard = Some(session);
        *vault_guard = Some(opened.vault);
        self.presence.clear();
        Ok(())
    }

    fn attach_client(
        &self,
        profile: &str,
        client: Client,
        cookies: Arc<reqwest::cookie::Jar>,
        identity: &Value,
    ) -> Result<Value> {
        let mut vault_guard = self.vault.lock().map_err(|_| "工作区已锁定")?;
        let vault = vault_guard
            .as_mut()
            .filter(|v| v.profile == profile)
            .ok_or("工作区已切换")?;
        set(&vault.db, "identity", &identity.to_string())?;
        vault.cookies = cookies.clone();
        let mut http_guard = self.http.write().map_err(|_| "工作区已锁定")?;
        *http_guard = Some(HttpSession {
            profile: vault.profile.clone(),
            root: vault.root.clone(),
            cookies,
            client: Some(client),
        });
        self.presence.clear();
        info(vault, true)
    }

    fn clear_http_and_avatars(&self) -> Result<()> {
        let mut http_guard = self.http.write().map_err(|_| "工作区已锁定")?;
        let mut avatar_guard = self.avatars.write().map_err(|_| "工作区已锁定")?;
        *http_guard = None;
        avatar_guard.entries.clear();
        avatar_guard.profile.clear();
        self.presence.clear();
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn capture_presence_context(
        &self,
        profile: &str,
        origin: &str,
        device_id: &str,
        platform: &'static str,
        path: &str,
        method: &str,
        cookies: Arc<reqwest::cookie::Jar>,
        client: Client,
    ) -> bool {
        self.presence
            .capture(profile, origin, device_id, platform, path, method, cookies, client)
    }

    fn clear_presence_context(&self) {
        self.presence.clear();
    }

    #[cfg(target_os = "macos")]
    fn reset_presence_offline_dedup(&self) {
        self.presence.reset_dedup();
    }

    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    fn trigger_presence_offline(
        &self,
        reason: presence_offline::OfflineReason,
        client_version: String,
    ) -> bool {
        self.presence.trigger_async(reason, client_version)
    }

    #[cfg(target_os = "macos")]
    fn wait_presence_offline_inflight(&self, max_wait: Duration) {
        self.presence.wait_inflight(max_wait);
    }
}
fn request(client: &Client, endpoint: &str, data: &Value) -> Result<Value> {
    let mut request = client.post(format!("{HOST}/{endpoint}")).json(data);
    if endpoint == "auth/email/login" {
        request = request.timeout(Duration::from_secs(12));
    }
    if matches!(endpoint, "sync/bootstrap" | "sync/pull") {
        request = request.timeout(Duration::from_secs(300));
    }
    let response = request.send()?;
    if response.status().as_u16() == 401 {
        return Err("会话过期，请重新登录".into());
    }
    if !response.status().is_success() {
        return Err(format!("服务请求失败 {}", response.status()).into());
    }
    let bytes = response.bytes().map_err(|e| {
        if e.is_timeout() {
            "下载超时，已保存进度，下次继续"
        } else {
            "下载中断，已保存进度，下次继续"
        }
    })?;
    let v: Value =
        serde_json::from_slice(&bytes).map_err(|_| "服务返回了无效数据，已保留同步进度")?;
    if v["code"] != 0 {
        return Err("服务拒绝请求，请核对登录和版本".into());
    }
    Ok(v["data"].clone())
}
fn open_local_db(
    root: PathBuf,
    profile: &str,
    keychain: &mut Keychain,
    remembered: Option<(&str, &str)>,
) -> Result<(OpenedVault, String)> {
    if profile != "local" && !valid(profile) {
        return Err("无效工作区".into());
    }
    fs::create_dir_all(&root)?;
    let file = root.join(format!("{profile}.db"));
    if profile != "local" && !file.exists() {
        return Err("请先联网登录".into());
    }
    #[cfg(all(target_os = "macos", feature = "live-dev"))]
    let secret = {
        let _ = remembered;
        keychain.local_secret(&root, profile, !file.exists())?
    };
    #[cfg(not(all(target_os = "macos", feature = "live-dev")))]
    let secret = saved_login::workspace_key(profile, remembered, || {
        keychain.secret(profile, !file.exists())
    })?;
    let db = connect(&file, &secret, false)?;
    let screenshot_key = hash(format!("wao-screenshot-v1/{profile}/{secret}").as_bytes());
    if read(&db, "device")?.is_none() {
        set(&db, "device", &random()?[..32])?
    }
    set(&db, "profile", profile)?;
    let vault = Vault {
        #[cfg(target_os = "macos")]
        files: Default::default(),
        cookies: Arc::new(reqwest::cookie::Jar::default()),
        prepared: None,
        profile: profile.to_string(),
        screenshot_key,
        db,
        root,
        preview: None,
        search_docs_cache: None,
    };
    Ok((OpenedVault { vault, client: None }, secret))
}
fn open(
    root: PathBuf,
    args: &Value,
    keychain: &mut Keychain,
    remembered: Option<(&str, &str)>,
) -> Result<(OpenedVault, String)> {
    if !args["email"].is_string() {
        let id = text(args, "profile")?;
        if id != "local" && !valid(id) {
            return Err("无效工作区".into());
        }
        #[cfg(target_os = "macos")]
        if unsafe { wao_unlock() } != 1 {
            return Err("本机解锁已取消".into());
        }
        return open_local_db(root, id, keychain, None);
    }
    let cookies = Arc::new(reqwest::cookie::Jar::default());
    let c = Client::builder()
        .cookie_provider(cookies.clone())
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(45))
        .build()?;
    #[cfg(all(target_os = "macos", feature = "live-dev"))]
    let auth = if let Some(record) = args.get("resume") {
        saved_login::resume(&c, &cookies, record)?
    } else {
        request(&c, "auth/email/login", args)?
    };
    #[cfg(not(all(target_os = "macos", feature = "live-dev")))]
    let auth = request(&c, "auth/email/login", args)?;
    let account = text(&auth, "accountId")?;
    let member = text(&auth["member"], "id")?;
    let profile = hash(format!("{account}\0{member}").as_bytes());
    let identity = json!({"account":account,"member":member,"name":auth["member"]["name"],"auth":auth});
    #[cfg(all(target_os = "macos", feature = "live-dev"))]
    if args.get("resume").is_some_and(|record| record["profile"] != profile) {
        return Err("账号身份已变化，请重新输入 WAO 账号密码".into());
    }
    let (mut opened, secret) = open_local_db(root, &profile, keychain, remembered)?;
    set(&opened.vault.db, "identity", &identity.to_string())?;
    opened.client = Some(c);
    opened.vault.cookies = cookies;
    Ok((opened, secret))
}
fn info(v: &Vault, online: bool) -> Result<Value> {
    let mut identity: Value =
        serde_json::from_str(&read(&v.db, "identity")?.unwrap_or_else(|| "{}".into()))?;
    identity["profile"] = json!(v.profile);
    identity["device"] = json!(read(&v.db, "device")?);
    identity["online"] = json!(online);
    identity["canConnect"] = json!(online || saved_login::can_connect(&v.root, &v.profile));
    identity["folder"] = json!(read(&v.db, "folder")?);
    identity["lastBackup"] = json!(read(&v.db, "lastBackup")?);
    for k in ["lastServer", "serverEnabled"] {
        identity[k] = json!(read(&v.db, k)?);
    }
    Ok(identity)
}

fn validate_asset_response(
    status: reqwest::StatusCode,
    content_type: Option<&str>,
    is_image: bool,
) -> Result<()> {
    match status.as_u16() {
        404 | 410 => return Err(format!("附件不存在 ({})", status.as_u16()).into()),
        403 => return Err("无权访问该附件 (403)".into()),
        401 => return Err("会话过期，请重新登录 (401)".into()),
        400 => return Err("附件地址无效 (400)".into()),
        _ if !status.is_success() => {
            return Err(format!("服务端返回错误 ({})", status.as_u16()).into())
        }
        _ => {}
    }
    let ct = content_type.unwrap_or("").trim().to_ascii_lowercase();
    if ct.starts_with("application/json") || (is_image && ct.starts_with("text/html")) {
        return Err("附件不可用".into());
    }
    Ok(())
}

fn handle(v: &mut Vault, online: bool, action: &str, a: &Value) -> Result<Value> {
    let db = &mut v.db;
    match action {
        "task_drafts" => {
            let mut stmt =
                db.prepare("SELECT id,v FROM settings WHERE id GLOB 'wao-task-draft-v2:*'")?;
            let rows =
                stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
            return Ok(json!(rows.collect::<rusqlite::Result<Vec<_>>>()?));
        }
        "task_draft" => {
            let key = text(a, "key")?;
            if !key.starts_with("wao-task-draft-v2:") {
                return Err("无效的草稿标识".into());
            }
            if let Some(value) = a["value"].as_str() {
                set(db, key, value)?;
            } else {
                db.execute(
                    "DELETE FROM settings WHERE id=? AND json_extract(v,'$.revision')=?",
                    (key, text(a, "revision")?),
                )?;
            }
            return Ok(Value::Null);
        }
        "task_record_write" | "task_record_clear" => {
            let name = text(a, "key")?;
            if !name.starts_with("wao-task-write-operation-v1:") {
                return Err("无效的任务回执标识".into());
            }
            let key = format!("pref:{name}");
            if action == "task_record_write" {
                set(db, &key, text(a, "value")?)?;
            } else {
                // Compare and remove atomically without sending the entire task back over IPC.
                db.execute(
                    "DELETE FROM settings WHERE id=? AND json_extract(v,'$.operation')=?",
                    (&key, text(a, "operation")?),
                )?;
            }
            return Ok(Value::Null);
        }
        "preference" => {
            let key = format!("pref:{}", text(a, "key")?);
            if let Some(value) = a["value"].as_str() {
                set(db, &key, value)?;
            }
            return Ok(json!(read(db, &key)?));
        }
        "domain_cache_all" => {
            let mut stmt = db.prepare("SELECT cache_key, payload, updated_at FROM domain_cache")?;
            let mut rows = stmt.query([])?;
            let mut out = serde_json::Map::new();
            while let Some(r) = rows.next()? {
                let key: String = r.get(0)?;
                let raw: String = r.get(1)?;
                let updated_at: i64 = r.get(2)?;
                if let Ok(payload) = serde_json::from_str::<Value>(&raw) {
                    out.insert(key, json!({"payload": payload, "updatedAt": updated_at}));
                }
            }
            return Ok(Value::Object(out));
        }
        "domain_cache_put" => {
            let entries = a["entries"].as_array().ok_or("缓存格式错误")?;
            let tx = db.transaction()?;
            let ts = now();
            for entry in entries {
                let key = text(entry, "key")?;
                let payload = entry.get("payload").ok_or("缺少缓存内容")?.to_string();
                let updated_at = entry["updatedAt"].as_i64().unwrap_or(ts);
                tx.execute(
                    "INSERT OR REPLACE INTO domain_cache (cache_key, payload, updated_at) VALUES (?,?,?)",
                    params![key, payload, updated_at],
                )?;
            }
            tx.commit()?;
            return Ok(Value::Null);
        }
        "domain_cache_delete" => {
            let keys = a["keys"].as_array().ok_or("缺少删除键")?;
            let tx = db.transaction()?;
            for k in keys {
                let key = k.as_str().ok_or("键格式错误")?;
                tx.execute("DELETE FROM domain_cache WHERE cache_key=?", [key])?;
            }
            tx.commit()?;
            return Ok(Value::Null);
        }
        "outbox_list" => {
            let mut stmt = db.prepare(
                "SELECT id, domain, method, path, query, body, created_at, attempts, last_error FROM local_outbox ORDER BY created_at ASC, rowid ASC",
            )?;
            let mut rows = stmt.query([])?;
            let mut out = vec![];
            while let Some(r) = rows.next()? {
                let body_raw: Option<String> = r.get(5)?;
                let body = body_raw
                    .as_deref()
                    .and_then(|s| serde_json::from_str::<Value>(s).ok());
                out.push(json!({
                    "id": r.get::<_, String>(0)?,
                    "domain": r.get::<_, String>(1)?,
                    "method": r.get::<_, String>(2)?,
                    "path": r.get::<_, String>(3)?,
                    "query": r.get::<_, String>(4)?,
                    "body": body,
                    "createdAt": r.get::<_, i64>(6)?,
                    "attempts": r.get::<_, i64>(7)?,
                    "lastError": r.get::<_, Option<String>>(8)?,
                }));
            }
            return Ok(json!(out));
        }
        "outbox_enqueue" => {
            let id = text(a, "id")?;
            let domain = text(a, "domain")?;
            let method = text(a, "method")?;
            let path = text(a, "path")?;
            let query = a["query"].as_str().unwrap_or("");
            let body = match a.get("body") {
                Some(Value::Null) | None => None,
                Some(val) => Some(val.to_string()),
            };
            let created_at = a["createdAt"].as_i64().unwrap_or_else(now);
            db.execute(
                "INSERT OR REPLACE INTO local_outbox (id, domain, method, path, query, body, created_at, attempts, last_error) VALUES (?,?,?,?,?,?,?,0,NULL)",
                params![id, domain, method, path, query, body, created_at],
            )?;
            return Ok(Value::Null);
        }
        "outbox_remove" => {
            let ids = a["ids"].as_array().ok_or("缺少队列编号")?;
            let tx = db.transaction()?;
            for item in ids {
                let id = item.as_str().ok_or("编号格式错误")?;
                tx.execute("DELETE FROM local_outbox WHERE id=?", [id])?;
            }
            tx.commit()?;
            return Ok(Value::Null);
        }
        "outbox_fail" => {
            let id = text(a, "id")?;
            let err = text(a, "error")?;
            db.execute(
                "UPDATE local_outbox SET attempts=attempts+1, last_error=? WHERE id=?",
                params![err, id],
            )?;
            return Ok(Value::Null);
        }
        "media_cache_stats" => {
            return web_protocol::media_cache_stats(&v.root, &v.profile, db);
        }
        "media_cache_clear" => {
            return web_protocol::clear_media_cache(&v.root, &v.profile, db);
        }
        "media_cache_evict" => {
            let paths: Vec<String> = a["paths"]
                .as_array()
                .ok_or("缺少路径列表")?
                .iter()
                .filter_map(|p| p.as_str().map(str::to_owned))
                .collect();
            web_protocol::evict_media_paths(&v.root, &v.profile, db, &paths)?;
            return Ok(Value::Null);
        }
        "list" => return Ok(json!(list(db, a["query"].as_str().unwrap_or(""))?)),
        "record_get" => return record_get(db, text(a, "key")?),
        "search_docs_snapshot" => return v.search_docs_cached(),
        "commit" => {
            commit(db, &a["rows"])?;
            if commit_touches_search_docs(&a["rows"]) {
                v.invalidate_search_docs_cache();
            }
        }
        "export" => {
            let name = text(a, "name")?.replace(['/', ':', '\\'], "-");
            let bytes = STANDARD.decode(text(a, "data")?)?;
            if let Some(path) = rfd::FileDialog::new().set_file_name(name).save_file() {
                if path.starts_with(&v.root) {
                    return Err("不能覆盖工作区".into());
                }
                fs::write(path, bytes)?;
            }
        }
        "attach" => {
            let bytes = STANDARD.decode(text(a, "data")?)?;
            let id = hash(&bytes);
            db.execute("INSERT OR IGNORE INTO assets VALUES (?,?)", (&id, bytes))?;
            return Ok(json!(id));
        }
        "asset" => {
            let id = text(a, "hash")?;
            let owner = text(a, "key")?;
            let row: String = db.query_row(
                "SELECT payload FROM records WHERE id=? AND (deadline=0 OR deadline>?)",
                (owner, now()),
                |r| r.get(0),
            )?;
            let row: Value = serde_json::from_str(&row)?;
            if !row["files"]
                .as_array()
                .is_some_and(|f| f.iter().any(|x| x["hash"] == id))
            {
                return Err("无权访问附件".into());
            }
            let bytes: Vec<u8> =
                db.query_row("SELECT data FROM assets WHERE hash=?", [id], |r| r.get(0))?;
            if hash(&bytes) != id {
                return Err("附件校验失败".into());
            }
            return Ok(json!(STANDARD.encode(bytes)));
        }
        "recovery" => {
            let key = Keychain::Once.local_secret(&v.root, &format!("recovery-{}", v.profile), true)?;
            return Ok(json!(key));
        }
        "folder" => {
            let dir = rfd::FileDialog::new()
                .pick_folder()
                .ok_or("已取消")?
                .canonicalize()?;
            if dir.starts_with(&v.root) {
                return Err("请选择独立的云盘目录".into());
            }
            set(db, "folder", dir.to_str().ok_or("路径无效")?)?;
            return info(v, online);
        }
        "info" => return info(v, online),
        "cloud_status" => {
            return Ok(json!(match read(db, "lastPath")? {
                Some(path) => cloud_status(Path::new(&path))?,
                None => 0,
            }))
        }
        "recover" => {
            let source = v.preview.as_ref().ok_or("请重新预览")?;
            let key = text(a, "key")?;
            let row: String = source.query_row(
                "SELECT payload FROM records WHERE id=? AND deadline=0",
                [key],
                |r| r.get(0),
            )?;
            let row: Value = serde_json::from_str(&row)?;
            if row["value"]["shared"] == true {
                return Err("共享资料需联网复核".into());
            }
            let tx = db.transaction()?;
            for f in row["files"].as_array().ok_or("附件清单无效")? {
                let id = text(f, "hash")?;
                let bytes: Vec<u8> =
                    source.query_row("SELECT data FROM assets WHERE hash=?", [id], |r| r.get(0))?;
                if hash(&bytes) != id {
                    return Err("备份附件校验失败".into());
                }
                tx.execute("INSERT OR IGNORE INTO assets VALUES (?,?)", (id, bytes))?;
            }
            tx.commit()?;
            return Ok(row["files"].clone());
        }
        "preview" => {
            v.preview = None;
            let file = if let Some(path) = a["verified"].as_str() {
                PathBuf::from(path)
            } else {
                let path = rfd::FileDialog::new()
                    .add_filter("WAO", &["waobak"])
                    .pick_file()
                    .ok_or("已取消")?;
                let digest = file_hash(&path)?;
                if !path
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .is_some_and(|s| s.ends_with(&digest))
                {
                    return Err("文件摘要不匹配".into());
                }
                path
            };
            let password = text(a, "password")?;
            let key = if password.is_empty() {
                Keychain::Once.local_secret(&v.root, &format!("recovery-{}", v.profile), false)?
            } else {
                password.to_string()
            };
            let source = connect(&file, &key, true)?;
            if source.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))? != "ok" {
                return Err("恢复完整性检查失败".into());
            }
            if v.profile != "local" && read(&source, "profile")?.as_deref() != Some(&v.profile) {
                return Err("备份不属于当前工作区".into());
            }
            let mut result = vec![];
            for row in list(&source, "")? {
                if row["deadline"].as_i64().unwrap_or(0) != 0 || row["value"]["shared"] == true {
                    continue;
                }
                result.push(row)
            }
            v.preview = Some(source);
            return Ok(json!(result));
        }
        _ => return Err("未知操作".into()),
    }
    Ok(Value::Null)
}
fn newer_release(candidate: &semver::Version, floor: &semver::Version) -> bool {
    candidate.cmp_precedence(floor).is_gt()
}

// Keep the login cookie and verified bytes out of the webview. Never forward a
// session to a mirror, redirected URL or a different platform's installer.
async fn prepare_update(app: &tauri::AppHandle, state: &State, profile: &str) -> Result<Value> {
    use tauri_plugin_updater::UpdaterExt;
    let (cookies, minimum) = {
        let guard = state.lock_vault().map_err(|_| "工作区已锁定")?;
        let v = guard
            .as_ref()
            .filter(|v| v.profile == profile && state.has_client(profile))
            .ok_or("请联网登录")?;
        let minimum = match &v.prepared {
            Some(update) => semver::Version::parse(update.version())?,
            None => app.package_info().version.clone(),
        };
        (v.cookies.clone(), minimum)
    };
    let platform = if cfg!(windows) { "windows" } else { "mac" };
    let base = format!("{HOST}/desktop-updates/{platform}/");
    let jar = cookies.clone();
    let updater = app
        .updater_builder()
        .version_comparator(move |_, release| newer_release(&release.version, &minimum))
        .endpoints(vec![format!("{base}latest.json").parse()?])?
        .configure_client(move |client| {
            client
                .cookie_provider(jar.clone())
                .redirect(reqwest::redirect::Policy::none())
        })
        .timeout(Duration::from_secs(20))
        .build()?;
    let Some(mut update) = updater.check().await? else {
        return Ok(Value::Null);
    };
    let suffix = if cfg!(windows) {
        "-setup.exe"
    } else {
        ".app.tar.gz"
    };
    if update.download_url.as_str() != format!("{base}WAO-{}{suffix}", update.version) {
        return Err("更新来源不匹配".into());
    }
    update.timeout = Some(Duration::from_secs(600));
    let bytes = update.download(|_, _| {}, || {}).await?;
    let meta = json!({"version":update.version,"notes":update.body});
    let mut guard = state.lock_vault().map_err(|_| "工作区已锁定")?;
    let v = guard
        .as_mut()
        .filter(|v| Arc::ptr_eq(&cookies, &v.cookies))
        .ok_or("账号已切换")?;
    // Another check (including the local Mac channel) can finish during download.
    if let Some(cached) = &v.prepared {
        let current = semver::Version::parse(cached.version())?;
        if !newer_release(&semver::Version::parse(&update.version)?, &current) {
            return Ok(cached.metadata());
        }
    }
    v.prepared = Some(PreparedUpdate::Server(Box::new(update), bytes));
    Ok(meta)
}
// Records are serialized once by commit(). Defer clean heavy doc/drawing/oversized-note
// bodies on unlock so multi-GB SQLite payloads stay out of WebKit memory until opened.
fn workspace_bytes(db: &Connection) -> Result<Vec<u8>> {
    let mut query = db.prepare(
        "SELECT payload FROM records WHERE deadline=0 OR deadline>? ORDER BY rowid DESC",
    )?;
    let mut rows = query.query([now()])?;
    let mut bytes = vec![b'['];
    while let Some(row) = rows.next()? {
        if bytes.len() > 1 {
            bytes.push(b',');
        }
        let raw = row.get_ref(0)?.as_str()?;
        let might_defer = raw.contains("\"doc\"")
            || raw.contains("\"drawing\"")
            || (raw.contains("\"note\"") && raw.len() > OVERSIZED_NOTE_DEFER_BYTES);
        if might_defer {
            if let Ok(parsed) = serde_json::from_str::<Value>(raw) {
                if let Some(slim) = slim_record_for_snapshot(&parsed) {
                    bytes.extend_from_slice(slim.to_string().as_bytes());
                    continue;
                }
            }
        }
        bytes.extend_from_slice(raw.as_bytes());
    }
    bytes.push(b']');
    Ok(bytes)
}

#[tauri::command]
fn desktop_idle_seconds(window: tauri::WebviewWindow) -> Option<i32> {
    #[cfg(target_os = "macos")]
    if window.label() == "main" {
        extern "C" {
            fn wao_desktop_idle_seconds() -> i32;
        }
        // -1 is a locked or sleeping display. Unavailable readings use WAO activity only.
        let idle = unsafe { wao_desktop_idle_seconds() };
        return (idle >= -1).then_some(idle);
    }
    None
}

#[tauri::command]
async fn workspace_snapshot(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, State>,
    profile: String,
) -> std::result::Result<tauri::ipc::Response, String> {
    if window.label() != "main" {
        return Err("此窗口仅供阅读".into());
    }
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>> {
        let guard = state.lock_vault().map_err(|_| "工作区已锁定")?;
        let vault = guard
            .as_ref()
            .filter(|v| v.profile == profile)
            .ok_or("请先解锁当前工作区")?;
        workspace_bytes(&vault.db)
    })
    .await
    .map_err(|_| "本地操作中断".to_string())?
    .map(tauri::ipc::Response::new)
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn workspace(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    state: tauri::State<'_, State>,
    action: String,
    profile: String,
    args: Value,
) -> std::result::Result<Value, String> {
    let label = window.label().to_owned();
    if label != "main"
        && !(label.starts_with("reader-") && action == "read")
        && !(label.starts_with("chat-") && matches!(action.as_str(), "chat_file_save" | "chat_copy_media" | "chat_conversions" | "sync_appearance" | "open_external_link" | "preview_link_head" | "orca_bots" | "orca_send" | "orca_open_bot" | "orca_open_worker" | "orca_warm_attachments" | "orca_cancel_warm_attachments" | "orca_handoff_queue_list" | "orca_handoff_queue_retry" | "orca_handoff_queue_cancel" | "orca_handoff_queue_kick"))
    {
        return Err("此窗口仅供阅读".into());
    }
    #[cfg(feature = "live-dev")]
    let local_only = std::env::var("WAO_DESKTOP_DEV_ONLINE").as_deref() == Ok("0");
    #[cfg(feature = "live-dev")]
    match action.as_str() {
        "prepare_update" | "prepare_local_update" | "build_main_update" | "install_update" => return Err("开发版通过源码更新".into()),
        action if action.starts_with("ui_") => return Err("开发版通过源码更新".into()),
        "login_hint" if local_only => return Ok(Value::Null),
        "open" if local_only && (args["email"].is_string() || args["profile"] != "local") => {
            return Err("开发版当前以离线模式运行，请使用独立本地空间".into());
        }
        _ => {}
    }
    let state = state.inner().clone();
    if action == "prepare_update" {
        return prepare_update(&app, &state, &profile)
            .await
            .map_err(|_| "暂时无法获取或验证更新，请稍后重试".to_owned());
    }
    let root = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    #[cfg(all(target_os = "macos", feature = "live-dev"))]
    let root = root.join("dev-session-v1");
    tauri::async_runtime::spawn_blocking(move || -> Result<Value> {
        if action == "quick_shortcut_config" {
            let shortcut_state = app.state::<global_shortcuts::GlobalShortcutState>();
            shortcut_state
                .update_from_value(&args)
                .map_err(|err| -> Box<dyn std::error::Error + Send + Sync> { err.into() })?;
            if args.get("inApp").is_some() || args.get("in_app").is_some() {
                let json_str = shortcut_state.in_app_snapshot().to_json_string();
                sync_in_app_shortcuts_to_chat_windows(&app, &json_str);
            }
            return Ok(Value::Null);
        }
        if action == "quick_shortcut_reset_defaults" {
            let shortcut_state = app.state::<global_shortcuts::GlobalShortcutState>();
            let (_default_cfg, default_in_app) = shortcut_state.reset_to_defaults();
            let json_str = default_in_app.to_json_string();
            sync_in_app_shortcuts_to_chat_windows(&app, &json_str);
            return Ok(json!({
                "ok": true,
                "inApp": { "chat_latest": default_in_app.chat_latest }
            }));
        }
        if action == "in_app_shortcuts_config" {
            let shortcut_state = app.state::<global_shortcuts::GlobalShortcutState>();
            let has_update = args
                .as_object()
                .is_some_and(|obj| !obj.is_empty());
            let cfg = if has_update {
                let updated = shortcut_state
                    .update_in_app_from_value(&args)
                    .map_err(|err| -> Box<dyn std::error::Error + Send + Sync> { err.into() })?;
                let json_str = updated.to_json_string();
                sync_in_app_shortcuts_to_chat_windows(&app, &json_str);
                updated
            } else {
                shortcut_state.in_app_snapshot()
            };
            return Ok(json!({ "chat_latest": cfg.chat_latest }));
        }
        if action == "quick_active_module" {
            if label == "main" {
                let module_arg = args.get("module").and_then(Value::as_str);
                let path_arg = args.get("path").and_then(Value::as_str);
                let resolved = global_shortcuts::QuickOpenModule::from_route(module_arg, path_arg);
                app.state::<global_shortcuts::GlobalShortcutState>()
                    .set_active_main_module(resolved);
            }
            return Ok(Value::Null);
        }
        if action == "quick_recording_paused" {
            let paused = args.get("paused").and_then(Value::as_bool).unwrap_or(false);
            app.state::<global_shortcuts::GlobalShortcutState>()
                .set_recording_paused(paused);
            return Ok(Value::Null);
        }
        #[cfg(target_os = "macos")]
        if action == "quick_main_toggle" {
            let kind = text(&args, "kind")?;
            let Some(target) = global_shortcuts::QuickOpenModule::from_id(kind) else {
                return Err("无效的快捷打开模块".into());
            };
            let shortcut_state = app.state::<global_shortcuts::GlobalShortcutState>();
            let active_module = global_shortcuts::resolve_active_main_module(
                args.get("activeModule").and_then(Value::as_str),
                args.get("activePath").and_then(Value::as_str),
                shortcut_state.active_main_module(),
            );
            shortcut_state.set_active_main_module(active_module);
            let allow_toggle_hide = args.get("toggle").and_then(Value::as_bool).unwrap_or(true);
            let settings_dialog_open = args
                .get("settingsOpen")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let recording_paused = shortcut_state.is_recording_paused();
            if target == global_shortcuts::QuickOpenModule::Chat {
                let prefer_floating = args
                    .get("floating")
                    .and_then(Value::as_bool)
                    .unwrap_or_else(|| {
                        shortcut_state
                            .snapshot()
                            .is_floating(global_shortcuts::QuickOpenModule::Chat)
                    });
                let (chat_label, chat_connected) = match active_communication_session(&app) {
                    Some((label, connected)) => (Some(label), connected),
                    None => (None, false),
                };
                let can_open_detached = chat_label.is_some()
                    && (chat_connected
                        || args
                            .get("canConnectDetached")
                            .and_then(Value::as_bool)
                            .unwrap_or(false));
                let main_window = app.get_webview_window("main");
                let main_probe = main_window
                    .as_ref()
                    .map(query_window_focus_probe)
                    .unwrap_or_default();
                let snapshot = main_probe.snapshot;
                let has_other_visible = has_other_visible_wao_windows(&app, "main");
                let fallback_chat_window = chat_label
                    .as_deref()
                    .and_then(|chat_lbl| app.get_webview_window(chat_lbl));
                let frontmost_pid = frontmost_app_pid();
                let main_pid = std::process::id() as i32;
                let main_chat_focused = snapshot.is_foreground_focused()
                    && !settings_dialog_open
                    && active_module == Some(global_shortcuts::QuickOpenModule::Chat);
                let (detached_alive, detached_frontmost) = if let Some(ref win) = fallback_chat_window {
                    let win_snap = query_window_focus_snapshot(win);
                    (true, win_snap.is_foreground_focused())
                } else if let Some(ref chat_lbl) = chat_label {
                    let alive = chat_bridge::is_open(chat_lbl);
                    let frontmost = alive
                        && chat_bridge::is_frontmost_or_activating(
                            chat_lbl,
                            frontmost_pid,
                            frontmost_pid == main_pid && main_chat_focused,
                        );
                    (alive, frontmost)
                } else {
                    (false, false)
                };
                let ctx = global_shortcuts::ChatToggleContext {
                    prefer_floating,
                    recording_paused,
                    allow_toggle_hide,
                    main_window: snapshot,
                    main_active_module: active_module,
                    main_settings_open: settings_dialog_open,
                    main_has_other_visible_windows: has_other_visible,
                    detached_alive,
                    detached_frontmost,
                    can_open_detached,
                    last_hidden_surface: shortcut_state.last_hidden_chat_surface(),
                };
                let decision = global_shortcuts::decide_chat_shortcut_toggle(ctx);
                let decision_tag = match decision {
                    global_shortcuts::ChatToggleAction::Ignore => "ignore",
                    global_shortcuts::ChatToggleAction::ToggleFrontmostDetached => "toggle_detached",
                    global_shortcuts::ChatToggleAction::HideMainWindow { .. } => "hide_main",
                    global_shortcuts::ChatToggleAction::ShowDetachedWindow { .. } => "show_detached",
                    global_shortcuts::ChatToggleAction::ShowMainWindow => "show_main",
                };
                eprintln!(
                    "{} prefer_floating={} detached=(alive={},front={})",
                    global_shortcuts::format_quick_main_toggle_diag(
                        target,
                        active_module,
                        settings_dialog_open,
                        main_probe.bits,
                        main_probe.query_failed,
                        snapshot,
                        decision_tag,
                    ),
                    prefer_floating,
                    detached_alive,
                    detached_frontmost,
                );
                match decision {
                    global_shortcuts::ChatToggleAction::Ignore => {
                        return Ok(json!({ "action": "ignore" }));
                    }
                    global_shortcuts::ChatToggleAction::ToggleFrontmostDetached => {
                        if let Some(ref win) = fallback_chat_window {
                            let has_other_for_chat = has_other_visible_wao_windows(&app, win.label());
                            hide_window_and_restore_focus(win, false, has_other_for_chat);
                            shortcut_state.set_last_hidden_chat_surface(Some(
                                global_shortcuts::ChatSurface::DetachedWindow,
                            ));
                            return Ok(json!({ "action": "hidden", "target": "detached" }));
                        }
                        if let Some(ref chat_lbl) = chat_label {
                            match chat_bridge::toggle_existing(chat_lbl, None, frontmost_pid) {
                                Ok(chat_bridge::ChatToggleOutcome::Hidden)
                                | Ok(chat_bridge::ChatToggleOutcome::Unknown) => {
                                    shortcut_state.set_last_hidden_chat_surface(Some(
                                        global_shortcuts::ChatSurface::DetachedWindow,
                                    ));
                                    return Ok(json!({ "action": "hidden", "target": "detached" }));
                                }
                                Ok(chat_bridge::ChatToggleOutcome::Shown) => {
                                    shortcut_state.set_last_hidden_chat_surface(None);
                                    return Ok(json!({ "action": "detached_shown" }));
                                }
                                Err(_) => {}
                            }
                        }
                        shortcut_state.set_last_hidden_chat_surface(None);
                        return Ok(json!({
                            "action": "open_detached",
                            "floating": prefer_floating,
                        }));
                    }
                    global_shortcuts::ChatToggleAction::HideMainWindow {
                        hide_main_only,
                        full_screen,
                    } => {
                        if let Some(ref main_win) = main_window {
                            hide_window_and_restore_focus(main_win, true, hide_main_only);
                        }
                        shortcut_state.set_last_hidden_chat_surface(Some(
                            global_shortcuts::ChatSurface::MainWindow,
                        ));
                        return Ok(json!({
                            "action": "hidden",
                            "target": "main",
                            "hideMainOnly": hide_main_only,
                            "fullScreen": full_screen,
                        }));
                    }
                    global_shortcuts::ChatToggleAction::ShowDetachedWindow { floating } => {
                        shortcut_state.set_last_hidden_chat_surface(None);
                        if let Some(ref win) = fallback_chat_window {
                            if let Some(pin) = floating {
                                let _ = win.set_always_on_top(pin);
                            }
                            let _ = run_with_webview_sync(win, |view| unsafe {
                                wao_remember_window_return_app(view);
                                wao_activate_window(view);
                            });
                            let _ = win.eval(CHAT_JUMP_LATEST_SCRIPT);
                            return Ok(json!({ "action": "detached_shown" }));
                        }
                        if let Some(ref chat_lbl) = chat_label {
                            if chat_bridge::is_open(chat_lbl)
                                && chat_bridge::show_existing(chat_lbl, floating, frontmost_pid)
                                    .is_ok()
                            {
                                return Ok(json!({ "action": "detached_shown" }));
                            }
                        }
                        return Ok(json!({
                            "action": "open_detached",
                            "floating": floating.unwrap_or(prefer_floating),
                        }));
                    }
                    global_shortcuts::ChatToggleAction::ShowMainWindow => {
                        shortcut_state.set_last_hidden_chat_surface(None);
                        if let Some(ref main_win) = main_window {
                            show_main_window_native(main_win);
                        }
                        return Ok(json!({ "action": "show", "floating": false }));
                    }
                }
            }
            let Some(main_window) = app.get_webview_window("main") else {
                return Ok(json!({ "action": "show" }));
            };
            let probe = query_window_focus_probe(&main_window);
            let snapshot = probe.snapshot;
            let has_other_visible = has_other_visible_wao_windows(&app, "main");
            let decision = global_shortcuts::decide_main_window_toggle(
                target,
                active_module,
                snapshot,
                has_other_visible,
                recording_paused,
                settings_dialog_open,
                allow_toggle_hide,
            );
            let decision_tag = match decision {
                global_shortcuts::MainWindowToggleAction::Ignore => "ignore",
                global_shortcuts::MainWindowToggleAction::Hide { .. } => "hide_main",
                global_shortcuts::MainWindowToggleAction::ShowAndNavigate => "show_main",
            };
            eprintln!(
                "{}",
                global_shortcuts::format_quick_main_toggle_diag(
                    target,
                    active_module,
                    settings_dialog_open,
                    probe.bits,
                    probe.query_failed,
                    snapshot,
                    decision_tag,
                )
            );
            match decision {
                global_shortcuts::MainWindowToggleAction::Ignore => {
                    return Ok(json!({ "action": "ignore" }));
                }
                global_shortcuts::MainWindowToggleAction::Hide {
                    hide_main_only,
                    full_screen,
                } => {
                    hide_window_and_restore_focus(&main_window, true, hide_main_only);
                    return Ok(json!({
                        "action": "hidden",
                        "hideMainOnly": hide_main_only,
                        "fullScreen": full_screen,
                    }));
                }
                global_shortcuts::MainWindowToggleAction::ShowAndNavigate => {
                    if shortcut_state.last_hidden_chat_surface()
                        == Some(global_shortcuts::ChatSurface::MainWindow)
                    {
                        shortcut_state.set_last_hidden_chat_surface(None);
                    }
                    show_main_window_native(&main_window);
                    return Ok(json!({ "action": "show" }));
                }
            }
        }
        #[cfg(target_os = "macos")]
        if action == "quick_note" {
            quick_note::toggle(&app, &profile, args["token"].as_str().unwrap_or_default())?;
            return Ok(Value::Null);
        }
        #[cfg(target_os = "macos")]
        if action == "chat_emoji_history" {
            return chat_emoji::history(&app, &label, &args);
        }
        #[cfg(target_os = "macos")]
        if action == "chat_conversions" {
            return chat_conversions::handle(&app, &label, &args);
        }
        #[cfg(target_os = "macos")]
        if action == "sync_appearance" {
            let Some((sanitized, json_str)) = chat_bridge::sanitize_appearance(&args) else {
                return Err("外观参数无效".into());
            };
            apply_main_window_appearance(&app, &sanitized);
            let dark = i32::from(sanitized.dark);
            let (has_bg, r, g, b) = match sanitized.bg_rgb {
                Some((r, g, b)) => (1, r, g, b),
                None => (0, 0.0, 0.0, 0.0),
            };
            let script = format!(
                "window.dispatchEvent(new CustomEvent('wao-appearance-sync', {{ detail: {json_str} }}));"
            );
            for (win_label, win) in app.webview_windows() {
                if win_label.starts_with("floating-") {
                    let _ = win.with_webview(move |view| unsafe {
                        wao_set_window_appearance(view.inner(), dark, r, g, b, has_bg);
                    });
                    let _ = win.eval(&script);
                }
            }
            if label == "main" {
                let target_label = communication_label(&profile);
                chat_bridge::notify_appearance(&target_label, &json_str);
            } else if label.starts_with("chat-") {
                if let Some(main) = app.get_webview_window("main") {
                    let _ = main.eval(&script);
                }
            }
            return Ok(Value::Null);
        }
        #[cfg(target_os = "macos")]
        if action == "chat_copy_media" {
            return chat_clipboard::copy_chat_media(&app, &label, &args);
        }
        #[cfg(target_os = "macos")]
        if action == "lookup_toolbar" {
            let session = state
                .http_session()
                .filter(|s| s.profile == profile)
                .ok_or("账号已切换")?;
            let enabled = args["enabled"] == true;
            if enabled && session.client.is_none() {
                return Err("请先联网登录再启用跨应用划词".into());
            }
            lookup::toolbar::configure(enabled.then(|| (app.clone(), profile.clone())));
            return Ok(Value::Null);
        }
        #[cfg(target_os = "macos")]
        if action == "lookup" {
            let toggle = args.get("toggle").and_then(Value::as_bool).unwrap_or(false);
            lookup::open_or_toggle(&app, &profile, toggle)?;
            return Ok(Value::Null);
        }
        #[cfg(target_os = "macos")]
        if action == "sync_agy_quota" {
            let home = app.path().home_dir()?;
            return agy_quota::sync_now(&app, &state, &profile, &home);
        }
        #[cfg(target_os = "macos")]
        if action == "orca_bots" {
            return orca_bridge::list_bots(&app, &args);
        }
        #[cfg(target_os = "macos")]
        if action == "orca_handoff_queue_list" {
            return orca_handoff_queue::list_queued_handoffs_value(&app);
        }
        #[cfg(target_os = "macos")]
        if action == "orca_handoff_queue_retry" {
            return orca_handoff_queue::retry_queued_handoff_value(&app, &args);
        }
        #[cfg(target_os = "macos")]
        if action == "orca_handoff_queue_cancel" {
            return orca_handoff_queue::cancel_queued_handoff_value(&app, &args);
        }
        #[cfg(target_os = "macos")]
        if action == "orca_handoff_queue_kick" {
            orca_handoff_queue::notify_online(&app);
            orca_handoff_tracker::on_online(&app);
            return Ok(json!(true));
        }
        #[cfg(target_os = "macos")]
        if action == "orca_send" {
            return orca_bridge::send_to_orca(&app, &label, &args);
        }
        #[cfg(target_os = "macos")]
        if action == "orca_open_bot" {
            return orca_bridge::open_bot(&app, &args);
        }
        #[cfg(target_os = "macos")]
        if action == "orca_open_worker" {
            return orca_bridge::open_worker(&app, &args);
        }
        #[cfg(target_os = "macos")]
        if action == "orca_warm_attachments" {
            return orca_bridge::warm_attachments(&app, &label, &args);
        }
        #[cfg(target_os = "macos")]
        if action == "orca_cancel_warm_attachments" {
            return orca_bridge::cancel_warm_attachments(&args);
        }
        #[cfg(target_os = "macos")]
        if action == "orca_needs_you_snapshot" {
            let home = app.path().home_dir()?;
            return orca_monitor::snapshot(&app, &home, &args);
        }
        #[cfg(target_os = "macos")]
        if action == "orca_needs_you_trigger" {
            let home = app.path().home_dir()?;
            return orca_monitor::trigger(&app, &home);
        }
        #[cfg(target_os = "macos")]
        if action == "orca_needs_you_item_detail" {
            let home = app.path().home_dir()?;
            return orca_monitor::item_detail(&app, &home, &args);
        }
        #[cfg(target_os = "macos")]
        if action == "orca_needs_you_prefs" {
            return orca_monitor::prefs(&app, &args);
        }
        if action == "chat_file_save" {
            return web_protocol::save_chat_file(&app, &label, &args).map(|saved| json!(saved));
        }
        if action == "open_external_link" || action == "preview_link_head" {
            if label != "main" && !active_communication_session(&app).is_some_and(|(active, _)| active == label) {
                return Err("消息窗口的账号已切换，请重试".into());
            }
            if action == "preview_link_head" {
                return Ok(json!(link_preview::fetch_head(text(&args, "url")?)));
            }
            let url = external_link(text(&args, "url")?).ok_or("仅支持 HTTP、HTTPS 或 weread:// 链接")?;
            app.opener().open_url(url.as_str(), None::<&str>)?;
            return Ok(Value::Null);
        }
        #[cfg(target_os = "macos")]
        if action == "prepare_local_update" || action == "build_main_update" {
            let (cookies, minimum) = {
                let guard = state.lock_vault().map_err(|_| "工作区已锁定")?;
                let v = guard.as_ref().filter(|v| v.profile == profile).ok_or("请先解锁")?;
                let minimum = match &v.prepared {
                    Some(update) => semver::Version::parse(update.version())?,
                    None => app.package_info().version.clone(),
                };
                (v.cookies.clone(), minimum)
            };
            let home = app.path().home_dir()?;
            let current = &app.package_info().version;
            // No vault lock during the build. Recheck the session before caching any bytes.
            let built = if action == "build_main_update" {
                Some(main_update::build(&home, current, |stage| {
                    let _ = window.emit("main-update-stage", stage);
                })?)
            } else { None };
            let package = match local_update::prepare(&home, &minimum) {
                Ok(package) => package,
                Err(_) if built.is_none() && main_update::available(&home, current, None).is_some() => None,
                Err(_) => return Err("本机更新包未通过验证，请重新构建".into()),
            };
            let mut guard = state.lock_vault().map_err(|_| "工作区已锁定")?;
            let v = guard.as_mut().filter(|v| Arc::ptr_eq(&cookies, &v.cookies)).ok_or("账号已切换")?;
            let mut metadata = Value::Null;
            if let Some((release, bytes)) = package {
                if built.is_some() && built != release.commit {
                    return Err("更新包与本次构建不匹配，请重新检查".into());
                }
                let newer = match &v.prepared {
                    Some(cached) => semver::Version::parse(&release.version)?.cmp_precedence(&semver::Version::parse(cached.version())?).is_gt(),
                    None => true,
                };
                if newer {
                    metadata = v.prepared.insert(PreparedUpdate::Local(release, bytes)).metadata();
                }
            }
            let ready = match &v.prepared {
                Some(PreparedUpdate::Local(release, _)) => release.commit.as_deref(),
                _ => None,
            };
            if let Some(commit) = built {
                if ready != Some(&commit) { return Err("更新包未就绪，请重新检查更新".into()); }
                return Ok(v.prepared.as_ref().ok_or("请重新检查更新")?.metadata());
            }
            if let Some(tip) = main_update::available(&home, current, ready) {
                if let Some(cached) = &v.prepared {
                    if semver::Version::parse(cached.version())?.cmp_precedence(&semver::Version::parse(text(&tip, "version")?)?).is_gt() {
                        return Ok(cached.metadata());
                    }
                }
                return Ok(tip);
            }
            return Ok(metadata);
        }
        if action.starts_with("ui_") {
            return ui_update::command(&app, &state, &profile, &action, &args);
        }
        if action == "read" {
            let key = label.strip_prefix("reader-").ok_or("阅读窗口无效")?;
            let guard = state.lock_vault().map_err(|_| "本机已锁定")?;
            let v = guard.as_ref().ok_or("本机已锁定")?;
            let row: String = v.db.query_row(
                "SELECT payload FROM records WHERE id=? AND (deadline=0 OR deadline>?)",
                (key, now()),
                |r| r.get(0),
            )?;
            let row: Value = serde_json::from_str(&row)?;
            if row["deleted"] == true {
                return Err("已移入回收站".into());
            }
            return Ok(json!({"title":row["value"]["title"],"body":row["value"]["body"]}));
        }
        #[cfg(target_os = "macos")]
        if action == "update_prompt" {
            unsafe { wao_upgrade_prompt(window.ns_window()?, i32::from(args["show"] == true)) };
            return Ok(Value::Null);
        }
        let login_service = format!("{}.login", app.config().identifier);
        match action.as_str() {
            "login_hint" => return saved_login::hint(&root, &login_service),
            "forget_login" => {
                saved_login::forget(&root, &login_service)?;
                return Ok(Value::Null);
            }
            _ => {}
        }
        if action == "open" {
            #[cfg(windows)]
            if !args["email"].is_string() {
                windows_vault::unlock(&window)?;
            }
            let authenticate = || saved_login::login(&root, &login_service, &args, &profile, || {
                #[cfg(windows)]
                { windows_vault::unlock(&window) }
                #[cfg(target_os = "macos")]
                {
                    if unsafe { wao_unlock() } == 1 { Ok(()) } else { Err("已取消本机解锁".into()) }
                }
            });
            #[cfg(not(feature = "live-dev"))]
            let opened = authenticate()?;
            #[cfg(feature = "live-dev")]
            let opened = if local_only {
                open(root, &args, &mut Keychain::Once, None)?.0
            } else {
                authenticate()?
            };
            let response = info(&opened.vault, opened.client.is_some())?;
            let opened_online = opened.client.is_some();
            let opened_profile = opened.vault.profile.clone();
            let opened_root = opened.vault.root.clone();
            let label = communication_label(&opened.vault.profile);
            let switching_profile = state
                .http_session()
                .is_some_and(|prev| prev.profile != opened_profile);
            if switching_profile {
                direct_media::on_system_stop(direct_media::SystemStopReason::Logout);
            }
            screenshot::lock_cleanup(&app);
            let archive = (
                opened
                    .vault
                    .root
                    .join("screenshots")
                    .join(format!("{}.db", opened.vault.profile)),
                opened.vault.screenshot_key.clone(),
            );
            state.replace_vault(opened)?;
            #[cfg(target_os = "macos")]
            {
                wetype_voice_sync::on_session_opened(&app, &opened_profile, &opened_root);
                if opened_online {
                    orca_handoff_queue::notify_online(&app);
                    orca_handoff_tracker::on_online(&app);
                }
            }
            if let Err(error) = screenshot::attach_archive(&app, archive) {
                let _ = window.emit("screenshot-error", format!("恢复贴图失败：{error}"));
            }
            quick_note::clear(&app);
            drawing_window::clear(&app);
            floating_window::clear(&app);
            lookup::clear(&app);
            weread_reader::clear(&app);
            for (name, w) in app.webview_windows() {
                if name.starts_with("chat-") && name != label { let _ = w.destroy(); }
            }
            #[cfg(target_os = "macos")]
            if !chat_bridge::is_open(&label) {
                chat_bridge::close_all();
            }
            return Ok(response);
        }
        if action == "startup" {
            let manager = app.autolaunch();
            if let Some(on) = args["enabled"].as_bool() {
                if on {
                    manager.enable()?
                } else {
                    manager.disable()?
                }
            }
            return Ok(json!(manager.is_enabled()?));
        }
        if action == "tray" {
            let unread = args["unread"].as_i64().unwrap_or(0);
            #[cfg(target_os = "macos")]
            {
                unsafe { wao_chat_badge(unread) };
                chat_bridge::update_badge(unread);
            }
            if let Some(_tray) = app.tray_by_id("mac") {
                #[cfg(windows)]
                {
                    if let Ok(mut target) = TRAY_CHAT_TARGET.lock() {
                        *target = args["room"].as_str()
                            .filter(|room| unread > 0 && !profile.is_empty() && valid_communication_room(room))
                            .map(|room| TrayChatTarget {
                                label: communication_label(&profile),
                                room: room.to_owned(),
                                message: communication_message(&args),
                            });
                    }
                    if let Some(base) = app.default_window_icon() {
                        _tray.set_icon(Some(windows_tray_icon(base, unread)))?;
                    }
                    _tray.set_tooltip(args["title"].as_str())?;
                }
                #[cfg(target_os = "macos")]
                {
                    let title = args["title"].as_str().unwrap_or("");
                    let menu_title = args["menuTitle"].as_str().unwrap_or("");
                    orca_monitor::update_tray_base(&app, title, menu_title);
                }
            }
            return Ok(Value::Null);
        }
        let mut guard = state.lock_vault().map_err(|_| "工作区已锁定")?;
        let v = guard
            .as_mut()
            .filter(|v| v.profile == profile)
            .ok_or("请先解锁当前工作区")?;
        if action == "connect_session" {
            if state.has_client(&profile) {
                return info(v, true);
            }
            if v.profile == "local" {
                return Err("独立本地空间无需联网".into());
            }
            #[cfg(feature = "live-dev")]
            if local_only {
                return Err("开发版当前以离线模式运行".into());
            }
            let current_profile = v.profile.clone();
            let vault_root = v.root.clone();
            drop(guard);
            let (client, cookies, identity) =
                saved_login::connect(&vault_root, &login_service, &current_profile)?;
            let attached = state.attach_client(&current_profile, client, cookies, &identity)?;
            #[cfg(target_os = "macos")]
            {
                orca_handoff_queue::notify_online(&app);
                orca_handoff_tracker::on_online(&app);
            }
            return Ok(attached);
        }
        #[cfg(target_os = "macos")]
        if action.starts_with("wetype_voice_") {
            let active_profile = v.profile.clone();
            let vault_root = v.root.clone();
            drop(guard);
            return wetype_voice_sync::handle_action(
                &app,
                &active_profile,
                &vault_root,
                &action,
                &args,
            );
        }
        #[cfg(target_os = "macos")]
        if action == "local_file" {
            let files = v.files.clone();
            let path = v.root.join(format!("{}.reader.db", v.profile));
            let key = hash(format!("wao-reader-v1/{}", v.screenshot_key).as_bytes());
            drop(guard);
            let op = text(&args, "op")?;
            let picked = local_files::picker(op);
            let active = || state.lock_vault().ok().is_some_and(|g| g.as_ref().is_some_and(|v| Arc::ptr_eq(&files, &v.files)));
            let mut session = files.lock().map_err(|_| "文件服务不可用")?;
            if !active() { return Err("工作区已切换".into()); }
            let result = session.run(&path, &key, op, &args, picked)?;
            if !active() { return Err("工作区已切换".into()); }
            return Ok(result);
        }
        #[cfg(windows)]
        if action == "task_alarm" {
            drop(guard);
            return windows_alarm::update(&app.config().identifier, &profile, &args);
        }
        #[cfg(target_os = "macos")]
        if action == "task_alarm" {
            // Permission prompts must never block unrelated vault reads or saves.
            drop(guard);
            let scope = std::ffi::CString::new(format!("wao.alarm.{}.", hash(profile.as_bytes())))?;
            let input = std::ffi::CString::new(serde_json::to_vec(&args)?)?;
            static ALARMS: Mutex<()> = Mutex::new(());
            let _serial = ALARMS.lock().map_err(|_| "请重试闹钟操作")?;
            // Returns a strdup-owned JSON buffer, including on expected errors.
            let raw = unsafe { wao_task_alarm(scope.as_ptr(), input.as_ptr()) };
            if raw.is_null() {
                return Err("无法读取 Mac 闹钟".into());
            }
            let result = unsafe { serde_json::from_slice(std::ffi::CStr::from_ptr(raw).to_bytes()) };
            unsafe { libc::free(raw.cast()) };
            return Ok(result?);
        }
        if action == "update_windows" {
            return Ok(json!(screenshot::update_windows(&app)?));
        }
        if action == "install_update" {
            if v.prepared.as_ref().ok_or("请重新检查更新")?.version() != text(&args, "version")? {
                return Err("版本已变化，请重新检查更新".into());
            }
            #[cfg(target_os = "macos")]
            let home = app.path().home_dir()?;
            let cookies = v.cookies.clone();
            #[cfg(target_os = "macos")]
            let temporary_pins = screenshot::save_for_restart(&app);
            let prepared = v.prepared.take().ok_or("请重新检查更新")?;
            drop(guard);
            let result: Result<()> = match &prepared {
                PreparedUpdate::Server(update, bytes) => update.install(bytes).map_err(Into::into),
                #[cfg(target_os = "macos")]
                PreparedUpdate::Local(release, bytes) => release.install(bytes, &home),
            };
            if let Err(error) = result {
                #[cfg(target_os = "macos")]
                screenshot::cancel_restart(temporary_pins);
                let mut guard = state.lock_vault().map_err(|_| "工作区已锁定")?;
                if let Some(v) = guard.as_mut().filter(|v| Arc::ptr_eq(&cookies, &v.cookies)) {
                    v.prepared.get_or_insert(prepared);
                }
                return Err(error);
            }
            // Close tools only after the verified installer has succeeded.
            screenshot::lock_cleanup(&app);
            quick_note::clear(&app);
            drawing_window::clear(&app);
            floating_window::clear(&app);
            lookup::clear(&app);
            weread_reader::clear(&app);
            return Ok(Value::Null);
        }
        #[cfg(target_os = "macos")]
        if action == "drawing_window" {
            drop(guard);
            drawing_window::control(&app, &profile, &args)?;
            return Ok(Value::Null);
        }
        #[cfg(target_os = "macos")]
        if action == "floating_module_window" {
            drop(guard);
            floating_window::control(&app, &profile, &args)?;
            return Ok(Value::Null);
        }
        if action == "open_communication" {
            let room = args.get("room").and_then(Value::as_str).unwrap_or("");
            let label = communication_label(&profile);
            drop(guard);
            let toggle = room.is_empty() && args["toggle"] == true;
            if !toggle {
                app.state::<global_shortcuts::GlobalShortcutState>()
                    .set_last_hidden_chat_surface(None);
            }
            let floating = args.get("floating").and_then(Value::as_bool).unwrap_or(false);
            open_communication_window(&app, &label, room, communication_message(&args), toggle, floating)?;
            return Ok(Value::Null);
        }
        if action == "notify_communication" {
            drop(guard);
            let title = text(&args, "title")?;
            #[cfg(target_os = "macos")]
            {
                use std::ffi::CString;
                let scope = CString::new(communication_label(&profile))?;
                let room = CString::new(text(&args, "room")?)?;
                let title = CString::new(title)?;
                if unsafe { wao_chat_alert(scope.as_ptr(), room.as_ptr(), title.as_ptr()) } != 1 {
                    return Err("请在系统设置中允许 WAO 发送通知".into());
                }
            }
            #[cfg(windows)]
            windows_alarm::notify_message(&app, &profile, text(&args, "room")?, title)?;
            return Ok(Value::Null);
        }
        if action == "reader" {
            let id = text(&args, "key")?;
            if id.len() != 32 || !id.bytes().all(|c| c.is_ascii_hexdigit()) {
                return Err("无效资料".into());
            }
            let label = format!("reader-{id}");
            drop(guard);
            if let Some(w) = app.get_webview_window(&label) {
                w.set_focus()?;
            } else {
                tauri::WebviewWindowBuilder::new(
                    &app,
                    label,
                    tauri::WebviewUrl::App("index.html?reader=1".into()),
                )
                .title("WAO · 阅读")
                .inner_size(740., 760.)
                .build()?;
            }
            return Ok(Value::Null);
        }
        if action == "lock" {
            direct_media::on_system_stop(direct_media::SystemStopReason::Logout);
            saved_login::pause(&root)?;
            *guard = None;
            state.clear_http_and_avatars()?;
            drop(guard);
            #[cfg(target_os = "macos")]
            wetype_voice_sync::on_session_locked(&app);
            quick_note::clear(&app);
            drawing_window::clear(&app);
            floating_window::clear(&app);
            lookup::clear(&app);
            weread_reader::clear(&app);
            screenshot::lock_cleanup(&app);
            app.state::<global_shortcuts::GlobalShortcutState>()
                .set_last_hidden_chat_surface(None);
            for (label, w) in app.webview_windows() {
                if label.starts_with("reader-") || label.starts_with("chat-") {
                    let _ = w.destroy();
                }
            }
            #[cfg(target_os = "macos")]
            chat_bridge::close_all();
            return Ok(Value::Null);
        }
        if action == "backup" {
            let client = state.client_for(&profile).filter(|_| args["server"] == true);
            let id = info(v, state.has_client(&profile))?;
            let device = text(&id, "device")?;
            let dir = read(&v.db, "folder")?.map(PathBuf::from);
            let cloud = args["cloud"] == true && dir.is_some();
            if !cloud && client.is_none() {
                return Err("请先选择云盘目录或联网登录".into());
            }
            let mut keychain = if args["manual"] == true {
                Keychain::Once
            } else {
                Keychain::Silent
            };
            let key = keychain.local_secret(&v.root, &format!("recovery-{}", v.profile), false)?;
            let temp = Scratch(v.root.join(format!("{}.partial", random()?)));
            snapshot(&v.db, &temp.0, &key)?;
            if client.is_some() {
                set(&v.db, "serverEnabled", "1")?;
            }
            drop(guard);
            let digest = file_hash(&temp.0)?;
            let mut status = vec![];
            if let Some(dir) = dir.filter(|_| cloud) {
                match cloud_copy(&temp.0, &dir, device, &digest) {
                    Ok(target) => {
                        let mut guard = state.lock_vault().map_err(|_| "工作区已锁定")?;
                        let vault = guard
                            .as_mut()
                            .filter(|v| v.profile == profile)
                            .ok_or("账号已切换")?;
                        set(&vault.db, "lastBackup", &now().to_string())?;
                        set(&vault.db, "lastPath", target.to_str().ok_or("无效路径")?)?;
                        drop(guard);
                        status.push("已写入文件夹".to_owned());
                        if rotate(&dir, device).is_err() {
                            status.push("旧副本清理失败".into());
                        }
                    }
                    Err(e) => status.push(format!("文件夹写入失败 {e}")),
                }
            }
            if let Some(c) = client {
                match upload(&c, &id, &temp.0, &digest) {
                    Ok(()) => {
                        let mut guard = state.lock_vault().map_err(|_| "工作区已锁定")?;
                        let vault = guard
                            .as_mut()
                            .filter(|v| v.profile == profile)
                            .ok_or("账号已切换")?;
                        set(&vault.db, "lastServer", &now().to_string())?;
                        status.push("服务器已校验".into());
                    }
                    Err(e) => status.push(format!("服务器备份失败 {e}")),
                }
            }
            return Ok(json!(status.join(" · ")));
        }
        if action == "preview" && args["digest"].is_string() {
            let temp = Scratch(v.root.join(format!("{}.restore", random()?)));
            let client = state.client_for(&profile).ok_or("请联网登录")?;
            let id = info(v, true)?;
            drop(guard);
            download(&client, &id, &temp.0, &args)?;
            let mut guard = state.lock_vault().map_err(|_| "工作区已锁定")?;
            let vault = guard
                .as_mut()
                .filter(|v| v.profile == profile)
                .ok_or("账号已切换")?;
            let online = state.has_client(&profile);
            return handle(
                vault,
                online,
                "preview",
                &json!({"password":args["password"],"verified":temp.0}),
            );
        }
        if action == "preview" && !args["verified"].is_null() {
            return Err("请使用系统文件选择器".into());
        }
        if action == "fetch_asset" || action == "send_asset" {
            let client = state.client_for(&profile).ok_or("请重新登录")?;
            let key = text(&args, "key")?;
            let payload: String = v.db.query_row(
                "SELECT payload FROM records WHERE id=? AND (deadline=0 OR deadline>?)",
                (key, now()),
                |r| r.get(0),
            )?;
            let record: Value = serde_json::from_str(&payload)?;
            if action == "fetch_asset" {
                let path = text(&args, "path")?;
                let parts: Vec<_> = path.split('/').collect();
                if parts.len() != 5
                    || !parts[0].is_empty()
                    || parts[1] != "api"
                    || !matches!(
                        (parts[2], parts[4]),
                        ("images", "raw") | ("files", "download")
                    )
                    || parts[3].is_empty()
                    || !parts[3]
                        .bytes()
                        .all(|x| x.is_ascii_alphanumeric() || x == b'-' || x == b'_')
                    || !record["value"].to_string().contains(path)
                {
                    return Err("附件地址无效".into());
                }
                let is_image = parts[2] == "images";
                drop(guard);
                let response = client
                    .get(format!("https://wao.wayuwa.cn{path}"))
                    .timeout(Duration::from_secs(300))
                    .send()
                    .map_err(|e| -> Box<dyn std::error::Error + Send + Sync> {
                        if e.is_timeout() {
                            "下载超时".into()
                        } else {
                            format!("网络连接失败：{e}").into()
                        }
                    })?;
                let content_type = response
                    .headers()
                    .get("content-type")
                    .and_then(|v| v.to_str().ok())
                    .map(|s| s.to_string());
                validate_asset_response(response.status(), content_type.as_deref(), is_image)?;
                let bytes = response.bytes()?;
                let id = hash(&bytes);
                let mut guard = state.lock_vault().map_err(|_| "工作区已锁定")?;
                let vault = guard
                    .as_mut()
                    .filter(|v| v.profile == profile)
                    .ok_or("账号已切换")?;
                vault.db.execute(
                    "INSERT OR IGNORE INTO assets VALUES (?,?)",
                    (&id, bytes.as_ref()),
                )?;
                return Ok(json!(id));
            }
            if !matches!(record["value"]["kind"].as_str(), Some("doc" | "note")) {
                return Err("仅支持小记与文档".into());
            }
            let id = text(&args, "hash")?;
            let attachment = record["files"]
                .as_array()
                .and_then(|f| f.iter().find(|x| x["hash"] == id))
                .ok_or("附件无效")?;
            let name = text(attachment, "name")?.to_string();
            let bytes: Vec<u8> =
                v.db.query_row("SELECT data FROM assets WHERE hash=?", [id], |r| r.get(0))?;
            if hash(&bytes) != id {
                return Err("附件校验失败".into());
            }
            drop(guard);
            use reqwest::blocking::multipart::{Form, Part};
            let form = Form::new()
                .text("privateNote", "true")
                .part("file", Part::bytes(bytes).file_name(name));
            let reply: Value = client
                .post(format!("{HOST}/files"))
                .multipart(form)
                .send()?
                .error_for_status()?
                .json()?;
            if reply["code"] != 0 {
                return Err("附件上传未确认".into());
            }
            return Ok(json!(format!(
                "/api/files/{}/download",
                text(&reply["data"], "id")?
            )));
        }
        if matches!(
            action.as_str(),
            "sync/bootstrap" | "sync/push" | "sync/pull" | "sync/status" | "backups"
        ) {
            let c = state.client_for(&profile).ok_or("请联网登录")?;
            let identity = info(v, true)?;
            let mut payload = args;
            for k in ["account", "member", "device"] {
                payload[k] = identity[k].clone()
            }
            drop(guard);
            let mut response = request(&c, &action, &payload)?;
            if matches!(action.as_str(), "sync/bootstrap" | "sync/pull") {
                let guard = state.lock_vault().map_err(|_| "工作区已锁定")?;
                let vault = guard
                    .as_ref()
                    .filter(|v| v.profile == profile)
                    .ok_or("账号已切换")?;
                let items = response["items"].as_array().ok_or("无效的增量目录")?;
                if !items.is_empty() {
                    response["renewed"] = json!(renewed(&vault.db, items)?)
                }
            }
            return Ok(response);
        }
        let online = state.has_client(&profile);
        handle(v, online, &action, &args)
    })
    .await
    .map_err(|_| "本地操作中断".to_string())?
    .map_err(|e| e.to_string())
}

#[cfg(windows)]
fn windows_tray_icon<'a>(base: &tauri::image::Image<'a>, unread: i64) -> tauri::image::Image<'a> {
    if unread <= 0 {
        return base.clone();
    }
    let (width, height) = (base.width(), base.height());
    let size = width.min(height) as f32;
    let radius = size * 0.18;
    let inset = size * 0.04;
    let center_x = width as f32 - radius - inset;
    let center_y = radius + inset;
    let mut rgba = base.rgba().to_vec();
    for (index, pixel) in rgba.chunks_exact_mut(4).enumerate() {
        let x = (index % width as usize) as f32 + 0.5 - center_x;
        let y = (index / width as usize) as f32 + 0.5 - center_y;
        if x * x + y * y <= radius * radius {
            pixel.copy_from_slice(&[216, 59, 67, 255]);
        }
    }
    tauri::image::Image::new_owned(rgba, width, height)
}

// AppKit supplies the tint. Leave room around the mark so it reads smaller
// when the tray scales the square image to the menu bar height.
#[cfg(target_os = "macos")]
const MENU_BAR_MARK: tauri::image::Image<'static> =
    tauri::include_image!("../../wao-web/public/brand/wao-soft-loop-64-v4.png");

#[cfg(target_os = "macos")]
fn menu_bar_icon() -> tauri::image::Image<'static> {
    const INSET: usize = 8;
    const RGBA_BYTES: usize = 4;
    let mark = MENU_BAR_MARK;
    let width = mark.width() as usize + 2 * INSET;
    let height = mark.height() as usize + 2 * INSET;
    let mut pixels = vec![0; width * height * RGBA_BYTES];
    for (row, source) in mark.rgba().chunks_exact(mark.width() as usize * RGBA_BYTES).enumerate() {
        let start = ((row + INSET) * width + INSET) * RGBA_BYTES;
        pixels[start..start + source.len()].copy_from_slice(source);
    }
    tauri::image::Image::new_owned(pixels, width as u32, height as u32)
}

// The state plugin shows and activates even newly created windows by default.
// Capture shells (including standby) and pins manage their own visibility.
fn restore_window_state(label: &str) -> bool {
    !label.starts_with("quick-note-")
        && !label.starts_with("screenshot-")
        && !label.starts_with("drawing-")
        && !label.starts_with("floating-")
        && !label.starts_with("orca-picker-")
}

#[cfg(target_os = "macos")]
fn build_tray_menu_entries(
    app: &tauri::AppHandle,
    orca_snapshot: Option<&orca_monitor::OrcaNeedsYouSnapshot>,
) -> Vec<tray_hub::TrayMenuEntry> {
    let agy_quota = app
        .try_state::<agy_quota::SharedAgyQuotaState>()
        .map(|s| s.snapshot())
        .unwrap_or_default();
    let auto_evolve = app
        .try_state::<auto_evolve_relay::SharedAutoEvolveState>()
        .map(|s| s.snapshot())
        .unwrap_or_default();
    let current_version = app.package_info().version.to_string();
    let update = match app.path().home_dir() {
        Ok(home) => tray_hub::read_main_build_snapshot(&home, &current_version),
        Err(_) => tray_hub::MainBuildUpdateSnapshot::up_to_date(current_version),
    };
    let now_epoch_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let relay_online =
        orca_relay::is_relay_online() && auto_evolve.status != tray_hub::AutoEvolveTrayStatus::Offline;
    tray_hub::build_tray_menu_entries(
        orca_snapshot,
        &agy_quota,
        &auto_evolve,
        &update,
        relay_online,
        now_epoch_secs,
    )
}

#[cfg(target_os = "macos")]
fn perform_soft_reload_main_webview(app: &tauri::AppHandle) -> tray_hub::SoftReloadResult {
    let guard = app.state::<tray_hub::SoftReloadGuard>();
    if let Err(remaining) = guard.try_acquire() {
        let secs = remaining.as_secs().max(1);
        return tray_hub::SoftReloadResult {
            reloaded: false,
            message: format!("重载冷却中，请 {secs} 秒后再试"),
        };
    }
    let Some(main) = app.get_webview_window("main") else {
        return tray_hub::SoftReloadResult {
            reloaded: false,
            message: "主窗口未就绪，暂无法重载".to_owned(),
        };
    };
    match main.reload() {
        Ok(()) => tray_hub::SoftReloadResult {
            reloaded: true,
            message: "已温和重载界面，登录态与后台中继保持运行".to_owned(),
        },
        Err(_) => tray_hub::SoftReloadResult {
            reloaded: false,
            message: "主窗口重载失败，请稍后再试".to_owned(),
        },
    }
}

#[cfg(target_os = "macos")]
#[tauri::command]
fn soft_reload_main_webview(app: tauri::AppHandle) -> tray_hub::SoftReloadResult {
    perform_soft_reload_main_webview(&app)
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
fn soft_reload_main_webview(app: tauri::AppHandle) -> Value {
    let Some(main) = app.get_webview_window("main") else {
        return json!({ "reloaded": false, "message": "主窗口未就绪，暂无法重载" });
    };
    match main.reload() {
        Ok(()) => json!({ "reloaded": true, "message": "已温和重载界面" }),
        Err(_) => json!({ "reloaded": false, "message": "主窗口重载失败，请稍后再试" }),
    }
}

#[cfg(target_os = "macos")]
#[tauri::command]
fn desktop_health_status(app: tauri::AppHandle) -> tray_hub::DesktopHealthStatus {
    let auto_evolve = app
        .try_state::<auto_evolve_relay::SharedAutoEvolveState>()
        .map(|s| s.snapshot())
        .unwrap_or_default();
    let current_version = app.package_info().version.to_string();
    let current_commit = option_env!("WAO_MAIN_COMMIT");
    let orca_online = orca_relay::is_relay_online();
    match app.path().home_dir() {
        Ok(home) => tray_hub::build_desktop_health_status(
            &home,
            &current_version,
            current_commit,
            orca_online,
            &auto_evolve,
        ),
        Err(_) => tray_hub::build_desktop_health_status_from_dir(
            std::path::Path::new(""),
            &current_version,
            current_commit,
            orca_online,
            &auto_evolve,
        ),
    }
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
fn desktop_health_status(app: tauri::AppHandle) -> Value {
    let current_version = app.package_info().version.to_string();
    json!({
        "currentVersion": current_version,
        "currentCommit": option_env!("WAO_MAIN_COMMIT"),
        "updateState": "unknown",
        "targetVersion": null,
        "behind": 0,
        "relayOnline": false,
        "orcaRelayOnline": false,
        "autoEvolveStatus": "idle",
        "summary": format!("v{current_version} · 主干状态未知 · 中继离线")
    })
}

#[cfg(target_os = "macos")]
pub(super) fn refresh_tray_menu(app: &tauri::AppHandle) {
    orca_monitor::sync_tray(app);
}

#[cfg(target_os = "macos")]
fn build_tray_menu(
    app: &tauri::AppHandle,
    orca_snapshot: Option<&orca_monitor::OrcaNeedsYouSnapshot>,
) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    let entries = build_tray_menu_entries(app, orca_snapshot);
    tray_hub::materialize_tray_menu(app, &entries)
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
fn orca_picker_control() -> std::result::Result<Value, String> {
    Err("仅支持 macOS".into())
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
fn orca_regia_snapshot(_force: Option<bool>, _target_env: Option<String>) -> Value {
    let fetched_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64;
    json!({
        "fetchedAt": fetched_at,
        "installed": false,
        "running": false,
        "error": "当前系统不支持本机 Orca 快照",
        "summary": { "needsYou": 0, "workingBots": 0, "activeWorkers": 0, "openPrs": 0 },
        "bots": [],
        "workers": [],
        "items": [],
        "openPrs": []
    })
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
fn orca_open_worker(_request: Value) -> std::result::Result<bool, String> {
    Err("仅支持 macOS".into())
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
fn orca_list_queued_handoffs() -> Vec<Value> {
    Vec::new()
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
fn orca_retry_queued_handoff(queue_id: String) -> Value {
    json!({ "ok": false, "status": "queued", "queueId": queue_id })
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
fn orca_cancel_queued_handoff(queue_id: String) -> Value {
    json!({ "ok": false, "queueId": queue_id })
}

pub(crate) fn app_context() -> tauri::Context<tauri::Wry> {
    tauri::generate_context!()
}

pub fn run() {
    #[cfg(all(target_os = "macos", not(feature = "live-dev"), not(debug_assertions)))]
    local_update::migrate_legacy_install_on_startup();
    let context = app_context();
    #[cfg(target_os = "macos")]
    let mut restart_requested = false;
    #[cfg(feature = "live-dev")]
    assert_eq!(context.config().identifier, "cn.wayuwa.wao.livedev", "请用 desktop:dev 启动开发版");
    let builder = tauri::Builder::default()
        .manage(State::default())
        .manage(global_shortcuts::GlobalShortcutState::default())
        .manage(lookup::LookupState::default())
        .manage(weread_reader::WeReadReaderState::default())
        .manage(screenshot::ScreenshotState::default());
    #[cfg(target_os = "macos")]
    let builder = builder
        .manage(orca_monitor::OrcaMonitorState::default())
        .manage(orca_regia::RegiaSnapshotCacheState::default())
        .manage(orca_bridge::OrcaBotDiscoveryState::default())
        .manage(orca_handoff_queue::OrcaHandoffQueueState::default())
        .manage(orca_handoff_tracker::OrcaHandoffTrackerState::default())
        .manage(orca_picker::OrcaPickerState::default())
        .manage(agy_quota::SharedAgyQuotaState::default())
        .manage(auto_evolve_relay::SharedAutoEvolveState::default())
        .manage(tray_hub::SoftReloadGuard::default())
        .manage(wetype_voice_sync::WeTypeVoiceSyncState::default());
    builder
        .register_asynchronous_uri_scheme_protocol("tauri", web_protocol::serve)
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("local-navigation")
                .on_navigation(|_, url| {
                    let local = (url.scheme() == "tauri" && url.host_str() == Some("localhost"))
                        || (url.scheme() == "http" && url.host_str() == Some("tauri.localhost"));
                    #[cfg(windows)]
                    if url.path() == "/_wao/drawing-frame" { return false; }
                    local && !url.path().starts_with("/api/")
                })
                .build(),
        )
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build())
        .plugin(tauri_plugin_autostart::Builder::new().build())
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_window_state::Builder::default().with_filter(restore_window_state).build())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .invoke_handler(tauri::generate_handler![
            workspace,
            workspace_snapshot,
            desktop_idle_seconds,
            soft_reload_main_webview,
            desktop_health_status,
            screenshot::screenshot_preferences,
            quick_note::quick_note_control,
            quick_note::quick_note_open_notes,
            #[cfg(target_os = "macos")]
            orca_picker::orca_picker_control,
            #[cfg(not(target_os = "macos"))]
            orca_picker_control,
            #[cfg(target_os = "macos")]
            orca_regia::orca_regia_snapshot,
            #[cfg(not(target_os = "macos"))]
            orca_regia_snapshot,
            #[cfg(target_os = "macos")]
            orca_bridge::orca_open_worker,
            #[cfg(not(target_os = "macos"))]
            orca_open_worker,
            #[cfg(target_os = "macos")]
            orca_handoff_queue::orca_list_queued_handoffs,
            #[cfg(not(target_os = "macos"))]
            orca_list_queued_handoffs,
            #[cfg(target_os = "macos")]
            orca_handoff_queue::orca_retry_queued_handoff,
            #[cfg(not(target_os = "macos"))]
            orca_retry_queued_handoff,
            #[cfg(target_os = "macos")]
            orca_handoff_queue::orca_cancel_queued_handoff,
            #[cfg(not(target_os = "macos"))]
            orca_cancel_queued_handoff,
            lookup::lookup_input,
            lookup::lookup_save_draft,
            lookup::lookup_open_panel,
            screenshot::screenshot_start,
            screenshot::screenshot_draft,
            screenshot::region::screenshot_region,
            screenshot::screenshot_library,
            screenshot::screenshot_history,
            screenshot::screenshot_manage,
            screenshot::screenshot_ready,
            screenshot::screenshot_session,
            screenshot::screenshot_refresh,
            screenshot::screenshot_hit_element,
            screenshot::screenshot_ocr,
            screenshot::screenshot_lookup,
            screenshot::screenshot_copy_text,
            screenshot::screenshot_finish,
            screenshot::screenshot_cancel,
            screenshot::screenshot_take_result,
            screenshot::screenshot_pin_clipboard,
            screenshot::screenshot_pin_get,
            screenshot::screenshot_pin_action,
            screenshot::screenshot_permission_status,
            screenshot::screenshot_open_permission_settings,
            eventkit::mac_calendar_auth_status,
            eventkit::mac_calendar_request_access,
            eventkit::mac_calendar_list_calendars,
            eventkit::mac_calendar_list_events,
            eventkit::mac_calendar_open_settings,
            direct_media::direct_media_capabilities,
            direct_media::direct_media_list_sources,
            direct_media::direct_media_start_capture,
            direct_media::direct_media_stop_capture,
            direct_media::direct_media_open_privacy_settings,
            direct_media::direct_media_set_trusted_origin,
            direct_media::direct_media_set_fullscreen,
            direct_media::direct_media_pip_sync,
            direct_media::direct_media_pip_frame,
            direct_media::direct_media_pip_close,
            notification_sound::play_notification_sound,
            notification_sound::set_notification_sound_preference,
            app_icon::apply_app_icon,
            app_icon::reset_app_icon,
            app_icon::get_persisted_icon,
            weread_reader::weread_reader_open,
            weread_reader::weread_reader_toggle_boss_hide,
            weread_reader::weread_reader_is_open,
            weread_reader::weread_reader_dock_beside_main,
        ])
        .setup(|app| {
            use tauri::tray::TrayIconBuilder;
            #[cfg(not(target_os = "macos"))]
            use tauri::menu::MenuBuilder;
            #[cfg(target_os = "macos")]
            {
                let _ = CHAT_APP.set(app.handle().clone());
                eventkit::attach_app(app.handle().clone());
                direct_media::init_runtime(app.handle().clone());
                if let Ok(home) = app.path().home_dir() {
                    if cli_grant::start(&home, app.state::<State>().inner().clone()).is_err() {
                        eprintln!("本机 CLI 授权入口不可用，其他功能不受影响");
                    }
                    agy_quota::start(app.handle().clone(), home.clone(), app.state::<State>().inner().clone());
                    orca_monitor::start(app.handle().clone(), home.clone());
                    orca_handoff_queue::init(app.handle().clone(), home.clone());
                    orca_handoff_tracker::init(app.handle().clone(), home.clone());
                    orca_relay::start(app.handle().clone(), home, app.state::<State>().inner().clone());
                }
                wetype_voice_sync::start_watcher(app.handle().clone());
                unsafe {
                    wao_alarm_setup();
                    wao_install_focus_tracker();
                    wao_install_presence_power_observer(on_mac_power_event);
                };
                app.set_activation_policy(tauri::ActivationPolicy::Regular);
                app_icon::restore_on_startup(app.handle());
                weread_reader::init(app.handle());
                let menu = app.menu().ok_or("应用菜单不可用")?;
                let items = menu.items()?;
                let app_menu = items.first().and_then(|item| item.as_submenu()).ok_or("应用菜单不可用")?;
                let settings = tauri::menu::MenuItem::with_id(
                    app, "wao-settings", "设置…", true, Some("Cmd+Comma"),
                )?;
                app_menu.insert(&settings, 2)?;
                app_menu.insert(&tauri::menu::PredefinedMenuItem::separator(app)?, 3)?;
                let shots = tauri::menu::SubmenuBuilder::new(app, "截图与贴图")
                    .text("screenshot", "截图")
                    .text("pin-clipboard", "贴图剪贴板")
                    .separator()
                    .text("togglePins", "隐藏或显示所有贴图")
                    .text("restoreLast", "恢复上一个隐藏贴图")
                    .text("recoverPins", "关闭所有贴图的鼠标穿透")
                    .build()?;
                menu.insert(&shots, 3)?;
                let files = tauri::menu::SubmenuBuilder::new(app, "本地文件")
                    .item(&tauri::menu::MenuItem::with_id(app, "file-pick", "打开文件…", true, Some("Cmd+O"))?)
                    .item(&tauri::menu::MenuItem::with_id(app, "file-folder", "打开文件夹…", true, Some("Cmd+Shift+O"))?)
                    .build()?;
                menu.insert(&files, 1)?;
            }
            #[cfg(target_os = "macos")]
            if let Some(main) = app.get_webview_window("main") {
                if let Ok(url) = main.url() {
                    direct_media::set_shell_origin(url.as_str());
                }
                main.with_webview(|view| {
                    extern "C" {
                        fn wao_install_drawing_navigation(view: *mut std::ffi::c_void);
                        fn wao_install_fullscreen_layout(view: *mut std::ffi::c_void);
                        fn wao_install_close_tab(view: *mut std::ffi::c_void);
                    }
                    // Tauri runs this closure on the AppKit main thread.
                    unsafe {
                        wao_install_fullscreen_layout(view.inner());
                        wao_install_close_tab(view.inner());
                        wao_install_drawing_navigation(view.inner());
                        direct_media::install_main_ui_delegate(view.inner());
                    }
                })?;
            }
            #[cfg(target_os = "macos")]
            let menu = build_tray_menu(app.handle(), None)?;
            #[cfg(not(target_os = "macos"))]
            let menu = MenuBuilder::new(app)
                .text("open", "打开 WAO")
                .text("communication", "打开消息")
                .separator()
                .text("screenshot", "截图")
                .text("pin-clipboard", "贴图剪贴板")
                .text("togglePins", "隐藏或显示所有贴图")
                .text("restoreLast", "恢复上一个隐藏贴图")
                .text("recoverPins", "关闭所有贴图的鼠标穿透")
                .separator()
                .text("note", "快速小记")
                .text("task", "添加任务")
                .text("todo", "打开待办")
                .text("drawing", "新建草图")
                .separator()
                .quit()
                .build()?;
            let tray = TrayIconBuilder::with_id("mac");
            #[cfg(target_os = "macos")]
            let tray = tray.icon_templated(menu_bar_icon());
            #[cfg(windows)]
            let tray = tray
                .icon(app.default_window_icon().unwrap().clone())
                .show_menu_on_left_click(false)
                .on_tray_icon_event(|tray, event| {
                    use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event {
                        open_windows_tray(tray.app_handle());
                    }
                });
            tray.menu(&menu)
                .on_menu_event(|app, event| {
                    let event_id = event.id().as_ref();
                    #[cfg(target_os = "macos")]
                    if let Some(rest) = event_id.strip_prefix("orca-item:") {
                        if let Some((bot_id, raw_num)) = rest.split_once(':') {
                            if let Ok(bot_item) = raw_num.parse::<u64>() {
                                let bot_id = bot_id.to_owned();
                                let app = app.clone();
                                tauri::async_runtime::spawn_blocking(move || {
                                    if let Err(error) = orca_bridge::open_bot_item(&app, &bot_id, Some(bot_item)) {
                                        eprintln!("打开 Orca 待决定卡片失败: {error}");
                                    }
                                });
                            }
                        }
                        return;
                    }
                    #[cfg(target_os = "macos")]
                    if event_id == "orca-picker-open" {
                        let _ = orca_picker::show(app);
                        return;
                    }
                    #[cfg(target_os = "macos")]
                    if event_id == "weread-reader" {
                        let app = app.clone();
                        tauri::async_runtime::spawn_blocking(move || {
                            if let Err(error) = weread_reader::open_companion_from_tray(&app) {
                                eprintln!("托盘打开微信读书伴随窗失败: {error}");
                            }
                        });
                        return;
                    }
                    #[cfg(target_os = "macos")]
                    if event_id == "weread-boss-hide" {
                        let app = app.clone();
                        tauri::async_runtime::spawn_blocking(move || {
                            if let Err(error) = weread_reader::toggle_boss_hide_from_tray(&app) {
                                eprintln!("托盘老板键切换失败: {error}");
                            }
                        });
                        return;
                    }
                    #[cfg(target_os = "macos")]
                    if event_id == "soft-reload-webview" {
                        let res = perform_soft_reload_main_webview(app);
                        if !res.reloaded {
                            eprintln!("[soft-reload] skipped: {}", res.message);
                        }
                        return;
                    }
                    #[cfg(target_os = "macos")]
                    if event_id == "auto-evolve-emergency-stop" {
                        let app = app.clone();
                        tauri::async_runtime::spawn_blocking(move || {
                            let ae_state = Arc::clone(
                                &app.state::<auto_evolve_relay::SharedAutoEvolveState>().0,
                            );
                            let client = app.state::<State>().http_session().and_then(|s| s.client);
                            let outcome = auto_evolve_relay::trigger_emergency_stop(
                                &ae_state,
                                client.as_ref(),
                            );
                            refresh_tray_menu(&app);
                            let (ok, message) = match outcome {
                                auto_evolve_relay::EmergencyStopOutcome::NoActiveRun => {
                                    (false, "当前无运行中的自进化任务".to_owned())
                                }
                                auto_evolve_relay::EmergencyStopOutcome::Stopped { .. } => {
                                    (true, "已发送自进化紧急停止指令并触发本机刹车".to_owned())
                                }
                                auto_evolve_relay::EmergencyStopOutcome::LocalBrakedOffline { .. } => {
                                    (true, "当前离线：已触发本机自进化急停刹车".to_owned())
                                }
                                auto_evolve_relay::EmergencyStopOutcome::LocalBrakedRemoteFailed { .. } => {
                                    (true, "远端急停请求暂未送达，已触发本机急停刹车".to_owned())
                                }
                            };
                            let _ = app.emit_to(
                                "main",
                                "auto-evolve-tray-stop",
                                json!({ "ok": ok, "message": message }),
                            );
                        });
                        return;
                    }
                    let action = match event_id {
                        id @ ("screenshot" | "pin-clipboard" | "togglePins" | "restoreLast" | "recoverPins") => {
                            screenshot::trigger_from_tray(app, id);
                            return;
                        }
                        "communication" => {
                            let chat_floating = app
                                .state::<global_shortcuts::GlobalShortcutState>()
                                .snapshot()
                                .is_floating(global_shortcuts::QuickOpenModule::Chat);
                            if let Some((label, true)) = active_communication_session(app)
                                .filter(|(label, _)| chat_floating || is_communication_window_open(app, label))
                            {
                                show_communication_window(app, label, String::new(), None, chat_floating);
                            } else {
                                show_main_for_quick_action(app, "communication");
                            }
                            return;
                        }
                        other => {
                            #[cfg(target_os = "macos")]
                            {
                                let Some(mapped) = tray_hub::resolve_tray_quick_action(other) else {
                                    return;
                                };
                                mapped
                            }
                            #[cfg(not(target_os = "macos"))]
                            {
                                match other {
                                    id @ ("file-pick" | "file-folder" | "open" | "home" | "global-search" | "daily-review" | "voice-recordings" | "tray-update-restart" | "task" | "todo" | "note" | "drawing" | "vault" | "calendar" | "lookup") => id,
                                    "wao-settings" => "settings",
                                    "auto-evolve-open" => "auto-evolve",
                                    _ => return,
                                }
                            }
                        }
                    };
                    show_main_for_quick_action(app, action);
                })
                .build(app)?;
            Ok(())
        })
        .on_window_event(|w, e| {
            #[cfg(target_os = "macos")]
            if matches!(e, tauri::WindowEvent::Focused(true)) {
                if w.label() == "main" {
                    orca_monitor::notify_window_activity(w.app_handle());
                }
                if w.label() == "main" || w.label().starts_with("chat-") {
                    orca_handoff_queue::notify_window_focus(w.app_handle());
                    orca_handoff_tracker::on_window_focus(w.app_handle());
                }
            }
            #[cfg(target_os = "macos")]
            if matches!(e, tauri::WindowEvent::Focused(false)) {
                if let Some(webview) = w.app_handle().get_webview_window(w.label()) {
                    if w.label().starts_with("quick-note-") {
                        quick_note::reset_focus(&webview);
                    } else {
                        reset_custom_undo_focus(&webview);
                    }
                }
            }
            if w.label().starts_with("drawing-") {
                if let tauri::WindowEvent::CloseRequested { api, .. } = e {
                    if let Some(editor) = w.app_handle().get_webview_window(w.label()) {
                        #[cfg(target_os = "macos")]
                        reset_custom_undo_focus(&editor);
                        if editor
                            .eval("window.dispatchEvent(new Event('wao-dock-drawings'))")
                            .is_ok()
                        {
                            api.prevent_close();
                        }
                    }
                }
                return;
            }
            if w.label().starts_with("floating-") {
                if let tauri::WindowEvent::CloseRequested { api, .. } = e {
                    #[cfg(target_os = "macos")]
                    if let Some(webview) = w.app_handle().get_webview_window(w.label()) {
                        reset_custom_undo_focus(&webview);
                    }
                    api.prevent_close();
                    let _ = w.hide();
                }
                return;
            }
            if w.label() != "main" && !w.label().starts_with("chat-") {
                return;
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = e {
                #[cfg(target_os = "macos")]
                if let Some(webview) = w.app_handle().get_webview_window(w.label()) {
                    reset_custom_undo_focus(&webview);
                }
                direct_media::on_system_stop(direct_media::SystemStopReason::WindowClose);
                api.prevent_close();
                let _ = w.hide();
            } else if w.label() == "main" && matches!(e, tauri::WindowEvent::Destroyed) {
                direct_media::on_system_stop(direct_media::SystemStopReason::WindowClose);
                #[cfg(target_os = "macos")]
                {
                    let app = w.app_handle();
                    app.state::<State>().trigger_presence_offline(
                        presence_offline::OfflineReason::WindowClose,
                        app.package_info().version.to_string(),
                    );
                }
            } else if w.label().starts_with("chat-") && matches!(e, tauri::WindowEvent::Destroyed) {
                direct_media::on_system_stop(direct_media::SystemStopReason::WindowClose);
            }
        })
        .build(context)
        .expect("WAO 启动失败")
        .run(move |app, event| {
            #[cfg(windows)]
            let _ = (app, event);
            #[cfg(target_os = "macos")]
            match event {
                #[cfg(feature = "live-dev")]
                tauri::RunEvent::Ready => {
                    // Tauri has set a raw image. Let macOS render the app bundle icon in the Dock.
                    if let Some(main_thread) = objc2::MainThreadMarker::new() {
                        let application = objc2_app_kit::NSApplication::sharedApplication(main_thread);
                        unsafe { application.setApplicationIconImage(None) };
                    }
                }
                tauri::RunEvent::Opened { urls } => {
                    let paths: Vec<_> = urls.iter().filter_map(|u| u.to_file_path().ok()).collect();
                    if !paths.is_empty() {
                        if let Ok(mut queue) = local_files::INBOX.lock() { queue.extend(paths); }
                        show_main_for_quick_action(app, "file-inbox");
                    }
                }
                tauri::RunEvent::Reopen { .. } => {
                    if let Some(w) = app.get_webview_window("main") {
                        let _ = w.unminimize();
                        let _ = w.show();
                        let _ = w.set_focus();
                    }
                }
                tauri::RunEvent::ExitRequested { code, .. } => {
                    if code == Some(tauri::RESTART_EXIT_CODE) {
                        restart_requested = true;
                    }
                    direct_media::on_app_exit();
                    app.state::<State>().trigger_presence_offline(
                        presence_offline::OfflineReason::AppExit,
                        app.package_info().version.to_string(),
                    );
                }
                tauri::RunEvent::Exit => {
                    direct_media::on_app_exit();
                    weread_reader::clear(app);
                    wetype_voice_sync::on_session_locked(app);
                    app.state::<State>().trigger_presence_offline(
                        presence_offline::OfflineReason::AppExit,
                        app.package_info().version.to_string(),
                    );
                    chat_bridge::close_all();
                    app.state::<State>()
                        .wait_presence_offline_inflight(presence_offline::OFFLINE_EXIT_WAIT_CAP);
                    let pending = local_update::take_pending_relaunch_bundle();
                    if restart_requested {
                        restart_requested = false;
                        if let Some(bundle) = pending {
                            if let Err(err) = local_update::relaunch_bundle(&bundle, &[]) {
                                eprintln!("wao local_update: relaunch migrated bundle failed: {err}");
                            } else {
                                std::process::exit(0);
                            }
                        }
                    }
                }
                _ => {}
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn window_restore_never_surfaces_capture_or_preload_windows() {
        for label in [
            "screenshot-overlay-id-0",
            "screenshot-pin-id",
            "quick-note-id",
            "drawing-id",
            "floating-todo-id",
            "orca-picker-main",
        ] {
            assert!(!restore_window_state(label));
        }
        for label in ["main", "chat-id", "reader-id"] {
            assert!(restore_window_state(label));
        }
    }

    #[test]
    fn auxiliary_visible_window_classification_protects_pins_and_floating_windows() {
        for label in [
            "screenshot-pin-abc",
            "floating-todo-hash-token",
            "drawing-hash-token",
            "lookup-hash-nonce",
            "reader-id",
            "chat-hash",
        ] {
            assert!(
                is_visible_other_window_label(label, "main"),
                "expected {label} to count as another visible window when hiding main"
            );
        }
        assert!(!is_visible_other_window_label("main", "main"));
        assert!(is_visible_other_window_label("main", "floating-todo-hash-token"));
        assert!(!is_visible_other_window_label("quick-note-owner", "main"));
        assert!(!is_visible_other_window_label("screenshot-overlay-1-0", "main"));
        assert!(!is_visible_other_window_label("orca-picker-main", "main"));
    }

    #[test]
    fn chat_window_icon_asset_embeds_cleanly() {
        let icon = tauri::include_image!("icons/icon-chat-macos.png");
        assert_eq!(icon.width(), 512);
        assert_eq!(icon.height(), 512);
    }

    #[test]
    fn browser_opener_accepts_http_https_and_strict_weread_deep_links() {
        assert!(external_link("https://example.test/path#anchor").is_some());
        assert!(external_link("http://example.test/").is_some());
        for valid_weread in [
            "weread://book/principles",
            "weread://audio/alb-1",
            "weread://book/123456?chapter=2&from=wao",
            "weread://reader/CB_12345?pos=100#top",
            "weread://home",
            "weread:///book/12345",
            "weread://book/%E7%BD%AE%E8%BA%AB%E4%BA%8B%E5%86%85",
            "WEREAD://book/abc",
        ] {
            assert!(
                external_link(valid_weread).is_some(),
                "expected valid weread deep link to be allowed: {valid_weread}"
            );
        }
        for invalid in [
            "",
            "   ",
            "file:///example.txt",
            "javascript:alert(1)",
            "mailto:test@example.test",
            "https://user:pass@example.test",
            "wechat://book/1",
            "weread-evil://book/1",
            "weread:",
            "weread:x",
            "weread:book/1",
            "weread://",
            "weread:///",
            "weread://?bookId=1",
            "weread://#top",
            "weread://user:pass@book/1",
            "weread://book:8080/1",
            "weread://book/1 2",
            " weread://book/1",
            "weread://book/1\nopen -a Calculator",
            "weread://book/1\r\n2",
            "weread://book/1\t2",
            "weread://book/1;rm -rf /",
            "weread://book/1|cat /etc/passwd",
            "weread://book/`id`",
            "weread://book/$(whoami)",
            "weread://book/1\"--flag",
            "weread://book/1'quote",
            "weread://book/1\\escape",
            "weread://book/../../etc/passwd",
            "weread://book/%00null",
            "weread://book/%0acrlf",
            "weread://book/%ZZbad",
        ] {
            assert!(
                external_link(invalid).is_none(),
                "expected invalid link to be rejected: {invalid}"
            );
        }
    }

    #[test]
    fn asset_response_validation_classifies_errors_and_allows_html_files() {
        use reqwest::StatusCode;
        assert!(validate_asset_response(StatusCode::NOT_FOUND, None, true)
            .unwrap_err()
            .to_string()
            .contains("404"));
        assert!(validate_asset_response(StatusCode::GONE, None, false)
            .unwrap_err()
            .to_string()
            .contains("410"));
        assert!(validate_asset_response(StatusCode::FORBIDDEN, None, true)
            .unwrap_err()
            .to_string()
            .contains("403"));
        assert!(validate_asset_response(StatusCode::UNAUTHORIZED, None, true)
            .unwrap_err()
            .to_string()
            .contains("401"));
        assert!(validate_asset_response(StatusCode::BAD_REQUEST, None, false)
            .unwrap_err()
            .to_string()
            .contains("400"));
        assert!(validate_asset_response(StatusCode::INTERNAL_SERVER_ERROR, None, true)
            .unwrap_err()
            .to_string()
            .contains("500"));
        assert!(validate_asset_response(StatusCode::OK, Some("application/json"), true).is_err());
        assert!(validate_asset_response(StatusCode::OK, Some("text/html; charset=utf-8"), true).is_err());
        assert!(validate_asset_response(StatusCode::OK, Some("text/html; charset=utf-8"), false).is_ok());
        assert!(validate_asset_response(StatusCode::OK, Some("image/png"), true).is_ok());
    }

    #[test]
    fn signed_cache_only_advances() {
        let floor = semver::Version::parse("2.0.0-alpha.35").unwrap();
        for version in ["2.0.0-alpha.8", "2.0.0-alpha.35", "2.0.0-alpha.35+rebuilt"] {
            assert!(!newer_release(&semver::Version::parse(version).unwrap(), &floor));
        }
        assert!(newer_release(&semver::Version::parse("2.0.0-alpha.36").unwrap(), &floor));
    }

    #[test]
    fn chat_target_accepts_only_positive_webview_message_sequences() {
        assert_eq!(communication_message(&json!({"message": 42})), Some(42));
        for value in [json!(0), json!(-1), json!(1.5), json!("42"), json!(9_007_199_254_740_992u64), Value::Null] {
            assert_eq!(communication_message(&json!({"message": value})), None);
        }
    }

    #[cfg(windows)]
    #[test]
    fn windows_tray_dot_preserves_the_mark_and_clears_after_reading() {
        for side in [16usize, 32, 48] {
            let pixels = [240, 240, 255, 255].repeat(side * side);
            let base = tauri::image::Image::new(&pixels, side as u32, side as u32);
            let badged = windows_tray_icon(&base, 7);
            let center = (side / 4 * side + 3 * side / 4) * 4;
            assert_eq!(&badged.rgba()[center..center + 4], &[216, 59, 67, 255]);
            for (index, (plain, marked)) in pixels.chunks_exact(4)
                .zip(badged.rgba().chunks_exact(4)).enumerate()
            {
                if index % side < side / 2 || index / side >= side / 2 {
                    assert_eq!(plain, marked);
                }
            }
            assert_eq!(windows_tray_icon(&base, 0).rgba(), pixels.as_slice());
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn menu_bar_mark_has_a_transparent_background_and_visible_strokes() {
        let mark = menu_bar_icon();
        let pixels = mark.rgba().chunks_exact(4);
        let opaque = pixels.clone().filter(|p| p[3] > 200).count();
        let clear = pixels.clone().filter(|p| p[3] == 0).count();
        assert_eq!((mark.width(), mark.height()), (80, 80));
        assert!(opaque > pixels.len() / 12);
        assert!(clear > pixels.len() / 2);
    }

    #[test]
    fn retention_covers_days_weeks_and_months() {
        let mut times: Vec<_> = (0..420).map(|day| 1_800_000_000 - day * 86400).collect();
        let keep = retained(&mut times);
        assert!(times[..30].iter().all(|s| keep.contains(s)));
        assert!(keep.len() <= 54 && keep.len() > 30);
        assert!(times[300..360].iter().any(|s| keep.contains(s)));
        assert!(!keep.contains(&times[419]));
    }
    #[test]
    fn large_task_draft_survives_restart_and_stale_cleanup() -> Result<()> {
        let root = std::env::temp_dir().join(random()?);
        fs::create_dir(&root)?;
        let file = root.join("workspace.db");
        let key = random()?;
        let reopen = || -> Result<Vault> {
            Ok(Vault {
                #[cfg(target_os = "macos")]
                files: Default::default(),
                cookies: Arc::default(),
                prepared: None,
                profile: "test".into(),
                screenshot_key: hash(b"synthetic"),
                db: connect(&file, &key, false)?,
                root: root.clone(),
                preview: None,
                search_docs_cache: None,
            })
        };
        let mut vault = reopen()?;
        let journal = "wao-task-write-operation-v1:user:task";
        let entry = json!({"operation":"new","snapshot":{"desc":"A".repeat(6_000_000)}}).to_string();
        let write = json!({"key":journal,"value":entry});
        assert!(handle(&mut vault, false, "task_record_write", &write)?.is_null());
        let clear = |op: &str| json!({"key":journal,"operation":op});
        handle(&mut vault, false, "task_record_clear", &clear("old"))?;
        let stored_key = format!("pref:{journal}");
        assert_eq!(read(&vault.db, &stored_key)?, Some(entry));
        handle(&mut vault, false, "task_record_clear", &clear("new"))?;
        assert!(read(&vault.db, &stored_key)?.is_none());
        let id = "wao-task-draft-v2:user:task:window";
        let raw =
            json!({"revision":"new","task":{"subs":[{"desc":"A".repeat(6_000_000)}]}}).to_string();
        handle(&mut vault, false, "task_draft", &json!({"key":id,"value":raw}))?;
        drop(vault);
        let mut vault = reopen()?;
        handle(
            &mut vault,
            false,
            "task_draft",
            &json!({"key":id,"revision":"old"}),
        )?;
        let restored = handle(&mut vault, false, "task_drafts", &Value::Null)?;
        assert!(restored[0][1] == raw);
        handle(
            &mut vault,
            false,
            "task_draft",
            &json!({"key":id,"revision":"new"}),
        )?;
        assert_eq!(handle(&mut vault, false, "task_drafts", &Value::Null)?, json!([]));
        drop(vault);
        fs::remove_dir_all(root)?;
        Ok(())
    }
    #[test]
    fn encrypted_restart_search_expiry_and_recovery() -> Result<()> {
        let dir = std::env::temp_dir().join(random()?);
        fs::create_dir(&dir)?;
        let file = dir.join("workspace.db");
        let key = random()?;
        let recovery = random()?;
        let mut db = connect(&file, &key, false)?;
        let row = json!({
            "key":"a","value":{"kind":"note","title":"旅行计划","body":"春天去杭州西湖"},
            "copies":[{"value":{"kind":"note","title":"本机副本","body":"秋天去长白山"}}]
        });
        commit(
            &mut db,
            &json!([row,{"key":"b","value":{"title":"过期","shared":true},"deadline":now()-1}]),
        )?;
        assert!(commit(&mut db, &json!([{"key":"a","purge":true},{}])).is_err());
        assert!(renewed(&db, &[json!({"id":"unrelated","kind":"note"})])?.is_empty());
        drop(db);
        assert!(!fs::read(&file)?
            .windows(12)
            .any(|w| w == "旅行计划".as_bytes()));
        assert!(connect(&file, &recovery, true).is_err());
        let db = connect(&file, &key, false)?;
        let initial: Vec<Value> = serde_json::from_slice(&workspace_bytes(&db)?)?;
        assert_eq!(initial, list(&db, "")?);
        assert!(list(&db, "长白山")?.is_empty());
        for q in ["", "杭州", "杭州西湖", "旅行"] {
            assert_eq!(list(&db, q)?, vec![row.clone()]);
        }
        let copy = dir.join("backup");
        snapshot(&db, &copy, &recovery)?;
        assert!(connect(&copy, &key, true).is_err());
        assert_eq!(list(&connect(&copy, &recovery, true)?, "西湖")?, vec![row]);
        drop(db);
        fs::remove_dir_all(dir)?;
        Ok(())
    }
    #[test]
    #[ignore = "requires an explicit disposable iCloud probe directory"]
    fn cloud_roundtrip() -> Result<()> {
        let dir = PathBuf::from(std::env::var("WAO_PROBE_DIR")?);
        let local = PathBuf::from(std::env::var("WAO_PROBE_LOCAL")?);
        let recovery = local.join("key");
        if !recovery.exists() {
            let key = random()?;
            fs::write(&recovery, &key)?;
            let mut db = connect(&local.join("scratch.db"), &random()?, false)?;
            let row = json!({"key":"probe","value":{"id":"probe","kind":"note","title":"WAO 离线恢复验证","body":"虚构的待同步草稿","shared":false},"dirty":true,"deadline":0,"files":[]});
            commit(&mut db, &json!([row]))?;
            let bytes = vec![123u8; 2 * 1024 * 1024];
            db.execute("INSERT INTO assets VALUES (?,?)", (hash(&bytes), bytes))?;
            let temp = local.join("snapshot");
            snapshot(&db, &temp, &key)?;
            let digest = file_hash(&temp)?;
            let target = cloud_copy(&temp, &dir, &random()?[..32], &digest)?;
            fs::write(local.join("target"), target.to_str().unwrap())?;
        }
        let source = PathBuf::from(fs::read_to_string(local.join("target"))?);
        let path = if let Ok(path) = std::env::var("WAO_VERIFY_COPY") {
            PathBuf::from(path)
        } else {
            source.clone()
        };
        let digest = file_hash(&path)?;
        assert!(source
            .file_stem()
            .unwrap()
            .to_str()
            .unwrap()
            .ends_with(&digest));
        let db = connect(&path, &fs::read_to_string(recovery)?, true)?;
        let rows = list(&db, "虚构")?;
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["dirty"], true);
        let data: Vec<u8> = db.query_row("SELECT data FROM assets", [], |r| r.get(0))?;
        assert_eq!(data, vec![123u8; 2 * 1024 * 1024]);
        println!(
            "sha256={digest} cloud_status={} rows=1 bytes={}",
            cloud_status(&source)?,
            data.len()
        );
        Ok(())
    }

    #[test]
    fn domain_cache_and_outbox_persist_across_reopen() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().to_path_buf();
        let profile = "d".repeat(64);
        let file = root.join(format!("{profile}.db"));
        let key = random()?;
        let reopen = || -> Result<Vault> {
            Ok(Vault {
                #[cfg(target_os = "macos")]
                files: Default::default(),
                cookies: Arc::default(),
                prepared: None,
                profile: profile.clone(),
                screenshot_key: hash(b"synthetic"),
                db: connect(&file, &key, false)?,
                root: root.clone(),
                preview: None,
                search_docs_cache: None,
            })
        };
        let mut vault = reopen()?;
        handle(
            &mut vault,
            false,
            "domain_cache_put",
            &json!({
                "entries": [
                    {"key": "vault:groups", "payload": [{"id": "g1", "name": "常用"}], "updatedAt": 100},
                    {"key": "calendar:agenda", "payload": {"a1": {"id": "a1"}}, "updatedAt": 200}
                ]
            }),
        )?;
        handle(
            &mut vault,
            false,
            "outbox_enqueue",
            &json!({
                "id": "op-1",
                "domain": "calendar",
                "method": "PUT",
                "path": "/api/calendar/agenda/a1",
                "query": "",
                "body": {"action": "SAVE"},
                "createdAt": 101
            }),
        )?;
        handle(
            &mut vault,
            false,
            "outbox_fail",
            &json!({"id": "op-1", "error": "网络超时"}),
        )?;
        drop(vault);

        let mut vault = reopen()?;
        let all = handle(&mut vault, false, "domain_cache_all", &Value::Null)?;
        assert_eq!(all["vault:groups"]["payload"][0]["name"], "常用");
        assert_eq!(all["calendar:agenda"]["updatedAt"], 200);
        let outbox = handle(&mut vault, false, "outbox_list", &Value::Null)?;
        assert_eq!(outbox.as_array().unwrap().len(), 1);
        assert_eq!(outbox[0]["attempts"], 1);
        assert_eq!(outbox[0]["lastError"], "网络超时");

        handle(&mut vault, false, "domain_cache_delete", &json!({"keys": ["vault:groups"]}))?;
        handle(&mut vault, false, "outbox_remove", &json!({"ids": ["op-1"]}))?;
        let all_after = handle(&mut vault, false, "domain_cache_all", &Value::Null)?;
        assert!(all_after.get("vault:groups").is_none());
        assert_eq!(handle(&mut vault, false, "outbox_list", &Value::Null)?, json!([]));
        Ok(())
    }

    #[test]
    fn sqlcipher_pragmas_configure_wal_normal_busy_timeout_and_readonly() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("wal-workspace.db");
        let key = random()?;
        let recovery = random()?;

        // 1. New read-write SQLCipher DB sets WAL + NORMAL + busy_timeout=5000 after PRAGMA key.
        let mut db = connect(&file, &key, false)?;
        let journal: String = db.query_row("PRAGMA journal_mode", [], |r| r.get(0))?;
        let sync_mode: i64 = db.query_row("PRAGMA synchronous", [], |r| r.get(0))?;
        let busy_timeout: i64 = db.query_row("PRAGMA busy_timeout", [], |r| r.get(0))?;
        assert_eq!(journal.to_ascii_lowercase(), "wal");
        assert_eq!(sync_mode, 1); // NORMAL
        assert_eq!(busy_timeout, 5000);

        // Write secret data in WAL mode and confirm neither main DB nor -wal contains plaintext.
        let secret_marker = "WAO_WAL_SECRET_MARKER_987654";
        let row = json!({
            "key": "wal-note",
            "value": {"kind": "note", "title": secret_marker, "body": "encrypted wal body"}
        });
        commit(&mut db, &json!([row]))?;
        let wal_path = dir.path().join("wal-workspace.db-wal");
        for path in [&file, &wal_path] {
            if path.exists() {
                assert!(
                    !fs::read(path)?
                        .windows(secret_marker.len())
                        .any(|w| w == secret_marker.as_bytes()),
                    "plaintext leaked in {}",
                    path.display()
                );
            }
        }

        // 2. Snapshot export from WAL-mode DB produces a clean encrypted backup readable read-only.
        let backup = dir.path().join("backup.waobak");
        snapshot(&db, &backup, &recovery)?;
        let ro = connect(&backup, &recovery, true)?;
        let ro_journal: String = ro.query_row("PRAGMA journal_mode", [], |r| r.get(0))?;
        let ro_busy: i64 = ro.query_row("PRAGMA busy_timeout", [], |r| r.get(0))?;
        assert_eq!(ro_journal.to_ascii_lowercase(), "delete");
        assert_eq!(ro_busy, 5000);
        assert_eq!(list(&ro, secret_marker)?, vec![row.clone()]);
        drop(ro);

        // 3. Migrating an existing DELETE-mode encrypted DB switches cleanly to WAL + NORMAL.
        let migrated = connect(&backup, &recovery, false)?;
        let migrated_journal: String =
            migrated.query_row("PRAGMA journal_mode", [], |r| r.get(0))?;
        let migrated_sync: i64 = migrated.query_row("PRAGMA synchronous", [], |r| r.get(0))?;
        assert_eq!(migrated_journal.to_ascii_lowercase(), "wal");
        assert_eq!(migrated_sync, 1);
        assert_eq!(list(&migrated, secret_marker)?, vec![row.clone()]);
        drop(migrated);

        // 4. Restart reopen preserves WAL, NORMAL, busy_timeout, and encrypted records.
        drop(db);
        let reopened = connect(&file, &key, false)?;
        assert_eq!(
            reopened
                .query_row::<String, _, _>("PRAGMA journal_mode", [], |r| r.get(0))?
                .to_ascii_lowercase(),
            "wal"
        );
        assert_eq!(
            reopened.query_row::<i64, _, _>("PRAGMA synchronous", [], |r| r.get(0))?,
            1
        );
        assert_eq!(
            reopened.query_row::<i64, _, _>("PRAGMA busy_timeout", [], |r| r.get(0))?,
            5000
        );
        assert_eq!(list(&reopened, secret_marker)?, vec![row]);
        Ok(())
    }

    #[test]
    fn split_state_allows_http_client_and_avatar_cache_while_vault_lock_is_held() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().to_path_buf();
        let profile_a = "a".repeat(64);
        let profile_b = "b".repeat(64);
        let cookies_a = Arc::new(reqwest::cookie::Jar::default());
        let client_a = Client::builder().cookie_provider(cookies_a.clone()).build()?;
        let db_a = connect(&root.join("a.db"), &random()?, false)?;

        let state = State::default();
        state.replace_vault(OpenedVault {
            vault: Vault {
                #[cfg(target_os = "macos")]
                files: Default::default(),
                cookies: cookies_a.clone(),
                prepared: None,
                profile: profile_a.clone(),
                db: db_a,
                screenshot_key: hash(b"key-a"),
                root: root.clone(),
                preview: None,
                search_docs_cache: None,
            },
            client: Some(client_a),
        })?;

        // Hold the DB mutex continuously while another thread reads HTTP client and reads/writes avatars.
        let _db_guard = state.lock_vault().unwrap();
        let state_bg = state.clone();
        let profile_a_bg = profile_a.clone();
        let profile_b_bg = profile_b.clone();
        let cookies_a_bg = cookies_a.clone();
        let handle = std::thread::spawn(move || {
            assert!(state_bg.has_client(&profile_a_bg));
            assert!(state_bg.client_for(&profile_a_bg).is_some());
            assert!(state_bg.client_for(&profile_b_bg).is_none());
            assert!(state_bg.is_session_matching(&profile_a_bg, &cookies_a_bg));

            let avatar_path = "/api/conversations/avatars/m1?v=1".to_owned();
            let png = b"\x89PNG-avatar-a".to_vec();
            assert!(state_bg.put_avatar(&profile_a_bg, &cookies_a_bg, avatar_path.clone(), png.clone()));
            assert_eq!(state_bg.get_avatar(&profile_a_bg, &avatar_path), Some(png.clone()));
            assert_eq!(state_bg.get_avatar(&profile_b_bg, &avatar_path), None);

            // Stale/foreign cookie jar must not be allowed to populate the cache.
            let foreign_cookies = Arc::new(reqwest::cookie::Jar::default());
            assert!(!state_bg.put_avatar(
                &profile_a_bg,
                &foreign_cookies,
                "/api/conversations/avatars/m2?v=1".to_owned(),
                b"bad".to_vec(),
            ));
        });
        handle.join().expect("worker must not block on DB vault lock");
        drop(_db_guard);

        // Switching to profile B clears profile A's cached avatars and rejects A's stale writes.
        let cookies_b = Arc::new(reqwest::cookie::Jar::default());
        let db_b = connect(&root.join("b.db"), &random()?, false)?;
        state.replace_vault(OpenedVault {
            vault: Vault {
                #[cfg(target_os = "macos")]
                files: Default::default(),
                cookies: cookies_b.clone(),
                prepared: None,
                profile: profile_b.clone(),
                db: db_b,
                screenshot_key: hash(b"key-b"),
                root: root.clone(),
                preview: None,
                search_docs_cache: None,
            },
            client: None,
        })?;
        assert!(!state.has_client(&profile_a));
        assert!(!state.has_client(&profile_b));
        assert!(state
            .get_avatar(&profile_a, "/api/conversations/avatars/m1?v=1")
            .is_none());
        assert!(!state.put_avatar(
            &profile_a,
            &cookies_a,
            "/api/conversations/avatars/m1?v=2".to_owned(),
            b"stale".to_vec(),
        ));

        // Locking clears both HTTP session and avatar cache.
        {
            let mut guard = state.lock_vault().unwrap();
            *guard = None;
            state.clear_http_and_avatars()?;
        }
        assert!(state.http_session().is_none());
        assert!(state
            .get_avatar(&profile_b, "/api/conversations/avatars/m1?v=1")
            .is_none());
        Ok(())
    }

    #[test]
    fn custom_undo_reset_targets_editor_windows_only() {
        for label in [
            "main",
            "drawing-abc-token",
            "floating-todo-abc",
            "floating-calendar-abc",
            "floating-vault-abc",
            "chat-abc",
        ] {
            assert!(supports_custom_undo_reset(label), "{label} should reset custom undo focus");
        }
        for label in [
            "quick-note-abc",
            "lookup-abc",
            "reader-abc",
            "orca-picker-main",
            "screenshot-overlay-0",
            "screenshot-pin-1",
        ] {
            assert!(!supports_custom_undo_reset(label), "{label} should not use close_tab undo bridge");
        }
    }

    #[test]
    fn focus_probe_preserves_bits_and_marks_query_failures_without_leaking_labels() {
        assert_eq!(window_label_kind("main"), "main");
        assert_eq!(window_label_kind("chat-hash123"), "chat");
        assert_eq!(window_label_kind("lookup-hash123-abc"), "lookup");
        assert_eq!(window_label_kind("floating-todo-hash"), "floating");
        assert_eq!(window_label_kind("drawing-hash-token"), "drawing");
        assert_eq!(window_label_kind("reader-doc"), "reader");
        assert_eq!(window_label_kind("screenshot-pin-1"), "screenshot-pin");
        assert_eq!(window_label_kind("custom-unknown"), "other");

        let ok_probe = focus_probe_from_result("main", Ok(0x4b));
        assert!(!ok_probe.query_failed);
        assert_eq!(ok_probe.bits, 0x4b);
        assert!(ok_probe.snapshot.is_foreground_focused());

        let missing_space_probe = focus_probe_from_result("main", Ok(0x0b));
        assert!(!missing_space_probe.query_failed);
        assert_eq!(missing_space_probe.bits, 0x0b);
        assert!(!missing_space_probe.snapshot.on_active_space);
        assert!(!missing_space_probe.snapshot.is_foreground_focused());

        let err_probe = focus_probe_from_result("main", Err("原生窗口状态同步超时".into()));
        assert!(err_probe.query_failed);
        assert_eq!(err_probe.bits, 0);
        assert_eq!(err_probe.snapshot, global_shortcuts::MainWindowSnapshot::default());
        assert!(!err_probe.snapshot.is_foreground_focused());
    }

    #[test]
    fn state_presence_context_clears_on_account_switch_and_lock() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().to_path_buf();
        let profile_a = "c".repeat(64);
        let profile_b = "d".repeat(64);
        let cookies_a = Arc::new(reqwest::cookie::Jar::default());
        let client_a = Client::builder().cookie_provider(cookies_a.clone()).build()?;
        let db_a = connect(&root.join("c.db"), &random()?, false)?;

        let state = State::default();
        state.replace_vault(OpenedVault {
            vault: Vault {
                #[cfg(target_os = "macos")]
                files: Default::default(),
                cookies: cookies_a.clone(),
                prepared: None,
                profile: profile_a.clone(),
                db: db_a,
                screenshot_key: hash(b"key-c"),
                root: root.clone(),
                preview: None,
                search_docs_cache: None,
            },
            client: Some(client_a.clone()),
        })?;

        assert!(state.capture_presence_context(
            &profile_a,
            "https://wao.wayuwa.cn",
            "mac-dev-switch-1",
            "mac",
            "/api/conversations/presence",
            "POST",
            cookies_a.clone(),
            client_a.clone(),
        ));
        assert_eq!(
            state.presence.cached_device_id().as_deref(),
            Some("mac-dev-switch-1")
        );

        // Switching account via replace_vault clears cached presence context.
        let cookies_b = Arc::new(reqwest::cookie::Jar::default());
        let client_b = Client::builder().cookie_provider(cookies_b.clone()).build()?;
        let db_b = connect(&root.join("d.db"), &random()?, false)?;
        state.replace_vault(OpenedVault {
            vault: Vault {
                #[cfg(target_os = "macos")]
                files: Default::default(),
                cookies: cookies_b.clone(),
                prepared: None,
                profile: profile_b.clone(),
                db: db_b,
                screenshot_key: hash(b"key-d"),
                root: root.clone(),
                preview: None,
                search_docs_cache: None,
            },
            client: Some(client_b.clone()),
        })?;
        assert_eq!(state.presence.cached_device_id(), None);

        // Capturing for profile B then locking clears cached presence context.
        assert!(state.capture_presence_context(
            &profile_b,
            "https://wao.wayuwa.cn",
            "mac-dev-switch-2",
            "mac",
            "/api/conversations",
            "GET",
            cookies_b,
            client_b,
        ));
        assert_eq!(
            state.presence.cached_device_id().as_deref(),
            Some("mac-dev-switch-2")
        );
        state.clear_http_and_avatars()?;
        assert_eq!(state.presence.cached_device_id(), None);
        Ok(())
    }

    #[test]
    fn workspace_snapshot_defers_heavy_rows_merges_losslessly_and_serves_search() -> Result<()> {
        let dir = std::env::temp_dir().join(random()?);
        fs::create_dir(&dir)?;
        let file = dir.join("defer.db");
        let mut db = connect(&file, &random()?, false)?;

        let huge_text = "x".repeat(OVERSIZED_NOTE_DEFER_BYTES + 2048);
        let doc_row = json!({
            "key": "doc-k",
            "deadline": 0,
            "files": [{"name": "pic.png", "hash": "h1", "path": "/api/images/img9/raw"}],
            "value": {
                "id": "doc-1",
                "kind": "doc",
                "title": "架构文档",
                "body": "正文内容包含检索关键词",
                "parent": "kb-1",
                "folder": "f-1",
                "shared": false,
                "version": "3:false:f-1",
                "rich": {
                    "version": 1,
                    "document": {
                        "type": "doc",
                        "content": [{"type": "paragraph", "content": [{"type": "text", "text": "正文内容包含检索关键词 data:image/png;base64,AAAA=="}]}]
                    },
                    "markdown": "正文内容包含检索关键词 /api/images/inline1/raw `/api/images/code1/raw`"
                }
            },
            "base": {
                "id": "doc-1",
                "kind": "doc",
                "title": "架构文档",
                "body": "正文内容包含检索关键词",
                "parent": "kb-1",
                "folder": "f-1",
                "shared": false,
                "version": "3:false:f-1",
                "rich": {"version": 1, "document": null, "markdown": "正文内容包含检索关键词"}
            },
            "web": {
                "id": "doc-1",
                "rev": 3,
                "content": {"version": 1, "document": null, "markdown": "正文内容包含检索关键词"},
                "blocks": [{"p": "正文内容包含检索关键词"}],
                "tags": ["arch"]
            }
        });
        let drawing_row = json!({
            "key": "drw-k",
            "deadline": 0,
            "files": [],
            "value": {
                "id": "drw-1",
                "kind": "drawing",
                "title": "流程图",
                "body": "{\"type\":\"wao-drawio\",\"xml\":\"<mxfile/>\"}",
                "shared": false,
                "engine": "drawio",
                "version": "2:false:"
            },
            "base": {
                "id": "drw-1",
                "kind": "drawing",
                "title": "流程图",
                "body": "{\"type\":\"wao-drawio\",\"xml\":\"<mxfile/>\"}",
                "shared": false,
                "engine": "drawio",
                "version": "2:false:"
            },
            "web": {
                "id": "drw-1",
                "engine": "drawio",
                "revision": 2,
                "sceneJson": "{\"type\":\"wao-drawio\",\"xml\":\"<mxfile/>\"}"
            }
        });
        let big_note = json!({
            "key": "note-big",
            "deadline": 0,
            "files": [],
            "value": {
                "id": "n-big",
                "kind": "note",
                "title": "超大笔记",
                "body": format!("data:image/png;base64,BBBB== {huge_text}"),
                "shared": false,
                "version": "1:false:"
            },
            "web": {"id": "n-big", "rev": 1}
        });
        let small_note = json!({
            "key": "note-small",
            "deadline": 0,
            "files": [],
            "value": {
                "id": "n-small",
                "kind": "note",
                "title": "普通小记",
                "body": "保留完整正文",
                "shared": false,
                "version": "1:false:"
            },
            "web": {"id": "n-small", "rev": 1}
        });
        let dirty_doc = json!({
            "key": "doc-dirty",
            "deadline": 0,
            "dirty": true,
            "files": [],
            "value": {
                "id": "doc-2",
                "kind": "doc",
                "title": "未保存文档",
                "body": "草稿正文",
                "parent": "kb-1",
                "shared": false
            }
        });
        commit(
            &mut db,
            &json!([doc_row, drawing_row, big_note, small_note, dirty_doc]),
        )?;

        let snap: Vec<Value> = serde_json::from_slice(&workspace_bytes(&db)?)?;
        let by_key: std::collections::HashMap<_, _> = snap
            .iter()
            .map(|r| (r["key"].as_str().unwrap(), r))
            .collect();

        // Clean doc is deferred with refs (ignoring inline code) and base version preserved.
        let s_doc = by_key["doc-k"];
        assert_eq!(s_doc["bodyDeferred"], true);
        assert_eq!(s_doc["value"]["body"], "");
        assert!(s_doc["value"]["rich"].is_null());
        assert_eq!(s_doc["base"]["version"], "3:false:f-1");
        assert!(s_doc["web"].get("content").is_none());
        assert!(s_doc["web"].get("blocks").is_none());
        let refs: Vec<&str> = s_doc["deferredAssetRefs"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap())
            .collect();
        assert_eq!(refs, vec!["/api/images/img9/raw", "/api/images/inline1/raw"]);

        // Clean drawing is deferred with engine preserved.
        let s_drw = by_key["drw-k"];
        assert_eq!(s_drw["bodyDeferred"], true);
        assert_eq!(s_drw["value"]["engine"], "drawio");
        assert_eq!(s_drw["value"]["body"], "");
        assert!(s_drw["web"].get("sceneJson").is_none());

        // Oversized note is deferred with <= 500 char base64-stripped preview.
        let s_big = by_key["note-big"];
        assert_eq!(s_big["bodyDeferred"], true);
        let preview = s_big["value"]["body"].as_str().unwrap();
        assert!(preview.chars().count() <= NOTE_PREVIEW_MAX_CHARS);
        assert!(!preview.contains(";base64,"));

        // Normal note and dirty doc stay intact.
        assert!(by_key["note-small"].get("bodyDeferred").is_none());
        assert_eq!(by_key["note-small"]["value"]["body"], "保留完整正文");
        assert!(by_key["doc-dirty"].get("bodyDeferred").is_none());
        assert_eq!(by_key["doc-dirty"]["value"]["body"], "草稿正文");

        // Lossless commit merge restores heavy body, FTS5 search, and asset_refs.
        let mut metadata_update = s_doc.clone();
        metadata_update["value"]["title"] = json!("架构文档-重命名");
        metadata_update["web"]["archived"] = json!(false);
        commit(&mut db, &json!([metadata_update]))?;

        let full_doc = record_get(&db, "doc-k")?;
        assert!(full_doc.get("bodyDeferred").is_none());
        assert_eq!(full_doc["value"]["title"], "架构文档-重命名");
        assert_eq!(full_doc["value"]["body"], "正文内容包含检索关键词");
        assert!(full_doc["web"]["content"].is_object());
        assert_eq!(list(&db, "检索关键词")?.len(), 1);
        let ref_count: i64 = db.query_row(
            "SELECT COUNT(*) FROM asset_refs WHERE record_id='doc-k' AND path='/api/images/img9/raw'",
            [],
            |r| r.get(0),
        )?;
        assert_eq!(ref_count, 1);

        // Missing record returns Null.
        assert!(record_get(&db, "nonexistent")?.is_null());

        // search_docs_snapshot returns plain text without base64 blobs or drawings.
        let search_docs = search_docs_snapshot(&db)?;
        let search_doc = search_docs.iter().find(|d| d["id"] == "doc-1").unwrap();
        assert_eq!(search_doc["bodyLoaded"], true);
        assert_eq!(search_doc["detailLoaded"], false);
        assert!(!search_doc["content"]["markdown"]
            .as_str()
            .unwrap()
            .contains(";base64,"));
        assert!(search_docs.iter().all(|d| d["id"] != "drw-1"));

        // Purge cleans asset_refs.
        commit(&mut db, &json!([{"key": "doc-k", "purge": true}]))?;
        let remaining_refs: i64 = db.query_row(
            "SELECT COUNT(*) FROM asset_refs WHERE record_id='doc-k'",
            [],
            |r| r.get(0),
        )?;
        assert_eq!(remaining_refs, 0);

        drop(db);
        fs::remove_dir_all(dir)?;
        Ok(())
    }
}
