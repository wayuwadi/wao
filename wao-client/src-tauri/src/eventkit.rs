use serde::{Deserialize, Serialize};
use std::collections::HashSet;
#[cfg(target_os = "macos")]
use std::ffi::{CStr, CString};
#[cfg(target_os = "macos")]
use std::sync::OnceLock;
#[cfg(target_os = "macos")]
use tauri::Emitter;
use tauri::{AppHandle, WebviewWindow};

#[cfg(target_os = "macos")]
static EVENTKIT_APP: OnceLock<AppHandle> = OnceLock::new();

#[cfg(target_os = "macos")]
extern "C" {
    fn wao_eventkit_auth_status() -> i32;
    fn wao_eventkit_request_access() -> i32;
    fn wao_eventkit_list_calendars() -> *mut libc::c_char;
    fn wao_eventkit_list_events(
        calendar_ids_json: *const libc::c_char,
        from_iso: *const libc::c_char,
        to_iso: *const libc::c_char,
    ) -> *mut libc::c_char;
    fn wao_eventkit_start_observer(callback: extern "C" fn());
    fn wao_eventkit_open_settings() -> i32;
}

#[cfg(target_os = "macos")]
extern "C" fn on_eventkit_store_changed() {
    if let Some(app) = EVENTKIT_APP.get() {
        let _ = app.emit("mac-calendar-changed", serde_json::json!({}));
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthStatusResponse {
    pub supported: bool,
    pub status: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemCalendar {
    pub id: String,
    pub title: String,
    pub source_title: String,
    pub color_hex: String,
    #[serde(rename = "type")]
    pub calendar_type: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemCalendarEvent {
    pub uid: String,
    pub calendar_id: String,
    pub title: String,
    pub start: String,
    pub end: String,
    pub all_day: bool,
    pub location: String,
    pub url: Option<String>,
    pub busy: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawEventRecord {
    #[serde(default)]
    uid: String,
    #[serde(default)]
    calendar_id: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    start: String,
    #[serde(default)]
    end: String,
    #[serde(default)]
    all_day: bool,
    #[serde(default)]
    location: String,
    #[serde(default)]
    url: String,
    #[serde(default)]
    busy: String,
}

pub fn decode_auth_status(code: i32) -> &'static str {
    match code {
        0 => "not_determined",
        1 => "restricted",
        2 => "denied",
        3 => "authorized",
        _ => "denied",
    }
}

fn sanitize_https_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let parsed = reqwest::Url::parse(trimmed).ok()?;
    if parsed.scheme().eq_ignore_ascii_case("https")
        && parsed.host_str().is_some()
        && parsed.username().is_empty()
        && parsed.password().is_none()
    {
        Some(parsed.to_string())
    } else {
        None
    }
}

fn normalize_busy(raw: &str, all_day: bool) -> String {
    match raw.trim().to_ascii_uppercase().as_str() {
        "BUSY" => "BUSY".into(),
        "FREE" => "FREE".into(),
        "UNKNOWN" => "UNKNOWN".into(),
        _ => if all_day { "UNKNOWN" } else { "BUSY" }.into(),
    }
}

/// Strictly enforces the user's explicit calendar whitelist and strips everything outside minimal fields.
pub fn filter_and_sanitize_events(
    raw_json: &str,
    allowed_calendar_ids: &[String],
) -> Result<Vec<SystemCalendarEvent>, String> {
    let allowed: HashSet<&str> = allowed_calendar_ids
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect();
    if allowed.is_empty() {
        return Ok(Vec::new());
    }
    let raw_items: Vec<RawEventRecord> =
        serde_json::from_str(raw_json).map_err(|e| format!("解析系统日历事件失败：{e}"))?;
    let mut out = Vec::with_capacity(raw_items.len());
    for item in raw_items {
        let cal_id = item.calendar_id.trim();
        if !allowed.contains(cal_id) {
            continue;
        }
        let start = item.start.trim().to_string();
        let end = item.end.trim().to_string();
        if start.is_empty() || end.is_empty() {
            continue;
        }
        let title_trimmed = item.title.trim();
        let title = if title_trimmed.is_empty() {
            "外部日程".to_string()
        } else {
            title_trimmed.chars().take(200).collect()
        };
        let uid_trimmed = item.uid.trim();
        let uid = if uid_trimmed.is_empty() {
            format!("{cal_id}:{start}:{title}")
        } else {
            uid_trimmed.to_string()
        };
        let location: String = item.location.trim().chars().take(300).collect();
        let url = sanitize_https_url(&item.url);
        let busy = normalize_busy(&item.busy, item.all_day);
        out.push(SystemCalendarEvent {
            uid,
            calendar_id: cal_id.to_string(),
            title,
            start,
            end,
            all_day: item.all_day,
            location,
            url,
            busy,
        });
    }
    Ok(out)
}

#[cfg(target_os = "macos")]
fn take_c_string(ptr: *mut libc::c_char) -> String {
    if ptr.is_null() {
        return "[]".into();
    }
    let text = unsafe { CStr::from_ptr(ptr) }
        .to_string_lossy()
        .into_owned();
    unsafe { libc::free(ptr as *mut libc::c_void) };
    text
}

pub fn attach_app(_app: AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let _ = EVENTKIT_APP.set(_app);
    }
}

#[cfg(target_os = "macos")]
fn ensure_observer_if_authorized() {
    if unsafe { wao_eventkit_auth_status() } == 3 {
        unsafe { wao_eventkit_start_observer(on_eventkit_store_changed) };
    }
}

fn require_main_window(window: &WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("仅主窗口可访问系统日历".into());
    }
    Ok(())
}

#[tauri::command]
pub fn mac_calendar_auth_status(window: WebviewWindow) -> Result<AuthStatusResponse, String> {
    require_main_window(&window)?;
    #[cfg(target_os = "macos")]
    {
        let code = unsafe { wao_eventkit_auth_status() };
        if code == 3 {
            ensure_observer_if_authorized();
        }
        Ok(AuthStatusResponse {
            supported: true,
            status: decode_auth_status(code).into(),
        })
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(AuthStatusResponse {
            supported: false,
            status: "unsupported".into(),
        })
    }
}

#[tauri::command]
pub async fn mac_calendar_request_access(window: WebviewWindow) -> Result<AuthStatusResponse, String> {
    require_main_window(&window)?;
    #[cfg(target_os = "macos")]
    {
        let code = tauri::async_runtime::spawn_blocking(|| unsafe { wao_eventkit_request_access() })
            .await
            .map_err(|_| "请求系统日历权限被中断".to_string())?;
        if code == 3 {
            ensure_observer_if_authorized();
        }
        Ok(AuthStatusResponse {
            supported: true,
            status: decode_auth_status(code).into(),
        })
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(AuthStatusResponse {
            supported: false,
            status: "unsupported".into(),
        })
    }
}

#[tauri::command]
pub async fn mac_calendar_list_calendars(window: WebviewWindow) -> Result<Vec<SystemCalendar>, String> {
    require_main_window(&window)?;
    #[cfg(target_os = "macos")]
    {
        let raw = tauri::async_runtime::spawn_blocking(|| {
            ensure_observer_if_authorized();
            take_c_string(unsafe { wao_eventkit_list_calendars() })
        })
        .await
        .map_err(|_| "读取系统日历列表失败".to_string())?;
        serde_json::from_str::<Vec<SystemCalendar>>(&raw)
            .map_err(|e| format!("解析系统日历列表失败：{e}"))
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(Vec::new())
    }
}

#[tauri::command]
pub async fn mac_calendar_list_events(
    window: WebviewWindow,
    calendar_ids: Vec<String>,
    from_iso: String,
    to_iso: String,
) -> Result<Vec<SystemCalendarEvent>, String> {
    require_main_window(&window)?;
    let cleaned_ids: Vec<String> = calendar_ids
        .into_iter()
        .map(|id| id.trim().to_string())
        .filter(|id| !id.is_empty())
        .collect();
    if cleaned_ids.is_empty() {
        return Ok(Vec::new());
    }
    #[cfg(target_os = "macos")]
    {
        let ids_json = serde_json::to_string(&cleaned_ids)
            .map_err(|e| format!("序列化日历白名单失败：{e}"))?;
        let ids_for_filter = cleaned_ids;
        let raw = tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
            let c_ids = CString::new(ids_json).map_err(|_| "无效的日历标识".to_string())?;
            let c_from = CString::new(from_iso.trim()).map_err(|_| "无效的开始时间".to_string())?;
            let c_to = CString::new(to_iso.trim()).map_err(|_| "无效的结束时间".to_string())?;
            ensure_observer_if_authorized();
            let ptr = unsafe {
                wao_eventkit_list_events(c_ids.as_ptr(), c_from.as_ptr(), c_to.as_ptr())
            };
            Ok(take_c_string(ptr))
        })
        .await
        .map_err(|_| "读取系统日历日程失败".to_string())??;
        filter_and_sanitize_events(&raw, &ids_for_filter)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (from_iso, to_iso);
        Ok(Vec::new())
    }
}

#[tauri::command]
pub fn mac_calendar_open_settings(window: WebviewWindow) -> Result<(), String> {
    require_main_window(&window)?;
    #[cfg(target_os = "macos")]
    {
        let ok = unsafe { wao_eventkit_open_settings() };
        if ok == 1 {
            Ok(())
        } else {
            Err("无法打开系统日历隐私设置".into())
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("当前平台不支持 macOS 系统日历设置".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_eventkit_authorization_codes() {
        assert_eq!(decode_auth_status(0), "not_determined");
        assert_eq!(decode_auth_status(1), "restricted");
        assert_eq!(decode_auth_status(2), "denied");
        assert_eq!(decode_auth_status(3), "authorized");
        assert_eq!(decode_auth_status(4), "denied");
        assert_eq!(decode_auth_status(-1), "denied");
    }

    #[test]
    fn enforces_whitelist_and_minimal_fields_without_notes_or_attendees() {
        let raw = r#"[
            {
                "uid": "evt-1",
                "calendarId": "cal-feishu",
                "title": "项目周会",
                "start": "2026-12-19T10:00",
                "end": "2026-12-19T11:00",
                "allDay": false,
                "location": "飞书会议室",
                "url": "https://vc.feishu.cn/j/123456",
                "busy": "BUSY",
                "notes": "机密纪要不应被保留",
                "attendees": ["alice@corp.example", "bob@corp.example"]
            },
            {
                "uid": "evt-unlisted",
                "calendarId": "cal-private-not-selected",
                "title": "未勾选的个人日历事件",
                "start": "2026-12-19T14:00",
                "end": "2026-12-19T15:00",
                "allDay": false,
                "location": "",
                "url": "",
                "busy": "BUSY"
            },
            {
                "uid": "evt-bad-url",
                "calendarId": "cal-teams-1",
                "title": "",
                "start": "2026-12-19T00:00",
                "end": "2026-12-20T00:00",
                "allDay": true,
                "location": "线上",
                "url": "javascript:alert(1)",
                "busy": "INVALID"
            }
        ]"#;

        let allowed = vec!["cal-feishu".to_string(), "cal-teams-1".to_string()];
        let events = filter_and_sanitize_events(raw, &allowed).expect("should parse");
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].uid, "evt-1");
        assert_eq!(events[0].calendar_id, "cal-feishu");
        assert_eq!(events[0].url.as_deref(), Some("https://vc.feishu.cn/j/123456"));
        assert_eq!(events[0].busy, "BUSY");

        // Serialized JSON must never contain notes or attendees
        let serialized = serde_json::to_string(&events).unwrap();
        assert!(!serialized.contains("机密纪要"));
        assert!(!serialized.contains("alice@corp.example"));

        assert_eq!(events[1].calendar_id, "cal-teams-1");
        assert_eq!(events[1].title, "外部日程");
        assert_eq!(events[1].url, None);
        assert_eq!(events[1].busy, "UNKNOWN");
    }

    #[test]
    fn empty_whitelist_returns_empty_immediately() {
        let raw = r#"[{"uid":"e1","calendarId":"c1","title":"A","start":"2026-12-19T10:00","end":"2026-12-19T11:00"}]"#;
        let events = filter_and_sanitize_events(raw, &[]).expect("should succeed");
        assert!(events.is_empty());
    }
}
