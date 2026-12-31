use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    sync::{Condvar, Mutex},
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager};

use super::Result;

pub(super) const PREFIX: &str = "orca-picker-";
const LABEL: &str = "orca-picker-main";

pub(crate) const TIP_AUTO_HIDE_MS: u64 = 2200;
pub(crate) const PICKER_WIDTH: f64 = 560.0;
pub(crate) const PICKER_HEIGHT: f64 = 440.0;
pub(crate) const TIP_EMPTY_WIDTH: f64 = 320.0;
pub(crate) const TIP_OFFLINE_WIDTH: f64 = 280.0;
pub(crate) const TIP_HEIGHT: f64 = 52.0;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum TipKind {
    Empty,
    Offline,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct PanelDimensions {
    pub(crate) width: u32,
    pub(crate) height: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PickerMode {
    Picker,
    Tip(TipKind),
}

impl PickerMode {
    pub(crate) fn dimensions(self) -> PanelDimensions {
        match self {
            Self::Picker => PanelDimensions {
                width: PICKER_WIDTH as u32,
                height: PICKER_HEIGHT as u32,
            },
            Self::Tip(TipKind::Empty) => PanelDimensions {
                width: TIP_EMPTY_WIDTH as u32,
                height: TIP_HEIGHT as u32,
            },
            Self::Tip(TipKind::Offline) => PanelDimensions {
                width: TIP_OFFLINE_WIDTH as u32,
                height: TIP_HEIGHT as u32,
            },
        }
    }

    pub(crate) fn native_action(self, ready: bool) -> &'static str {
        match (self, ready) {
            (Self::Picker, true) => "ready-picker",
            (Self::Picker, false) => "show-picker",
            (Self::Tip(TipKind::Empty), true) => "ready-tip-empty",
            (Self::Tip(TipKind::Empty), false) => "show-tip-empty",
            (Self::Tip(TipKind::Offline), true) => "ready-tip-offline",
            (Self::Tip(TipKind::Offline), false) => "show-tip-offline",
        }
    }

    fn to_display(self, generation: u64) -> PickerDisplayState {
        match self {
            Self::Picker => PickerDisplayState {
                mode: "picker".to_owned(),
                tip_kind: None,
                generation,
            },
            Self::Tip(kind) => PickerDisplayState {
                mode: "tip".to_owned(),
                tip_kind: Some(kind),
                generation,
            },
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PickerDisplayState {
    pub(crate) mode: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) tip_kind: Option<TipKind>,
    pub(crate) generation: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PresentInstruction {
    pub(crate) mode: PickerMode,
    pub(crate) generation: u64,
    pub(crate) display: PickerDisplayState,
    pub(crate) dimensions: PanelDimensions,
    pub(crate) present_now: bool,
    pub(crate) auto_hide_gen: Option<u64>,
}

#[derive(Debug, Default)]
pub(crate) struct PickerController {
    generation: u64,
    mode: Option<PickerMode>,
    visible: bool,
    webview_ready: bool,
    active_tip_timer_gen: Option<u64>,
}

impl PickerController {
    pub(crate) fn request_show_picker(&mut self, window_exists: bool) -> PresentInstruction {
        if !window_exists {
            self.webview_ready = false;
        }
        self.generation += 1;
        self.active_tip_timer_gen = None;
        let mode = PickerMode::Picker;
        self.mode = Some(mode);
        self.visible = true;
        PresentInstruction {
            mode,
            generation: self.generation,
            display: mode.to_display(self.generation),
            dimensions: mode.dimensions(),
            present_now: self.webview_ready,
            auto_hide_gen: None,
        }
    }

    pub(crate) fn request_show_tip(
        &mut self,
        kind: TipKind,
        window_exists: bool,
    ) -> PresentInstruction {
        if !window_exists {
            self.webview_ready = false;
        }
        self.generation += 1;
        let mode = PickerMode::Tip(kind);
        self.mode = Some(mode);
        self.visible = true;
        let auto_hide_gen = self.webview_ready.then_some(self.generation);
        self.active_tip_timer_gen = auto_hide_gen;
        PresentInstruction {
            mode,
            generation: self.generation,
            display: mode.to_display(self.generation),
            dimensions: mode.dimensions(),
            present_now: self.webview_ready,
            auto_hide_gen,
        }
    }

    pub(crate) fn on_webview_ready(&mut self) -> Option<PresentInstruction> {
        self.webview_ready = true;
        if !self.visible {
            return None;
        }
        let mode = self.mode.unwrap_or(PickerMode::Picker);
        self.mode = Some(mode);
        let auto_hide_gen = matches!(mode, PickerMode::Tip(_)).then_some(self.generation);
        self.active_tip_timer_gen = auto_hide_gen;
        Some(PresentInstruction {
            mode,
            generation: self.generation,
            display: mode.to_display(self.generation),
            dimensions: mode.dimensions(),
            present_now: true,
            auto_hide_gen,
        })
    }

    pub(crate) fn request_hide(&mut self) -> u64 {
        self.generation += 1;
        self.visible = false;
        self.active_tip_timer_gen = None;
        self.generation
    }

    pub(crate) fn on_clear(&mut self) {
        self.generation += 1;
        self.visible = false;
        self.webview_ready = false;
        self.mode = None;
        self.active_tip_timer_gen = None;
    }

    pub(crate) fn on_build_failed(&mut self, generation: u64) {
        if self.generation == generation {
            self.on_clear();
        }
    }

    pub(crate) fn is_timer_active(&self, timer_gen: u64) -> bool {
        self.visible
            && self.generation == timer_gen
            && self.active_tip_timer_gen == Some(timer_gen)
            && matches!(self.mode, Some(PickerMode::Tip(_)))
    }

    pub(crate) fn try_auto_hide(&mut self, timer_gen: u64) -> bool {
        if self.is_timer_active(timer_gen) {
            self.generation += 1;
            self.visible = false;
            self.active_tip_timer_gen = None;
            true
        } else {
            false
        }
    }

    pub(crate) fn current_display_state(&self) -> PickerDisplayState {
        self.mode
            .unwrap_or(PickerMode::Picker)
            .to_display(self.generation)
    }

    pub(crate) fn generation(&self) -> u64 {
        self.generation
    }
}

#[derive(Default)]
pub(super) struct OrcaPickerState {
    controller: Mutex<PickerController>,
    cv: Condvar,
}

pub(crate) fn wait_for_tip_expiry(
    state: &OrcaPickerState,
    timer_gen: u64,
    timeout: Duration,
) -> bool {
    let deadline = Instant::now() + timeout;
    let Ok(mut ctrl) = state.controller.lock() else {
        return false;
    };
    while ctrl.is_timer_active(timer_gen) {
        let remain = deadline.saturating_duration_since(Instant::now());
        if remain.is_zero() {
            return ctrl.try_auto_hide(timer_gen);
        }
        let Ok((next, _)) = state.cv.wait_timeout(ctrl, remain) else {
            return false;
        };
        ctrl = next;
    }
    false
}

#[cfg(target_os = "macos")]
fn panel(window: &tauri::WebviewWindow, action: &'static str, generation: u64) -> Result<()> {
    window.with_webview(move |view| {
        extern "C" {
            fn wao_orca_picker_panel(
                view: *mut std::ffi::c_void,
                action: *const libc::c_char,
                generation: u64,
            );
        }
        let name = std::ffi::CString::new(action).unwrap();
        unsafe { wao_orca_picker_panel(view.inner(), name.as_ptr(), generation) }
    })?;
    Ok(())
}

#[cfg(target_os = "macos")]
fn schedule_tip_auto_hide(app: tauri::AppHandle, timer_gen: u64) {
    let _ = std::thread::Builder::new()
        .name("wao-orca-tip-hide".into())
        .spawn(move || {
            let Some(state) = app.try_state::<OrcaPickerState>() else {
                return;
            };
            if wait_for_tip_expiry(&state, timer_gen, Duration::from_millis(TIP_AUTO_HIDE_MS)) {
                if let Some(window) = app.get_webview_window(LABEL) {
                    let _ = panel(&window, "hide", timer_gen);
                }
            }
        });
}

pub(super) fn hide(app: &tauri::AppHandle) {
    let generation = app
        .try_state::<OrcaPickerState>()
        .and_then(|state| {
            let mut ctrl = state.controller.lock().ok()?;
            let gen = ctrl.request_hide();
            state.cv.notify_all();
            Some(gen)
        })
        .unwrap_or(0);
    if let Some(window) = app.get_webview_window(LABEL) {
        #[cfg(target_os = "macos")]
        let _ = panel(&window, "hide", generation);
    }
}

pub(super) fn is_visible(app: &tauri::AppHandle) -> bool {
    app.try_state::<OrcaPickerState>()
        .and_then(|state| state.controller.lock().ok().map(|ctrl| ctrl.visible))
        .unwrap_or(false)
}

pub(super) fn clear(app: &tauri::AppHandle) {
    let generation = app
        .try_state::<OrcaPickerState>()
        .and_then(|state| {
            let mut ctrl = state.controller.lock().ok()?;
            ctrl.on_clear();
            state.cv.notify_all();
            Some(ctrl.generation())
        })
        .unwrap_or(0);
    for (label, window) in app.webview_windows() {
        if label.starts_with(PREFIX) {
            #[cfg(target_os = "macos")]
            let _ = panel(&window, "dispose", generation);
            let _ = window.destroy();
        }
    }
}

#[cfg(target_os = "macos")]
fn present(app: &tauri::AppHandle, mode: PickerMode) -> Result<()> {
    let existing = app.get_webview_window(LABEL);
    let state = app.state::<OrcaPickerState>();
    let inst = {
        let mut ctrl = state.controller.lock().map_err(|_| "选择器状态不可用")?;
        let inst = match mode {
            PickerMode::Picker => ctrl.request_show_picker(existing.is_some()),
            PickerMode::Tip(kind) => ctrl.request_show_tip(kind, existing.is_some()),
        };
        state.cv.notify_all();
        inst
    };
    if let Some(window) = existing {
        let _ = window.emit("orca-picker-mode", &inst.display);
        if matches!(inst.mode, PickerMode::Picker) {
            let snap = super::orca_monitor::cached_snapshot(app);
            let _ = window.emit("orca-needs-you-updated", &snap);
        }
        if inst.present_now {
            panel(&window, inst.mode.native_action(false), inst.generation)?;
            if let Some(timer_gen) = inst.auto_hide_gen {
                schedule_tip_auto_hide(app.clone(), timer_gen);
            }
        }
        return Ok(());
    }
    let build_result = tauri::WebviewWindowBuilder::new(
        app,
        LABEL,
        tauri::WebviewUrl::App("index.html?orcaPickerWindow=1".into()),
    )
    .title("Orca 待我决定")
    .inner_size(inst.dimensions.width as f64, inst.dimensions.height as f64)
    .visible(false)
    .focused(false)
    .skip_taskbar(true)
    .disable_drag_drop_handler()
    .build();
    if let Err(err) = build_result {
        if let Ok(mut ctrl) = state.controller.lock() {
            ctrl.on_build_failed(inst.generation);
            state.cv.notify_all();
        }
        return Err(err.into());
    }
    Ok(())
}

#[cfg(target_os = "macos")]
pub(super) fn show(app: &tauri::AppHandle) -> Result<()> {
    present(app, PickerMode::Picker)
}

#[cfg(target_os = "macos")]
pub(super) fn show_tip(app: &tauri::AppHandle, kind: TipKind) -> Result<()> {
    present(app, PickerMode::Tip(kind))
}

#[tauri::command]
pub(super) fn orca_picker_control(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    action: String,
    args: Option<Value>,
) -> std::result::Result<Value, String> {
    if !window.label().starts_with(PREFIX) {
        return Err("仅限 Orca 选择器窗口".into());
    }
    #[cfg(target_os = "macos")]
    {
        match action.as_str() {
            "state" => {
                let state = app.state::<OrcaPickerState>();
                let display = state
                    .controller
                    .lock()
                    .map_err(|_| "选择器状态不可用")?
                    .current_display_state();
                let snap = super::orca_monitor::cached_snapshot(&app);
                let mut out = serde_json::to_value(&display).map_err(|e| e.to_string())?;
                if let Some(obj) = out.as_object_mut() {
                    obj.insert(
                        "snapshot".to_owned(),
                        serde_json::to_value(snap).map_err(|e| e.to_string())?,
                    );
                }
                Ok(out)
            }
            "ready" => {
                let state = app.state::<OrcaPickerState>();
                let (inst, fallback_gen) = {
                    let mut ctrl = state.controller.lock().map_err(|_| "选择器状态不可用")?;
                    let inst = ctrl.on_webview_ready();
                    let gen = ctrl.generation();
                    state.cv.notify_all();
                    (inst, gen)
                };
                if let Some(inst) = inst {
                    let _ = window.emit("orca-picker-mode", &inst.display);
                    if matches!(inst.mode, PickerMode::Picker) {
                        let snap = super::orca_monitor::cached_snapshot(&app);
                        let _ = window.emit("orca-needs-you-updated", &snap);
                    }
                    panel(&window, inst.mode.native_action(true), inst.generation)
                        .map_err(|e| e.to_string())?;
                    if let Some(timer_gen) = inst.auto_hide_gen {
                        schedule_tip_auto_hide(app.clone(), timer_gen);
                    }
                } else {
                    panel(&window, "ready-hidden", fallback_gen).map_err(|e| e.to_string())?;
                }
                Ok(json!(true))
            }
            "hide" => {
                hide(&app);
                Ok(json!(true))
            }
            "snapshot" => {
                let snap = super::orca_monitor::cached_snapshot(&app);
                serde_json::to_value(snap).map_err(|e| e.to_string())
            }
            "refresh" => {
                let home = app.path().home_dir().map_err(|e| e.to_string())?;
                super::orca_monitor::snapshot(&app, &home, &json!({ "forceRefresh": true }))
                    .map_err(|e| e.to_string())
            }
            "open" => {
                let payload = args.unwrap_or(Value::Null);
                let bot_id = payload["botId"].as_str().unwrap_or("").trim();
                let bot_item = payload["botItem"].as_u64();
                if bot_item.is_none() {
                    return Err("Orca 待决定编号无效".into());
                }
                super::orca_bridge::open_bot_item_in_env(
                    &app,
                    bot_id,
                    bot_item,
                    payload["environment"].as_str(),
                )
                .map_err(|e| e.to_string())?;
                hide(&app);
                Ok(json!(true))
            }
            _ => Err("无效的选择器操作".into()),
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, action, args);
        Err("仅支持 macOS".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::thread;

    #[test]
    fn cold_start_tip_defers_auto_hide_until_webview_ready() {
        let mut ctrl = PickerController::default();
        let show = ctrl.request_show_tip(TipKind::Empty, false);
        assert_eq!(show.mode, PickerMode::Tip(TipKind::Empty));
        assert_eq!(
            show.dimensions,
            PanelDimensions {
                width: 320,
                height: 52
            }
        );
        assert!(!show.present_now);
        assert_eq!(show.auto_hide_gen, None);
        assert_eq!(show.display.mode, "tip");
        assert_eq!(show.display.tip_kind, Some(TipKind::Empty));
        assert!(!ctrl.is_timer_active(show.generation));

        let ready = ctrl.on_webview_ready().expect("visible tip should present");
        assert_eq!(ready.mode, PickerMode::Tip(TipKind::Empty));
        assert_eq!(ready.generation, show.generation);
        assert_eq!(ready.auto_hide_gen, Some(show.generation));
        assert_eq!(ready.mode.native_action(true), "ready-tip-empty");
        assert!(ctrl.is_timer_active(show.generation));
    }

    #[test]
    fn repeated_tip_trigger_bumps_generation_and_invalidates_older_timer() {
        let mut ctrl = PickerController::default();
        let first = ctrl.request_show_tip(TipKind::Empty, false);
        let ready = ctrl.on_webview_ready().unwrap();
        let gen1 = ready.generation;
        assert_eq!(gen1, first.generation);

        let second = ctrl.request_show_tip(TipKind::Offline, true);
        assert!(second.present_now);
        assert!(second.generation > gen1);
        assert_eq!(second.auto_hide_gen, Some(second.generation));
        assert_eq!(second.mode.native_action(false), "show-tip-offline");
        assert_eq!(
            second.dimensions,
            PanelDimensions {
                width: 280,
                height: 52
            }
        );

        assert!(!ctrl.is_timer_active(gen1));
        assert!(!ctrl.try_auto_hide(gen1));
        assert!(ctrl.is_timer_active(second.generation));
        assert!(ctrl.try_auto_hide(second.generation));
        assert!(!ctrl.try_auto_hide(second.generation));
    }

    #[test]
    fn switching_from_tip_to_picker_cancels_timer_and_restores_dimensions() {
        let mut ctrl = PickerController::default();
        let tip = ctrl.request_show_tip(TipKind::Offline, false);
        let ready = ctrl.on_webview_ready().unwrap();
        let tip_gen = ready.generation;
        assert_eq!(tip_gen, tip.generation);
        assert!(ctrl.is_timer_active(tip_gen));

        let picker = ctrl.request_show_picker(true);
        assert_eq!(picker.mode, PickerMode::Picker);
        assert!(picker.generation > tip_gen);
        assert!(picker.present_now);
        assert_eq!(picker.auto_hide_gen, None);
        assert_eq!(picker.mode.native_action(false), "show-picker");
        assert_eq!(
            picker.dimensions,
            PanelDimensions {
                width: 560,
                height: 440
            }
        );
        assert_eq!(picker.display.mode, "picker");
        assert_eq!(picker.display.tip_kind, None);
        assert!(!ctrl.is_timer_active(tip_gen));
        assert!(!ctrl.try_auto_hide(tip_gen));
    }

    #[test]
    fn hide_during_cold_start_suppresses_ready_presentation() {
        let mut ctrl = PickerController::default();
        let tip = ctrl.request_show_tip(TipKind::Empty, false);
        let hide_gen = ctrl.request_hide();
        assert!(hide_gen > tip.generation);
        assert!(ctrl.on_webview_ready().is_none());
        assert!(!ctrl.is_timer_active(tip.generation));
    }

    #[test]
    fn wait_for_tip_expiry_cancels_immediately_and_fires_on_deadline() {
        // Cancellation via picker switch wakes wait immediately and returns false.
        let state = Arc::new(OrcaPickerState::default());
        let tip_gen = {
            let mut ctrl = state.controller.lock().unwrap();
            ctrl.request_show_tip(TipKind::Empty, false);
            ctrl.on_webview_ready().unwrap().generation
        };
        let state_bg = Arc::clone(&state);
        let handle = thread::spawn(move || {
            wait_for_tip_expiry(&state_bg, tip_gen, Duration::from_secs(5))
        });
        thread::sleep(Duration::from_millis(25));
        let start = Instant::now();
        {
            let mut ctrl = state.controller.lock().unwrap();
            ctrl.request_show_picker(true);
            state.cv.notify_all();
        }
        assert!(!handle.join().unwrap());
        assert!(start.elapsed() < Duration::from_secs(1));

        // Uninterrupted wait returns true at timeout and transitions panel to hidden.
        let tip_gen_2 = {
            let mut ctrl = state.controller.lock().unwrap();
            ctrl.request_show_tip(TipKind::Offline, true).generation
        };
        let state_bg = Arc::clone(&state);
        let expired = thread::spawn(move || {
            wait_for_tip_expiry(&state_bg, tip_gen_2, Duration::from_millis(40))
        })
        .join()
        .unwrap();
        assert!(expired);
        assert!(!state.controller.lock().unwrap().is_timer_active(tip_gen_2));
    }
}
