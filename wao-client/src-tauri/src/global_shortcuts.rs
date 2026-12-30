use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::RwLock;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub(super) enum QuickOpenModule {
    #[serde(rename = "todo")]
    Todo,
    #[serde(rename = "drawing")]
    Drawing,
    #[serde(rename = "toggle-chat")]
    Chat,
    #[serde(rename = "note")]
    Note,
    #[serde(rename = "vault")]
    Vault,
    #[serde(rename = "calendar")]
    Calendar,
    #[serde(rename = "lookup")]
    Lookup,
    #[serde(rename = "home")]
    Home,
    #[serde(rename = "reading")]
    Reading,
    #[serde(rename = "weread_boss_hide")]
    WeReadBossHide,
}

impl QuickOpenModule {
    pub(super) const ALL: [QuickOpenModule; 10] = [
        Self::Todo,
        Self::Drawing,
        Self::Chat,
        Self::Note,
        Self::Vault,
        Self::Calendar,
        Self::Lookup,
        Self::Home,
        Self::Reading,
        Self::WeReadBossHide,
    ];

    pub(super) fn as_id(self) -> &'static str {
        match self {
            Self::Todo => "todo",
            Self::Drawing => "drawing",
            Self::Chat => "toggle-chat",
            Self::Note => "note",
            Self::Vault => "vault",
            Self::Calendar => "calendar",
            Self::Lookup => "lookup",
            Self::Home => "home",
            Self::Reading => "reading",
            Self::WeReadBossHide => "weread_boss_hide",
        }
    }

    pub(super) fn from_id(id: &str) -> Option<Self> {
        match id {
            "todo" => Some(Self::Todo),
            "drawing" | "drawings" => Some(Self::Drawing),
            "toggle-chat" | "communication" => Some(Self::Chat),
            "note" | "notes" => Some(Self::Note),
            "vault" => Some(Self::Vault),
            "calendar" => Some(Self::Calendar),
            "lookup" => Some(Self::Lookup),
            "home" => Some(Self::Home),
            "reading" => Some(Self::Reading),
            "weread_boss_hide" | "weread-boss-hide" => Some(Self::WeReadBossHide),
            _ => None,
        }
    }

    pub(super) fn from_route(module: Option<&str>, path: Option<&str>) -> Option<Self> {
        let clean_path = path
            .map(str::trim)
            .filter(|p| !p.is_empty())
            .map(|raw| {
                let without_qs = raw.split(['?', '#']).next().unwrap_or("");
                if without_qs == "/" {
                    "/"
                } else {
                    without_qs.trim_end_matches('/')
                }
            });
        if let Some(m) = module.map(str::trim).filter(|m| !m.is_empty()) {
            if let Some(found) = Self::from_id(m) {
                return Some(found);
            }
            // Reading Studio (/reading) is mounted under route.meta.module = "knowledge".
            if m == "knowledge"
                && clean_path
                    .is_some_and(|p| p == "/reading" || p.starts_with("/reading/"))
            {
                return Some(Self::Reading);
            }
            // Explicit non-quick-open route modules (e.g. "knowledge" non-reading, "settings")
            // must not fall back to path heuristics.
            return None;
        }
        let clean = clean_path?;
        match clean {
            "/" => Some(Self::Home),
            "/reading" => Some(Self::Reading),
            p if p.starts_with("/reading/") => Some(Self::Reading),
            "/todo" => Some(Self::Todo),
            "/drawings" => Some(Self::Drawing),
            "/communication" => Some(Self::Chat),
            p if p.starts_with("/communication/") => Some(Self::Chat),
            "/notes" => Some(Self::Note),
            "/vault" => Some(Self::Vault),
            "/calendar" => Some(Self::Calendar),
            "/lookup" => Some(Self::Lookup),
            _ => None,
        }
    }

    pub(super) fn label(self) -> &'static str {
        match self {
            Self::Todo => "任务（待办）",
            Self::Drawing => "画板（草图）",
            Self::Chat => "聊天",
            Self::Note => "小记输入框",
            Self::Vault => "密码本",
            Self::Calendar => "日程（日历）",
            Self::Lookup => "查词",
            Self::Home => "快速打开 WAO 首页",
            Self::Reading => "快速进入阅读状态",
            Self::WeReadBossHide => "微信读书老板键",
        }
    }

    pub(super) fn default_shortcut(self) -> &'static str {
        match self {
            Self::Todo => "CommandOrControl+Shift+T",
            Self::Drawing => "CommandOrControl+Shift+H",
            Self::Chat => "CommandOrControl+Shift+L",
            Self::Note => "CommandOrControl+Shift+J",
            Self::Vault => "CommandOrControl+Shift+M",
            Self::Calendar => "CommandOrControl+Shift+R",
            Self::Lookup => "CommandOrControl+Shift+C",
            Self::Home => "CommandOrControl+Shift+1",
            Self::Reading => "CommandOrControl+Shift+2",
            Self::WeReadBossHide => DEFAULT_WEREAD_BOSS_HIDE_SHORTCUT,
        }
    }

    pub(super) fn default_floating(self) -> bool {
        matches!(self, Self::Note | Self::Lookup)
    }

    pub(super) fn supports_floating(self) -> bool {
        !matches!(self, Self::Home | Self::Reading | Self::WeReadBossHide)
    }
}

pub(super) const DEFAULT_WEREAD_BOSS_HIDE_SHORTCUT: &str = "CommandOrControl+Shift+B";
pub(super) const DEFAULT_CHAT_LATEST_SHORTCUT: &str = "CommandOrControl+0";

/// In-app-only shortcuts that are NEVER registered with the OS global shortcut daemon.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct InAppShortcutConfig {
    pub(super) chat_latest: String,
}

impl Default for InAppShortcutConfig {
    fn default() -> Self {
        Self {
            chat_latest: DEFAULT_CHAT_LATEST_SHORTCUT.to_owned(),
        }
    }
}

impl InAppShortcutConfig {
    pub(super) fn to_json_string(&self) -> String {
        serde_json::json!({
            "chat_latest": self.chat_latest,
        })
        .to_string()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct QuickOpenEntry {
    pub(super) shortcut: String,
    pub(super) floating: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct QuickOpenShortcutConfig {
    entries: BTreeMap<QuickOpenModule, QuickOpenEntry>,
}

impl Default for QuickOpenShortcutConfig {
    fn default() -> Self {
        let mut entries = BTreeMap::new();
        for module in QuickOpenModule::ALL {
            entries.insert(
                module,
                QuickOpenEntry {
                    shortcut: module.default_shortcut().to_owned(),
                    floating: module.default_floating(),
                },
            );
        }
        Self { entries }
    }
}

impl QuickOpenShortcutConfig {
    pub(super) fn get(&self, module: QuickOpenModule) -> &QuickOpenEntry {
        self.entries
            .get(&module)
            .expect("QuickOpenShortcutConfig always contains all quick-open modules")
    }

    pub(super) fn is_floating(&self, module: QuickOpenModule) -> bool {
        module.supports_floating() && self.get(module).floating
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(super) struct MainWindowSnapshot {
    pub(super) app_active: bool,
    pub(super) visible: bool,
    pub(super) minimized: bool,
    pub(super) key_window: bool,
    pub(super) full_screen: bool,
    pub(super) has_attached_sheet: bool,
    pub(super) on_active_space: bool,
}

impl MainWindowSnapshot {
    #[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
    pub(super) fn from_focus_bits(bits: i32) -> Self {
        Self {
            app_active: (bits & (1 << 0)) != 0,
            visible: (bits & (1 << 1)) != 0,
            minimized: (bits & (1 << 2)) != 0,
            key_window: (bits & (1 << 3)) != 0,
            full_screen: (bits & (1 << 4)) != 0,
            has_attached_sheet: (bits & (1 << 5)) != 0,
            on_active_space: (bits & (1 << 6)) != 0,
        }
    }

    pub(super) fn is_foreground_focused(self) -> bool {
        self.app_active
            && self.visible
            && !self.minimized
            && self.key_window
            && self.on_active_space
            && !self.has_attached_sheet
    }
}

#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
pub(super) fn format_quick_main_toggle_diag(
    target: QuickOpenModule,
    active_module: Option<QuickOpenModule>,
    settings_dialog_open: bool,
    bits: i32,
    query_failed: bool,
    snapshot: MainWindowSnapshot,
    decision: &str,
) -> String {
    format!(
        "[wao-quick-toggle] target={} active={} settings_open={} bits=0x{:02x} query_failed={} snapshot=(active={},vis={},mini={},key={},fs={},sheet={},space={}) decision={}",
        target.as_id(),
        active_module.map_or("none", QuickOpenModule::as_id),
        settings_dialog_open,
        bits,
        query_failed,
        snapshot.app_active,
        snapshot.visible,
        snapshot.minimized,
        snapshot.key_window,
        snapshot.full_screen,
        snapshot.has_attached_sheet,
        snapshot.on_active_space,
        decision,
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum MainWindowToggleAction {
    /// Show/unminimize/focus main window and navigate to the target module.
    ShowAndNavigate,
    /// Hide the main window and restore focus to the previous macOS app.
    /// `hide_main_only` is true when other visible floating windows or pinned screenshots exist.
    Hide {
        hide_main_only: bool,
        full_screen: bool,
    },
    /// Suppressed (e.g. shortcut recording active).
    Ignore,
}

#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
pub(super) fn resolve_active_main_module(
    explicit_module: Option<&str>,
    explicit_path: Option<&str>,
    tracked: Option<QuickOpenModule>,
) -> Option<QuickOpenModule> {
    let has_module = explicit_module.is_some_and(|m| !m.trim().is_empty());
    let has_path = explicit_path.is_some_and(|p| !p.trim().is_empty());
    if has_module || has_path {
        QuickOpenModule::from_route(explicit_module, explicit_path)
    } else {
        tracked
    }
}

pub(super) fn decide_main_window_toggle(
    target: QuickOpenModule,
    active_module: Option<QuickOpenModule>,
    window: MainWindowSnapshot,
    has_other_visible_windows: bool,
    recording_paused: bool,
    settings_dialog_open: bool,
    allow_toggle_hide: bool,
) -> MainWindowToggleAction {
    if recording_paused {
        return MainWindowToggleAction::Ignore;
    }
    if allow_toggle_hide
        && window.is_foreground_focused()
        && !settings_dialog_open
        && active_module == Some(target)
    {
        MainWindowToggleAction::Hide {
            hide_main_only: has_other_visible_windows,
            full_screen: window.full_screen,
        }
    } else {
        MainWindowToggleAction::ShowAndNavigate
    }
}

#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum FloatingWindowToggleAction {
    ShowAndFocus,
    Hide,
    Ignore,
}

#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
pub(super) fn decide_floating_window_toggle(
    window: MainWindowSnapshot,
    recording_paused: bool,
    allow_toggle_hide: bool,
) -> FloatingWindowToggleAction {
    if recording_paused {
        return FloatingWindowToggleAction::Ignore;
    }
    if allow_toggle_hide && window.is_foreground_focused() {
        FloatingWindowToggleAction::Hide
    } else {
        FloatingWindowToggleAction::ShowAndFocus
    }
}

#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum ChatSurface {
    MainWindow,
    DetachedWindow,
}

#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct ChatToggleContext {
    pub(super) prefer_floating: bool,
    pub(super) recording_paused: bool,
    pub(super) allow_toggle_hide: bool,
    pub(super) main_window: MainWindowSnapshot,
    pub(super) main_active_module: Option<QuickOpenModule>,
    pub(super) main_settings_open: bool,
    pub(super) main_has_other_visible_windows: bool,
    pub(super) detached_alive: bool,
    pub(super) detached_frontmost: bool,
    pub(super) can_open_detached: bool,
    pub(super) last_hidden_surface: Option<ChatSurface>,
}

#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum ChatToggleAction {
    Ignore,
    ToggleFrontmostDetached,
    HideMainWindow {
        hide_main_only: bool,
        full_screen: bool,
    },
    ShowDetachedWindow {
        floating: Option<bool>,
    },
    ShowMainWindow,
}

#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
pub(super) fn decide_chat_shortcut_toggle(ctx: ChatToggleContext) -> ChatToggleAction {
    if ctx.recording_paused {
        return ChatToggleAction::Ignore;
    }
    if ctx.allow_toggle_hide && ctx.detached_alive && ctx.detached_frontmost {
        return ChatToggleAction::ToggleFrontmostDetached;
    }
    if ctx.allow_toggle_hide
        && ctx.main_window.is_foreground_focused()
        && !ctx.main_settings_open
        && ctx.main_active_module == Some(QuickOpenModule::Chat)
    {
        return ChatToggleAction::HideMainWindow {
            hide_main_only: ctx.main_has_other_visible_windows,
            full_screen: ctx.main_window.full_screen,
        };
    }
    match ctx.last_hidden_surface {
        Some(ChatSurface::MainWindow)
            if ctx.main_active_module == Some(QuickOpenModule::Chat)
                && !ctx.main_window.is_foreground_focused() =>
        {
            return ChatToggleAction::ShowMainWindow;
        }
        Some(ChatSurface::DetachedWindow) if ctx.detached_alive => {
            return ChatToggleAction::ShowDetachedWindow {
                floating: ctx.prefer_floating.then_some(true),
            };
        }
        _ => {}
    }
    if ctx.prefer_floating && ctx.can_open_detached {
        ChatToggleAction::ShowDetachedWindow {
            floating: Some(true),
        }
    } else {
        ChatToggleAction::ShowMainWindow
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ShortcutConflictNotice {
    pub(super) module: String,
    pub(super) label: String,
    pub(super) shortcut: String,
    pub(super) display_shortcut: String,
    pub(super) reason: String,
    pub(super) suggestion: String,
    pub(super) message: String,
}

pub(super) fn format_shortcut_display(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let parts: Vec<&str> = trimmed
        .split('+')
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .collect();
    if parts.is_empty() {
        return String::new();
    }
    let mut out = Vec::with_capacity(parts.len());
    let has_shift = parts
        .iter()
        .any(|p| p.eq_ignore_ascii_case("shift"));
    for part in parts {
        let lower = part.to_ascii_lowercase();
        let token = match lower.as_str() {
            "commandorcontrol" | "cmdorctrl" | "command" | "cmd" | "super" | "meta" => {
                "⌘".to_owned()
            }
            "control" | "ctrl" => "⌃".to_owned(),
            "alt" | "option" => "⌥".to_owned(),
            "shift" => "⇧".to_owned(),
            "slash" | "/" | "?" => {
                if has_shift {
                    "?".to_owned()
                } else {
                    "/".to_owned()
                }
            }
            _ => part.to_ascii_uppercase(),
        };
        out.push(token);
    }
    out.join(" ")
}

#[cfg_attr(not(test), allow(dead_code))]
pub(super) fn build_os_conflict_notice(
    module: QuickOpenModule,
    shortcut: &str,
    raw_error: &str,
) -> ShortcutConflictNotice {
    let display = format_shortcut_display(shortcut);
    let key_tag = if display.is_empty() {
        shortcut.trim().to_owned()
    } else {
        display.clone()
    };
    let lower_err = raw_error.to_ascii_lowercase();
    let is_invalid = lower_err.contains("invalid")
        || lower_err.contains("parse")
        || raw_error.contains("格式");
    let is_occupied = !is_invalid
        && (lower_err.contains("already")
            || lower_err.contains("occupied")
            || lower_err.contains("in use")
            || lower_err.contains("busy")
            || lower_err.contains("hotkey")
            || lower_err.contains("conflict")
            || raw_error.contains("占用")
            || raw_error.contains("冲突")
            || raw_error.contains("已注册"));

    let (reason, suggestion) = if is_invalid {
        (
            "快捷键组合格式无效或不受系统支持".to_owned(),
            "请改用包含 ⌘ / ⌥ / ⌃ 的组合键，或点击「恢复全部默认快捷键」".to_owned(),
        )
    } else if is_occupied {
        (
            "该快捷键已被系统或其他应用占用".to_owned(),
            "请退出占用该快捷键的应用后重试、在设置中更换其他组合键，或点击「恢复全部默认快捷键」"
                .to_owned(),
        )
    } else {
        let detail = raw_error.trim();
        let reason = if detail.is_empty() {
            "系统全局快捷键注册失败，可能与系统或其他应用冲突".to_owned()
        } else {
            format!("系统全局快捷键注册失败（{detail}）")
        };
        (
            reason,
            "请检查是否与其他应用快捷键冲突，更换组合键或点击「恢复全部默认快捷键」".to_owned(),
        )
    };

    let message = if key_tag.is_empty() {
        format!("「{}」快捷键冲突：{}。建议：{}", module.label(), reason, suggestion)
    } else {
        format!(
            "「{}」快捷键（{key_tag}）注册冲突：{}。建议：{}",
            module.label(),
            reason,
            suggestion
        )
    };

    ShortcutConflictNotice {
        module: module.as_id().to_owned(),
        label: module.label().to_owned(),
        shortcut: shortcut.trim().to_owned(),
        display_shortcut: display,
        reason,
        suggestion,
        message,
    }
}

#[cfg_attr(not(test), allow(dead_code))]
pub(super) fn build_duplicate_conflict_notice(
    module: QuickOpenModule,
    other_label: &str,
    shortcut: &str,
) -> ShortcutConflictNotice {
    let display = format_shortcut_display(shortcut);
    let key_tag = if display.is_empty() {
        shortcut.trim().to_owned()
    } else {
        display.clone()
    };
    let reason = format!("与「{other_label}」使用了相同的快捷键");
    let suggestion =
        "请为其中一项更换其他组合键，或点击「恢复全部默认快捷键」".to_owned();
    let message = if key_tag.is_empty() {
        format!("「{}」快捷键冲突：{}。建议：{}", module.label(), reason, suggestion)
    } else {
        format!(
            "「{}」快捷键（{key_tag}）冲突：{}。建议：{}",
            module.label(),
            reason,
            suggestion
        )
    };
    ShortcutConflictNotice {
        module: module.as_id().to_owned(),
        label: module.label().to_owned(),
        shortcut: shortcut.trim().to_owned(),
        display_shortcut: display,
        reason,
        suggestion,
        message,
    }
}

pub(super) struct GlobalShortcutState {
    config: RwLock<QuickOpenShortcutConfig>,
    in_app: RwLock<InAppShortcutConfig>,
    active_main_module: RwLock<Option<QuickOpenModule>>,
    last_hidden_chat_surface: RwLock<Option<ChatSurface>>,
    conflicts: RwLock<BTreeMap<QuickOpenModule, ShortcutConflictNotice>>,
    recording_paused: AtomicBool,
}

impl Default for GlobalShortcutState {
    fn default() -> Self {
        Self {
            config: RwLock::new(QuickOpenShortcutConfig::default()),
            in_app: RwLock::new(InAppShortcutConfig::default()),
            active_main_module: RwLock::new(None),
            last_hidden_chat_surface: RwLock::new(None),
            conflicts: RwLock::new(BTreeMap::new()),
            recording_paused: AtomicBool::new(false),
        }
    }
}

impl GlobalShortcutState {
    pub(super) fn snapshot(&self) -> QuickOpenShortcutConfig {
        self.config
            .read()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }

    pub(super) fn in_app_snapshot(&self) -> InAppShortcutConfig {
        self.in_app
            .read()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }

    pub(super) fn update_in_app_from_value(
        &self,
        value: &Value,
    ) -> std::result::Result<InAppShortcutConfig, String> {
        let current = self.in_app_snapshot();
        let parsed = parse_in_app_shortcuts_config(value, &current)?;
        if let Ok(mut guard) = self.in_app.write() {
            *guard = parsed.clone();
        }
        Ok(parsed)
    }

    pub(super) fn update_from_value(&self, value: &Value) -> std::result::Result<(), String> {
        let parsed = parse_quick_open_config(value)?;
        let maybe_in_app = value
            .get("inApp")
            .or_else(|| value.get("in_app"))
            .map(|v| parse_in_app_shortcuts_config(v, &self.in_app_snapshot()))
            .transpose()?;
        let mut chat_floating_changed = false;
        if let Ok(mut guard) = self.config.write() {
            chat_floating_changed =
                guard.is_floating(QuickOpenModule::Chat) != parsed.is_floating(QuickOpenModule::Chat);
            *guard = parsed;
        }
        if let Some(in_app) = maybe_in_app {
            if let Ok(mut guard) = self.in_app.write() {
                *guard = in_app;
            }
        }
        if chat_floating_changed {
            self.set_last_hidden_chat_surface(None);
        }
        self.clear_conflicts();
        Ok(())
    }

    pub(super) fn clear_conflicts(&self) {
        if let Ok(mut guard) = self.conflicts.write() {
            guard.clear();
        }
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub(super) fn set_conflicts(&self, conflicts: BTreeMap<QuickOpenModule, ShortcutConflictNotice>) {
        if let Ok(mut guard) = self.conflicts.write() {
            *guard = conflicts;
        }
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub(super) fn conflicts_snapshot(&self) -> Vec<ShortcutConflictNotice> {
        self.conflicts
            .read()
            .map(|guard| guard.values().cloned().collect())
            .unwrap_or_default()
    }

    /// One-click reset to defaults: restores all quick-open & in-app bindings,
    /// clears stale conflict notices, resets recording pause, and clears transient chat surface state
    /// so shortcuts can never remain stuck in an invalid or paused state.
    pub(super) fn reset_to_defaults(&self) -> (QuickOpenShortcutConfig, InAppShortcutConfig) {
        let default_config = QuickOpenShortcutConfig::default();
        let default_in_app = InAppShortcutConfig::default();
        if let Ok(mut guard) = self.config.write() {
            *guard = default_config.clone();
        }
        if let Ok(mut guard) = self.in_app.write() {
            *guard = default_in_app.clone();
        }
        self.set_last_hidden_chat_surface(None);
        self.set_recording_paused(false);
        self.clear_conflicts();
        (default_config, default_in_app)
    }

    pub(super) fn active_main_module(&self) -> Option<QuickOpenModule> {
        self.active_main_module
            .read()
            .ok()
            .and_then(|guard| *guard)
    }

    pub(super) fn set_active_main_module(&self, module: Option<QuickOpenModule>) {
        if let Ok(mut guard) = self.active_main_module.write() {
            *guard = module;
        }
        if module != Some(QuickOpenModule::Chat) {
            if let Ok(mut hidden) = self.last_hidden_chat_surface.write() {
                if *hidden == Some(ChatSurface::MainWindow) {
                    *hidden = None;
                }
            }
        }
    }

    #[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
    pub(super) fn last_hidden_chat_surface(&self) -> Option<ChatSurface> {
        self.last_hidden_chat_surface
            .read()
            .ok()
            .and_then(|guard| *guard)
    }

    #[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
    pub(super) fn set_last_hidden_chat_surface(&self, surface: Option<ChatSurface>) {
        if let Ok(mut guard) = self.last_hidden_chat_surface.write() {
            *guard = surface;
        }
    }

    pub(super) fn is_recording_paused(&self) -> bool {
        self.recording_paused.load(Ordering::SeqCst)
    }

    pub(super) fn set_recording_paused(&self, paused: bool) {
        self.recording_paused.store(paused, Ordering::SeqCst);
    }
}

pub(super) fn canonical_binding_id(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let mut parts: Vec<String> = trimmed
        .split('+')
        .map(|part| part.trim().to_ascii_lowercase())
        .filter(|part| !part.is_empty())
        .collect();
    if parts.is_empty() {
        return String::new();
    }
    let last = parts.pop().unwrap_or_default();
    let code = match last.as_str() {
        "/" | "?" | "slash" => "slash".to_owned(),
        other => other.to_owned(),
    };
    let mut mods: Vec<&str> = Vec::new();
    for part in &parts {
        let normalized = match part.as_str() {
            "cmd" | "command" | "commandorcontrol" | "cmdorctrl" | "super" | "meta" => "cmd",
            "control" | "ctrl" => "ctrl",
            "alt" | "option" => "alt",
            "shift" => "shift",
            other => other,
        };
        if !mods.contains(&normalized) {
            mods.push(normalized);
        }
    }
    mods.sort_unstable();
    let mut out: Vec<String> = mods.into_iter().map(str::to_owned).collect();
    out.push(code);
    out.join("+")
}

pub(super) fn validate_accelerator(raw: &str) -> std::result::Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    let mut parts: Vec<&str> = trimmed
        .split('+')
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .collect();
    if parts.is_empty() {
        return Ok(String::new());
    }
    let raw_key = parts.pop().unwrap_or_default();
    if raw_key.eq_ignore_ascii_case("comma") {
        return Err("⌘ , 保留用于打开 WAO 设置，请选择其他组合键".into());
    }
    let canonical_key = if raw_key.len() == 1 && raw_key.as_bytes()[0].is_ascii_alphanumeric() {
        raw_key.to_ascii_uppercase()
    } else if matches!(raw_key.to_ascii_lowercase().as_str(), "slash" | "/" | "?") {
        "Slash".to_owned()
    } else if let Some(rest) = raw_key
        .strip_prefix('F')
        .or_else(|| raw_key.strip_prefix('f'))
    {
        match rest.parse::<u8>() {
            Ok(num) if (1..=20).contains(&num) => format!("F{num}"),
            _ => return Err("主键格式无效，请使用字母、数字、/ 或功能键".into()),
        }
    } else {
        return Err("主键格式无效，请使用字母、数字、/ 或功能键".into());
    };

    if parts.is_empty() {
        return Err("必须包含 ⌘ / ⌥ / ⌃ 修饰键，禁止单键误触".into());
    }

    let mut has_cmd = false;
    let mut has_ctrl = false;
    let mut has_alt = false;
    let mut has_shift = false;
    for part in parts {
        match part.to_ascii_lowercase().as_str() {
            "commandorcontrol" | "cmdorctrl" | "command" | "cmd" | "super" | "meta" => {
                has_cmd = true
            }
            "control" | "ctrl" => has_ctrl = true,
            "alt" | "option" => has_alt = true,
            "shift" => has_shift = true,
            _ => return Err(format!("不支持的修饰键：{part}")),
        }
    }

    if !(has_cmd || has_ctrl || has_alt) {
        return Err("必须包含 ⌘ / ⌥ / ⌃ 修饰键，禁止仅使用 Shift 组合".into());
    }

    let mut ordered = Vec::new();
    if has_cmd {
        ordered.push("CommandOrControl");
    }
    if has_ctrl {
        ordered.push("Control");
    }
    if has_alt {
        ordered.push("Alt");
    }
    if has_shift {
        ordered.push("Shift");
    }
    ordered.push(&canonical_key);
    Ok(ordered.join("+"))
}

pub(super) fn parse_in_app_shortcuts_config(
    value: &Value,
    fallback: &InAppShortcutConfig,
) -> std::result::Result<InAppShortcutConfig, String> {
    let container = value
        .get("inApp")
        .or_else(|| value.get("in_app"))
        .or_else(|| value.get("items"))
        .unwrap_or(value);
    let mut next = fallback.clone();
    if let Some(obj) = container.as_object() {
        let raw = obj
            .get("chat_latest")
            .or_else(|| obj.get("chatLatest"))
            .or_else(|| obj.get("chat-latest"));
        if let Some(raw_val) = raw {
            if let Some(shortcut_str) = raw_val
                .as_str()
                .or_else(|| raw_val.get("shortcut").and_then(Value::as_str))
            {
                next.chat_latest = validate_accelerator(shortcut_str)?;
            } else {
                return Err("聊天滚动到最新消息快捷键格式无效".into());
            }
        }
    }
    Ok(next)
}

pub(super) fn parse_quick_open_config(
    value: &Value,
) -> std::result::Result<QuickOpenShortcutConfig, String> {
    let mut config = QuickOpenShortcutConfig::default();
    let Some(items) = value.get("items").and_then(Value::as_object) else {
        return Ok(config);
    };
    let mut seen: HashMap<String, QuickOpenModule> = HashMap::new();
    let mut explicit: HashSet<QuickOpenModule> = HashSet::new();

    // First pass: validate explicitly supplied entries so backward-compatible payloads
    // omitting newer modules (e.g. home/reading) never conflict with user-chosen keys.
    for module in QuickOpenModule::ALL {
        let Some(raw_entry) = items.get(module.as_id()).and_then(Value::as_object) else {
            continue;
        };
        explicit.insert(module);
        let mut entry = config.get(module).clone();
        if let Some(raw_shortcut) = raw_entry.get("shortcut").and_then(Value::as_str) {
            entry.shortcut = validate_accelerator(raw_shortcut)?;
        }
        if let Some(floating) = raw_entry.get("floating").and_then(Value::as_bool) {
            entry.floating = module.supports_floating() && floating;
        }
        let bind = canonical_binding_id(&entry.shortcut);
        if !bind.is_empty() {
            if let Some(existing) = seen.insert(bind, module) {
                return Err(format!(
                    "「{}」与「{}」使用了相同的快捷键",
                    existing.label(),
                    module.label()
                ));
            }
        }
        config.entries.insert(module, entry);
    }

    // Second pass: fill omitted modules with defaults unless occupied by an explicit entry.
    for module in QuickOpenModule::ALL {
        if explicit.contains(&module) {
            continue;
        }
        let mut entry = config.get(module).clone();
        entry.floating = module.supports_floating() && entry.floating;
        let bind = canonical_binding_id(&entry.shortcut);
        if !bind.is_empty() {
            if seen.contains_key(&bind) {
                entry.shortcut.clear();
            } else {
                seen.insert(bind, module);
            }
        }
        config.entries.insert(module, entry);
    }
    Ok(config)
}

pub(super) fn should_focus_main_window(action: &str, config: &QuickOpenShortcutConfig) -> bool {
    if let Some(module) = QuickOpenModule::from_id(action) {
        if module == QuickOpenModule::WeReadBossHide {
            return false;
        }
        return !config.is_floating(module);
    }
    true
}

#[cfg_attr(not(test), allow(dead_code))]
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum DispatchTarget {
    MainWindowRoute(&'static str),
    MainWindowNoteComposer,
    MainWindowLookup,
    MainWindowVault,
    FloatingModuleWindow(&'static str),
    FloatingDrawingWindow,
    FloatingChatWindow,
    FloatingQuickNotePanel,
    FloatingLookupWindow,
    WeReadBossHideToggle,
}

#[cfg_attr(not(test), allow(dead_code))]
pub(super) fn resolve_dispatch_target(
    module: QuickOpenModule,
    floating: bool,
    unlocked: bool,
) -> std::result::Result<DispatchTarget, &'static str> {
    if !unlocked {
        return Err("请先解锁当前工作区");
    }
    Ok(match (module, floating) {
        (QuickOpenModule::Todo, false) => DispatchTarget::MainWindowRoute("/todo"),
        (QuickOpenModule::Todo, true) => DispatchTarget::FloatingModuleWindow("todo"),
        (QuickOpenModule::Drawing, false) => DispatchTarget::MainWindowRoute("/drawings"),
        (QuickOpenModule::Drawing, true) => DispatchTarget::FloatingDrawingWindow,
        (QuickOpenModule::Chat, false) => DispatchTarget::MainWindowRoute("/communication"),
        (QuickOpenModule::Chat, true) => DispatchTarget::FloatingChatWindow,
        (QuickOpenModule::Note, false) => DispatchTarget::MainWindowNoteComposer,
        (QuickOpenModule::Note, true) => DispatchTarget::FloatingQuickNotePanel,
        (QuickOpenModule::Vault, false) => DispatchTarget::MainWindowVault,
        (QuickOpenModule::Vault, true) => DispatchTarget::FloatingModuleWindow("vault"),
        (QuickOpenModule::Calendar, false) => DispatchTarget::MainWindowRoute("/calendar"),
        (QuickOpenModule::Calendar, true) => DispatchTarget::FloatingModuleWindow("calendar"),
        (QuickOpenModule::Lookup, false) => DispatchTarget::MainWindowLookup,
        (QuickOpenModule::Lookup, true) => DispatchTarget::FloatingLookupWindow,
        (QuickOpenModule::Home, _) => DispatchTarget::MainWindowRoute("/"),
        (QuickOpenModule::Reading, _) => DispatchTarget::MainWindowRoute("/reading"),
        (QuickOpenModule::WeReadBossHide, _) => DispatchTarget::WeReadBossHideToggle,
    })
}

#[cfg_attr(not(test), allow(dead_code))]
pub(super) trait ShortcutRegistrar {
    fn unregister_all(&mut self) -> std::result::Result<(), String>;
    fn register(&mut self, accelerator: &str, module: QuickOpenModule)
        -> std::result::Result<(), String>;
}

#[cfg_attr(not(test), allow(dead_code))]
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct RegistrationReport {
    pub(super) registered: Vec<(QuickOpenModule, String)>,
    pub(super) errors: BTreeMap<QuickOpenModule, String>,
    pub(super) conflicts: BTreeMap<QuickOpenModule, ShortcutConflictNotice>,
}

/// Applies the quick-open shortcuts via the provided registrar.
/// - Detects duplicates before touching existing OS registrations.
/// - On OS-level registration failure for one key, records a structured Chinese conflict notice
///   and continues registering all other keys.
#[cfg_attr(not(test), allow(dead_code))]
pub(super) fn apply_quick_open_registration<R: ShortcutRegistrar>(
    registrar: &mut R,
    config: &QuickOpenShortcutConfig,
    extra_occupied: &[(&str, &str)],
    paused: bool,
) -> std::result::Result<RegistrationReport, String> {
    let mut owners: HashMap<String, String> = HashMap::new();
    for (label, key) in extra_occupied {
        let bind = canonical_binding_id(key);
        if !bind.is_empty() {
            owners.insert(bind, (*label).to_owned());
        }
    }
    let mut validated: Vec<(QuickOpenModule, String)> = Vec::new();
    for module in QuickOpenModule::ALL {
        let shortcut = validate_accelerator(&config.get(module).shortcut)?;
        let bind = canonical_binding_id(&shortcut);
        if !bind.is_empty() {
            if let Some(existing) = owners.insert(bind, module.label().to_owned()) {
                let notice = build_duplicate_conflict_notice(module, &existing, &shortcut);
                return Err(notice.message);
            }
        }
        validated.push((module, shortcut));
    }

    registrar.unregister_all()?;
    let mut report = RegistrationReport::default();
    if paused {
        return Ok(report);
    }

    let mut bound: HashMap<String, QuickOpenModule> = HashMap::new();
    for (module, shortcut) in validated {
        if shortcut.is_empty() {
            continue;
        }
        let bind = canonical_binding_id(&shortcut);
        if let Some(prev) = bound.insert(bind, module) {
            let notice = build_duplicate_conflict_notice(module, prev.label(), &shortcut);
            report.errors.insert(module, notice.message.clone());
            report.conflicts.insert(module, notice);
            continue;
        }
        match registrar.register(&shortcut, module) {
            Ok(()) => report.registered.push((module, shortcut)),
            Err(err) => {
                let notice = build_os_conflict_notice(module, &shortcut, &err);
                report.errors.insert(module, notice.message.clone());
                report.conflicts.insert(module, notice);
            }
        }
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[derive(Default)]
    struct MockRegistrar {
        unregister_calls: usize,
        active: Vec<(QuickOpenModule, String)>,
        fail_keys: HashSet<String>,
    }

    impl ShortcutRegistrar for MockRegistrar {
        fn unregister_all(&mut self) -> std::result::Result<(), String> {
            self.unregister_calls += 1;
            self.active.clear();
            Ok(())
        }

        fn register(
            &mut self,
            accelerator: &str,
            module: QuickOpenModule,
        ) -> std::result::Result<(), String> {
            if self.fail_keys.contains(accelerator) {
                return Err("已被其他应用占用".into());
            }
            self.active.push((module, accelerator.to_owned()));
            Ok(())
        }
    }

    #[test]
    fn default_config_matches_all_nine_modules_and_floating_flags() {
        let cfg = QuickOpenShortcutConfig::default();
        let expected = [
            (QuickOpenModule::Todo, "CommandOrControl+Shift+T", false),
            (QuickOpenModule::Drawing, "CommandOrControl+Shift+H", false),
            (QuickOpenModule::Chat, "CommandOrControl+Shift+L", false),
            (QuickOpenModule::Note, "CommandOrControl+Shift+J", true),
            (QuickOpenModule::Vault, "CommandOrControl+Shift+M", false),
            (QuickOpenModule::Calendar, "CommandOrControl+Shift+R", false),
            (QuickOpenModule::Lookup, "CommandOrControl+Shift+C", true),
            (QuickOpenModule::Home, "CommandOrControl+Shift+1", false),
            (QuickOpenModule::Reading, "CommandOrControl+Shift+2", false),
            (QuickOpenModule::WeReadBossHide, DEFAULT_WEREAD_BOSS_HIDE_SHORTCUT, false),
        ];
        for (module, shortcut, floating) in expected {
            let entry = cfg.get(module);
            assert_eq!(entry.shortcut, shortcut);
            assert_eq!(entry.floating, floating);
        }
        assert!(should_focus_main_window("todo", &cfg));
        assert!(should_focus_main_window("drawing", &cfg));
        assert!(should_focus_main_window("toggle-chat", &cfg));
        assert!(!should_focus_main_window("note", &cfg));
        assert!(should_focus_main_window("vault", &cfg));
        assert!(should_focus_main_window("calendar", &cfg));
        assert!(!should_focus_main_window("lookup", &cfg));
        assert!(should_focus_main_window("home", &cfg));
        assert!(should_focus_main_window("reading", &cfg));
        assert!(!should_focus_main_window("weread_boss_hide", &cfg));
        assert_ne!(
            canonical_binding_id(QuickOpenModule::Drawing.default_shortcut()),
            canonical_binding_id(QuickOpenModule::WeReadBossHide.default_shortcut())
        );
    }

    #[test]
    fn validates_accelerators_and_detects_conflicts() {
        assert_eq!(
            validate_accelerator("shift+cmd+t").unwrap(),
            "CommandOrControl+Shift+T"
        );
        assert_eq!(validate_accelerator("").unwrap(), "");
        assert!(validate_accelerator("T").is_err());
        assert!(validate_accelerator("9").is_err());
        assert!(validate_accelerator("Shift+T").is_err());
        assert!(validate_accelerator("CommandOrControl+Comma").is_err());

        let dup = parse_quick_open_config(&json!({
            "items": {
                "todo": { "shortcut": "CommandOrControl+Shift+T", "floating": false },
                "drawing": { "shortcut": "Shift+Cmd+T", "floating": true }
            }
        }));
        assert!(dup.is_err());

        let valid = parse_quick_open_config(&json!({
            "items": {
                "todo": { "shortcut": "CommandOrControl+Shift+T", "floating": true },
                "note": { "shortcut": "", "floating": false }
            }
        }))
        .unwrap();
        assert!(valid.is_floating(QuickOpenModule::Todo));
        assert!(!valid.is_floating(QuickOpenModule::Note));
        assert_eq!(valid.get(QuickOpenModule::Note).shortcut, "");
    }

    #[test]
    fn registration_handles_os_conflicts_gracefully_and_supports_recording_pause() {
        let cfg = QuickOpenShortcutConfig::default();
        let mut registrar = MockRegistrar::default();
        registrar.fail_keys.insert("CommandOrControl+Shift+C".into());

        let report = apply_quick_open_registration(
            &mut registrar,
            &cfg,
            &[("添加任务", "CommandOrControl+Shift+U")],
            false,
        )
        .unwrap();
        assert_eq!(registrar.unregister_calls, 1);
        assert_eq!(report.registered.len(), 9);
        assert!(report.errors.contains_key(&QuickOpenModule::Lookup));
        assert_eq!(registrar.active.len(), 9);
        assert!(report
            .registered
            .contains(&(QuickOpenModule::Home, "CommandOrControl+Shift+1".to_owned())));
        assert!(report
            .registered
            .contains(&(QuickOpenModule::Reading, "CommandOrControl+Shift+2".to_owned())));
        assert!(report.registered.contains(&(
            QuickOpenModule::WeReadBossHide,
            DEFAULT_WEREAD_BOSS_HIDE_SHORTCUT.to_owned()
        )));
        // In-app chat_latest default (CommandOrControl+0) must NEVER be registered globally.
        assert!(!report
            .registered
            .iter()
            .any(|(_, key)| canonical_binding_id(key) == canonical_binding_id(DEFAULT_CHAT_LATEST_SHORTCUT)));

        // Recording pause unregisters all shortcuts and registers none until resumed.
        let paused = apply_quick_open_registration(&mut registrar, &cfg, &[], true).unwrap();
        assert!(paused.registered.is_empty());
        assert!(paused.errors.is_empty());
        assert!(registrar.active.is_empty());

        // Extra app-level conflict prevents unregistering existing shortcuts.
        let before_unregisters = registrar.unregister_calls;
        let conflict = apply_quick_open_registration(
            &mut registrar,
            &cfg,
            &[("其他快捷键", "Shift+Cmd+T")],
            false,
        );
        assert!(conflict.is_err());
        assert_eq!(registrar.unregister_calls, before_unregisters);
    }

    #[test]
    fn dispatch_resolution_covers_all_seven_modules_in_both_modes_and_enforces_unlock() {
        for module in QuickOpenModule::ALL {
            assert!(resolve_dispatch_target(module, false, false).is_err());
            assert!(resolve_dispatch_target(module, true, false).is_err());
        }

        assert_eq!(
            resolve_dispatch_target(QuickOpenModule::Todo, false, true).unwrap(),
            DispatchTarget::MainWindowRoute("/todo")
        );
        assert_eq!(
            resolve_dispatch_target(QuickOpenModule::Todo, true, true).unwrap(),
            DispatchTarget::FloatingModuleWindow("todo")
        );
        assert_eq!(
            resolve_dispatch_target(QuickOpenModule::Drawing, false, true).unwrap(),
            DispatchTarget::MainWindowRoute("/drawings")
        );
        assert_eq!(
            resolve_dispatch_target(QuickOpenModule::Drawing, true, true).unwrap(),
            DispatchTarget::FloatingDrawingWindow
        );
        assert_eq!(
            resolve_dispatch_target(QuickOpenModule::Chat, false, true).unwrap(),
            DispatchTarget::MainWindowRoute("/communication")
        );
        assert_eq!(
            resolve_dispatch_target(QuickOpenModule::Chat, true, true).unwrap(),
            DispatchTarget::FloatingChatWindow
        );
        assert_eq!(
            resolve_dispatch_target(QuickOpenModule::Note, false, true).unwrap(),
            DispatchTarget::MainWindowNoteComposer
        );
        assert_eq!(
            resolve_dispatch_target(QuickOpenModule::Note, true, true).unwrap(),
            DispatchTarget::FloatingQuickNotePanel
        );
        assert_eq!(
            resolve_dispatch_target(QuickOpenModule::Vault, false, true).unwrap(),
            DispatchTarget::MainWindowVault
        );
        assert_eq!(
            resolve_dispatch_target(QuickOpenModule::Vault, true, true).unwrap(),
            DispatchTarget::FloatingModuleWindow("vault")
        );
        assert_eq!(
            resolve_dispatch_target(QuickOpenModule::Calendar, false, true).unwrap(),
            DispatchTarget::MainWindowRoute("/calendar")
        );
        assert_eq!(
            resolve_dispatch_target(QuickOpenModule::Calendar, true, true).unwrap(),
            DispatchTarget::FloatingModuleWindow("calendar")
        );
        assert_eq!(
            resolve_dispatch_target(QuickOpenModule::Lookup, false, true).unwrap(),
            DispatchTarget::MainWindowLookup
        );
        assert_eq!(
            resolve_dispatch_target(QuickOpenModule::Lookup, true, true).unwrap(),
            DispatchTarget::FloatingLookupWindow
        );
        assert_eq!(
            resolve_dispatch_target(QuickOpenModule::Home, false, true).unwrap(),
            DispatchTarget::MainWindowRoute("/")
        );
        assert_eq!(
            resolve_dispatch_target(QuickOpenModule::Home, true, true).unwrap(),
            DispatchTarget::MainWindowRoute("/")
        );
        assert_eq!(
            resolve_dispatch_target(QuickOpenModule::Reading, false, true).unwrap(),
            DispatchTarget::MainWindowRoute("/reading")
        );
        assert_eq!(
            resolve_dispatch_target(QuickOpenModule::Reading, true, true).unwrap(),
            DispatchTarget::MainWindowRoute("/reading")
        );
        assert_eq!(
            resolve_dispatch_target(QuickOpenModule::WeReadBossHide, false, true).unwrap(),
            DispatchTarget::WeReadBossHideToggle
        );
        assert_eq!(
            resolve_dispatch_target(QuickOpenModule::WeReadBossHide, true, true).unwrap(),
            DispatchTarget::WeReadBossHideToggle
        );
    }

    #[test]
    fn route_mapping_resolves_all_nine_modules_and_excludes_unrelated_pages() {
        assert_eq!(
            QuickOpenModule::from_route(Some("todo"), Some("/todo")),
            Some(QuickOpenModule::Todo)
        );
        assert_eq!(
            QuickOpenModule::from_route(Some("drawings"), Some("/drawings")),
            Some(QuickOpenModule::Drawing)
        );
        assert_eq!(
            QuickOpenModule::from_route(Some("communication"), Some("/communication")),
            Some(QuickOpenModule::Chat)
        );
        assert_eq!(
            QuickOpenModule::from_route(Some("notes"), Some("/notes")),
            Some(QuickOpenModule::Note)
        );
        assert_eq!(
            QuickOpenModule::from_route(Some("vault"), Some("/vault")),
            Some(QuickOpenModule::Vault)
        );
        assert_eq!(
            QuickOpenModule::from_route(Some("calendar"), Some("/calendar")),
            Some(QuickOpenModule::Calendar)
        );
        assert_eq!(
            QuickOpenModule::from_route(Some("lookup"), Some("/lookup")),
            Some(QuickOpenModule::Lookup)
        );
        assert_eq!(
            QuickOpenModule::from_route(Some("home"), Some("/")),
            Some(QuickOpenModule::Home)
        );
        assert_eq!(
            QuickOpenModule::from_route(Some("knowledge"), Some("/reading")),
            Some(QuickOpenModule::Reading)
        );
        assert_eq!(
            QuickOpenModule::from_route(Some("reading"), Some("/reading?book=1")),
            Some(QuickOpenModule::Reading)
        );

        // Path fallback when route.meta.module is absent (including query/hash/trailing slash).
        assert_eq!(
            QuickOpenModule::from_route(None, Some("/")),
            Some(QuickOpenModule::Home)
        );
        assert_eq!(
            QuickOpenModule::from_route(None, Some("/?tab=today")),
            Some(QuickOpenModule::Home)
        );
        assert_eq!(
            QuickOpenModule::from_route(None, Some("/reading")),
            Some(QuickOpenModule::Reading)
        );
        assert_eq!(
            QuickOpenModule::from_route(None, Some("/reading/book/42")),
            Some(QuickOpenModule::Reading)
        );
        assert_eq!(
            QuickOpenModule::from_route(None, Some("/communication?room=abc#top")),
            Some(QuickOpenModule::Chat)
        );
        assert_eq!(
            QuickOpenModule::from_route(None, Some("/communication/window?room=abc")),
            Some(QuickOpenModule::Chat)
        );
        assert_eq!(
            QuickOpenModule::from_route(None, Some("/communication/room1")),
            Some(QuickOpenModule::Chat)
        );
        assert_eq!(
            QuickOpenModule::from_route(Some(""), Some("/todo/")),
            Some(QuickOpenModule::Todo)
        );

        // Non-quick-open modules never falsely match.
        for (module, path) in [
            (Some("knowledge"), Some("/knowledge")),
            (Some("knowledge"), Some("/kb/abc")),
            (Some("knowledge"), Some("/voice-recordings")),
            (Some("settings"), Some("/settings")),
            (Some("files"), Some("/files")),
            (None, Some("")),
            (None, Some("/settings")),
            (None, Some("/knowledge")),
        ] {
            assert_eq!(
                QuickOpenModule::from_route(module, path),
                None,
                "unexpected module for ({module:?}, {path:?})"
            );
        }
    }

    #[test]
    fn main_window_toggle_state_machine_covers_show_switch_hide_pins_fullscreen_and_recording() {
        let focused = MainWindowSnapshot {
            app_active: true,
            visible: true,
            minimized: false,
            key_window: true,
            full_screen: false,
            has_attached_sheet: false,
            on_active_space: true,
        };

        // 1. Hidden -> ShowAndNavigate
        assert_eq!(
            decide_main_window_toggle(
                QuickOpenModule::Chat,
                Some(QuickOpenModule::Chat),
                MainWindowSnapshot {
                    visible: false,
                    ..focused
                },
                false,
                false,
                false,
                true,
            ),
            MainWindowToggleAction::ShowAndNavigate
        );

        // 2. Minimized -> ShowAndNavigate
        assert_eq!(
            decide_main_window_toggle(
                QuickOpenModule::Chat,
                Some(QuickOpenModule::Chat),
                MainWindowSnapshot {
                    minimized: true,
                    ..focused
                },
                false,
                false,
                false,
                true,
            ),
            MainWindowToggleAction::ShowAndNavigate
        );

        // 3. Background app (!app_active) -> ShowAndNavigate
        assert_eq!(
            decide_main_window_toggle(
                QuickOpenModule::Chat,
                Some(QuickOpenModule::Chat),
                MainWindowSnapshot {
                    app_active: false,
                    ..focused
                },
                false,
                false,
                false,
                true,
            ),
            MainWindowToggleAction::ShowAndNavigate
        );

        // 4. Visible & app active, but main window is not key (!key_window) -> ShowAndNavigate
        assert_eq!(
            decide_main_window_toggle(
                QuickOpenModule::Chat,
                Some(QuickOpenModule::Chat),
                MainWindowSnapshot {
                    key_window: false,
                    ..focused
                },
                false,
                false,
                false,
                true,
            ),
            MainWindowToggleAction::ShowAndNavigate
        );

        // 5. On another macOS Space (!on_active_space) -> ShowAndNavigate
        assert_eq!(
            decide_main_window_toggle(
                QuickOpenModule::Chat,
                Some(QuickOpenModule::Chat),
                MainWindowSnapshot {
                    on_active_space: false,
                    ..focused
                },
                false,
                false,
                false,
                true,
            ),
            MainWindowToggleAction::ShowAndNavigate
        );

        // 6. Attached sheet present -> ShowAndNavigate (never hide behind a sheet)
        assert_eq!(
            decide_main_window_toggle(
                QuickOpenModule::Chat,
                Some(QuickOpenModule::Chat),
                MainWindowSnapshot {
                    has_attached_sheet: true,
                    ..focused
                },
                false,
                false,
                false,
                true,
            ),
            MainWindowToggleAction::ShowAndNavigate
        );

        // 7. Foreground & focused, but on a DIFFERENT module (Todo vs Chat) -> switch, never hide
        assert_eq!(
            decide_main_window_toggle(
                QuickOpenModule::Chat,
                Some(QuickOpenModule::Todo),
                focused,
                false,
                false,
                false,
                true,
            ),
            MainWindowToggleAction::ShowAndNavigate
        );
        assert_eq!(
            decide_main_window_toggle(
                QuickOpenModule::Chat,
                None,
                focused,
                false,
                false,
                false,
                true,
            ),
            MainWindowToggleAction::ShowAndNavigate
        );

        // 8. Foreground & focused & same module, but local settings dialog is open -> ShowAndNavigate
        assert_eq!(
            decide_main_window_toggle(
                QuickOpenModule::Chat,
                Some(QuickOpenModule::Chat),
                focused,
                false,
                false,
                true,
                true,
            ),
            MainWindowToggleAction::ShowAndNavigate
        );

        // 9. Foreground & focused & same module, NO other visible pins/floating windows -> full hide + focus return
        for module in QuickOpenModule::ALL {
            assert_eq!(
                decide_main_window_toggle(module, Some(module), focused, false, false, false, true),
                MainWindowToggleAction::Hide {
                    hide_main_only: false,
                    full_screen: false,
                }
            );
        }

        // 10. Foreground & focused & same module, WITH pinned screenshot or floating window -> hide main only
        assert_eq!(
            decide_main_window_toggle(
                QuickOpenModule::Todo,
                Some(QuickOpenModule::Todo),
                focused,
                true,
                false,
                false,
                true,
            ),
            MainWindowToggleAction::Hide {
                hide_main_only: true,
                full_screen: false,
            }
        );

        // 11. Native fullscreen -> Hide preserves fullscreen flag so native side yields Space cleanly
        assert_eq!(
            decide_main_window_toggle(
                QuickOpenModule::Chat,
                Some(QuickOpenModule::Chat),
                MainWindowSnapshot {
                    full_screen: true,
                    ..focused
                },
                true,
                false,
                false,
                true,
            ),
            MainWindowToggleAction::Hide {
                hide_main_only: true,
                full_screen: true,
            }
        );

        // 12. Tray click (allow_toggle_hide = false) -> never hides
        assert_eq!(
            decide_main_window_toggle(
                QuickOpenModule::Chat,
                Some(QuickOpenModule::Chat),
                focused,
                false,
                false,
                false,
                false,
            ),
            MainWindowToggleAction::ShowAndNavigate
        );

        // 13. Shortcut recording active -> always Ignore
        assert_eq!(
            decide_main_window_toggle(
                QuickOpenModule::Chat,
                Some(QuickOpenModule::Chat),
                focused,
                false,
                true,
                false,
                true,
            ),
            MainWindowToggleAction::Ignore
        );
    }

    #[test]
    fn floating_window_toggle_and_focus_bits_and_state_tracking() {
        let bits = (1 << 0) | (1 << 1) | (1 << 3) | (1 << 4) | (1 << 6);
        let snap = MainWindowSnapshot::from_focus_bits(bits);
        assert!(snap.app_active);
        assert!(snap.visible);
        assert!(!snap.minimized);
        assert!(snap.key_window);
        assert!(snap.full_screen);
        assert!(!snap.has_attached_sheet);
        assert!(snap.on_active_space);
        assert!(snap.is_foreground_focused());

        assert_eq!(
            decide_floating_window_toggle(snap, false, true),
            FloatingWindowToggleAction::Hide
        );
        assert_eq!(
            decide_floating_window_toggle(
                MainWindowSnapshot {
                    app_active: false,
                    ..snap
                },
                false,
                true
            ),
            FloatingWindowToggleAction::ShowAndFocus
        );
        assert_eq!(
            decide_floating_window_toggle(
                MainWindowSnapshot {
                    key_window: false,
                    ..snap
                },
                false,
                true
            ),
            FloatingWindowToggleAction::ShowAndFocus
        );
        assert_eq!(
            decide_floating_window_toggle(
                MainWindowSnapshot {
                    visible: false,
                    ..snap
                },
                false,
                true
            ),
            FloatingWindowToggleAction::ShowAndFocus
        );
        assert_eq!(
            decide_floating_window_toggle(
                MainWindowSnapshot {
                    minimized: true,
                    ..snap
                },
                false,
                true
            ),
            FloatingWindowToggleAction::ShowAndFocus
        );
        assert_eq!(
            decide_floating_window_toggle(snap, true, true),
            FloatingWindowToggleAction::Ignore
        );
        assert_eq!(
            decide_floating_window_toggle(snap, false, false),
            FloatingWindowToggleAction::ShowAndFocus
        );

        let state = GlobalShortcutState::default();
        assert_eq!(state.active_main_module(), None);
        assert!(!state.is_recording_paused());
        state.set_active_main_module(Some(QuickOpenModule::Chat));
        state.set_recording_paused(true);
        assert_eq!(state.active_main_module(), Some(QuickOpenModule::Chat));
        assert!(state.is_recording_paused());
        state.set_active_main_module(None);
        state.set_recording_paused(false);
        assert_eq!(state.active_main_module(), None);
        assert!(!state.is_recording_paused());
    }

    #[test]
    fn resolve_active_main_module_preserves_tracked_module_when_args_empty_and_clears_on_non_quick_route() {
        // Uninitialized args (None, Some("")) must not clobber already-tracked module.
        assert_eq!(
            resolve_active_main_module(None, Some(""), Some(QuickOpenModule::Chat)),
            Some(QuickOpenModule::Chat)
        );
        assert_eq!(
            resolve_active_main_module(Some("  "), None, Some(QuickOpenModule::Todo)),
            Some(QuickOpenModule::Todo)
        );
        // Explicit non-quick-open route (e.g. settings) clears active module to None.
        assert_eq!(
            resolve_active_main_module(Some("settings"), Some("/settings"), Some(QuickOpenModule::Chat)),
            None
        );
        // Home and Reading Studio routes resolve to their dedicated QuickOpenModule variants.
        assert_eq!(
            resolve_active_main_module(Some("home"), Some("/"), Some(QuickOpenModule::Chat)),
            Some(QuickOpenModule::Home)
        );
        assert_eq!(
            resolve_active_main_module(Some("knowledge"), Some("/reading"), Some(QuickOpenModule::Chat)),
            Some(QuickOpenModule::Reading)
        );
        // Explicit path-only fallback resolves cleanly.
        assert_eq!(
            resolve_active_main_module(None, Some("/communication"), None),
            Some(QuickOpenModule::Chat)
        );
        // Explicit module overrides tracked module.
        assert_eq!(
            resolve_active_main_module(
                Some("communication"),
                Some("/communication"),
                Some(QuickOpenModule::Todo)
            ),
            Some(QuickOpenModule::Chat)
        );
    }

    #[test]
    fn chat_shortcut_toggle_arbitrates_main_detached_coexistence_and_symmetry() {
        let focused = MainWindowSnapshot {
            app_active: true,
            visible: true,
            minimized: false,
            key_window: true,
            full_screen: false,
            has_attached_sheet: false,
            on_active_space: true,
        };
        let hidden = MainWindowSnapshot {
            app_active: false,
            visible: false,
            key_window: false,
            ..focused
        };
        let base = ChatToggleContext {
            prefer_floating: false,
            recording_paused: false,
            allow_toggle_hide: true,
            main_window: hidden,
            main_active_module: Some(QuickOpenModule::Chat),
            main_settings_open: false,
            main_has_other_visible_windows: false,
            detached_alive: false,
            detached_frontmost: false,
            can_open_detached: true,
            last_hidden_surface: None,
        };

        // Scenario A (floating: false & true): focused main /communication hides, then restores main symmetrically.
        for prefer_floating in [false, true] {
            assert_eq!(
                decide_chat_shortcut_toggle(ChatToggleContext {
                    prefer_floating,
                    main_window: focused,
                    ..base
                }),
                ChatToggleAction::HideMainWindow {
                    hide_main_only: false,
                    full_screen: false,
                }
            );
            assert_eq!(
                decide_chat_shortcut_toggle(ChatToggleContext {
                    prefer_floating,
                    last_hidden_surface: Some(ChatSurface::MainWindow),
                    ..base
                }),
                ChatToggleAction::ShowMainWindow
            );
        }
        // Scenario A edge: when main is on /todo and prefer_floating is true, open detached.
        assert_eq!(
            decide_chat_shortcut_toggle(ChatToggleContext {
                prefer_floating: true,
                main_window: focused,
                main_active_module: Some(QuickOpenModule::Todo),
                ..base
            }),
            ChatToggleAction::ShowDetachedWindow {
                floating: Some(true),
            }
        );

        // Scenario B (floating: false & true): frontmost detached chat hides, then restores detached symmetrically.
        for (prefer_floating, expected_floating) in [(false, None), (true, Some(true))] {
            assert_eq!(
                decide_chat_shortcut_toggle(ChatToggleContext {
                    prefer_floating,
                    main_window: MainWindowSnapshot {
                        app_active: false,
                        key_window: false,
                        ..focused
                    },
                    detached_alive: true,
                    detached_frontmost: true,
                    ..base
                }),
                ChatToggleAction::ToggleFrontmostDetached
            );
            assert_eq!(
                decide_chat_shortcut_toggle(ChatToggleContext {
                    prefer_floating,
                    detached_alive: true,
                    detached_frontmost: false,
                    last_hidden_surface: Some(ChatSurface::DetachedWindow),
                    ..base
                }),
                ChatToggleAction::ShowDetachedWindow {
                    floating: expected_floating,
                }
            );
        }
        // If detached was closed after being hidden and prefer_floating is false, fall back to main window.
        assert_eq!(
            decide_chat_shortcut_toggle(ChatToggleContext {
                prefer_floating: false,
                detached_alive: false,
                last_hidden_surface: Some(ChatSurface::DetachedWindow),
                ..base
            }),
            ChatToggleAction::ShowMainWindow
        );

        // Scenario C: main /communication and detached both alive; detached takes priority when frontmost.
        assert_eq!(
            decide_chat_shortcut_toggle(ChatToggleContext {
                prefer_floating: false,
                main_window: focused,
                detached_alive: true,
                detached_frontmost: true,
                ..base
            }),
            ChatToggleAction::ToggleFrontmostDetached
        );
        // Once detached hides, main /communication focused hides main only if other windows remain visible.
        assert_eq!(
            decide_chat_shortcut_toggle(ChatToggleContext {
                prefer_floating: false,
                main_window: focused,
                main_has_other_visible_windows: true,
                detached_alive: true,
                detached_frontmost: false,
                ..base
            }),
            ChatToggleAction::HideMainWindow {
                hide_main_only: true,
                full_screen: false,
            }
        );

        // Fullscreen, settings_open, attached_sheet, recording_paused, allow_toggle_hide=false, local-only.
        assert_eq!(
            decide_chat_shortcut_toggle(ChatToggleContext {
                main_window: MainWindowSnapshot {
                    full_screen: true,
                    ..focused
                },
                ..base
            }),
            ChatToggleAction::HideMainWindow {
                hide_main_only: false,
                full_screen: true,
            }
        );
        assert_eq!(
            decide_chat_shortcut_toggle(ChatToggleContext {
                main_window: focused,
                main_settings_open: true,
                ..base
            }),
            ChatToggleAction::ShowMainWindow
        );
        assert_eq!(
            decide_chat_shortcut_toggle(ChatToggleContext {
                main_window: MainWindowSnapshot {
                    has_attached_sheet: true,
                    ..focused
                },
                ..base
            }),
            ChatToggleAction::ShowMainWindow
        );
        assert_eq!(
            decide_chat_shortcut_toggle(ChatToggleContext {
                recording_paused: true,
                detached_alive: true,
                detached_frontmost: true,
                ..base
            }),
            ChatToggleAction::Ignore
        );
        assert_eq!(
            decide_chat_shortcut_toggle(ChatToggleContext {
                allow_toggle_hide: false,
                detached_alive: true,
                detached_frontmost: true,
                ..base
            }),
            ChatToggleAction::ShowMainWindow
        );
        assert_eq!(
            decide_chat_shortcut_toggle(ChatToggleContext {
                prefer_floating: true,
                can_open_detached: false,
                main_window: hidden,
                ..base
            }),
            ChatToggleAction::ShowMainWindow
        );
    }

    #[test]
    fn global_shortcut_state_tracks_and_clears_last_hidden_chat_surface() {
        let state = GlobalShortcutState::default();
        assert_eq!(state.last_hidden_chat_surface(), None);

        state.set_active_main_module(Some(QuickOpenModule::Chat));
        state.set_last_hidden_chat_surface(Some(ChatSurface::MainWindow));
        state.set_active_main_module(Some(QuickOpenModule::Chat));
        assert_eq!(state.last_hidden_chat_surface(), Some(ChatSurface::MainWindow));

        state.set_active_main_module(Some(QuickOpenModule::Todo));
        assert_eq!(state.last_hidden_chat_surface(), None);

        state.set_last_hidden_chat_surface(Some(ChatSurface::DetachedWindow));
        state.set_active_main_module(Some(QuickOpenModule::Todo));
        assert_eq!(
            state.last_hidden_chat_surface(),
            Some(ChatSurface::DetachedWindow)
        );

        state
            .update_from_value(&json!({
                "items": {
                    "toggle-chat": { "shortcut": "CommandOrControl+Shift+L", "floating": true }
                }
            }))
            .unwrap();
        assert_eq!(state.last_hidden_chat_surface(), None);
    }

    #[test]
    fn format_quick_main_toggle_diag_includes_bits_snapshot_and_decision_without_user_data() {
        let focused_bits = (1 << 0) | (1 << 1) | (1 << 3) | (1 << 6); // 0x4b
        let focused = MainWindowSnapshot::from_focus_bits(focused_bits);
        assert!(focused.is_foreground_focused());
        let line = format_quick_main_toggle_diag(
            QuickOpenModule::Chat,
            Some(QuickOpenModule::Chat),
            false,
            focused_bits,
            false,
            focused,
            "hide_main",
        );
        assert_eq!(
            line,
            "[wao-quick-toggle] target=toggle-chat active=toggle-chat settings_open=false bits=0x4b query_failed=false snapshot=(active=true,vis=true,mini=false,key=true,fs=false,sheet=false,space=true) decision=hide_main"
        );

        let failed = MainWindowSnapshot::from_focus_bits(0);
        assert!(!failed.is_foreground_focused());
        let failed_line = format_quick_main_toggle_diag(
            QuickOpenModule::Todo,
            None,
            true,
            0,
            true,
            failed,
            "show_main",
        );
        assert_eq!(
            failed_line,
            "[wao-quick-toggle] target=todo active=none settings_open=true bits=0x00 query_failed=true snapshot=(active=false,vis=false,mini=false,key=false,fs=false,sheet=false,space=false) decision=show_main"
        );
    }

    #[test]
    fn in_app_chat_latest_config_supports_defaults_validation_disable_and_backward_compat() {
        let state = GlobalShortcutState::default();
        assert_eq!(state.in_app_snapshot().chat_latest, "CommandOrControl+0");
        assert_eq!(
            state.in_app_snapshot().to_json_string(),
            r#"{"chat_latest":"CommandOrControl+0"}"#
        );

        // Customize via camelCase alias
        let updated = state
            .update_in_app_from_value(&json!({ "chatLatest": "shift+cmd+0" }))
            .unwrap();
        assert_eq!(updated.chat_latest, "CommandOrControl+Shift+0");
        assert_eq!(state.in_app_snapshot().chat_latest, "CommandOrControl+Shift+0");

        // Disable via empty string
        let disabled = state
            .update_in_app_from_value(&json!({ "chat_latest": "" }))
            .unwrap();
        assert_eq!(disabled.chat_latest, "");

        // Reject invalid bare key
        assert!(state
            .update_in_app_from_value(&json!({ "chat_latest": "0" }))
            .is_err());

        // Update both global + inApp via quick_shortcut_config payload
        state
            .update_from_value(&json!({
                "items": {
                    "todo": { "shortcut": "CommandOrControl+Shift+1", "floating": false }
                },
                "inApp": {
                    "chat_latest": "CommandOrControl+Alt+0"
                }
            }))
            .unwrap();
        let snap = state.snapshot();
        // Omitted Home default collided with explicit Todo key -> cleared gracefully instead of failing
        assert_eq!(snap.get(QuickOpenModule::Todo).shortcut, "CommandOrControl+Shift+1");
        assert_eq!(snap.get(QuickOpenModule::Home).shortcut, "");
        assert_eq!(snap.get(QuickOpenModule::Reading).shortcut, "CommandOrControl+Shift+2");
        assert!(!snap.is_floating(QuickOpenModule::Home));
        assert!(!snap.is_floating(QuickOpenModule::Reading));
        assert_eq!(state.in_app_snapshot().chat_latest, "CommandOrControl+Alt+0");
    }

    #[test]
    fn os_conflict_produces_structured_chinese_notice_and_reset_clears_stuck_state() {
        assert_eq!(format_shortcut_display("CommandOrControl+Shift+C"), "⌘ ⇧ C");
        assert_eq!(
            format_shortcut_display("CommandOrControl+Shift+Slash"),
            "⌘ ⇧ ?"
        );
        assert_eq!(format_shortcut_display("Alt+F4"), "⌥ F4");

        let cfg = QuickOpenShortcutConfig::default();
        let mut registrar = MockRegistrar::default();
        registrar.fail_keys.insert("CommandOrControl+Shift+C".into());

        let report = apply_quick_open_registration(&mut registrar, &cfg, &[], false).unwrap();
        let notice = report
            .conflicts
            .get(&QuickOpenModule::Lookup)
            .expect("lookup OS conflict notice must be recorded");
        assert_eq!(notice.module, "lookup");
        assert_eq!(notice.label, "查词");
        assert_eq!(notice.display_shortcut, "⌘ ⇧ C");
        assert!(notice.reason.contains("占用"));
        assert!(notice.suggestion.contains("恢复全部默认快捷键"));
        assert!(notice.message.contains("⌘ ⇧ C"));
        assert!(notice.message.contains("查词"));
        assert_eq!(
            report.errors.get(&QuickOpenModule::Lookup),
            Some(&notice.message)
        );

        // Simulate conflicted + paused + customized state, then one-click reset to defaults.
        let state = GlobalShortcutState::default();
        state
            .update_from_value(&json!({
                "items": {
                    "lookup": { "shortcut": "", "floating": false }
                },
                "inApp": {
                    "chat_latest": "CommandOrControl+Alt+9"
                }
            }))
            .unwrap();
        state.set_recording_paused(true);
        state.set_last_hidden_chat_surface(Some(ChatSurface::DetachedWindow));
        state.set_conflicts(report.conflicts.clone());
        assert_eq!(state.conflicts_snapshot().len(), 1);
        assert!(state.is_recording_paused());

        let (reset_cfg, reset_in_app) = state.reset_to_defaults();
        assert_eq!(reset_cfg, QuickOpenShortcutConfig::default());
        assert_eq!(reset_in_app, InAppShortcutConfig::default());
        assert!(!state.is_recording_paused());
        assert!(state.conflicts_snapshot().is_empty());
        assert_eq!(state.last_hidden_chat_surface(), None);
        assert_eq!(
            state.snapshot().get(QuickOpenModule::Lookup).shortcut,
            "CommandOrControl+Shift+C"
        );
    }
}
