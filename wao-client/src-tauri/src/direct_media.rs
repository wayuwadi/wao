#[cfg(target_os = "macos")]
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::json;
#[cfg(target_os = "macos")]
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Condvar, Mutex, OnceLock, RwLock,
};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

pub const DEFAULT_TRUSTED_SERVER_ORIGIN: &str = "https://wao.wayuwa.cn";
pub const DEFAULT_MAX_WIDTH: u32 = 1920;
pub const MIN_MAX_WIDTH: u32 = 320;
pub const MAX_MAX_WIDTH: u32 = 2560;
pub const DEFAULT_MAX_HEIGHT: u32 = 1080;
pub const MIN_MAX_HEIGHT: u32 = 180;
pub const MAX_MAX_HEIGHT: u32 = 1440;
pub const DEFAULT_FPS: u32 = 12;
pub const MIN_FPS: u32 = 1;
pub const MAX_FPS: u32 = 30;

// ============================================================================
// 1. Trusted Origin Whitelist Policy
// ============================================================================

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct NormalizedOrigin {
    pub scheme: String,
    pub host: String,
    pub port: u16,
}

impl NormalizedOrigin {
    pub fn normalize_port(scheme: &str, raw_port: u16) -> u16 {
        if raw_port != 0 {
            return raw_port;
        }
        match scheme {
            "https" => 443,
            "http" => 80,
            _ => 0,
        }
    }

    pub fn from_parts(scheme: &str, host: &str, port: i32) -> Option<Self> {
        if !(0..=65535).contains(&port) {
            return None;
        }
        let s = scheme.trim().to_ascii_lowercase();
        let h = host.trim().to_ascii_lowercase();
        if s.is_empty() || h.is_empty() || s == "null" || h == "null" || s == "opaque" {
            return None;
        }
        if !matches!(s.as_str(), "https" | "http" | "tauri" | "waochat") {
            return None;
        }
        if h.bytes()
            .any(|b| b.is_ascii_whitespace() || b.is_ascii_control() || matches!(b, b'/' | b'?' | b'#' | b'@' | b'\\'))
        {
            return None;
        }
        let norm_port = Self::normalize_port(&s, port as u16);
        Some(Self {
            scheme: s,
            host: h,
            port: norm_port,
        })
    }

    pub fn parse(raw: &str) -> Option<Self> {
        let trimmed = raw.trim();
        if trimmed.is_empty()
            || trimmed.eq_ignore_ascii_case("null")
            || trimmed.eq_ignore_ascii_case("opaque")
        {
            return None;
        }
        let parsed = reqwest::Url::parse(trimmed).ok()?;
        if !parsed.username().is_empty() || parsed.password().is_some() {
            return None;
        }
        let scheme = parsed.scheme().to_ascii_lowercase();
        if !matches!(scheme.as_str(), "https" | "http" | "tauri" | "waochat") {
            return None;
        }
        let host = parsed.host_str()?.to_ascii_lowercase();
        if host.is_empty() {
            return None;
        }
        let port = Self::normalize_port(&scheme, parsed.port().unwrap_or(0));
        Some(Self { scheme, host, port })
    }

    pub fn to_origin_string(&self) -> String {
        let is_default = (self.scheme == "https" && self.port == 443)
            || (self.scheme == "http" && self.port == 80)
            || (matches!(self.scheme.as_str(), "tauri" | "waochat") && self.port == 0);
        if is_default {
            format!("{}://{}", self.scheme, self.host)
        } else {
            format!("{}://{}:{}", self.scheme, self.host, self.port)
        }
    }
}

#[derive(Debug, Clone)]
pub struct TrustedOriginPolicy {
    active_server: NormalizedOrigin,
    shell_origin: Option<NormalizedOrigin>,
}

impl Default for TrustedOriginPolicy {
    fn default() -> Self {
        Self {
            active_server: NormalizedOrigin::parse(DEFAULT_TRUSTED_SERVER_ORIGIN)
                .expect("default server origin must be valid"),
            shell_origin: Some(
                NormalizedOrigin::parse("tauri://localhost").expect("default shell origin valid"),
            ),
        }
    }
}

impl TrustedOriginPolicy {
    #[cfg(test)]
    pub fn new(active_server: &str, shell_origin: Option<&str>) -> Result<Self, String> {
        let active = NormalizedOrigin::parse(active_server)
            .ok_or_else(|| "无效的可信服务源".to_string())?;
        let shell = match shell_origin {
            Some(raw) => Some(
                NormalizedOrigin::parse(raw)
                    .ok_or_else(|| "无效的本地壳源".to_string())?,
            ),
            None => None,
        };
        Ok(Self {
            active_server: active,
            shell_origin: shell,
        })
    }

    pub fn active_server_string(&self) -> String {
        self.active_server.to_origin_string()
    }

    pub fn set_shell_origin(&mut self, raw: &str) -> bool {
        let Some(parsed) = NormalizedOrigin::parse(raw) else {
            return false;
        };
        let changed = self.shell_origin.as_ref() != Some(&parsed);
        self.shell_origin = Some(parsed);
        changed
    }

    pub fn set_active_server_origin(&mut self, raw: &str) -> Result<bool, String> {
        let parsed = NormalizedOrigin::parse(raw)
            .filter(|o| matches!(o.scheme.as_str(), "https" | "http"))
            .ok_or_else(|| "无效的可信服务源地址".to_string())?;
        let changed = self.active_server != parsed;
        self.active_server = parsed;
        Ok(changed)
    }

    pub fn is_trusted_parts(&self, scheme: &str, host: &str, port: i32, is_main_frame: bool) -> bool {
        if !is_main_frame {
            return false;
        }
        let Some(candidate) = NormalizedOrigin::from_parts(scheme, host, port) else {
            return false;
        };
        if candidate == self.active_server {
            return true;
        }
        self.shell_origin.as_ref() == Some(&candidate)
    }

    #[cfg(test)]
    pub fn is_trusted_url(&self, raw: &str, is_main_frame: bool) -> bool {
        if !is_main_frame {
            return false;
        }
        let Some(candidate) = NormalizedOrigin::parse(raw) else {
            return false;
        };
        if candidate == self.active_server {
            return true;
        }
        self.shell_origin.as_ref() == Some(&candidate)
    }
}

static ORIGIN_POLICY: OnceLock<RwLock<TrustedOriginPolicy>> = OnceLock::new();

fn origin_policy() -> &'static RwLock<TrustedOriginPolicy> {
    ORIGIN_POLICY.get_or_init(|| RwLock::new(TrustedOriginPolicy::default()))
}

pub fn active_trusted_server_origin() -> String {
    origin_policy()
        .read()
        .map(|p| p.active_server_string())
        .unwrap_or_else(|_| DEFAULT_TRUSTED_SERVER_ORIGIN.to_owned())
}

pub fn set_shell_origin(raw: &str) {
    if let Ok(mut policy) = origin_policy().write() {
        policy.set_shell_origin(raw);
    }
}

pub fn update_trusted_server_origin(raw: &str) -> Result<bool, String> {
    let changed = {
        let mut policy = origin_policy()
            .write()
            .map_err(|_| "可信源状态锁定".to_string())?;
        policy.set_active_server_origin(raw)?
    };
    let canonical = active_trusted_server_origin();
    #[cfg(target_os = "macos")]
    super::chat_bridge::notify_trusted_origin(&canonical);
    #[cfg(not(target_os = "macos"))]
    let _ = canonical;
    if changed {
        on_system_stop(SystemStopReason::Logout);
    }
    Ok(changed)
}

// ============================================================================
// 2. Privacy Settings Kind Whitelist
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PrivacySettingsKind {
    Camera,
    Screen,
    Microphone,
}

impl PrivacySettingsKind {
    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw {
            "camera" => Ok(Self::Camera),
            "screen" => Ok(Self::Screen),
            "microphone" => Ok(Self::Microphone),
            _ => Err("不支持的隐私设置类型，仅支持 camera、screen 或 microphone".into()),
        }
    }

    pub fn system_url(self) -> &'static str {
        match self {
            Self::Camera => "x-apple.systempreferences:com.apple.preference.security?Privacy_Camera",
            Self::Screen => {
                "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
            }
            Self::Microphone => {
                "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
            }
        }
    }

    #[cfg(target_os = "macos")]
    fn native_code(self) -> libc::c_int {
        match self {
            Self::Camera => 0,
            Self::Screen => 1,
            Self::Microphone => 2,
        }
    }
}

// ============================================================================
// 3. SourceId Parsing & Even-Dimension Math
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SourceKind {
    Display,
    Window,
}

impl SourceKind {
    #[cfg(target_os = "macos")]
    fn native_code(self) -> libc::c_int {
        match self {
            Self::Display => 0,
            Self::Window => 1,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ParsedSourceId {
    pub kind: SourceKind,
    pub numeric_id: u32,
}

pub fn parse_source_id(raw: &str) -> Result<ParsedSourceId, String> {
    let (prefix, id_part) = raw
        .split_once(':')
        .ok_or_else(|| "无效的共享源标识，需为 display:<id> 或 window:<id>".to_string())?;
    let kind = match prefix {
        "display" => SourceKind::Display,
        "window" => SourceKind::Window,
        _ => {
            return Err("无效的共享源类型，仅支持 display 或 window".into());
        }
    };
    if id_part.is_empty() || !id_part.bytes().all(|b| b.is_ascii_digit()) {
        return Err("无效的共享源编号".into());
    }
    let numeric_id = id_part
        .parse::<u32>()
        .map_err(|_| "共享源编号超出范围".to_string())?;
    if numeric_id == 0 {
        return Err("共享源编号不能为 0".into());
    }
    Ok(ParsedSourceId { kind, numeric_id })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NormalizedCaptureOptions {
    pub max_width: u32,
    pub max_height: u32,
    pub fps: u32,
}

pub fn normalize_capture_options(
    max_width: Option<u32>,
    max_height: Option<u32>,
    fps: Option<u32>,
) -> NormalizedCaptureOptions {
    NormalizedCaptureOptions {
        max_width: max_width
            .unwrap_or(DEFAULT_MAX_WIDTH)
            .clamp(MIN_MAX_WIDTH, MAX_MAX_WIDTH),
        max_height: max_height
            .unwrap_or(DEFAULT_MAX_HEIGHT)
            .clamp(MIN_MAX_HEIGHT, MAX_MAX_HEIGHT),
        fps: fps.unwrap_or(DEFAULT_FPS).clamp(MIN_FPS, MAX_FPS),
    }
}

pub fn compute_even_capture_dimensions(
    src_width: u32,
    src_height: u32,
    max_width: u32,
    max_height: u32,
) -> (u32, u32) {
    let clamped_max_w = max_width.clamp(MIN_MAX_WIDTH, MAX_MAX_WIDTH);
    let clamped_max_h = max_height.clamp(MIN_MAX_HEIGHT, MAX_MAX_HEIGHT);
    if src_width == 0 || src_height == 0 {
        return ((clamped_max_w & !1).max(2), (clamped_max_h & !1).max(2));
    }
    let scale = (f64::from(clamped_max_w) / f64::from(src_width))
        .min(f64::from(clamped_max_h) / f64::from(src_height))
        .min(1.0);
    let raw_w = (f64::from(src_width) * scale).round() as u32;
    let raw_h = (f64::from(src_height) * scale).round() as u32;
    let even_w = (raw_w.min(clamped_max_w) & !1).max(2);
    let even_h = (raw_h.min(clamped_max_h) & !1).max(2);
    (even_w, even_h)
}

// ============================================================================
// 4. Wire Contracts & System Stop Reasons
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SystemStopReason {
    Sleep,
    Lock,
    WindowClose,
    Logout,
}

impl SystemStopReason {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Sleep => "sleep",
            Self::Lock => "lock",
            Self::WindowClose => "window-close",
            Self::Logout => "logout",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectMediaCapabilities {
    pub native_screen_capture: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub native_window_fullscreen: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub native_share_border: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub native_floating_pip: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub camera_permission: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub microphone_permission: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub screen_permission: Option<String>,
}

pub const PIP_WATCHDOG_TTL: Duration = Duration::from_secs(15);
pub const MAX_PIP_FRAME_BASE64_BYTES: usize = 520_000;
pub const MAX_PIP_FRAME_DECODED_BYTES: usize = 384 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectMediaPipSyncState {
    pub visible: bool,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub placeholder: String,
    #[serde(default)]
    pub dock_label: String,
    #[serde(default)]
    pub stop_label: String,
    #[serde(default)]
    pub quality: String,
    #[serde(default)]
    pub main_source: String,
    #[serde(default)]
    pub thumb_source: String,
    #[serde(default)]
    pub screen_on: bool,
    #[serde(default)]
    pub mic_on: bool,
    #[serde(default)]
    pub camera_on: bool,
    #[serde(default)]
    pub can_fullscreen: bool,
    #[serde(default)]
    pub has_thumb: bool,
    #[serde(default)]
    pub main_mirrored: bool,
    #[serde(default)]
    pub thumb_mirrored: bool,
    #[serde(default)]
    pub main_swappable: bool,
    #[serde(default)]
    pub thumb_swappable: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub epoch: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub minimized: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub muted_speech_hint: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub peer_initial: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connection_state: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connection_error: Option<String>,
}

pub const MAX_PIP_TITLE_LEN: usize = 256;
pub const MAX_PIP_LABEL_LEN: usize = 64;
pub const MAX_PIP_ENUM_LEN: usize = 32;
pub const MAX_PIP_ERROR_LEN: usize = 512;

pub fn is_valid_pip_connection_state(raw: &str) -> bool {
    matches!(
        raw,
        "idle"
            | "waiting-peer"
            | "signaling"
            | "ice"
            | "connecting"
            | "connected"
            | "reconnecting"
            | "disconnected"
            | "nat-failed"
            | "failed"
    )
}

pub fn validate_pip_sync_state(state: &DirectMediaPipSyncState) -> Result<(), String> {
    if state.title.len() > MAX_PIP_TITLE_LEN
        || state.placeholder.len() > MAX_PIP_TITLE_LEN
        || state.dock_label.len() > MAX_PIP_LABEL_LEN
        || state.stop_label.len() > MAX_PIP_LABEL_LEN
        || state.quality.len() > MAX_PIP_ENUM_LEN
        || state.main_source.len() > MAX_PIP_ENUM_LEN
        || state.thumb_source.len() > MAX_PIP_ENUM_LEN
    {
        return Err("悬浮窗状态字段超出长度限制".into());
    }
    if let Some(scope) = state.scope.as_deref() {
        if !matches!(scope, "wao-only" | "always-on-top") {
            return Err("无效的悬浮窗作用域，仅支持 wao-only 或 always-on-top".into());
        }
    }
    if let Some(peer_initial) = state.peer_initial.as_deref() {
        if peer_initial.len() > MAX_PIP_ENUM_LEN {
            return Err("悬浮窗头像首字超出长度限制".into());
        }
    }
    if let Some(conn_state) = state.connection_state.as_deref() {
        let trimmed = conn_state.trim();
        if !trimmed.is_empty() && !is_valid_pip_connection_state(trimmed) {
            return Err("无效的悬浮窗连接状态".into());
        }
    }
    if let Some(conn_error) = state.connection_error.as_deref() {
        if conn_error.len() > MAX_PIP_ERROR_LEN {
            return Err("悬浮窗连接失败原因超出长度限制".into());
        }
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PipFrameSlot {
    Main,
    Thumb,
}

impl PipFrameSlot {
    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw {
            "main" => Ok(Self::Main),
            "thumb" => Ok(Self::Thumb),
            _ => Err("无效的悬浮窗画面槽位，仅支持 main 或 thumb".into()),
        }
    }

    #[cfg(target_os = "macos")]
    fn native_code(self) -> libc::c_int {
        match self {
            Self::Main => 0,
            Self::Thumb => 1,
        }
    }
}

pub fn is_valid_pip_action(raw: &str) -> bool {
    matches!(
        raw,
        "dock"
            | "fullscreen"
            | "toggle-mic"
            | "toggle-camera"
            | "swap-focus"
            | "toggle-minimize"
            | "toggle-scope"
            | "retry"
            | "stop"
    )
}

#[derive(Debug, Default)]
pub struct PipTitleResolver {
    last_peer_initial: Option<String>,
    cached_peer_screen_title: Option<String>,
    cached_peer_name: Option<String>,
}

impl PipTitleResolver {
    pub fn reset(&mut self) {
        self.last_peer_initial = None;
        self.cached_peer_screen_title = None;
        self.cached_peer_name = None;
    }

    pub fn resolve(&mut self, state: &DirectMediaPipSyncState) -> String {
        let initial = state.peer_initial.as_deref().map(str::trim).unwrap_or("");
        if !initial.is_empty() {
            if self
                .last_peer_initial
                .as_deref()
                .is_some_and(|prev| !prev.is_empty() && prev != initial)
            {
                self.cached_peer_screen_title = None;
                self.cached_peer_name = None;
            }
            self.last_peer_initial = Some(initial.to_owned());
        }

        let raw_title = state.title.trim();
        for seg in raw_title.split(" · ") {
            let trimmed = seg.trim();
            if trimmed.starts_with("正在查看") && trimmed.contains("屏幕") {
                self.cached_peer_screen_title = Some(trimmed.to_owned());
                if let Some(name) = trimmed
                    .strip_prefix("正在查看")
                    .and_then(|rest| rest.strip_suffix("的屏幕"))
                {
                    let name = name.trim();
                    if !name.is_empty() && name != "对方" {
                        self.cached_peer_name = Some(name.to_owned());
                    }
                }
            } else if let Some(rest) = trimmed.strip_prefix("正在观看") {
                let name = rest.trim();
                if !name.is_empty() && name != "对方" {
                    self.cached_peer_name = Some(name.to_owned());
                }
            }
        }

        let viewing_remote_screen = !state.screen_on
            && (state.main_source == "remote-screen"
                || (state.has_thumb && state.thumb_source == "remote-screen"));
        if !viewing_remote_screen {
            self.cached_peer_screen_title = None;
            return raw_title.to_owned();
        }
        if raw_title.contains("屏幕") {
            return raw_title.to_owned();
        }

        let screen_prefix = self
            .cached_peer_screen_title
            .clone()
            .or_else(|| {
                self.cached_peer_name
                    .as_deref()
                    .map(|name| format!("正在查看{name}的屏幕"))
            })
            .unwrap_or_else(|| "正在查看对方屏幕".to_owned());

        if !raw_title.is_empty()
            && !matches!(raw_title, "通话中" | "通话进行中" | "语音通话中")
        {
            format!("{screen_prefix} · {raw_title}")
        } else if state.camera_on {
            format!("{screen_prefix} · 摄像头已开启")
        } else {
            screen_prefix
        }
    }
}

#[derive(Debug, Default)]
pub struct PipEpochGuard {
    closed_epoch: u64,
    minimized: bool,
}

impl PipEpochGuard {
    pub fn is_stale(&self, epoch: Option<u64>) -> bool {
        epoch.is_some_and(|ep| ep > 0 && ep <= self.closed_epoch)
    }

    pub fn should_accept_sync(&mut self, state: &DirectMediaPipSyncState) -> bool {
        if !state.visible {
            self.record_close(state.epoch);
            return false;
        }
        if self.is_stale(state.epoch) {
            return false;
        }
        if let Some(minimized) = state.minimized {
            self.minimized = minimized;
        }
        true
    }

    pub fn should_accept_frame(&self, epoch: Option<u64>) -> bool {
        !self.is_stale(epoch) && !self.minimized
    }

    pub fn record_close(&mut self, epoch: Option<u64>) {
        if let Some(ep) = epoch {
            if ep > 0 {
                self.closed_epoch = self.closed_epoch.max(ep);
            }
        }
        self.minimized = false;
    }

    #[cfg(test)]
    pub fn closed_epoch(&self) -> u64 {
        self.closed_epoch
    }
}

#[derive(Debug, Default)]
pub struct PipWatchdogTracker {
    active: bool,
    owner_window: String,
    last_heartbeat: Option<Instant>,
}

impl PipWatchdogTracker {
    pub fn mark_active(&mut self, owner_window: &str, now: Instant) {
        self.active = true;
        self.owner_window = owner_window.to_owned();
        self.last_heartbeat = Some(now);
    }

    pub fn renew_if_active(&mut self, now: Instant) {
        if self.active {
            self.last_heartbeat = Some(now);
        }
    }

    pub fn is_active(&self) -> bool {
        self.active
    }

    pub fn mark_inactive(&mut self) {
        self.active = false;
        self.last_heartbeat = None;
    }

    pub fn owner_window(&self) -> String {
        if self.owner_window.is_empty() {
            "main".to_owned()
        } else {
            self.owner_window.clone()
        }
    }

    pub fn check_expired(&mut self, now: Instant, ttl: Duration) -> bool {
        if !self.active {
            return false;
        }
        let Some(last) = self.last_heartbeat else {
            self.mark_inactive();
            return true;
        };
        if now.saturating_duration_since(last) >= ttl {
            self.mark_inactive();
            return true;
        }
        false
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenSource {
    pub id: String,
    pub kind: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub app_name: Option<String>,
    pub width: u32,
    pub height: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thumbnail_data_url: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartScreenCaptureRequest {
    pub source_id: String,
    pub max_width: Option<u32>,
    pub max_height: Option<u32>,
    pub fps: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartScreenCaptureResponse {
    pub capture_id: String,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenFramePayload {
    pub capture_id: String,
    pub width: u32,
    pub height: u32,
    pub mime: String,
    pub data_base64: String,
    pub ts: i64,
}

// ============================================================================
// 5. ScreenCaptureManager (Testable Core + Native Backend)
// ============================================================================

pub trait CaptureBackend: Send + Sync {
    fn start(
        &self,
        capture_id: &str,
        source: ParsedSourceId,
        opts: NormalizedCaptureOptions,
    ) -> Result<(u32, u32), String>;
    fn stop(&self, capture_id: Option<&str>) -> Result<(), String>;
}

pub trait CaptureEventSink: Send + Sync {
    fn emit_frame(&self, frame: ScreenFramePayload);
    fn emit_system_stop(&self, reason: SystemStopReason);
}

#[derive(Default)]
struct LatestFrameSlot {
    seq: u64,
    frame: Option<ScreenFramePayload>,
}

pub struct ScreenCaptureManager<B: CaptureBackend, E: CaptureEventSink> {
    backend: B,
    sink: E,
    op_lock: Mutex<()>,
    active_capture_id: Mutex<Option<String>>,
    next_id: AtomicU64,
    latest_frame: Mutex<LatestFrameSlot>,
    frame_cv: Condvar,
}

impl<B: CaptureBackend, E: CaptureEventSink> ScreenCaptureManager<B, E> {
    pub fn new(backend: B, sink: E) -> Self {
        Self {
            backend,
            sink,
            op_lock: Mutex::new(()),
            active_capture_id: Mutex::new(None),
            next_id: AtomicU64::new(1),
            latest_frame: Mutex::new(LatestFrameSlot::default()),
            frame_cv: Condvar::new(),
        }
    }

    pub fn active_capture_id(&self) -> Option<String> {
        self.active_capture_id
            .lock()
            .ok()
            .and_then(|guard| guard.clone())
    }

    fn clear_latest_frame(&self) {
        if let Ok(mut slot) = self.latest_frame.lock() {
            slot.frame = None;
            self.frame_cv.notify_all();
        }
    }

    pub fn start_capture(
        &self,
        req: &StartScreenCaptureRequest,
    ) -> Result<StartScreenCaptureResponse, String> {
        let parsed = parse_source_id(&req.source_id)?;
        let normalized = normalize_capture_options(req.max_width, req.max_height, req.fps);
        let seq = self.next_id.fetch_add(1, Ordering::Relaxed);
        let suffix = super::random()
            .map(|r| r.chars().take(8).collect::<String>())
            .unwrap_or_else(|_| "00000000".to_owned());
        let capture_id = format!("cap-{seq}-{suffix}");

        let _op = self
            .op_lock
            .lock()
            .map_err(|_| "屏幕采集状态锁定".to_string())?;
        let prev_id = {
            let mut guard = self
                .active_capture_id
                .lock()
                .map_err(|_| "屏幕采集状态锁定".to_string())?;
            guard.take()
        };
        if let Some(prev_id) = prev_id {
            let _ = self.backend.stop(Some(&prev_id));
            self.clear_latest_frame();
        }
        {
            let mut guard = self
                .active_capture_id
                .lock()
                .map_err(|_| "屏幕采集状态锁定".to_string())?;
            *guard = Some(capture_id.clone());
        }
        // Release active_capture_id before backend.start so frames emitted during
        // first-frame warmup can pass push_frame without deadlocking.
        let started = self.backend.start(&capture_id, parsed, normalized);
        match started {
            Ok((width, height)) => {
                let still_active = self
                    .active_capture_id
                    .lock()
                    .ok()
                    .is_some_and(|g| g.as_deref() == Some(capture_id.as_str()));
                if !still_active {
                    let _ = self.backend.stop(Some(&capture_id));
                    self.clear_latest_frame();
                    return Err("屏幕共享已中断".into());
                }
                Ok(StartScreenCaptureResponse {
                    capture_id,
                    width,
                    height,
                })
            }
            Err(err) => {
                if let Ok(mut guard) = self.active_capture_id.lock() {
                    if guard.as_deref() == Some(capture_id.as_str()) {
                        *guard = None;
                    }
                }
                self.clear_latest_frame();
                Err(err)
            }
        }
    }

    pub fn stop_capture(&self, capture_id: Option<&str>) -> Result<bool, String> {
        let _op = self
            .op_lock
            .lock()
            .map_err(|_| "屏幕采集状态锁定".to_string())?;
        let requested = capture_id.map(str::trim).filter(|s| !s.is_empty());
        let mut guard = self
            .active_capture_id
            .lock()
            .map_err(|_| "屏幕采集状态锁定".to_string())?;
        let Some(current) = guard.as_deref() else {
            return Ok(false);
        };
        if let Some(req_id) = requested {
            if req_id != current {
                // Stale captureId must never kill a newly started capture stream.
                return Ok(false);
            }
        }
        let stopped_id = guard.take().unwrap();
        drop(guard);
        self.clear_latest_frame();
        self.backend.stop(Some(&stopped_id))?;
        Ok(true)
    }

    pub fn push_frame(&self, frame: ScreenFramePayload) -> bool {
        let matches_active = self
            .active_capture_id
            .lock()
            .ok()
            .is_some_and(|g| g.as_deref() == Some(frame.capture_id.as_str()));
        if !matches_active {
            return false;
        }
        if let Ok(mut slot) = self.latest_frame.lock() {
            slot.seq = slot.seq.saturating_add(1);
            slot.frame = Some(frame.clone());
            self.frame_cv.notify_all();
        }
        self.sink.emit_frame(frame);
        true
    }

    pub fn wait_next_frame(
        &self,
        after_seq: u64,
        timeout: Duration,
    ) -> Option<(u64, ScreenFramePayload)> {
        let deadline = Instant::now() + timeout;
        let Ok(mut slot) = self.latest_frame.lock() else {
            return None;
        };
        loop {
            if slot.seq > after_seq {
                if let Some(frame) = slot.frame.clone() {
                    return Some((slot.seq, frame));
                }
            }
            if self.active_capture_id().is_none() {
                return None;
            }
            let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
                return None;
            };
            if remaining.is_zero() {
                return None;
            }
            let Ok((next, res)) = self.frame_cv.wait_timeout(slot, remaining) else {
                return None;
            };
            slot = next;
            if res.timed_out() {
                return None;
            }
        }
    }

    pub fn handle_stream_stopped_externally(&self, capture_id: &str) -> bool {
        let cleared = {
            let Ok(mut guard) = self.active_capture_id.lock() else {
                return false;
            };
            if guard.as_deref() == Some(capture_id) {
                *guard = None;
                true
            } else {
                false
            }
        };
        if cleared {
            self.clear_latest_frame();
            self.sink.emit_system_stop(SystemStopReason::WindowClose);
        }
        cleared
    }

    pub fn trigger_system_stop(&self, reason: SystemStopReason) -> bool {
        let had_active = {
            let Ok(mut guard) = self.active_capture_id.lock() else {
                return false;
            };
            guard.take().is_some()
        };
        self.clear_latest_frame();
        let _ = self.backend.stop(None);
        self.sink.emit_system_stop(reason);
        had_active
    }

    /// Lock-free teardown with respect to `op_lock`: safe to call from the AppKit
    /// main thread during exit even when a background `start_capture` holds `op_lock`.
    pub fn force_stop_without_op_lock(&self) -> bool {
        let had_active = {
            let Ok(mut guard) = self.active_capture_id.lock() else {
                return false;
            };
            guard.take().is_some()
        };
        self.clear_latest_frame();
        let _ = self.backend.stop(None);
        had_active
    }
}

// ============================================================================
// 6. Native macOS FFI Glue & Global Runtime Manager
// ============================================================================

#[cfg(target_os = "macos")]
type OriginCheckFn =
    extern "C" fn(*const libc::c_char, *const libc::c_char, libc::c_int, libc::c_int) -> bool;
#[cfg(target_os = "macos")]
type LifecycleCallbackFn = extern "C" fn(libc::c_int);
#[cfg(target_os = "macos")]
type FrameCallbackFn = extern "C" fn(
    *const libc::c_char,
    u32,
    u32,
    *const u8,
    usize,
    i64,
);
#[cfg(target_os = "macos")]
type StreamStoppedCallbackFn = extern "C" fn(*const libc::c_char, *const libc::c_char);
#[cfg(target_os = "macos")]
type FullscreenChangedCallbackFn = extern "C" fn(libc::c_int);
#[cfg(target_os = "macos")]
type PipActionCallbackFn = extern "C" fn(*const libc::c_char);

#[cfg(target_os = "macos")]
extern "C" {
    fn wao_direct_media_install_ui_delegate(view: *mut std::ffi::c_void, checker: OriginCheckFn);
    fn wao_direct_media_install_lifecycle_observer(cb: LifecycleCallbackFn);
    fn wao_set_fullscreen_changed_callback(cb: FullscreenChangedCallbackFn);
    fn wao_set_fullscreen_immersive(view: *mut std::ffi::c_void, immersive: libc::c_int);
    fn wao_set_fullscreen_pending_exit(view: *mut std::ffi::c_void, pending_exit: libc::c_int);
    fn wao_dm_pip_set_action_callback(cb: PipActionCallbackFn);
    fn wao_dm_pip_sync_json(state_json: *const libc::c_char) -> libc::c_int;
    fn wao_dm_pip_push_jpeg_frame_epoch(
        slot: libc::c_int,
        jpeg_bytes: *const u8,
        jpeg_len: usize,
        epoch: u64,
    ) -> libc::c_int;
    fn wao_dm_pip_close_epoch(epoch: u64);
    fn wao_dm_set_app_activity_active(active: libc::c_int);
    fn wao_direct_media_get_capabilities() -> *mut libc::c_char;
    fn wao_direct_media_open_privacy_settings(kind: libc::c_int) -> libc::c_int;
    fn wao_direct_media_list_sources() -> *mut libc::c_char;
    fn wao_direct_media_start_capture(
        capture_id: *const libc::c_char,
        source_kind: libc::c_int,
        source_numeric_id: u32,
        max_width: u32,
        max_height: u32,
        fps: u32,
        on_frame: FrameCallbackFn,
        on_stopped: StreamStoppedCallbackFn,
        out_width: *mut u32,
        out_height: *mut u32,
        out_error: *mut *mut libc::c_char,
    ) -> libc::c_int;
    fn wao_direct_media_stop_capture(capture_id: *const libc::c_char) -> libc::c_int;
    fn wao_direct_media_free_string(ptr: *mut libc::c_char);
}

#[cfg(target_os = "macos")]
fn take_native_string(ptr: *mut libc::c_char) -> Option<String> {
    if ptr.is_null() {
        return None;
    }
    let text = unsafe { std::ffi::CStr::from_ptr(ptr) }
        .to_string_lossy()
        .into_owned();
    unsafe { wao_direct_media_free_string(ptr) };
    Some(text)
}

#[cfg(target_os = "macos")]
extern "C" fn check_webview_media_origin(
    scheme: *const libc::c_char,
    host: *const libc::c_char,
    port: libc::c_int,
    is_main_frame: libc::c_int,
) -> bool {
    if scheme.is_null() || host.is_null() || is_main_frame == 0 {
        return false;
    }
    let Ok(scheme_str) = unsafe { std::ffi::CStr::from_ptr(scheme) }.to_str() else {
        return false;
    };
    let Ok(host_str) = unsafe { std::ffi::CStr::from_ptr(host) }.to_str() else {
        return false;
    };
    origin_policy()
        .read()
        .map(|p| p.is_trusted_parts(scheme_str, host_str, port, true))
        .unwrap_or(false)
}

#[cfg(target_os = "macos")]
extern "C" fn on_native_lifecycle_event(code: libc::c_int) {
    match code {
        1 => on_system_stop(SystemStopReason::Sleep),
        2 => on_system_stop(SystemStopReason::Lock),
        3 => on_app_exit(),
        _ => {}
    }
}

#[cfg(target_os = "macos")]
extern "C" fn on_native_screen_frame(
    capture_id: *const libc::c_char,
    width: u32,
    height: u32,
    jpeg_bytes: *const u8,
    jpeg_len: usize,
    ts_ms: i64,
) {
    if capture_id.is_null() || jpeg_bytes.is_null() || jpeg_len == 0 {
        return;
    }
    let Ok(cap_id) = unsafe { std::ffi::CStr::from_ptr(capture_id) }.to_str() else {
        return;
    };
    let bytes = unsafe { std::slice::from_raw_parts(jpeg_bytes, jpeg_len) };
    let data_base64 = STANDARD.encode(bytes);
    let frame = ScreenFramePayload {
        capture_id: cap_id.to_owned(),
        width,
        height,
        mime: "image/jpeg".to_owned(),
        data_base64,
        ts: ts_ms,
    };
    if runtime_manager().push_frame(frame) {
        if let Ok(mut w) = pip_watchdog().lock() {
            w.renew_if_active(Instant::now());
        }
    }
}

#[cfg(target_os = "macos")]
extern "C" fn on_native_stream_stopped(
    capture_id: *const libc::c_char,
    error_message: *const libc::c_char,
) {
    if capture_id.is_null() {
        return;
    }
    if let Ok(cap_id) = unsafe { std::ffi::CStr::from_ptr(capture_id) }.to_str() {
        if !error_message.is_null() {
            if let Ok(err) = unsafe { std::ffi::CStr::from_ptr(error_message) }.to_str() {
                if !err.is_empty() {
                    eprintln!("[wao-direct-media] native stream stopped ({cap_id}): {err}");
                }
            }
        }
        runtime_manager().handle_stream_stopped_externally(cap_id);
        sync_power_activity_state();
    }
}

struct NativeCaptureBackend;

impl CaptureBackend for NativeCaptureBackend {
    fn start(
        &self,
        capture_id: &str,
        source: ParsedSourceId,
        opts: NormalizedCaptureOptions,
    ) -> Result<(u32, u32), String> {
        #[cfg(target_os = "macos")]
        {
            let c_id = std::ffi::CString::new(capture_id)
                .map_err(|_| "无效的采集会话标识".to_string())?;
            let mut out_w: u32 = 0;
            let mut out_h: u32 = 0;
            let mut out_err: *mut libc::c_char = std::ptr::null_mut();
            let rc = unsafe {
                wao_direct_media_start_capture(
                    c_id.as_ptr(),
                    source.kind.native_code(),
                    source.numeric_id,
                    opts.max_width,
                    opts.max_height,
                    opts.fps,
                    on_native_screen_frame,
                    on_native_stream_stopped,
                    &mut out_w,
                    &mut out_h,
                    &mut out_err,
                )
            };
            let err_msg = take_native_string(out_err);
            if rc != 0 {
                return Err(err_msg.unwrap_or_else(|| "启动原生屏幕共享失败".to_owned()));
            }
            Ok((out_w, out_h))
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (capture_id, source, opts);
            Err("当前平台不支持原生 ScreenCaptureKit 屏幕共享".into())
        }
    }

    fn stop(&self, capture_id: Option<&str>) -> Result<(), String> {
        #[cfg(target_os = "macos")]
        {
            let c_id = capture_id
                .filter(|s| !s.is_empty())
                .and_then(|s| std::ffi::CString::new(s).ok());
            let ptr = c_id.as_ref().map_or(std::ptr::null(), |s| s.as_ptr());
            unsafe {
                wao_direct_media_stop_capture(ptr);
            }
            Ok(())
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = capture_id;
            Ok(())
        }
    }
}

static MEDIA_APP: OnceLock<AppHandle> = OnceLock::new();

struct TauriEventSink;

impl CaptureEventSink for TauriEventSink {
    fn emit_frame(&self, frame: ScreenFramePayload) {
        if let Some(app) = MEDIA_APP.get() {
            if let Some(main) = app.get_webview_window("main") {
                let _ = main.emit("direct-media-frame", &frame);
            }
            for (label, win) in app.webview_windows() {
                if label.starts_with("chat-") {
                    let _ = win.emit("direct-media-frame", &frame);
                }
            }
        }
    }

    fn emit_system_stop(&self, reason: SystemStopReason) {
        let reason_str = reason.as_str();
        if let Some(app) = MEDIA_APP.get() {
            let payload = json!({ "reason": reason_str });
            if let Some(main) = app.get_webview_window("main") {
                let _ = main.emit("direct-media-system-stop", &payload);
            }
            for (label, win) in app.webview_windows() {
                if label.starts_with("chat-") {
                    let _ = win.emit("direct-media-system-stop", &payload);
                }
            }
        }
        #[cfg(target_os = "macos")]
        super::chat_bridge::notify_direct_media_stop(reason_str);
    }
}

static RUNTIME_MANAGER: OnceLock<ScreenCaptureManager<NativeCaptureBackend, TauriEventSink>> =
    OnceLock::new();

fn runtime_manager() -> &'static ScreenCaptureManager<NativeCaptureBackend, TauriEventSink> {
    RUNTIME_MANAGER.get_or_init(|| ScreenCaptureManager::new(NativeCaptureBackend, TauriEventSink))
}

#[derive(Default)]
pub struct FullscreenStateTracker {
    was_fullscreen_by_window: Mutex<HashMap<String, bool>>,
}

impl FullscreenStateTracker {
    /// Records `currently_fullscreen` on initial entry into immersive stage fullscreen.
    /// Returns true if the native window itself needs to enter macOS fullscreen.
    pub fn enter(&self, label: &str, currently_fullscreen: bool) -> bool {
        if let Ok(mut map) = self.was_fullscreen_by_window.lock() {
            map.entry(label.to_owned()).or_insert(currently_fullscreen);
        }
        !currently_fullscreen
    }

    /// Leaves immersive stage fullscreen for `label`.
    /// Returns true only when this window was NOT fullscreen before entering immersive mode.
    pub fn exit(&self, label: &str) -> bool {
        if let Ok(mut map) = self.was_fullscreen_by_window.lock() {
            match map.remove(label) {
                Some(was_fs) => !was_fs,
                None => false,
            }
        } else {
            false
        }
    }

    pub fn clear(&self, label: &str) {
        if let Ok(mut map) = self.was_fullscreen_by_window.lock() {
            map.remove(label);
        }
    }

    pub fn take_all(&self) -> Vec<(String, bool)> {
        if let Ok(mut map) = self.was_fullscreen_by_window.lock() {
            map.drain().collect()
        } else {
            Vec::new()
        }
    }
}

static FULLSCREEN_TRACKER: OnceLock<FullscreenStateTracker> = OnceLock::new();
static PIP_WATCHDOG: OnceLock<Mutex<PipWatchdogTracker>> = OnceLock::new();
static PIP_EPOCH_GUARD: OnceLock<Mutex<PipEpochGuard>> = OnceLock::new();
static PIP_TITLE_RESOLVER: OnceLock<Mutex<PipTitleResolver>> = OnceLock::new();
#[cfg(target_os = "macos")]
static PIP_WATCHDOG_THREAD_STARTED: OnceLock<()> = OnceLock::new();

fn fullscreen_tracker() -> &'static FullscreenStateTracker {
    FULLSCREEN_TRACKER.get_or_init(FullscreenStateTracker::default)
}

fn pip_watchdog() -> &'static Mutex<PipWatchdogTracker> {
    PIP_WATCHDOG.get_or_init(|| Mutex::new(PipWatchdogTracker::default()))
}

fn pip_epoch_guard() -> &'static Mutex<PipEpochGuard> {
    PIP_EPOCH_GUARD.get_or_init(|| Mutex::new(PipEpochGuard::default()))
}

fn pip_title_resolver() -> &'static Mutex<PipTitleResolver> {
    PIP_TITLE_RESOLVER.get_or_init(|| Mutex::new(PipTitleResolver::default()))
}

fn sync_power_activity_state() {
    let capture_active = runtime_manager().active_capture_id().is_some();
    let (pip_active, pip_owner) = pip_watchdog()
        .lock()
        .ok()
        .map(|w| (w.is_active(), w.owner_window()))
        .unwrap_or((false, "main".to_owned()));
    let main_active = capture_active || pip_active;
    let helper_active = capture_active || (pip_active && pip_owner == "chat-helper");
    #[cfg(target_os = "macos")]
    {
        unsafe {
            wao_dm_set_app_activity_active(if main_active { 1 } else { 0 });
        }
        super::chat_bridge::notify_direct_media_activity(helper_active);
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (main_active, helper_active);
}

#[cfg(target_os = "macos")]
fn emit_pip_action_to_owner(owner: &str, action: &str) {
    if owner == "chat-helper" {
        super::chat_bridge::notify_direct_media_pip_action(action);
    } else if let Some(app) = MEDIA_APP.get() {
        let payload = json!({ "action": action });
        if let Some(win) = app.get_webview_window(owner) {
            let _ = win.emit("direct-media-pip-action", &payload);
        } else if let Some(main) = app.get_webview_window("main") {
            let _ = main.emit("direct-media-pip-action", &payload);
        }
    }
}

#[cfg(target_os = "macos")]
fn ensure_pip_watchdog_thread() {
    PIP_WATCHDOG_THREAD_STARTED.get_or_init(|| {
        let _ = std::thread::Builder::new()
            .name("wao-direct-media-pip-watchdog".into())
            .spawn(|| loop {
                std::thread::sleep(Duration::from_secs(2));
                let expired_owner = pip_watchdog().lock().ok().and_then(|mut w| {
                    let owner = w.owner_window();
                    if w.check_expired(Instant::now(), PIP_WATCHDOG_TTL) {
                        Some(owner)
                    } else {
                        None
                    }
                });
                if let Some(owner) = expired_owner {
                    if let Ok(mut guard) = pip_epoch_guard().lock() {
                        guard.record_close(None);
                    }
                    unsafe {
                        wao_dm_pip_close_epoch(0);
                    }
                    sync_power_activity_state();
                    emit_pip_action_to_owner(&owner, "watchdog-closed");
                }
            });
    });
}

#[cfg(target_os = "macos")]
extern "C" fn on_native_pip_action(action_ptr: *const libc::c_char) {
    if action_ptr.is_null() {
        return;
    }
    let Ok(action) = unsafe { std::ffi::CStr::from_ptr(action_ptr) }.to_str() else {
        return;
    };
    if !is_valid_pip_action(action) {
        return;
    }
    let owner = pip_watchdog()
        .lock()
        .ok()
        .map(|w| w.owner_window())
        .unwrap_or_else(|| "main".to_owned());

    let needs_focus = matches!(action, "dock" | "fullscreen");
    if needs_focus {
        if owner == "chat-helper" {
            super::chat_bridge::restore_chat_helper_focus();
        } else if let Some(app) = MEDIA_APP.get() {
            if owner == "main" {
                super::show_main_window_for_direct_media(app);
            } else if let Some(win) = app.get_webview_window(&owner) {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
        }
    }

    emit_pip_action_to_owner(&owner, action);

    if needs_focus {
        close_floating_pip_native(None);
    }
}

pub fn sync_floating_pip_native(
    owner_window: &str,
    state: &DirectMediaPipSyncState,
) -> Result<bool, String> {
    validate_pip_sync_state(state)?;
    if !state.visible {
        close_floating_pip_native(state.epoch);
        return Ok(false);
    }
    let accepted = pip_epoch_guard()
        .lock()
        .map(|mut guard| guard.should_accept_sync(state))
        .unwrap_or(false);
    if !accepted {
        return Ok(false);
    }
    let mut normalized = state.clone();
    normalized.title = pip_title_resolver()
        .lock()
        .map(|mut resolver| resolver.resolve(state))
        .unwrap_or_else(|_| state.title.clone());
    normalized.connection_state = state
        .connection_state
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    normalized.connection_error = state
        .connection_error
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    #[cfg(target_os = "macos")]
    {
        ensure_pip_watchdog_thread();
        if let Ok(mut w) = pip_watchdog().lock() {
            w.mark_active(owner_window, Instant::now());
        }
        let json_str = serde_json::to_string(&normalized)
            .map_err(|e| format!("序列化悬浮窗状态失败：{e}"))?;
        let c_str = std::ffi::CString::new(json_str)
            .map_err(|_| "悬浮窗状态包含非法字符".to_string())?;
        let shown = unsafe { wao_dm_pip_sync_json(c_str.as_ptr()) };
        if shown == 0 {
            if let Ok(mut w) = pip_watchdog().lock() {
                w.mark_inactive();
            }
        }
        sync_power_activity_state();
        Ok(shown != 0)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (owner_window, state);
        Ok(false)
    }
}

pub fn push_floating_pip_frame_native(
    slot: &str,
    data_base64: &str,
    epoch: Option<u64>,
) -> Result<(), String> {
    let parsed_slot = PipFrameSlot::parse(slot)?;
    if data_base64.is_empty() || data_base64.len() > MAX_PIP_FRAME_BASE64_BYTES {
        return Err("悬浮窗视频帧超出大小限制".into());
    }
    let accepted = pip_epoch_guard()
        .lock()
        .map(|guard| guard.should_accept_frame(epoch))
        .unwrap_or(false);
    if !accepted {
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        let decoded = STANDARD
            .decode(data_base64.as_bytes())
            .map_err(|_| "悬浮窗视频帧编码无效".to_string())?;
        if decoded.is_empty() || decoded.len() > MAX_PIP_FRAME_DECODED_BYTES {
            return Err("悬浮窗视频帧解码后超出大小限制".into());
        }
        let _ = unsafe {
            wao_dm_pip_push_jpeg_frame_epoch(
                parsed_slot.native_code(),
                decoded.as_ptr(),
                decoded.len(),
                epoch.unwrap_or(0),
            )
        };
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = parsed_slot;
        Ok(())
    }
}

pub fn close_floating_pip_native(epoch: Option<u64>) {
    if let Ok(mut guard) = pip_epoch_guard().lock() {
        guard.record_close(epoch);
    }
    if let Ok(mut resolver) = pip_title_resolver().lock() {
        resolver.reset();
    }
    if let Ok(mut w) = pip_watchdog().lock() {
        w.mark_inactive();
    }
    #[cfg(target_os = "macos")]
    {
        unsafe {
            wao_dm_pip_close_epoch(epoch.unwrap_or(0));
        }
    }
    sync_power_activity_state();
}

#[cfg(target_os = "macos")]
extern "C" fn on_native_fullscreen_changed(fullscreen: libc::c_int) {
    let is_fs = fullscreen != 0;
    if !is_fs {
        fullscreen_tracker().clear("main");
    }
    if let Some(app) = MEDIA_APP.get() {
        let payload = json!({ "fullscreen": is_fs });
        if let Some(main) = app.get_webview_window("main") {
            let _ = main.emit("direct-media-fullscreen-changed", &payload);
        }
    }
}

fn restore_all_immersive_fullscreen() {
    let entries = fullscreen_tracker().take_all();
    #[cfg(target_os = "macos")]
    {
        if let Some(app) = MEDIA_APP.get() {
            for (label, was_fs) in entries {
                if let Some(win) = app.get_webview_window(&label) {
                    let is_fs = win.is_fullscreen().unwrap_or(false);
                    let pending_exit = if !was_fs && !is_fs { 1 } else { 0 };
                    let _ = win.with_webview(move |view| unsafe {
                        wao_set_fullscreen_immersive(view.inner(), 0);
                        wao_set_fullscreen_pending_exit(view.inner(), pending_exit);
                    });
                    if !was_fs && is_fs {
                        let _ = win.set_fullscreen(false);
                    }
                }
            }
        }
        super::chat_bridge::notify_direct_media_fullscreen(false);
    }
    #[cfg(not(target_os = "macos"))]
    let _ = entries;
}

pub fn init_runtime(app: AppHandle) {
    let _ = MEDIA_APP.set(app);
    #[cfg(target_os = "macos")]
    unsafe {
        wao_direct_media_install_lifecycle_observer(on_native_lifecycle_event);
        wao_set_fullscreen_changed_callback(on_native_fullscreen_changed);
        wao_dm_pip_set_action_callback(on_native_pip_action);
    }
}

#[cfg(target_os = "macos")]
pub unsafe fn install_main_ui_delegate(webview_ptr: *mut std::ffi::c_void) {
    wao_direct_media_install_ui_delegate(webview_ptr, check_webview_media_origin);
}

pub fn on_system_stop(reason: SystemStopReason) {
    restore_all_immersive_fullscreen();
    close_floating_pip_native(None);
    runtime_manager().trigger_system_stop(reason);
    sync_power_activity_state();
}

pub fn on_app_exit() {
    restore_all_immersive_fullscreen();
    close_floating_pip_native(None);
    // Never acquire `op_lock` on the main thread during exit (prevents AB-BA deadlock with start_capture).
    runtime_manager().force_stop_without_op_lock();
    sync_power_activity_state();
}

pub fn wait_next_frame(after_seq: u64, timeout: Duration) -> Option<(u64, ScreenFramePayload)> {
    runtime_manager().wait_next_frame(after_seq, timeout)
}

// ============================================================================
// 7. Capabilities / Sources / Controls (Shared by Tauri Commands & Chat Bridge)
// ============================================================================

pub fn get_capabilities_native() -> DirectMediaCapabilities {
    #[cfg(target_os = "macos")]
    {
        let raw = take_native_string(unsafe { wao_direct_media_get_capabilities() });
        if let Some(text) = raw {
            if let Ok(parsed) = serde_json::from_str::<DirectMediaCapabilities>(&text) {
                return parsed;
            }
        }
        DirectMediaCapabilities {
            native_screen_capture: false,
            native_window_fullscreen: Some(true),
            native_share_border: Some(false),
            native_floating_pip: Some(false),
            camera_permission: None,
            microphone_permission: None,
            screen_permission: None,
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        DirectMediaCapabilities {
            native_screen_capture: false,
            native_window_fullscreen: Some(false),
            native_share_border: Some(false),
            native_floating_pip: Some(false),
            camera_permission: None,
            microphone_permission: None,
            screen_permission: None,
        }
    }
}

pub fn list_screen_sources_native() -> Result<Vec<ScreenSource>, String> {
    #[cfg(target_os = "macos")]
    {
        let raw = take_native_string(unsafe { wao_direct_media_list_sources() })
            .ok_or_else(|| "无法枚举可共享屏幕源".to_string())?;
        let parsed: Value =
            serde_json::from_str(&raw).map_err(|e| format!("解析屏幕源列表失败：{e}"))?;
        if parsed.get("ok").and_then(Value::as_bool) != Some(true) {
            let msg = parsed
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("枚举可共享屏幕源失败");
            return Err(msg.to_owned());
        }
        let sources_val = parsed.get("sources").cloned().unwrap_or_else(|| json!([]));
        serde_json::from_value::<Vec<ScreenSource>>(sources_val)
            .map_err(|e| format!("解析屏幕源数据结构失败：{e}"))
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("当前平台不支持原生屏幕共享".into())
    }
}

pub fn start_screen_capture_native(
    req: &StartScreenCaptureRequest,
) -> Result<StartScreenCaptureResponse, String> {
    let res = runtime_manager().start_capture(req);
    sync_power_activity_state();
    res
}

pub fn stop_screen_capture_native(capture_id: Option<&str>) -> Result<(), String> {
    let res = runtime_manager().stop_capture(capture_id).map(|_| ());
    sync_power_activity_state();
    res
}

pub fn open_privacy_settings_native(raw_kind: &str) -> Result<(), String> {
    let kind = PrivacySettingsKind::parse(raw_kind)?;
    #[cfg(target_os = "macos")]
    {
        let _ = kind.system_url();
        let ok = unsafe { wao_direct_media_open_privacy_settings(kind.native_code()) };
        if ok == 1 {
            Ok(())
        } else {
            Err("无法打开 macOS 系统隐私设置".into())
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = kind;
        Err("当前平台不支持 macOS 隐私设置跳转".into())
    }
}

// ============================================================================
// 8. Tauri Commands with Trusted Window & Login Session Guards
// ============================================================================

fn require_trusted_media_window(window: &WebviewWindow) -> Result<(), String> {
    let label = window.label();
    if label == "main" || label.starts_with("chat-") {
        Ok(())
    } else {
        Err("当前窗口不支持伴随音视频功能".into())
    }
}

fn require_logged_in_session(state: &super::State) -> Result<(), String> {
    let logged_in = state
        .http_session()
        .is_some_and(|session| !session.profile.is_empty() && session.profile != "local");
    if logged_in {
        Ok(())
    } else {
        Err("请先登录 WAO 账号".into())
    }
}

#[tauri::command]
pub fn direct_media_capabilities(
    window: WebviewWindow,
    state: tauri::State<'_, super::State>,
) -> Result<DirectMediaCapabilities, String> {
    require_trusted_media_window(&window)?;
    if require_logged_in_session(state.inner()).is_err() {
        return Ok(DirectMediaCapabilities {
            native_screen_capture: false,
            native_window_fullscreen: None,
            native_share_border: None,
            native_floating_pip: None,
            camera_permission: None,
            microphone_permission: None,
            screen_permission: None,
        });
    }
    Ok(get_capabilities_native())
}

#[tauri::command]
pub async fn direct_media_list_sources(
    window: WebviewWindow,
    state: tauri::State<'_, super::State>,
) -> Result<Vec<ScreenSource>, String> {
    require_trusted_media_window(&window)?;
    require_logged_in_session(state.inner())?;
    tauri::async_runtime::spawn_blocking(list_screen_sources_native)
        .await
        .map_err(|_| "枚举可共享屏幕源被中断".to_string())?
}

#[tauri::command]
pub async fn direct_media_start_capture(
    window: WebviewWindow,
    state: tauri::State<'_, super::State>,
    opts: StartScreenCaptureRequest,
) -> Result<StartScreenCaptureResponse, String> {
    require_trusted_media_window(&window)?;
    require_logged_in_session(state.inner())?;
    tauri::async_runtime::spawn_blocking(move || start_screen_capture_native(&opts))
        .await
        .map_err(|_| "启动原生屏幕共享被中断".to_string())?
}

#[tauri::command]
pub async fn direct_media_stop_capture(
    window: WebviewWindow,
    capture_id: Option<String>,
) -> Result<(), String> {
    require_trusted_media_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        stop_screen_capture_native(capture_id.as_deref())
    })
    .await
    .map_err(|_| "停止原生屏幕共享被中断".to_string())?
}

#[tauri::command]
pub fn direct_media_open_privacy_settings(
    window: WebviewWindow,
    state: tauri::State<'_, super::State>,
    kind: String,
) -> Result<(), String> {
    require_trusted_media_window(&window)?;
    // Validate whitelist before any other side effect.
    let _ = PrivacySettingsKind::parse(&kind)?;
    require_logged_in_session(state.inner())?;
    open_privacy_settings_native(&kind)
}

#[tauri::command]
pub fn direct_media_set_trusted_origin(
    window: WebviewWindow,
    origin: String,
) -> Result<bool, String> {
    if window.label() != "main" {
        return Err("仅主窗口可同步可信服务源".into());
    }
    update_trusted_server_origin(&origin)
}

#[tauri::command]
pub fn direct_media_set_fullscreen(
    window: WebviewWindow,
    app_state: tauri::State<'_, super::State>,
    fullscreen: bool,
) -> Result<bool, String> {
    require_trusted_media_window(&window)?;
    require_logged_in_session(app_state.inner())?;
    #[cfg(target_os = "macos")]
    {
        let label = window.label().to_owned();
        if fullscreen {
            let currently_fs = window.is_fullscreen().unwrap_or(false);
            let should_enter = fullscreen_tracker().enter(&label, currently_fs);
            let _ = window.with_webview(|view| unsafe {
                wao_set_fullscreen_pending_exit(view.inner(), 0);
                wao_set_fullscreen_immersive(view.inner(), 1);
            });
            if should_enter {
                window
                    .set_fullscreen(true)
                    .map_err(|e| format!("进入系统全屏失败：{e}"))?;
            }
            Ok(true)
        } else {
            let should_exit = fullscreen_tracker().exit(&label);
            let is_fs = window.is_fullscreen().unwrap_or(false);
            let pending_exit = if should_exit && !is_fs { 1 } else { 0 };
            let _ = window.with_webview(move |view| unsafe {
                wao_set_fullscreen_immersive(view.inner(), 0);
                wao_set_fullscreen_pending_exit(view.inner(), pending_exit);
            });
            if should_exit && is_fs {
                window
                    .set_fullscreen(false)
                    .map_err(|e| format!("退出系统全屏失败：{e}"))?;
            }
            Ok(false)
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = fullscreen;
        Ok(false)
    }
}

#[tauri::command]
pub fn direct_media_pip_sync(
    window: WebviewWindow,
    app_state: tauri::State<'_, super::State>,
    state: DirectMediaPipSyncState,
) -> Result<bool, String> {
    require_trusted_media_window(&window)?;
    require_logged_in_session(app_state.inner())?;
    let owner = window.label().to_owned();
    sync_floating_pip_native(&owner, &state)
}

#[tauri::command]
pub fn direct_media_pip_frame(
    window: WebviewWindow,
    app_state: tauri::State<'_, super::State>,
    slot: String,
    data_base64: String,
    epoch: Option<u64>,
) -> Result<(), String> {
    require_trusted_media_window(&window)?;
    require_logged_in_session(app_state.inner())?;
    push_floating_pip_frame_native(&slot, &data_base64, epoch)
}

#[tauri::command]
pub fn direct_media_pip_close(
    window: WebviewWindow,
    app_state: tauri::State<'_, super::State>,
    epoch: Option<u64>,
) -> Result<(), String> {
    require_trusted_media_window(&window)?;
    require_logged_in_session(app_state.inner())?;
    close_floating_pip_native(epoch);
    Ok(())
}

// ============================================================================
// 9. Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[derive(Default)]
    struct MockBackend {
        calls: Mutex<Vec<String>>,
        dims: Mutex<(u32, u32)>,
    }

    impl MockBackend {
        fn with_dims(w: u32, h: u32) -> Self {
            Self {
                calls: Mutex::new(Vec::new()),
                dims: Mutex::new((w, h)),
            }
        }

        fn recorded(&self) -> Vec<String> {
            self.calls.lock().unwrap().clone()
        }
    }

    impl CaptureBackend for Arc<MockBackend> {
        fn start(
            &self,
            capture_id: &str,
            source: ParsedSourceId,
            opts: NormalizedCaptureOptions,
        ) -> Result<(u32, u32), String> {
            self.calls.lock().unwrap().push(format!(
                "start:{capture_id}:{:?}:{}:{}x{}@{}",
                source.kind, source.numeric_id, opts.max_width, opts.max_height, opts.fps
            ));
            Ok(*self.dims.lock().unwrap())
        }

        fn stop(&self, capture_id: Option<&str>) -> Result<(), String> {
            self.calls
                .lock()
                .unwrap()
                .push(format!("stop:{}", capture_id.unwrap_or("*")));
            Ok(())
        }
    }

    #[derive(Default)]
    struct MockSink {
        frames: Mutex<Vec<ScreenFramePayload>>,
        stops: Mutex<Vec<SystemStopReason>>,
    }

    impl CaptureEventSink for Arc<MockSink> {
        fn emit_frame(&self, frame: ScreenFramePayload) {
            self.frames.lock().unwrap().push(frame);
        }

        fn emit_system_stop(&self, reason: SystemStopReason) {
            self.stops.lock().unwrap().push(reason);
        }
    }

    #[test]
    fn trusted_origin_policy_matrix_enforces_exact_match_and_dynamic_switch() {
        let mut policy =
            TrustedOriginPolicy::new("https://wao.wayuwa.cn", Some("tauri://localhost")).unwrap();

        // Exact match with implicit/explicit default port
        assert!(policy.is_trusted_parts("https", "wao.wayuwa.cn", 0, true));
        assert!(policy.is_trusted_parts("https", "wao.wayuwa.cn", 443, true));
        assert!(policy.is_trusted_parts("HTTPS", "WAO.WAYUWA.CN", 443, true));
        assert!(policy.is_trusted_url("https://wao.wayuwa.cn/chat", true));
        assert!(policy.is_trusted_url("https://wao.wayuwa.cn:443/", true));
        assert!(policy.is_trusted_parts("tauri", "localhost", 0, true));

        // Scheme mismatch
        assert!(!policy.is_trusted_parts("http", "wao.wayuwa.cn", 80, true));
        assert!(!policy.is_trusted_parts("http", "wao.wayuwa.cn", 443, true));
        assert!(!policy.is_trusted_url("http://wao.wayuwa.cn", true));

        // Port mismatch
        assert!(!policy.is_trusted_parts("https", "wao.wayuwa.cn", 8443, true));
        assert!(!policy.is_trusted_url("https://wao.wayuwa.cn:8443", true));
        assert!(!policy.is_trusted_parts("tauri", "localhost", 1430, true));

        // Subdomain spoofing & external domains
        assert!(!policy.is_trusted_parts("https", "wao.wayuwa.cn.evil.com", 443, true));
        assert!(!policy.is_trusted_parts("https", "evil.wao.wayuwa.cn", 443, true));
        assert!(!policy.is_trusted_parts("https", "evil.com", 443, true));
        assert!(!policy.is_trusted_url("https://wao.wayuwa.cn.evil.com", true));

        // Opaque / null / sandboxed iframe / non-main frame
        assert!(!policy.is_trusted_parts("", "", 0, true));
        assert!(!policy.is_trusted_parts("null", "null", 0, true));
        assert!(!policy.is_trusted_url("null", true));
        assert!(!policy.is_trusted_url("about:blank", true));
        assert!(!policy.is_trusted_url("file:///tmp/index.html", true));
        assert!(!policy.is_trusted_parts("https", "wao.wayuwa.cn", 443, false));

        // Dynamic server switch replaces old active origin
        let changed = policy
            .set_active_server_origin("https://staging.wao.example:8443/api")
            .unwrap();
        assert!(changed);
        assert!(policy.is_trusted_parts("https", "staging.wao.example", 8443, true));
        assert!(!policy.is_trusted_parts("https", "staging.wao.example", 443, true));
        assert!(!policy.is_trusted_parts("https", "wao.wayuwa.cn", 443, true));

        // Invalid dynamic origins are rejected without corrupting current origin
        assert!(policy.set_active_server_origin("javascript:alert(1)").is_err());
        assert!(policy.set_active_server_origin("null").is_err());
        assert!(policy.set_active_server_origin("https://user:pass@evil.com").is_err());
        assert!(policy.is_trusted_parts("https", "staging.wao.example", 8443, true));
    }

    #[test]
    fn privacy_settings_kind_whitelist_accepts_camera_screen_and_microphone() {
        let cam = PrivacySettingsKind::parse("camera").unwrap();
        assert_eq!(
            cam.system_url(),
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Camera"
        );
        let screen = PrivacySettingsKind::parse("screen").unwrap();
        assert_eq!(
            screen.system_url(),
            "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
        );
        let mic = PrivacySettingsKind::parse("microphone").unwrap();
        assert_eq!(
            mic.system_url(),
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
        );

        for invalid in [
            "",
            "Camera",
            "SCREEN",
            "Microphone",
            "accessibility",
            "screen; open /Applications/Calculator.app",
            "camera\n",
        ] {
            assert!(
                PrivacySettingsKind::parse(invalid).is_err(),
                "expected invalid kind {invalid:?} to be rejected"
            );
        }
    }

    #[test]
    fn source_id_parsing_and_even_dimension_clamping_math() {
        assert_eq!(
            parse_source_id("display:69733248").unwrap(),
            ParsedSourceId {
                kind: SourceKind::Display,
                numeric_id: 69733248
            }
        );
        assert_eq!(
            parse_source_id("window:421").unwrap(),
            ParsedSourceId {
                kind: SourceKind::Window,
                numeric_id: 421
            }
        );
        for bad in [
            "",
            "display:",
            "display:0",
            "window:-1",
            "window:+12",
            "window:12abc",
            "screen:1",
            "display:1:2",
            " display:1",
            "display:999999999999999",
        ] {
            assert!(
                parse_source_id(bad).is_err(),
                "expected bad sourceId {bad:?} to fail"
            );
        }

        // Default & clamping for fps/maxWidth/maxHeight
        assert_eq!(
            normalize_capture_options(None, None, None),
            NormalizedCaptureOptions {
                max_width: 1920,
                max_height: 1080,
                fps: 12
            }
        );
        assert_eq!(
            normalize_capture_options(Some(100), Some(50), Some(0)),
            NormalizedCaptureOptions {
                max_width: 320,
                max_height: 180,
                fps: 1
            }
        );
        assert_eq!(
            normalize_capture_options(Some(9999), Some(9999), Some(120)),
            NormalizedCaptureOptions {
                max_width: 2560,
                max_height: 1440,
                fps: 30
            }
        );

        // Aspect-ratio preserving even-pixel scaling
        // 2880x1800 (16:10 Retina) fitted into 1920x1080 -> scale=1080/1800=0.6 -> 1728x1080
        assert_eq!(
            compute_even_capture_dimensions(2880, 1800, 1920, 1080),
            (1728, 1080)
        );
        // Odd source dimensions (1365x767) below max -> no upscaling, rounded down to even
        let (w_odd, h_odd) = compute_even_capture_dimensions(1365, 767, 1920, 1080);
        assert_eq!(w_odd % 2, 0);
        assert_eq!(h_odd % 2, 0);
        assert_eq!((w_odd, h_odd), (1364, 766));

        // 4K 3840x2160 fitted into 1920x1080 -> 1920x1080
        assert_eq!(
            compute_even_capture_dimensions(3840, 2160, 1920, 1080),
            (1920, 1080)
        );

        // Portrait window 901x1601 fitted into 1920x1080 -> scale=1080/1601 -> ~608x1080
        let (pw, ph) = compute_even_capture_dimensions(901, 1601, 1920, 1080);
        assert_eq!(pw % 2, 0);
        assert_eq!(ph % 2, 0);
        assert!(pw <= 1920 && ph <= 1080);
        assert_eq!(ph, 1080);
    }

    #[test]
    fn screen_capture_manager_handles_start_replace_idempotent_stop_and_stale_capture_id() {
        let backend = Arc::new(MockBackend::with_dims(1920, 1080));
        let sink = Arc::new(MockSink::default());
        let mgr = ScreenCaptureManager::new(Arc::clone(&backend), Arc::clone(&sink));

        // Idempotent stop when nothing is running
        assert_eq!(mgr.stop_capture(None).unwrap(), false);
        assert_eq!(mgr.stop_capture(Some("cap-nonexistent")).unwrap(), false);
        assert!(backend.recorded().is_empty());

        // Start first stream
        let first = mgr
            .start_capture(&StartScreenCaptureRequest {
                source_id: "display:1".into(),
                max_width: Some(1920),
                max_height: Some(1080),
                fps: Some(15),
            })
            .unwrap();
        assert_eq!(first.width, 1920);
        assert_eq!(first.height, 1080);
        assert_eq!(mgr.active_capture_id().as_deref(), Some(first.capture_id.as_str()));

        // Starting a second stream stops the first stream before starting the new one
        *backend.dims.lock().unwrap() = (1280, 720);
        let second = mgr
            .start_capture(&StartScreenCaptureRequest {
                source_id: "window:99".into(),
                max_width: Some(1280),
                max_height: Some(720),
                fps: Some(10),
            })
            .unwrap();
        assert_ne!(first.capture_id, second.capture_id);
        assert_eq!(second.width, 1280);
        assert_eq!(second.height, 720);

        let calls = backend.recorded();
        assert_eq!(calls.len(), 3);
        assert!(calls[0].starts_with(&format!("start:{}:Display:1:", first.capture_id)));
        assert_eq!(calls[1], format!("stop:{}", first.capture_id));
        assert!(calls[2].starts_with(&format!("start:{}:Window:99:", second.capture_id)));

        // Stale captureId stop is a safe no-op and must NOT kill `second`
        assert_eq!(mgr.stop_capture(Some(&first.capture_id)).unwrap(), false);
        assert_eq!(mgr.active_capture_id().as_deref(), Some(second.capture_id.as_str()));
        assert_eq!(backend.recorded().len(), 3);

        // Stale external stream error must NOT kill `second`
        assert!(!mgr.handle_stream_stopped_externally(&first.capture_id));
        assert_eq!(mgr.active_capture_id().as_deref(), Some(second.capture_id.as_str()));
        assert!(sink.stops.lock().unwrap().is_empty());

        // Matching captureId stops cleanly, and repeated stop is idempotent
        assert_eq!(mgr.stop_capture(Some(&second.capture_id)).unwrap(), true);
        assert_eq!(mgr.active_capture_id(), None);
        assert_eq!(mgr.stop_capture(Some(&second.capture_id)).unwrap(), false);
        assert_eq!(mgr.stop_capture(None).unwrap(), false);
        assert_eq!(backend.recorded().last().unwrap(), &format!("stop:{}", second.capture_id));
    }

    #[test]
    fn screen_capture_manager_broadcasts_all_four_system_stop_reasons_and_stops_stream() {
        let backend = Arc::new(MockBackend::with_dims(1600, 900));
        let sink = Arc::new(MockSink::default());
        let mgr = ScreenCaptureManager::new(Arc::clone(&backend), Arc::clone(&sink));

        for reason in [
            SystemStopReason::Sleep,
            SystemStopReason::Lock,
            SystemStopReason::WindowClose,
            SystemStopReason::Logout,
        ] {
            let started = mgr
                .start_capture(&StartScreenCaptureRequest {
                    source_id: "display:42".into(),
                    max_width: None,
                    max_height: None,
                    fps: None,
                })
                .unwrap();
            assert_eq!(mgr.active_capture_id().as_deref(), Some(started.capture_id.as_str()));

            let had_active = mgr.trigger_system_stop(reason);
            assert!(had_active);
            assert_eq!(mgr.active_capture_id(), None);
        }

        let recorded_reasons: Vec<&'static str> = sink
            .stops
            .lock()
            .unwrap()
            .iter()
            .map(|r| r.as_str())
            .collect();
        assert_eq!(
            recorded_reasons,
            vec!["sleep", "lock", "window-close", "logout"]
        );

        // External stream termination (e.g. menu bar stop / target window closed) cleans up & notifies
        let started = mgr
            .start_capture(&StartScreenCaptureRequest {
                source_id: "window:77".into(),
                max_width: None,
                max_height: None,
                fps: None,
            })
            .unwrap();
        assert!(mgr.handle_stream_stopped_externally(&started.capture_id));
        assert_eq!(mgr.active_capture_id(), None);
        assert_eq!(
            sink.stops.lock().unwrap().last().copied(),
            Some(SystemStopReason::WindowClose)
        );
    }

    #[test]
    fn screen_capture_manager_allows_first_frame_during_start_and_rolls_back_on_failure() {
        struct FailingBackend;
        impl CaptureBackend for FailingBackend {
            fn start(
                &self,
                _capture_id: &str,
                _source: ParsedSourceId,
                _opts: NormalizedCaptureOptions,
            ) -> Result<(u32, u32), String> {
                Err("SCREEN_CAPTURE_NO_FRAME:启动屏幕共享后 3 秒内未收到有效画面帧".into())
            }
            fn stop(&self, _capture_id: Option<&str>) -> Result<(), String> {
                Ok(())
            }
        }

        let sink = Arc::new(MockSink::default());
        let failing_mgr = ScreenCaptureManager::new(FailingBackend, Arc::clone(&sink));
        let err = failing_mgr
            .start_capture(&StartScreenCaptureRequest {
                source_id: "display:1".into(),
                max_width: None,
                max_height: None,
                fps: None,
            })
            .unwrap_err();
        assert!(err.contains("SCREEN_CAPTURE_NO_FRAME"));
        assert_eq!(failing_mgr.active_capture_id(), None);

        // Verify start_capture does NOT hold active_capture_id lock while backend.start runs
        // (matching native SCStream emitting frame #1 during warmup before start returns).
        struct WarmupFrameBackend {
            mgr_slot: Mutex<Option<Arc<ScreenCaptureManager<Arc<WarmupFrameBackend>, Arc<MockSink>>>>>,
        }
        impl CaptureBackend for Arc<WarmupFrameBackend> {
            fn start(
                &self,
                capture_id: &str,
                _source: ParsedSourceId,
                _opts: NormalizedCaptureOptions,
            ) -> Result<(u32, u32), String> {
                let mgr = self.mgr_slot.lock().unwrap().clone().unwrap();
                let pushed = mgr.push_frame(ScreenFramePayload {
                    capture_id: capture_id.to_owned(),
                    width: 1280,
                    height: 720,
                    mime: "image/jpeg".to_owned(),
                    data_base64: "V0FSTVVQ".to_owned(),
                    ts: 1700000000100,
                });
                assert!(pushed, "frame pushed during backend.start must be accepted");
                Ok((1280, 720))
            }
            fn stop(&self, _capture_id: Option<&str>) -> Result<(), String> {
                Ok(())
            }
        }

        let warmup_backend = Arc::new(WarmupFrameBackend {
            mgr_slot: Mutex::new(None),
        });
        let warmup_sink = Arc::new(MockSink::default());
        let warmup_mgr = Arc::new(ScreenCaptureManager::new(
            Arc::clone(&warmup_backend),
            Arc::clone(&warmup_sink),
        ));
        *warmup_backend.mgr_slot.lock().unwrap() = Some(Arc::clone(&warmup_mgr));

        let resp = warmup_mgr
            .start_capture(&StartScreenCaptureRequest {
                source_id: "display:1".into(),
                max_width: Some(1280),
                max_height: Some(720),
                fps: Some(12),
            })
            .unwrap();
        assert_eq!(warmup_sink.frames.lock().unwrap().len(), 1);
        assert_eq!(warmup_sink.frames.lock().unwrap()[0].capture_id, resp.capture_id);
        let (seq, cached) = warmup_mgr
            .wait_next_frame(0, Duration::from_millis(50))
            .expect("initial warmup frame must be cached for polling consumers");
        assert_eq!(seq, 1);
        assert_eq!(cached.data_base64, "V0FSTVVQ");
        *warmup_backend.mgr_slot.lock().unwrap() = None;
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn native_bgra_pixel_buffer_encodes_non_black_jpeg_with_exact_channel_order() {
        extern "C" {
            fn wao_direct_media_encode_test_bgra_jpeg(
                width: u32,
                height: u32,
                extra_stride_bytes: u32,
                bgra_pixels: *const u8,
                bgra_len: usize,
                out_jpeg: *mut *mut u8,
                out_jpeg_len: *mut usize,
            ) -> libc::c_int;
            fn wao_direct_media_decode_jpeg_probe(
                jpeg_bytes: *const u8,
                jpeg_len: usize,
                out_width: *mut u32,
                out_height: *mut u32,
                out_center_rgba4: *mut u8,
            ) -> libc::c_int;
            fn wao_direct_media_free_bytes(ptr: *mut u8);
        }

        // Solid non-black BGRA test frame (B=40, G=180, R=220, A=255) with extra stride padding.
        let width: u32 = 128;
        let height: u32 = 72;
        let mut bgra = Vec::with_capacity((width * height * 4) as usize);
        for _ in 0..(width * height) {
            bgra.extend_from_slice(&[40u8, 180u8, 220u8, 255u8]);
        }

        let mut jpeg_ptr: *mut u8 = std::ptr::null_mut();
        let mut jpeg_len: usize = 0;
        let rc = unsafe {
            wao_direct_media_encode_test_bgra_jpeg(
                width,
                height,
                64,
                bgra.as_ptr(),
                bgra.len(),
                &mut jpeg_ptr,
                &mut jpeg_len,
            )
        };
        assert_eq!(rc, 0, "native CVPixelBuffer -> JPEG encoding failed");
        assert!(!jpeg_ptr.is_null() && jpeg_len > 100);

        let jpeg_bytes = unsafe { std::slice::from_raw_parts(jpeg_ptr, jpeg_len) }.to_vec();
        unsafe { wao_direct_media_free_bytes(jpeg_ptr) };

        // Valid JPEG SOI (FF D8) and EOI (FF D9)
        assert_eq!(&jpeg_bytes[..2], &[0xFF, 0xD8]);
        assert_eq!(&jpeg_bytes[jpeg_bytes.len() - 2..], &[0xFF, 0xD9]);

        let mut dec_w: u32 = 0;
        let mut dec_h: u32 = 0;
        let mut center_rgba = [0u8; 4];
        let dec_rc = unsafe {
            wao_direct_media_decode_jpeg_probe(
                jpeg_bytes.as_ptr(),
                jpeg_bytes.len(),
                &mut dec_w,
                &mut dec_h,
                center_rgba.as_mut_ptr(),
            )
        };
        assert_eq!(dec_rc, 0, "JPEG decode probe failed");
        assert_eq!((dec_w, dec_h), (width, height));
        assert_eq!(dec_w % 2, 0);
        assert_eq!(dec_h % 2, 0);
        // Verify non-black and R/G/B channel order matches input BGRA (R≈220, G≈180, B≈40)
        assert!(
            center_rgba[0] > 200 && center_rgba[1] > 160 && center_rgba[2] < 65,
            "unexpected decoded center RGB {:?} (expected near [220, 180, 40, 255])",
            center_rgba
        );
    }

    #[test]
    fn fullscreen_state_tracker_preserves_preexisting_window_fullscreen() {
        let tracker = FullscreenStateTracker::default();
        // Window was NOT fullscreen: enter should request fullscreen, repeated enter preserves false, exit restores windowed.
        assert!(tracker.enter("main", false));
        assert!(!tracker.enter("main", true));
        assert!(tracker.exit("main"));
        // Redundant exit is a no-op.
        assert!(!tracker.exit("main"));

        // Window was ALREADY fullscreen: enter should not toggle, exit should NOT kick user out of fullscreen.
        assert!(!tracker.enter("main", true));
        assert!(!tracker.exit("main"));

        // System exit clears tracking.
        assert!(tracker.enter("chat-1", false));
        tracker.clear("chat-1");
        assert!(!tracker.exit("chat-1"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn overlay_excluded_window_registry_tracks_and_clears_pip_window_number() {
        extern "C" {
            fn wao_dm_overlay_set_pip_window_number(window_number: i64);
            fn wao_dm_overlay_get_excluded_window_numbers(
                out_numbers: *mut i64,
                max_count: usize,
            ) -> usize;
        }
        unsafe {
            wao_dm_overlay_set_pip_window_number(0);
            let mut buf = [0i64; 4];
            assert_eq!(wao_dm_overlay_get_excluded_window_numbers(buf.as_mut_ptr(), 4), 0);

            wao_dm_overlay_set_pip_window_number(98765);
            let count = wao_dm_overlay_get_excluded_window_numbers(buf.as_mut_ptr(), 4);
            assert_eq!(count, 1);
            assert_eq!(buf[0], 98765);

            wao_dm_overlay_set_pip_window_number(0);
            assert_eq!(wao_dm_overlay_get_excluded_window_numbers(buf.as_mut_ptr(), 4), 0);
        }
    }

    #[test]
    fn pip_watchdog_and_validation_guards_enforce_ttl_slots_and_size_limits() {
        let mut tracker = PipWatchdogTracker::default();
        let t0 = Instant::now();
        assert!(!tracker.check_expired(t0, PIP_WATCHDOG_TTL));
        assert_eq!(tracker.owner_window(), "main");

        tracker.mark_active("chat-helper", t0);
        assert_eq!(tracker.owner_window(), "chat-helper");
        assert!(!tracker.check_expired(t0 + Duration::from_secs(14), PIP_WATCHDOG_TTL));
        assert!(tracker.check_expired(t0 + Duration::from_secs(15), PIP_WATCHDOG_TTL));
        // Already inactive after expiry.
        assert!(!tracker.check_expired(t0 + Duration::from_secs(30), PIP_WATCHDOG_TTL));

        assert_eq!(PipFrameSlot::parse("main").unwrap(), PipFrameSlot::Main);
        assert_eq!(PipFrameSlot::parse("thumb").unwrap(), PipFrameSlot::Thumb);
        assert!(PipFrameSlot::parse("other").is_err());

        for valid in [
            "dock",
            "fullscreen",
            "toggle-mic",
            "toggle-camera",
            "swap-focus",
            "toggle-minimize",
            "toggle-scope",
            "retry",
            "stop",
        ] {
            assert!(is_valid_pip_action(valid));
        }
        assert!(!is_valid_pip_action("eval:alert(1)"));
        assert!(!is_valid_pip_action(""));

        let oversized = "A".repeat(MAX_PIP_FRAME_BASE64_BYTES + 1);
        assert!(push_floating_pip_frame_native("main", &oversized, None).is_err());
        assert!(push_floating_pip_frame_native("main", "", None).is_err());
        assert!(push_floating_pip_frame_native("invalid", "AAAA", None).is_err());

        // String field length validation rejects oversized pip sync payloads
        let too_long_state = DirectMediaPipSyncState {
            visible: true,
            title: "x".repeat(MAX_PIP_TITLE_LEN + 1),
            placeholder: String::new(),
            dock_label: String::new(),
            stop_label: String::new(),
            quality: "good".into(),
            main_source: "local-screen".into(),
            thumb_source: String::new(),
            screen_on: true,
            mic_on: false,
            camera_on: false,
            can_fullscreen: true,
            has_thumb: false,
            main_mirrored: false,
            thumb_mirrored: false,
            main_swappable: false,
            thumb_swappable: false,
            epoch: None,
            minimized: None,
            scope: None,
            muted_speech_hint: None,
            peer_initial: None,
            connection_state: None,
            connection_error: None,
        };
        assert!(validate_pip_sync_state(&too_long_state).is_err());
        assert!(sync_floating_pip_native("main", &too_long_state).is_err());

        // Watchdog renewal keeps active session alive
        tracker.mark_active("main", t0);
        tracker.renew_if_active(t0 + Duration::from_secs(10));
        assert!(!tracker.check_expired(t0 + Duration::from_secs(20), PIP_WATCHDOG_TTL));
        assert!(tracker.check_expired(t0 + Duration::from_secs(25), PIP_WATCHDOG_TTL));
    }

    #[test]
    fn pip_v2_serde_validation_and_monotonic_epoch_guard() {
        // v1 legacy JSON without new optional fields deserializes cleanly and omits None on serialize.
        let v1_json = r#"{
            "visible": true,
            "title": "通话中",
            "placeholder": "等待画面…",
            "dockLabel": "返回私聊",
            "stopLabel": "结束通话",
            "quality": "good",
            "mainSource": "remote-camera",
            "thumbSource": "",
            "screenOn": false,
            "micOn": true,
            "cameraOn": true,
            "canFullscreen": false,
            "hasThumb": false,
            "mainMirrored": false,
            "thumbMirrored": false,
            "mainSwappable": false
        }"#;
        let v1: DirectMediaPipSyncState = serde_json::from_str(v1_json).unwrap();
        assert!(validate_pip_sync_state(&v1).is_ok());
        assert_eq!(v1.epoch, None);
        assert_eq!(v1.minimized, None);
        assert_eq!(v1.scope, None);
        assert_eq!(v1.muted_speech_hint, None);
        assert_eq!(v1.peer_initial, None);
        let reserialized = serde_json::to_string(&v1).unwrap();
        assert!(!reserialized.contains("\"epoch\""));
        assert!(!reserialized.contains("\"scope\""));

        // v2 full payload validates and round-trips cleanly.
        let v2_json = r#"{
            "visible": true,
            "title": "与林溪通话中",
            "epoch": 7,
            "minimized": true,
            "scope": "always-on-top",
            "mutedSpeechHint": true,
            "peerInitial": "林"
        }"#;
        let mut v2: DirectMediaPipSyncState = serde_json::from_str(v2_json).unwrap();
        assert!(validate_pip_sync_state(&v2).is_ok());
        assert_eq!(v2.epoch, Some(7));
        assert_eq!(v2.minimized, Some(true));
        assert_eq!(v2.scope.as_deref(), Some("always-on-top"));
        assert_eq!(v2.muted_speech_hint, Some(true));
        assert_eq!(v2.peer_initial.as_deref(), Some("林"));

        v2.scope = Some("wao-only".into());
        assert!(validate_pip_sync_state(&v2).is_ok());
        v2.scope = Some("invalid-scope".into());
        assert!(validate_pip_sync_state(&v2).is_err());
        v2.scope = Some("wao-only".into());
        v2.peer_initial = Some("x".repeat(MAX_PIP_ENUM_LEN + 1));
        assert!(validate_pip_sync_state(&v2).is_err());
        v2.peer_initial = Some("林".into());

        // Monotonic closed_epoch guard blocks stale sync/frame and never regresses.
        let mut guard = PipEpochGuard::default();
        guard.record_close(Some(5));
        assert_eq!(guard.closed_epoch(), 5);
        guard.record_close(Some(3));
        assert_eq!(guard.closed_epoch(), 5);

        for stale in 1..=5 {
            v2.epoch = Some(stale);
            v2.visible = true;
            assert!(!guard.should_accept_sync(&v2));
            assert!(!guard.should_accept_frame(Some(stale)));
        }
        // Unversioned calls stay compatible after an epoch-scoped close.
        assert!(guard.should_accept_frame(None));

        // Newer epoch is accepted and minimized suppresses frame acceptance.
        v2.epoch = Some(6);
        v2.minimized = Some(true);
        assert!(guard.should_accept_sync(&v2));
        assert!(!guard.should_accept_frame(Some(6)));

        v2.minimized = Some(false);
        assert!(guard.should_accept_sync(&v2));
        assert!(guard.should_accept_frame(Some(6)));

        // Closing via visible=false with epoch=8 advances closed_epoch to 8 and resets minimized.
        v2.visible = false;
        v2.epoch = Some(8);
        v2.minimized = Some(true);
        assert!(!guard.should_accept_sync(&v2));
        assert_eq!(guard.closed_epoch(), 8);
        assert!(!guard.should_accept_frame(Some(8)));
        assert!(guard.should_accept_frame(Some(9)));

        // record_close(None) does not bump closed_epoch.
        guard.record_close(None);
        assert_eq!(guard.closed_epoch(), 8);
    }

    #[test]
    fn force_stop_without_op_lock_avoids_deadlock_while_start_capture_holds_op_lock() {
        let backend = Arc::new(MockBackend::with_dims(1280, 720));
        let sink = Arc::new(MockSink::default());
        let mgr = Arc::new(ScreenCaptureManager::new(Arc::clone(&backend), Arc::clone(&sink)));

        // Simulate an in-progress start_capture holding op_lock with an active capture ID.
        let op_guard = mgr.op_lock.lock().unwrap();
        *mgr.active_capture_id.lock().unwrap() = Some("cap-in-flight".to_owned());

        // Calling force_stop_without_op_lock MUST NOT block on op_lock.
        assert!(mgr.force_stop_without_op_lock());
        assert_eq!(mgr.active_capture_id(), None);
        assert_eq!(backend.recorded(), vec!["stop:*".to_owned()]);
        drop(op_guard);
    }

    #[test]
    fn pip_title_resolver_preserves_remote_screen_viewing_semantics_when_camera_or_mic_opens() {
        fn make_state(
            title: &str,
            main_source: &str,
            thumb_source: &str,
            has_thumb: bool,
            screen_on: bool,
            camera_on: bool,
            peer_initial: Option<&str>,
        ) -> DirectMediaPipSyncState {
            DirectMediaPipSyncState {
                visible: true,
                title: title.into(),
                placeholder: String::new(),
                dock_label: String::new(),
                stop_label: String::new(),
                quality: "good".into(),
                main_source: main_source.into(),
                thumb_source: thumb_source.into(),
                screen_on,
                mic_on: false,
                camera_on,
                can_fullscreen: true,
                has_thumb,
                main_mirrored: false,
                thumb_mirrored: false,
                main_swappable: false,
                thumb_swappable: has_thumb,
                epoch: None,
                minimized: None,
                scope: None,
                muted_speech_hint: None,
                peer_initial: peer_initial.map(str::to_owned),
                connection_state: None,
                connection_error: None,
            }
        }

        let mut resolver = PipTitleResolver::default();
        assert_eq!(
            resolver.resolve(&make_state(
                "正在查看娃弟的屏幕",
                "remote-screen",
                "",
                false,
                false,
                false,
                Some("娃"),
            )),
            "正在查看娃弟的屏幕"
        );
        // 打开本地摄像头后，wao-web 上报 "摄像头已开启" 时不得丢弃看屏语义
        assert_eq!(
            resolver.resolve(&make_state(
                "摄像头已开启",
                "remote-screen",
                "local-camera",
                true,
                false,
                true,
                Some("娃"),
            )),
            "正在查看娃弟的屏幕 · 摄像头已开启"
        );
        // 互换主副画面后 remote-screen 在 thumb 槽仍保留看屏语义
        assert_eq!(
            resolver.resolve(&make_state(
                "摄像头已开启",
                "local-camera",
                "remote-screen",
                true,
                false,
                true,
                Some("娃"),
            )),
            "正在查看娃弟的屏幕 · 摄像头已开启"
        );
        // 打开麦克风同样组合保留
        assert_eq!(
            resolver.resolve(&make_state(
                "麦克风已开启",
                "remote-screen",
                "",
                false,
                false,
                false,
                Some("娃"),
            )),
            "正在查看娃弟的屏幕 · 麦克风已开启"
        );
        // 已包含屏幕语义时不重复拼接
        assert_eq!(
            resolver.resolve(&make_state(
                "正在查看娃弟的屏幕 · 摄像头已开启",
                "remote-screen",
                "local-camera",
                true,
                false,
                true,
                Some("娃"),
            )),
            "正在查看娃弟的屏幕 · 摄像头已开启"
        );
        // 对端停止共享屏幕后恢复正常标题
        assert_eq!(
            resolver.resolve(&make_state(
                "摄像头已开启",
                "local-camera",
                "",
                false,
                false,
                true,
                Some("娃"),
            )),
            "摄像头已开启"
        );
        // 切换对端（peerInitial 变更）后不得串用上一位成员名称
        assert_eq!(
            resolver.resolve(&make_state(
                "摄像头已开启",
                "remote-screen",
                "local-camera",
                true,
                false,
                true,
                Some("林"),
            )),
            "正在查看对方屏幕 · 摄像头已开启"
        );

        // 全新会话直进看屏 + 开摄像头（无历史标题）兜底为 "正在查看对方屏幕 · 摄像头已开启"
        let mut fresh = PipTitleResolver::default();
        assert_eq!(
            fresh.resolve(&make_state(
                "摄像头已开启",
                "remote-screen",
                "local-camera",
                true,
                false,
                true,
                Some("陈"),
            )),
            "正在查看对方屏幕 · 摄像头已开启"
        );
    }

    #[test]
    fn pip_connection_state_error_and_retry_action_contract() {
        assert!(is_valid_pip_action("retry"));

        // 旧载荷不含 connectionState/connectionError 时反序列化为 None，再序列化不输出字段
        let legacy_json = r#"{ "visible": true, "title": "通话中" }"#;
        let legacy: DirectMediaPipSyncState = serde_json::from_str(legacy_json).unwrap();
        assert!(validate_pip_sync_state(&legacy).is_ok());
        assert_eq!(legacy.connection_state, None);
        assert_eq!(legacy.connection_error, None);
        let reserialized = serde_json::to_string(&legacy).unwrap();
        assert!(!reserialized.contains("connectionState"));
        assert!(!reserialized.contains("connectionError"));

        for valid_state in [
            "idle",
            "waiting-peer",
            "signaling",
            "ice",
            "connecting",
            "connected",
            "reconnecting",
            "disconnected",
            "nat-failed",
            "failed",
            "",
        ] {
            let mut state = legacy.clone();
            state.connection_state = Some(valid_state.into());
            assert!(
                validate_pip_sync_state(&state).is_ok(),
                "expected connection_state {valid_state:?} to be valid"
            );
        }

        let mut bad_state = legacy.clone();
        bad_state.connection_state = Some("unknown-phase".into());
        assert!(validate_pip_sync_state(&bad_state).is_err());

        let mut oversized_err = legacy.clone();
        oversized_err.connection_error = Some("x".repeat(MAX_PIP_ERROR_LEN + 1));
        assert!(validate_pip_sync_state(&oversized_err).is_err());

        let mut ok_err = legacy;
        ok_err.connection_state = Some("nat-failed".into());
        ok_err.connection_error = Some("NAT 穿透失败：TURN 中继未配置".into());
        assert!(validate_pip_sync_state(&ok_err).is_ok());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn native_pip_thumb_hint_bounds_and_failure_state_helpers() {
        #[repr(C)]
        #[derive(Debug, Clone, Copy)]
        struct FfiPoint {
            x: f64,
            y: f64,
        }
        #[repr(C)]
        #[derive(Debug, Clone, Copy)]
        struct FfiSize {
            width: f64,
            height: f64,
        }
        #[repr(C)]
        #[derive(Debug, Clone, Copy)]
        struct FfiRect {
            origin: FfiPoint,
            size: FfiSize,
        }
        assert_eq!(std::mem::size_of::<FfiRect>(), 32);

        extern "C" {
            fn wao_dm_pip_compute_thumb_hint_frame(
                canvas_size: FfiSize,
                thumb_frame: FfiRect,
                hint_size: FfiSize,
                reserved_top_height: f64,
            ) -> FfiRect;
            fn wao_dm_pip_is_failure_state(
                connection_state: *const libc::c_char,
                connection_error: *const libc::c_char,
            ) -> libc::c_int;
        }

        fn overlaps(a: FfiRect, b: FfiRect) -> bool {
            a.origin.x < b.origin.x + b.size.width
                && a.origin.x + a.size.width > b.origin.x
                && a.origin.y < b.origin.y + b.size.height
                && a.origin.y + a.size.height > b.origin.y
        }

        let hint = FfiSize {
            width: 98.0,
            height: 22.0,
        };
        for (canvas_w, canvas_h, reserved_top) in [
            (304.0_f64, 171.0_f64, 0.0_f64),
            (304.0_f64, 171.0_f64, 42.0_f64),
            (304.0_f64, 171.0_f64, 92.0_f64),
            (424.0_f64, 239.0_f64, 36.0_f64),
            (624.0_f64, 351.0_f64, 68.0_f64),
        ] {
            let thumb_w = (canvas_w * 0.28).round().clamp(88.0, 124.0);
            let thumb_h = (thumb_w * 9.0 / 16.0).round();
            let thumb = FfiRect {
                origin: FfiPoint {
                    x: canvas_w - thumb_w - 10.0,
                    y: 10.0,
                },
                size: FfiSize {
                    width: thumb_w,
                    height: thumb_h,
                },
            };
            let got = unsafe {
                wao_dm_pip_compute_thumb_hint_frame(
                    FfiSize {
                        width: canvas_w,
                        height: canvas_h,
                    },
                    thumb,
                    hint,
                    reserved_top,
                )
            };
            assert!(got.origin.x >= 8.0, "left clipped: {got:?}");
            assert!(
                got.origin.x + got.size.width <= canvas_w - 8.0,
                "right clipped for {canvas_w}: {got:?}"
            );
            assert!(got.origin.y >= 8.0, "bottom clipped: {got:?}");
            assert!(
                got.origin.y + got.size.height <= canvas_h - 8.0,
                "top clipped for {canvas_h}: {got:?}"
            );
            assert!(
                !overlaps(got, thumb),
                "hint {got:?} must not overlap thumb {thumb:?}"
            );
        }

        unsafe {
            assert_eq!(wao_dm_pip_is_failure_state(std::ptr::null(), std::ptr::null()), 0);
            let empty = std::ffi::CString::new("").unwrap();
            let connected = std::ffi::CString::new("connected").unwrap();
            let reconnecting = std::ffi::CString::new("reconnecting").unwrap();
            let failed = std::ffi::CString::new("failed").unwrap();
            let nat_failed = std::ffi::CString::new("nat-failed").unwrap();
            let disconnected = std::ffi::CString::new("disconnected").unwrap();
            let err_msg = std::ffi::CString::new("TURN 未配置").unwrap();

            assert_eq!(wao_dm_pip_is_failure_state(empty.as_ptr(), empty.as_ptr()), 0);
            assert_eq!(wao_dm_pip_is_failure_state(connected.as_ptr(), empty.as_ptr()), 0);
            assert_eq!(wao_dm_pip_is_failure_state(reconnecting.as_ptr(), empty.as_ptr()), 0);
            assert_eq!(wao_dm_pip_is_failure_state(failed.as_ptr(), empty.as_ptr()), 1);
            assert_eq!(wao_dm_pip_is_failure_state(nat_failed.as_ptr(), empty.as_ptr()), 1);
            assert_eq!(wao_dm_pip_is_failure_state(disconnected.as_ptr(), empty.as_ptr()), 1);
            assert_eq!(wao_dm_pip_is_failure_state(connected.as_ptr(), err_msg.as_ptr()), 1);
            assert_eq!(wao_dm_pip_is_failure_state(std::ptr::null(), err_msg.as_ptr()), 1);
        }
    }

    #[test]
    fn require_logged_in_session_rejects_logged_out_state() {
        let logged_out = super::super::State::default();
        let err = require_logged_in_session(&logged_out).unwrap_err();
        assert!(err.contains("登录"));
    }
}
