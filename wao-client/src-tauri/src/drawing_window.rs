use super::*;

const PREFIX: &str = "drawing-";

pub(super) fn clear(app: &tauri::AppHandle) {
    for (label, window) in app.webview_windows() {
        if label.starts_with(PREFIX) {
            let _ = window.destroy();
        }
    }
}

fn label_for(profile: &str, token: &str) -> Result<String> {
    if token.len() != 36 || !token.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
        return Err("草图窗口编号无效".into());
    }
    Ok(format!("{PREFIX}{}-{token}", hash(profile.as_bytes())))
}

// Only the unlocked main window may create, raise or retire its editor.
// The WebView receives no vault commands or general network capability.
#[cfg(target_os = "macos")]
pub(super) fn control(app: &tauri::AppHandle, profile: &str, args: &Value) -> Result<()> {
    static OPENING: Mutex<()> = Mutex::new(());
    let _opening = OPENING.lock().map_err(|_| "请重试打开草图窗口")?;
    let unlocked = || {
        app.state::<State>()
            .lock()
            .ok()
            .is_some_and(|state| state.as_ref().is_some_and(|vault| vault.profile == profile))
    };
    let label = label_for(profile, text(args, "token")?)?;
    if !unlocked() {
        return Err("工作区已切换".into());
    }
    let existing = app.get_webview_window(&label);
    match text(args, "operation")? {
        "open" => {
            if app
                .webview_windows()
                .keys()
                .any(|key| key.starts_with(PREFIX))
            {
                return Err("草图已在独立窗口打开".into());
            }
            let window = tauri::WebviewWindowBuilder::new(
                app,
                label,
                tauri::WebviewUrl::App("index.html?drawingWindow=1".into()),
            )
            .title("WAO · 草图")
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            .traffic_light_position(tauri::LogicalPosition::new(10., 16.))
            .inner_size(1180., 780.)
            .min_inner_size(480., 400.)
            .visible(false)
            .focused(false)
            .disable_drag_drop_handler()
            .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
            .build()?;
            if !unlocked() {
                let _ = window.destroy();
                return Err("工作区已切换".into());
            }
            window.with_webview(|view| {
                extern "C" {
                    fn wao_install_drawing_navigation(view: *mut std::ffi::c_void);
                    fn wao_prepare_drawing_window(view: *mut std::ffi::c_void);
                }
                unsafe {
                    wao_install_drawing_navigation(view.inner());
                    wao_prepare_drawing_window(view.inner());
                }
            })?;
        }
        "show" => {
            let window = existing.ok_or("草图窗口已关闭")?;
            window.show()?;
            window.unminimize()?;
            window.set_focus()?;
        }
        "close" => {
            if let Some(window) = existing {
                window.destroy()?;
            }
        }
        _ => return Err("无效的草图窗口操作".into()),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn window_is_bound_to_profile_and_opening() {
        let token = "12345678-1234-1234-1234-123456789abc";
        let label = label_for("a", token).unwrap();
        assert!(label.starts_with(PREFIX) && label.ends_with(token));
        assert_ne!(label, label_for("b", token).unwrap());
        assert!(label_for("a", "").is_err());
        assert!(label_for("a", &"/".repeat(36)).is_err());
    }
}
