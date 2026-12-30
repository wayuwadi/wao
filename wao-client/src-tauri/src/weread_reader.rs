use super::{hash, State};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter, Manager, Url, WebviewWindow};

pub const MIN_BRIGHTNESS_PERCENT: u8 = 65;
pub const MAX_BRIGHTNESS_PERCENT: u8 = 100;
pub const DEFAULT_BRIGHTNESS_PERCENT: u8 = 100;
pub const DEFAULT_READER_WIDTH: f64 = 760.0;
pub const MIN_READER_WIDTH: f64 = 480.0;
pub const MIN_READER_HEIGHT: f64 = 460.0;
pub const DOCK_GAP_PT: f64 = 12.0;
pub const PREFS_FILE_NAME: &str = "weread-reader-prefs.json";
pub const FOCUS_NOTES_EVENT: &str = "weread-focus-notes";
pub const QUICK_CLIP_EVENT: &str = "weread-quick-clip";
pub const MAX_CLIP_SELECTION_CHARS: usize = 2000;
pub const MAX_CLIP_TITLE_CHARS: usize = 200;

fn default_brightness_percent() -> u8 {
    DEFAULT_BRIGHTNESS_PERCENT
}

static APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();
static PREFS_IO_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum WeReadMode {
    #[default]
    Read,
    Audio,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WaoWeReadOpenOptions {
    #[serde(default)]
    pub book_id: String,
    #[serde(default)]
    pub title: String,
    pub url: String,
    #[serde(default)]
    pub mode: Option<WeReadMode>,
    #[serde(default)]
    pub dock_beside_main: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeReadOpenResult {
    pub opened: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeReadBossHideResult {
    pub hidden: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeReadStatusResult {
    pub open: bool,
    pub hidden: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeReadPrefs {
    #[serde(default, alias = "warmPaperEnabled")]
    pub warm_paper: bool,
    #[serde(default = "default_brightness_percent", alias = "brightness")]
    pub brightness_percent: u8,
    #[serde(default, alias = "alwaysOnTop")]
    pub pinned: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frame: Option<RectF64>,
}

impl Default for WeReadPrefs {
    fn default() -> Self {
        Self {
            warm_paper: false,
            brightness_percent: DEFAULT_BRIGHTNESS_PERCENT,
            pinned: false,
            frame: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RectF64 {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WeReadClipTarget {
    Note,
    SelfChat,
}

impl WeReadClipTarget {
    pub fn from_wire(raw: &str) -> Option<Self> {
        match raw.trim() {
            "note" => Some(Self::Note),
            "self_chat" | "selfChat" => Some(Self::SelfChat),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeReadQuickClipPayload {
    pub target: WeReadClipTarget,
    pub selection: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    pub formatted_text: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenPlan {
    pub reused: bool,
    pub should_navigate: bool,
    pub window_instance_id: u64,
    pub mode: WeReadMode,
    pub normalized_url: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BossHideAction {
    NoOp,
    Hide,
    Restore,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BossHideDecision {
    pub action: BossHideAction,
    pub hidden: bool,
}

#[derive(Debug, Default)]
pub struct WeReadSessionState {
    pub open: bool,
    pub hidden: bool,
    pub window_instance_id: u64,
    pub book_id: String,
    pub title: String,
    pub url: String,
    pub mode: WeReadMode,
    pub prefs: WeReadPrefs,
}

impl WeReadSessionState {
    pub fn plan_open(&mut self, options: &WaoWeReadOpenOptions) -> Result<OpenPlan, String> {
        let normalized_url = validate_open_url(&options.url)?;
        let mode = options.mode.unwrap_or(WeReadMode::Read);
        let reused = self.open;
        let should_navigate = !reused || self.url != normalized_url || self.mode != mode;
        if !reused {
            self.window_instance_id = self.window_instance_id.saturating_add(1);
        }
        self.open = true;
        self.hidden = false;
        self.book_id = options.book_id.trim().to_owned();
        let trimmed_title = options.title.trim();
        self.title = if trimmed_title.is_empty() {
            "微信读书".to_owned()
        } else {
            trimmed_title.to_owned()
        };
        self.url = normalized_url.clone();
        self.mode = mode;

        Ok(OpenPlan {
            reused,
            should_navigate,
            window_instance_id: self.window_instance_id,
            mode,
            normalized_url,
        })
    }

    pub fn toggle_boss_hide(&mut self) -> BossHideDecision {
        if !self.open {
            self.hidden = false;
            return BossHideDecision {
                action: BossHideAction::NoOp,
                hidden: false,
            };
        }
        if self.hidden {
            self.hidden = false;
            BossHideDecision {
                action: BossHideAction::Restore,
                hidden: false,
            }
        } else {
            self.hidden = true;
            BossHideDecision {
                action: BossHideAction::Hide,
                hidden: true,
            }
        }
    }

    pub fn status(&self) -> WeReadStatusResult {
        WeReadStatusResult {
            open: self.open,
            hidden: self.open && self.hidden,
        }
    }

    pub fn mark_closed(&mut self) {
        self.open = false;
        self.hidden = false;
    }

    pub fn set_warm_paper(&mut self, enabled: bool) {
        self.prefs.warm_paper = enabled;
    }

    pub fn set_brightness(&mut self, percent: i32) -> u8 {
        let clamped = clamp_brightness_percent(percent);
        self.prefs.brightness_percent = clamped;
        clamped
    }

    pub fn set_pinned(&mut self, pinned: bool) {
        self.prefs.pinned = pinned;
    }
}

pub struct WeReadReaderState {
    inner: Mutex<WeReadSessionState>,
}

impl Default for WeReadReaderState {
    fn default() -> Self {
        Self {
            inner: Mutex::new(WeReadSessionState::default()),
        }
    }
}

pub fn clamp_brightness_percent(raw: i32) -> u8 {
    raw.clamp(
        i32::from(MIN_BRIGHTNESS_PERCENT),
        i32::from(MAX_BRIGHTNESS_PERCENT),
    ) as u8
}

fn is_valid_hostname(host: &str) -> bool {
    if host.is_empty()
        || host.starts_with('.')
        || host.ends_with('.')
        || host.contains("..")
    {
        return false;
    }
    host.bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'.' || b == b'-')
}

pub fn is_weread_host(host: &str) -> bool {
    let lower = host.to_ascii_lowercase();
    if !is_valid_hostname(&lower) {
        return false;
    }
    lower == "weread.qq.com"
        || (lower.ends_with(".weread.qq.com") && lower.len() > ".weread.qq.com".len())
}

pub fn is_wechat_login_host(host: &str) -> bool {
    let lower = host.to_ascii_lowercase();
    if !is_valid_hostname(&lower) {
        return false;
    }
    matches!(
        lower.as_str(),
        "open.weixin.qq.com" | "wx.qq.com" | "login.weixin.qq.com" | "res.wx.qq.com"
    )
}

fn parse_strict_https_url(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("微信读书链接不能为空".to_owned());
    }
    let parsed = Url::parse(trimmed).map_err(|_| "微信读书链接格式无效".to_owned())?;
    if parsed.scheme() != "https" {
        return Err("仅允许打开 HTTPS 协议的微信读书链接".to_owned());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("链接不允许包含认证凭据信息".to_owned());
    }
    if let Some(port) = parsed.port() {
        if port != 443 {
            return Err("链接仅允许标准 HTTPS 端口".to_owned());
        }
    }
    Ok(parsed)
}

/// Strictly validates an opening URL for the WeRead companion reader.
/// Only `https://weread.qq.com/*` and `https://*.weread.qq.com/*` are permitted.
pub fn validate_open_url(raw: &str) -> Result<String, String> {
    let parsed = parse_strict_https_url(raw)?;
    let Some(host) = parsed.host_str() else {
        return Err("微信读书链接缺少有效域名".to_owned());
    };
    if !is_weread_host(host) {
        return Err("仅允许打开微信读书官方域名（weread.qq.com）".to_owned());
    }
    Ok(parsed.to_string())
}

/// Validates navigation inside the companion WKWebView.
/// Allows `https://weread.qq.com/*`, `https://*.weread.qq.com/*`, and official
/// WeChat QR login domains (`open.weixin.qq.com`, `wx.qq.com`, `login.weixin.qq.com`, `res.wx.qq.com`).
pub fn is_allowed_navigation_url(raw: &str) -> bool {
    let Ok(parsed) = parse_strict_https_url(raw) else {
        return false;
    };
    let Some(host) = parsed.host_str() else {
        return false;
    };
    is_weread_host(host) || is_wechat_login_host(host)
}

/// Deterministic UUID v4-shaped identifier for WKWebsiteDataStore isolation per WAO profile.
/// Completely independent from WAO's WebView and never exposes raw profile identifiers.
pub fn store_uuid_for_profile(profile: &str) -> String {
    let scope = if profile.trim().is_empty() {
        "default"
    } else {
        profile.trim()
    };
    let key = hash(format!("wao-weread-companion-v1/{scope}").as_bytes());
    format!(
        "{}-{}-4{}-8{}-{}",
        &key[..8],
        &key[8..12],
        &key[13..16],
        &key[17..20],
        &key[20..32]
    )
}

/// Computes a side-by-side frame docked beside the WAO main window, strictly clamped inside
/// `visible_frame` (`NSScreen.visibleFrame`).
///
/// Placement priority:
/// 1. Right of main window if at least `min_width` fits inside `visible_frame`.
/// 2. Left of main window if at least `min_width` fits inside `visible_frame`.
/// 3. Clean right-edge snap inside `visible_frame` when main window fills the display.
pub fn compute_dock_beside_main_frame(
    main_frame: RectF64,
    visible_frame: RectF64,
    desired_width: f64,
    min_width: f64,
    gap: f64,
) -> RectF64 {
    let vis_x = visible_frame.x;
    let vis_y = visible_frame.y;
    let vis_w = visible_frame.width.max(1.0);
    let vis_h = visible_frame.height.max(1.0);
    let vis_right = vis_x + vis_w;
    let vis_top = vis_y + vis_h;

    let effective_min_w = min_width.max(1.0).min(vis_w);
    let effective_min_h = MIN_READER_HEIGHT.min(vis_h);
    let clamped_desired_w = desired_width.clamp(effective_min_w, vis_w);
    let safe_gap = gap.max(0.0);

    let target_h = main_frame.height.clamp(effective_min_h, vis_h);
    let max_y = (vis_top - target_h).max(vis_y);
    let target_y = main_frame.y.clamp(vis_y, max_y);

    let right_x = main_frame.x + main_frame.width + safe_gap;
    let right_space = vis_right - right_x;

    let left_space = main_frame.x - safe_gap - vis_x;

    let (target_x, target_w) = if right_space >= effective_min_w {
        let w = clamped_desired_w.min(right_space).max(effective_min_w);
        (right_x, w)
    } else if left_space >= effective_min_w {
        let w = clamped_desired_w.min(left_space).max(effective_min_w);
        (main_frame.x - safe_gap - w, w)
    } else {
        let w = clamped_desired_w.min(vis_w);
        (vis_right - w, w)
    };

    let final_w = target_w.clamp(1.0, vis_w);
    let final_x = target_x.clamp(vis_x, (vis_right - final_w).max(vis_x));

    RectF64 {
        x: final_x.floor(),
        y: target_y.floor(),
        width: final_w.floor(),
        height: target_h.floor(),
    }
}

fn prefs_path(dir: &Path) -> PathBuf {
    dir.join(PREFS_FILE_NAME)
}

pub fn sanitize_frame(frame: Option<RectF64>) -> Option<RectF64> {
    let f = frame?;
    if !f.x.is_finite() || !f.y.is_finite() || !f.width.is_finite() || !f.height.is_finite() {
        return None;
    }
    if f.width <= 0.0 || f.height <= 0.0 {
        return None;
    }
    Some(RectF64 {
        x: f.x.floor(),
        y: f.y.floor(),
        width: f.width.max(MIN_READER_WIDTH).floor(),
        height: f.height.max(MIN_READER_HEIGHT).floor(),
    })
}

fn rect_intersection_area(a: RectF64, b: RectF64) -> f64 {
    let left = a.x.max(b.x);
    let right = (a.x + a.width).min(b.x + b.width);
    let bottom = a.y.max(b.y);
    let top = (a.y + a.height).min(b.y + b.height);
    if right <= left || top <= bottom {
        0.0
    } else {
        (right - left) * (top - bottom)
    }
}

/// Clamps a persisted reader window frame into the best matching currently connected
/// display `visibleFrame`. If the saved frame no longer intersects any connected display
/// (e.g. an external monitor was unplugged), falls back to `visible_frames[0]` (primary screen)
/// and clamps cleanly inside it.
pub fn clamp_frame_to_visible_frames(
    saved: RectF64,
    visible_frames: &[RectF64],
) -> Option<RectF64> {
    let valid_saved = sanitize_frame(Some(saved))?;
    let valid_screens: Vec<RectF64> = visible_frames
        .iter()
        .copied()
        .filter(|s| {
            s.x.is_finite()
                && s.y.is_finite()
                && s.width.is_finite()
                && s.height.is_finite()
                && s.width >= 1.0
                && s.height >= 1.0
        })
        .collect();
    if valid_screens.is_empty() {
        return None;
    }

    let mut target = valid_screens[0];
    let mut best_area = 0.0_f64;
    for screen in &valid_screens {
        let area = rect_intersection_area(valid_saved, *screen);
        if area > best_area {
            best_area = area;
            target = *screen;
        }
    }

    let vis_w = target.width.max(1.0);
    let vis_h = target.height.max(1.0);
    let min_w = MIN_READER_WIDTH.min(vis_w);
    let min_h = MIN_READER_HEIGHT.min(vis_h);
    let w = valid_saved.width.clamp(min_w, vis_w);
    let h = valid_saved.height.clamp(min_h, vis_h);
    let max_x = (target.x + vis_w - w).max(target.x);
    let max_y = (target.y + vis_h - h).max(target.y);
    let x = valid_saved.x.clamp(target.x, max_x);
    let y = valid_saved.y.clamp(target.y, max_y);

    Some(RectF64 {
        x: x.floor(),
        y: y.floor(),
        width: w.floor(),
        height: h.floor(),
    })
}

fn truncate_chars(input: &str, max_chars: usize) -> String {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let mut out = String::new();
    for (idx, ch) in trimmed.chars().enumerate() {
        if idx >= max_chars {
            break;
        }
        out.push(ch);
    }
    out.trim().to_owned()
}

/// Strictly validates and cleans a clip URL against the WeRead HTTPS allowlist.
/// Non-WeRead URLs (e.g. WeChat QR login pages, javascript:, http:, third-party hosts) are dropped.
pub fn sanitize_clip_url(raw: &str) -> Option<String> {
    validate_open_url(raw).ok()
}

/// Formats a compliant WeRead quick-clip payload using ONLY explicit user selection
/// (<= 2000 chars), page/book title, and allowlisted WeRead URL.
pub fn build_quick_clip_payload(
    target: WeReadClipTarget,
    raw_selection: &str,
    raw_page_title: &str,
    raw_book_title: &str,
    raw_url: &str,
) -> WeReadQuickClipPayload {
    let selection = truncate_chars(raw_selection, MAX_CLIP_SELECTION_CHARS);
    let page_title = truncate_chars(raw_page_title, MAX_CLIP_TITLE_CHARS);
    let book_title = truncate_chars(raw_book_title, MAX_CLIP_TITLE_CHARS);
    let title = if !page_title.is_empty() {
        page_title
    } else if !book_title.is_empty() {
        book_title
    } else {
        "微信读书".to_owned()
    };
    let url = sanitize_clip_url(raw_url);

    let mut lines: Vec<String> = Vec::new();
    if !selection.is_empty() {
        let quoted = selection
            .lines()
            .map(|line| {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    ">".to_owned()
                } else {
                    format!("> {trimmed}")
                }
            })
            .collect::<Vec<_>>()
            .join("\n");
        lines.push(quoted);
        lines.push(String::new());
        lines.push(format!("——《{title}》"));
    } else {
        lines.push(format!("《{title}》"));
    }
    if let Some(ref clean_url) = url {
        lines.push(clean_url.clone());
    }

    WeReadQuickClipPayload {
        target,
        selection,
        title,
        url,
        formatted_text: lines.join("\n"),
    }
}

pub fn load_prefs_from_dir(dir: &Path) -> WeReadPrefs {
    let Ok(raw) = fs::read(prefs_path(dir)) else {
        return WeReadPrefs::default();
    };
    let Ok(mut parsed) = serde_json::from_slice::<WeReadPrefs>(&raw) else {
        return WeReadPrefs::default();
    };
    parsed.brightness_percent = clamp_brightness_percent(i32::from(parsed.brightness_percent));
    parsed.frame = sanitize_frame(parsed.frame);
    parsed
}

pub fn save_prefs_to_dir(dir: &Path, prefs: WeReadPrefs) -> Result<(), String> {
    let sanitized = WeReadPrefs {
        warm_paper: prefs.warm_paper,
        brightness_percent: clamp_brightness_percent(i32::from(prefs.brightness_percent)),
        pinned: prefs.pinned,
        frame: sanitize_frame(prefs.frame),
    };
    let _guard = PREFS_IO_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    fs::create_dir_all(dir).map_err(|e| format!("创建微信读书配置目录失败：{e}"))?;
    let bytes =
        serde_json::to_vec_pretty(&sanitized).map_err(|e| format!("序列化微信读书配置失败：{e}"))?;
    let mut temp = tempfile::NamedTempFile::new_in(dir)
        .map_err(|e| format!("创建微信读书临时配置文件失败：{e}"))?;
    temp.write_all(&bytes)
        .map_err(|e| format!("写入微信读书配置文件失败：{e}"))?;
    temp.as_file()
        .sync_all()
        .map_err(|e| format!("刷盘微信读书配置文件失败：{e}"))?;
    temp.persist(prefs_path(dir))
        .map_err(|e| format!("保存微信读书配置文件失败：{}", e.error))?;
    Ok(())
}

#[cfg(target_os = "macos")]
mod native {
    use super::*;
    use std::ffi::{c_char, c_void, CStr, CString};

    #[repr(C)]
    #[derive(Debug, Clone, Copy, Default)]
    pub struct WaoWeReadRect {
        pub x: f64,
        pub y: f64,
        pub width: f64,
        pub height: f64,
    }

    impl From<RectF64> for WaoWeReadRect {
        fn from(r: RectF64) -> Self {
            Self {
                x: r.x,
                y: r.y,
                width: r.width,
                height: r.height,
            }
        }
    }

    impl From<WaoWeReadRect> for RectF64 {
        fn from(r: WaoWeReadRect) -> Self {
            Self {
                x: r.x,
                y: r.y,
                width: r.width,
                height: r.height,
            }
        }
    }

    #[repr(C)]
    #[derive(Debug, Clone, Copy, Default)]
    pub struct WaoWeReadNativeStatus {
        pub open: i32,
        pub hidden: i32,
        pub pinned: i32,
        pub warm_paper: i32,
        pub brightness: i32,
        pub audio_mode: i32,
    }

    type SyncNotesCb = extern "C" fn(*const c_char);
    type DockRequestCb = extern "C" fn();
    type PrefsChangedCb = extern "C" fn(i32, i32, i32, i32, i32, WaoWeReadRect);
    type WindowClosedCb = extern "C" fn();
    type QuickClipCb = extern "C" fn(
        *const c_char,
        *const c_char,
        *const c_char,
        *const c_char,
        *const c_char,
    );

    extern "C" {
        pub fn wao_weread_set_callbacks(
            sync_notes_cb: SyncNotesCb,
            dock_request_cb: DockRequestCb,
            prefs_changed_cb: PrefsChangedCb,
            window_closed_cb: WindowClosedCb,
            quick_clip_cb: QuickClipCb,
        );
        pub fn wao_weread_open(
            owner_uuid: *const c_char,
            book_id: *const c_char,
            title: *const c_char,
            url: *const c_char,
            audio_mode: i32,
            warm_paper: i32,
            brightness: i32,
            pinned: i32,
            has_dock_frame: i32,
            dock_frame: WaoWeReadRect,
        ) -> i32;
        pub fn wao_weread_toggle_boss_hide() -> i32;
        pub fn wao_weread_set_boss_hidden(hide: i32) -> i32;
        pub fn wao_weread_apply_frame(frame: WaoWeReadRect) -> i32;
        pub fn wao_weread_query_main_and_screen_frames(
            main_webview_ptr: *mut c_void,
            out_main_frame: *mut WaoWeReadRect,
            out_visible_frame: *mut WaoWeReadRect,
            out_reader_width: *mut f64,
        ) -> i32;
        pub fn wao_weread_query_visible_screens(
            main_webview_ptr: *mut c_void,
            out_frames: *mut WaoWeReadRect,
            max_frames: i32,
        ) -> i32;
        pub fn wao_weread_get_status() -> WaoWeReadNativeStatus;
        pub fn wao_weread_close();
        #[cfg(test)]
        pub fn wao_weread_is_allowed_navigation_url(url: *const c_char) -> i32;
    }

    fn cstr_to_string(ptr: *const c_char) -> String {
        if ptr.is_null() {
            String::new()
        } else {
            unsafe { CStr::from_ptr(ptr) }
                .to_string_lossy()
                .into_owned()
        }
    }

    extern "C" fn on_sync_notes(book_id_ptr: *const c_char) {
        let book_id = cstr_to_string(book_id_ptr);
        if let Some(app) = APP_HANDLE.get() {
            let app_clone = app.clone();
            tauri::async_runtime::spawn(async move {
                focus_main_and_emit_notes(&app_clone, &book_id);
            });
        }
    }

    extern "C" fn on_dock_request() {
        if let Some(app) = APP_HANDLE.get() {
            let app_clone = app.clone();
            tauri::async_runtime::spawn(async move {
                let _ = dock_beside_main_window(&app_clone);
            });
        }
    }

    extern "C" fn on_prefs_changed(
        warm_paper: i32,
        brightness: i32,
        pinned: i32,
        audio_mode: i32,
        has_frame: i32,
        frame: WaoWeReadRect,
    ) {
        if let Some(app) = APP_HANDLE.get() {
            let saved_prefs = {
                let state = app.state::<WeReadReaderState>();
                let Ok(mut guard) = state.inner.lock() else {
                    return;
                };
                let next_frame = if has_frame != 0 {
                    sanitize_frame(Some(frame.into())).or(guard.prefs.frame)
                } else {
                    guard.prefs.frame
                };
                let next = WeReadPrefs {
                    warm_paper: warm_paper != 0,
                    brightness_percent: clamp_brightness_percent(brightness),
                    pinned: pinned != 0,
                    frame: next_frame,
                };
                guard.prefs = next;
                guard.mode = if audio_mode != 0 {
                    WeReadMode::Audio
                } else {
                    WeReadMode::Read
                };
                next
            };
            if let Ok(dir) = app.path().app_data_dir() {
                tauri::async_runtime::spawn_blocking(move || {
                    let _ = save_prefs_to_dir(&dir, saved_prefs);
                });
            }
        }
    }

    extern "C" fn on_window_closed() {
        if let Some(app) = APP_HANDLE.get() {
            if let Ok(mut guard) = app.state::<WeReadReaderState>().inner.lock() {
                guard.mark_closed();
            }
        }
    }

    extern "C" fn on_quick_clip(
        target_ptr: *const c_char,
        selection_ptr: *const c_char,
        page_title_ptr: *const c_char,
        page_url_ptr: *const c_char,
        book_title_ptr: *const c_char,
    ) {
        let target_raw = cstr_to_string(target_ptr);
        let Some(target) = WeReadClipTarget::from_wire(&target_raw) else {
            return;
        };
        let selection = cstr_to_string(selection_ptr);
        let page_title = cstr_to_string(page_title_ptr);
        let page_url = cstr_to_string(page_url_ptr);
        let book_title = cstr_to_string(book_title_ptr);
        let payload =
            build_quick_clip_payload(target, &selection, &page_title, &book_title, &page_url);
        if let Some(app) = APP_HANDLE.get() {
            let app_clone = app.clone();
            tauri::async_runtime::spawn(async move {
                focus_main_and_emit_quick_clip(&app_clone, payload);
            });
        }
    }

    pub fn install_callbacks() {
        unsafe {
            wao_weread_set_callbacks(
                on_sync_notes,
                on_dock_request,
                on_prefs_changed,
                on_window_closed,
                on_quick_clip,
            );
        }
    }

    pub fn query_visible_screens(app: &AppHandle) -> Vec<RectF64> {
        const MAX_SCREENS: usize = 16;
        let query_raw = |view: *mut c_void| -> Vec<RectF64> {
            let mut buf = [WaoWeReadRect::default(); MAX_SCREENS];
            let count = unsafe {
                wao_weread_query_visible_screens(view, buf.as_mut_ptr(), MAX_SCREENS as i32)
            };
            let len = count.clamp(0, MAX_SCREENS as i32) as usize;
            buf[..len].iter().copied().map(RectF64::from).collect()
        };
        if let Some(main_win) = app.get_webview_window("main") {
            super::super::run_with_webview_sync(&main_win, query_raw).unwrap_or_default()
        } else {
            query_raw(std::ptr::null_mut())
        }
    }

    pub fn query_dock_frame(app: &AppHandle) -> Option<RectF64> {
        let (ok, main_rect, visible_rect, reader_w) = if let Some(main_win) =
            app.get_webview_window("main")
        {
            super::super::run_with_webview_sync(&main_win, move |view| unsafe {
                let mut main_rect = WaoWeReadRect::default();
                let mut visible_rect = WaoWeReadRect::default();
                let mut reader_w = DEFAULT_READER_WIDTH;
                let queried = wao_weread_query_main_and_screen_frames(
                    view,
                    &mut main_rect,
                    &mut visible_rect,
                    &mut reader_w,
                );
                (queried, main_rect, visible_rect, reader_w)
            })
            .ok()?
        } else {
            let mut main_rect = WaoWeReadRect::default();
            let mut visible_rect = WaoWeReadRect::default();
            let mut reader_w = DEFAULT_READER_WIDTH;
            let queried = unsafe {
                wao_weread_query_main_and_screen_frames(
                    std::ptr::null_mut(),
                    &mut main_rect,
                    &mut visible_rect,
                    &mut reader_w,
                )
            };
            (queried, main_rect, visible_rect, reader_w)
        };
        if ok == 0 {
            return None;
        }
        Some(compute_dock_beside_main_frame(
            main_rect.into(),
            visible_rect.into(),
            reader_w,
            MIN_READER_WIDTH,
            DOCK_GAP_PT,
        ))
    }

    pub fn open_window(
        owner_uuid: &str,
        book_id: &str,
        title: &str,
        url: &str,
        mode: WeReadMode,
        prefs: WeReadPrefs,
        dock_frame: Option<RectF64>,
    ) -> Result<bool, String> {
        let c_owner = CString::new(owner_uuid).map_err(|_| "无效的用户存储标识")?;
        let c_book_id = CString::new(book_id).map_err(|_| "书籍标识包含非法字符")?;
        let c_title = CString::new(title).map_err(|_| "书名包含非法字符")?;
        let c_url = CString::new(url).map_err(|_| "微信读书链接包含非法字符")?;
        let (has_dock, rect) = match dock_frame {
            Some(frame) => (1, WaoWeReadRect::from(frame)),
            None => (0, WaoWeReadRect::default()),
        };
        let opened = unsafe {
            wao_weread_open(
                c_owner.as_ptr(),
                c_book_id.as_ptr(),
                c_title.as_ptr(),
                c_url.as_ptr(),
                i32::from(mode == WeReadMode::Audio),
                i32::from(prefs.warm_paper),
                i32::from(prefs.brightness_percent),
                i32::from(prefs.pinned),
                has_dock,
                rect,
            )
        };
        Ok(opened != 0)
    }

    pub fn apply_dock_frame(frame: RectF64) -> bool {
        unsafe { wao_weread_apply_frame(WaoWeReadRect::from(frame)) != 0 }
    }

    pub fn set_boss_hidden(hide: bool) -> bool {
        unsafe { wao_weread_set_boss_hidden(i32::from(hide)) != 0 }
    }

    #[allow(dead_code)]
    pub fn toggle_boss_hide() -> bool {
        unsafe { wao_weread_toggle_boss_hide() != 0 }
    }

    pub fn status() -> WaoWeReadNativeStatus {
        unsafe { wao_weread_get_status() }
    }

    pub fn close() {
        unsafe { wao_weread_close() };
    }
}

pub fn init(app: &AppHandle) {
    let _ = APP_HANDLE.set(app.clone());
    if let Ok(dir) = app.path().app_data_dir() {
        let prefs = load_prefs_from_dir(&dir);
        if let Ok(mut guard) = app.state::<WeReadReaderState>().inner.lock() {
            guard.prefs = prefs;
        }
    }
    #[cfg(target_os = "macos")]
    native::install_callbacks();
}

pub fn clear(app: &AppHandle) {
    if let Ok(mut guard) = app.state::<WeReadReaderState>().inner.lock() {
        guard.mark_closed();
    }
    #[cfg(target_os = "macos")]
    native::close();
}

fn focus_main_window(app: &AppHandle) {
    if let Some(main_win) = app.get_webview_window("main") {
        #[cfg(target_os = "macos")]
        super::show_main_window_native(&main_win);
        #[cfg(not(target_os = "macos"))]
        {
            let _ = main_win.unminimize();
            let _ = main_win.show();
            let _ = main_win.set_focus();
        }
    }
}

fn focus_main_and_emit_notes(app: &AppHandle, book_id: &str) {
    focus_main_window(app);
    let _ = app.emit_to("main", FOCUS_NOTES_EVENT, json!({ "bookId": book_id }));
}

#[cfg(target_os = "macos")]
fn focus_main_and_emit_quick_clip(app: &AppHandle, payload: WeReadQuickClipPayload) {
    focus_main_window(app);
    let _ = app.emit_to("main", QUICK_CLIP_EVENT, payload);
}

fn dock_beside_main_window(app: &AppHandle) -> bool {
    #[cfg(target_os = "macos")]
    {
        if let Some(frame) = native::query_dock_frame(app) {
            return native::apply_dock_frame(frame);
        }
        false
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        false
    }
}

fn require_main_window(window: &WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("仅 WAO 主窗口可控制微信读书伴随阅读窗".to_owned());
    }
    Ok(())
}

fn active_profile(app: &AppHandle) -> String {
    app.state::<State>()
        .http_session()
        .map(|s| s.profile)
        .unwrap_or_else(|| "default".to_owned())
}

#[tauri::command]
pub async fn weread_reader_open(
    app: AppHandle,
    window: WebviewWindow,
    options: WaoWeReadOpenOptions,
) -> Result<WeReadOpenResult, String> {
    require_main_window(&window)?;
    let validated_url = validate_open_url(&options.url)?;
    let mut normalized_options = options;
    normalized_options.url = validated_url;

    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, normalized_options);
        return Ok(WeReadOpenResult { opened: false });
    }

    #[cfg(target_os = "macos")]
    {
        let profile = active_profile(&app);
        let owner_uuid = store_uuid_for_profile(&profile);
        let dock_beside_main = normalized_options.dock_beside_main.unwrap_or(false);

        let (plan, prefs, book_id, title) = {
            let state = app.state::<WeReadReaderState>();
            let mut guard = state.inner.lock().map_err(|_| "微信读书窗口状态不可用")?;
            let plan = guard.plan_open(&normalized_options)?;
            (plan, guard.prefs, guard.book_id.clone(), guard.title.clone())
        };

        let target_frame = if dock_beside_main {
            native::query_dock_frame(&app)
        } else if !plan.reused {
            prefs.frame.and_then(|saved| {
                let screens = native::query_visible_screens(&app);
                clamp_frame_to_visible_frames(saved, &screens)
            })
        } else {
            None
        };

        let opened = native::open_window(
            &owner_uuid,
            &book_id,
            &title,
            &plan.normalized_url,
            plan.mode,
            prefs,
            target_frame,
        )?;
        if !opened {
            if let Ok(mut guard) = app.state::<WeReadReaderState>().inner.lock() {
                guard.mark_closed();
            }
        }
        Ok(WeReadOpenResult { opened })
    }
}

#[tauri::command]
pub async fn weread_reader_toggle_boss_hide(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<WeReadBossHideResult, String> {
    require_main_window(&window)?;

    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        return Ok(WeReadBossHideResult { hidden: false });
    }

    #[cfg(target_os = "macos")]
    {
        let native_status = native::status();
        let state = app.state::<WeReadReaderState>();
        let mut guard = state.inner.lock().map_err(|_| "微信读书窗口状态不可用")?;
        guard.open = native_status.open != 0;
        guard.hidden = native_status.open != 0 && native_status.hidden != 0;
        let decision = guard.toggle_boss_hide();
        drop(guard);

        let hidden = match decision.action {
            BossHideAction::NoOp => false,
            BossHideAction::Hide => native::set_boss_hidden(true),
            BossHideAction::Restore => native::set_boss_hidden(false),
        };
        Ok(WeReadBossHideResult { hidden })
    }
}

#[tauri::command]
pub async fn weread_reader_is_open(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<WeReadStatusResult, String> {
    require_main_window(&window)?;

    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        return Ok(WeReadStatusResult {
            open: false,
            hidden: false,
        });
    }

    #[cfg(target_os = "macos")]
    {
        let native_status = native::status();
        let open = native_status.open != 0;
        let hidden = open && native_status.hidden != 0;
        if let Ok(mut guard) = app.state::<WeReadReaderState>().inner.lock() {
            guard.open = open;
            guard.hidden = hidden;
        }
        Ok(WeReadStatusResult { open, hidden })
    }
}

#[tauri::command]
pub async fn weread_reader_dock_beside_main(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<bool, String> {
    require_main_window(&window)?;
    Ok(dock_beside_main_window(&app))
}

#[cfg(target_os = "macos")]
pub(super) fn open_companion_from_tray(app: &AppHandle) -> Result<bool, String> {
    let native_status = native::status();
    if native_status.open != 0 && native_status.hidden != 0 {
        let restored = !native::set_boss_hidden(false);
        if let Ok(mut guard) = app.state::<WeReadReaderState>().inner.lock() {
            guard.open = true;
            guard.hidden = false;
        }
        return Ok(restored);
    }

    let profile = active_profile(app);
    let owner_uuid = store_uuid_for_profile(&profile);
    let (plan, prefs, book_id, title) = {
        let state = app.state::<WeReadReaderState>();
        let mut guard = state.inner.lock().map_err(|_| "微信读书窗口状态不可用")?;
        let url = if !guard.url.trim().is_empty() && validate_open_url(&guard.url).is_ok() {
            guard.url.clone()
        } else {
            "https://weread.qq.com/".to_owned()
        };
        let options = WaoWeReadOpenOptions {
            book_id: guard.book_id.clone(),
            title: if guard.title.trim().is_empty() {
                "微信读书".to_owned()
            } else {
                guard.title.clone()
            },
            url,
            mode: Some(guard.mode),
            dock_beside_main: Some(false),
        };
        let plan = guard.plan_open(&options)?;
        (plan, guard.prefs, guard.book_id.clone(), guard.title.clone())
    };

    let target_frame = if !plan.reused {
        prefs.frame.and_then(|saved| {
            let screens = native::query_visible_screens(app);
            clamp_frame_to_visible_frames(saved, &screens)
        })
    } else {
        None
    };

    let opened = native::open_window(
        &owner_uuid,
        &book_id,
        &title,
        &plan.normalized_url,
        plan.mode,
        prefs,
        target_frame,
    )?;
    if !opened {
        if let Ok(mut guard) = app.state::<WeReadReaderState>().inner.lock() {
            guard.mark_closed();
        }
    }
    Ok(opened)
}

#[cfg(target_os = "macos")]
pub(super) fn toggle_boss_hide_from_tray(app: &AppHandle) -> Result<bool, String> {
    let native_status = native::status();
    let state = app.state::<WeReadReaderState>();
    let mut guard = state.inner.lock().map_err(|_| "微信读书窗口状态不可用")?;
    guard.open = native_status.open != 0;
    guard.hidden = native_status.open != 0 && native_status.hidden != 0;
    let decision = guard.toggle_boss_hide();
    drop(guard);

    let hidden = match decision.action {
        BossHideAction::NoOp => false,
        BossHideAction::Hide => native::set_boss_hidden(true),
        BossHideAction::Restore => native::set_boss_hidden(false),
    };
    Ok(hidden)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn url_allowlist_validates_open_and_navigation_domains_strictly() {
        // Valid open & navigation URLs
        for valid in [
            "https://weread.qq.com/",
            "https://weread.qq.com/web/reader/123456",
            "https://weread.qq.com:443/web/shelf",
            "https://i.weread.qq.com/book/info?bookId=1",
            "https://cdn.web.weread.qq.com/chapter/1",
            "HTTPS://WEREAD.QQ.COM/web/reader/abc",
        ] {
            assert!(
                validate_open_url(valid).is_ok(),
                "expected open URL to be allowed: {valid}"
            );
            assert!(
                is_allowed_navigation_url(valid),
                "expected nav URL to be allowed: {valid}"
            );
        }

        // Official WeChat QR login domains: allowed in WKNavigationDelegate, NOT as open() book URLs
        for login_url in [
            "https://open.weixin.qq.com/connect/qrconnect?appid=wx123",
            "https://wx.qq.com/cgi-bin/mmwebwx-bin/login",
            "https://login.weixin.qq.com/qrcode/abc",
            "https://res.wx.qq.com/connect/zh_CN/htmledition/js/wxLogin.js",
        ] {
            assert!(
                validate_open_url(login_url).is_err(),
                "login URL must not be accepted as book open URL: {login_url}"
            );
            assert!(
                is_allowed_navigation_url(login_url),
                "official WeChat QR login URL must be allowed for navigation: {login_url}"
            );
        }

        // Malicious, insecure, and spoofed URLs must be rejected everywhere
        for blocked in [
            "",
            "   ",
            "http://weread.qq.com/",
            "http://weread.qq.com/web/reader/123",
            "http://open.weixin.qq.com/connect/qrconnect",
            "javascript:alert(1)",
            "JAVASCRIPT:window.waoDesktop",
            "file:///etc/passwd",
            "data:text/html,<script>alert(1)</script>",
            "blob:https://weread.qq.com/abc",
            "about:blank",
            "https://evil.com/",
            "https://weread.qq.com.evil.com/web/reader/1",
            "https://evilweread.qq.com/",
            "https://not-weread.qq.com/",
            "https://weread.qq.com@evil.com/phish",
            "https://user:pass@weread.qq.com/",
            "https://weread.qq.com:8443/web/reader/1",
            "https://sub.open.weixin.qq.com/",
            "https://weread.qq.com./",
        ] {
            assert!(
                validate_open_url(blocked).is_err(),
                "expected open URL to be rejected: {blocked}"
            );
            assert!(
                !is_allowed_navigation_url(blocked),
                "expected nav URL to be rejected: {blocked}"
            );
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn objc_navigation_allowlist_matches_rust_allowlist_strictly() {
        use std::ffi::CString;
        let allowed = [
            "https://weread.qq.com/",
            "https://weread.qq.com/web/reader/book123",
            "https://i.weread.qq.com/shelf",
            "https://open.weixin.qq.com/connect/qrconnect",
            "https://wx.qq.com/login",
            "https://login.weixin.qq.com/qrcode/123",
            "https://res.wx.qq.com/static/qr.png",
        ];
        for url in allowed {
            let c = CString::new(url).unwrap();
            assert_eq!(
                unsafe { native::wao_weread_is_allowed_navigation_url(c.as_ptr()) },
                1,
                "ObjC allowlist should allow {url}"
            );
        }

        let rejected = [
            "http://weread.qq.com/",
            "javascript:alert(1)",
            "file:///Users/wage/.ssh/id_rsa",
            "data:text/html,<h1>x</h1>",
            "https://evil.com/",
            "https://weread.qq.com.evil.com/",
            "https://weread.qq.com@evil.com/",
            "https://weread.qq.com:8080/",
            "https://sub.wx.qq.com/",
        ];
        for url in rejected {
            let c = CString::new(url).unwrap();
            assert_eq!(
                unsafe { native::wao_weread_is_allowed_navigation_url(c.as_ptr()) },
                0,
                "ObjC allowlist should reject {url}"
            );
        }
    }

    #[test]
    fn persistent_store_uuid_is_deterministic_and_isolated_per_profile() {
        let a1 = store_uuid_for_profile("alice");
        let a2 = store_uuid_for_profile("alice");
        let b = store_uuid_for_profile("bob");
        assert_eq!(a1, a2);
        assert_ne!(a1, b);
        assert_eq!(
            a1.split('-').map(str::len).collect::<Vec<_>>(),
            [8, 4, 4, 4, 12]
        );
        assert!(a1.chars().all(|c| c.is_ascii_hexdigit() || c == '-'));
        // Distinct from legacy music store UUID
        let music_key = hash("wao-netease-web-v1/alice".as_bytes());
        assert!(!a1.starts_with(&music_key[..8]));
    }

    #[test]
    fn single_window_reuse_and_boss_hide_state_machine() {
        let mut state = WeReadSessionState::default();
        assert_eq!(
            state.status(),
            WeReadStatusResult {
                open: false,
                hidden: false
            }
        );

        // Boss hide when closed is a safe no-op
        assert_eq!(
            state.toggle_boss_hide(),
            BossHideDecision {
                action: BossHideAction::NoOp,
                hidden: false,
            }
        );

        // First open creates window instance #1
        let first = state
            .plan_open(&WaoWeReadOpenOptions {
                book_id: "book-1".into(),
                title: "置身事内".into(),
                url: "https://weread.qq.com/web/reader/book1".into(),
                mode: Some(WeReadMode::Read),
                dock_beside_main: Some(true),
            })
            .unwrap();
        assert!(!first.reused);
        assert!(first.should_navigate);
        assert_eq!(first.window_instance_id, 1);
        assert_eq!(
            state.status(),
            WeReadStatusResult {
                open: true,
                hidden: false
            }
        );

        // Opening the exact same book & mode reuses window #1 without reloading
        let same = state
            .plan_open(&WaoWeReadOpenOptions {
                book_id: "book-1".into(),
                title: "置身事内".into(),
                url: "https://weread.qq.com/web/reader/book1".into(),
                mode: Some(WeReadMode::Read),
                dock_beside_main: None,
            })
            .unwrap();
        assert!(same.reused);
        assert!(!same.should_navigate);
        assert_eq!(same.window_instance_id, 1);

        // Boss hide -> Hide
        assert_eq!(
            state.toggle_boss_hide(),
            BossHideDecision {
                action: BossHideAction::Hide,
                hidden: true,
            }
        );
        assert_eq!(
            state.status(),
            WeReadStatusResult {
                open: true,
                hidden: true
            }
        );

        // Boss hide again -> Restore
        assert_eq!(
            state.toggle_boss_hide(),
            BossHideDecision {
                action: BossHideAction::Restore,
                hidden: false,
            }
        );
        assert_eq!(
            state.status(),
            WeReadStatusResult {
                open: true,
                hidden: false
            }
        );

        // Boss hide, then open a different book -> reuses window #1, navigates, unhides
        assert_eq!(state.toggle_boss_hide().action, BossHideAction::Hide);
        let switch = state
            .plan_open(&WaoWeReadOpenOptions {
                book_id: "book-2".into(),
                title: "原则".into(),
                url: "https://weread.qq.com/web/reader/book2".into(),
                mode: Some(WeReadMode::Audio),
                dock_beside_main: Some(false),
            })
            .unwrap();
        assert!(switch.reused);
        assert!(switch.should_navigate);
        assert_eq!(switch.window_instance_id, 1);
        assert_eq!(switch.mode, WeReadMode::Audio);
        assert_eq!(
            state.status(),
            WeReadStatusResult {
                open: true,
                hidden: false
            }
        );

        // Closing resets state cleanly; next open creates instance #2
        state.mark_closed();
        assert_eq!(
            state.status(),
            WeReadStatusResult {
                open: false,
                hidden: false
            }
        );
        assert_eq!(state.toggle_boss_hide().action, BossHideAction::NoOp);
        let reopened = state
            .plan_open(&WaoWeReadOpenOptions {
                book_id: "book-3".into(),
                title: "".into(),
                url: "https://weread.qq.com/".into(),
                mode: None,
                dock_beside_main: None,
            })
            .unwrap();
        assert!(!reopened.reused);
        assert_eq!(reopened.window_instance_id, 2);
        assert_eq!(state.title, "微信读书");
    }

    #[test]
    fn brightness_clamping_warm_paper_toggle_and_persistence_roundtrip() {
        assert_eq!(clamp_brightness_percent(-10), 65);
        assert_eq!(clamp_brightness_percent(0), 65);
        assert_eq!(clamp_brightness_percent(64), 65);
        assert_eq!(clamp_brightness_percent(65), 65);
        assert_eq!(clamp_brightness_percent(78), 78);
        assert_eq!(clamp_brightness_percent(100), 100);
        assert_eq!(clamp_brightness_percent(140), 100);

        let mut session = WeReadSessionState::default();
        assert!(!session.prefs.warm_paper);
        assert_eq!(session.prefs.brightness_percent, 100);
        assert!(!session.prefs.pinned);

        session.set_warm_paper(true);
        assert_eq!(session.set_brightness(40), 65);
        assert_eq!(session.set_brightness(75), 75);
        session.set_pinned(true);
        assert!(session.prefs.warm_paper);
        assert_eq!(session.prefs.brightness_percent, 75);
        assert!(session.prefs.pinned);

        let dir = tempfile::tempdir().unwrap();
        // Missing file -> defaults
        assert_eq!(load_prefs_from_dir(dir.path()), WeReadPrefs::default());

        // Atomic write & reload
        save_prefs_to_dir(dir.path(), session.prefs).unwrap();
        assert_eq!(load_prefs_from_dir(dir.path()), session.prefs);

        // Out-of-range JSON brightness is clamped on load
        fs::write(
            prefs_path(dir.path()),
            br#"{"warmPaper":true,"brightnessPercent":10,"pinned":false}"#,
        )
        .unwrap();
        assert_eq!(
            load_prefs_from_dir(dir.path()),
            WeReadPrefs {
                warm_paper: true,
                brightness_percent: 65,
                pinned: false,
                frame: None,
            }
        );

        // Aliased camelCase fields + frame roundtrip
        fs::write(
            prefs_path(dir.path()),
            br#"{"warmPaperEnabled":true,"brightness":84,"alwaysOnTop":true,"frame":{"x":120.7,"y":64.9,"width":820.4,"height":900.2}}"#,
        )
        .unwrap();
        let aliased = load_prefs_from_dir(dir.path());
        assert_eq!(
            aliased,
            WeReadPrefs {
                warm_paper: true,
                brightness_percent: 84,
                pinned: true,
                frame: Some(RectF64 {
                    x: 120.0,
                    y: 64.0,
                    width: 820.0,
                    height: 900.0,
                }),
            }
        );
        save_prefs_to_dir(dir.path(), aliased).unwrap();
        assert_eq!(load_prefs_from_dir(dir.path()), aliased);

        // Zero / negative frame dimensions are discarded cleanly
        fs::write(
            prefs_path(dir.path()),
            br#"{"warmPaper":false,"brightnessPercent":90,"pinned":false,"frame":{"x":10,"y":10,"width":0,"height":-50}}"#,
        )
        .unwrap();
        assert_eq!(load_prefs_from_dir(dir.path()).frame, None);

        // Corrupt JSON gracefully falls back to defaults
        fs::write(prefs_path(dir.path()), b"{broken").unwrap();
        assert_eq!(load_prefs_from_dir(dir.path()), WeReadPrefs::default());
    }

    #[test]
    fn persisted_frame_clamps_safely_when_external_display_is_unplugged() {
        let primary = RectF64 {
            x: 0.0,
            y: 25.0,
            width: 1512.0,
            height: 920.0,
        };
        let external_right = RectF64 {
            x: 1512.0,
            y: 0.0,
            width: 2560.0,
            height: 1415.0,
        };

        // Case 1: External display still connected -> window stays on external display
        let on_external = RectF64 {
            x: 1800.0,
            y: 120.0,
            width: 900.0,
            height: 1000.0,
        };
        let restored_multi =
            clamp_frame_to_visible_frames(on_external, &[primary, external_right]).unwrap();
        assert_eq!(restored_multi, on_external);

        // Case 2: External display unplugged (only primary remains) -> clamped back inside primary
        let restored_unplugged = clamp_frame_to_visible_frames(on_external, &[primary]).unwrap();
        assert!(restored_unplugged.x >= primary.x);
        assert!(restored_unplugged.x + restored_unplugged.width <= primary.x + primary.width);
        assert!(restored_unplugged.y >= primary.y);
        assert!(restored_unplugged.y + restored_unplugged.height <= primary.y + primary.height);
        assert_eq!(restored_unplugged.width, 900.0);
        assert_eq!(restored_unplugged.height, 920.0); // clamped from 1000 to primary height 920
        assert_eq!(restored_unplugged.x, 1512.0 - 900.0);
        assert_eq!(restored_unplugged.y, 25.0);

        // Case 3: Negative-coordinate left external monitor unplugged -> clamped to primary origin
        let on_left_external = RectF64 {
            x: -1200.0,
            y: -300.0,
            width: 780.0,
            height: 820.0,
        };
        let restored_left = clamp_frame_to_visible_frames(on_left_external, &[primary]).unwrap();
        assert_eq!(restored_left.x, primary.x);
        assert_eq!(restored_left.y, primary.y);
        assert_eq!(restored_left.width, 780.0);
        assert_eq!(restored_left.height, 820.0);

        // Case 4: Tiny saved width/height is bumped to minimum reader dimensions
        let tiny = RectF64 {
            x: 100.0,
            y: 100.0,
            width: 120.0,
            height: 90.0,
        };
        let restored_tiny = clamp_frame_to_visible_frames(tiny, &[primary]).unwrap();
        assert_eq!(restored_tiny.width, MIN_READER_WIDTH);
        assert_eq!(restored_tiny.height, MIN_READER_HEIGHT);

        // Case 5: Empty screens list -> None
        assert_eq!(clamp_frame_to_visible_frames(on_external, &[]), None);
    }

    #[test]
    fn quick_clip_sanitizes_url_truncates_selection_and_formats_cleanly() {
        // Explicit selection + valid WeRead URL
        let clip = build_quick_clip_payload(
            WeReadClipTarget::Note,
            "  第一行书摘\n第二行书摘  ",
            "置身事内 - 微信读书",
            "置身事内",
            "https://weread.qq.com/web/reader/abc123",
        );
        assert_eq!(clip.target, WeReadClipTarget::Note);
        assert_eq!(clip.selection, "第一行书摘\n第二行书摘");
        assert_eq!(clip.title, "置身事内 - 微信读书");
        assert_eq!(
            clip.url.as_deref(),
            Some("https://weread.qq.com/web/reader/abc123")
        );
        assert_eq!(
            clip.formatted_text,
            "> 第一行书摘\n> 第二行书摘\n\n——《置身事内 - 微信读书》\nhttps://weread.qq.com/web/reader/abc123"
        );

        // No selection -> ONLY title & URL (zero full-text scraping)
        let page_only = build_quick_clip_payload(
            WeReadClipTarget::SelfChat,
            "   ",
            "",
            "原则",
            "https://weread.qq.com/web/reader/principles",
        );
        assert_eq!(page_only.selection, "");
        assert_eq!(page_only.title, "原则");
        assert_eq!(
            page_only.formatted_text,
            "《原则》\nhttps://weread.qq.com/web/reader/principles"
        );

        // Selection > 2000 Unicode chars is truncated safely on char boundary
        let long_cn = "书".repeat(2500);
        let truncated = build_quick_clip_payload(
            WeReadClipTarget::Note,
            &long_cn,
            "长书摘测试",
            "",
            "https://weread.qq.com/web/reader/long",
        );
        assert_eq!(truncated.selection.chars().count(), MAX_CLIP_SELECTION_CHARS);

        // Non-WeRead URLs (WeChat login, evil domain, javascript:, http:) are stripped
        for blocked_url in [
            "javascript:alert(1)",
            "http://weread.qq.com/web/reader/1",
            "https://evil.com/phish",
            "https://open.weixin.qq.com/connect/qrconnect",
            "https://weread.qq.com.evil.com/web/reader/1",
        ] {
            assert_eq!(
                sanitize_clip_url(blocked_url),
                None,
                "clip URL must drop non-WeRead URL: {blocked_url}"
            );
            let safe = build_quick_clip_payload(
                WeReadClipTarget::SelfChat,
                "摘录",
                "书名",
                "",
                blocked_url,
            );
            assert_eq!(safe.url, None);
            assert!(!safe.formatted_text.contains(blocked_url));
        }

        // Wire target parser
        assert_eq!(WeReadClipTarget::from_wire("note"), Some(WeReadClipTarget::Note));
        assert_eq!(
            WeReadClipTarget::from_wire("self_chat"),
            Some(WeReadClipTarget::SelfChat)
        );
        assert_eq!(WeReadClipTarget::from_wire("unknown"), None);
    }

    #[test]
    fn dock_beside_main_clamps_cleanly_inside_visible_frame_in_all_edge_cases() {
        let screen = RectF64 {
            x: 0.0,
            y: 25.0,
            width: 1728.0,
            height: 1080.0,
        };

        // Case 1: Plenty of space on the right of main window
        let main_left = RectF64 {
            x: 40.0,
            y: 80.0,
            width: 900.0,
            height: 820.0,
        };
        let docked_right =
            compute_dock_beside_main_frame(main_left, screen, 700.0, MIN_READER_WIDTH, DOCK_GAP_PT);
        assert_eq!(docked_right.x, 952.0); // 40 + 900 + 12
        assert_eq!(docked_right.y, 80.0);
        assert_eq!(docked_right.width, 700.0);
        assert_eq!(docked_right.height, 820.0);
        assert!(docked_right.x + docked_right.width <= screen.x + screen.width);

        // Case 2: Main window near right edge -> docks cleanly to the LEFT
        let main_right = RectF64 {
            x: 780.0,
            y: 80.0,
            width: 900.0,
            height: 820.0,
        };
        let docked_left =
            compute_dock_beside_main_frame(main_right, screen, 700.0, MIN_READER_WIDTH, DOCK_GAP_PT);
        assert_eq!(docked_left.width, 700.0);
        assert_eq!(docked_left.x, 68.0); // 780 - 12 - 700
        assert!(docked_left.x >= screen.x);
        assert!(docked_left.x + docked_left.width <= main_right.x);

        // Case 3: Maximized main window fills screen -> snaps cleanly to right edge inside visibleFrame
        let main_full = screen;
        let docked_overlap =
            compute_dock_beside_main_frame(main_full, screen, 760.0, MIN_READER_WIDTH, DOCK_GAP_PT);
        assert_eq!(docked_overlap.width, 760.0);
        assert_eq!(docked_overlap.x, 1728.0 - 760.0);
        assert_eq!(docked_overlap.y, 25.0);
        assert_eq!(docked_overlap.height, 1080.0);

        // Case 4: Secondary monitor with negative X offset and vertical overshoot
        let external = RectF64 {
            x: -1440.0,
            y: 0.0,
            width: 1440.0,
            height: 900.0,
        };
        let main_off = RectF64 {
            x: -1400.0,
            y: -120.0,
            width: 800.0,
            height: 1200.0,
        };
        let docked_ext =
            compute_dock_beside_main_frame(main_off, external, 760.0, MIN_READER_WIDTH, DOCK_GAP_PT);
        assert!(docked_ext.x >= external.x);
        assert!(docked_ext.x + docked_ext.width <= external.x + external.width);
        assert!(docked_ext.y >= external.y);
        assert!(docked_ext.y + docked_ext.height <= external.y + external.height);
        assert_eq!(docked_ext.width, 588.0); // -1400 + 800 + 12 = -588, right space = 0 - (-588) = 588
        assert_eq!(docked_ext.height, 900.0);
    }
}
