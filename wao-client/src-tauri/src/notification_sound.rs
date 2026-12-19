use std::ffi::CString;

pub const DEFAULT_SOUND_ID: &str = "bloop";
pub const SUPPORTED_SOUND_IDS: &[&str] = &["bloop", "glass", "pop", "ping", "tink", "none"];

#[cfg(target_os = "macos")]
const BLOOP_AIFF_BYTES: &[u8] = include_bytes!("../resources/sounds/bloop.aiff");

#[cfg(target_os = "macos")]
extern "C" {
    fn wao_play_notification_sound(
        sound_id: *const libc::c_char,
        volume: f32,
        bloop_bytes: *const u8,
        bloop_len: usize,
    ) -> i32;
    fn wao_set_notification_sound_preference(sound_id: *const libc::c_char, volume: f32);
}

pub fn normalize_sound_id(sound: &str) -> &'static str {
    let trimmed = sound.trim();
    for &known in SUPPORTED_SOUND_IDS {
        if known.eq_ignore_ascii_case(trimmed) {
            return known;
        }
    }
    DEFAULT_SOUND_ID
}

pub fn clamp_volume(volume: f32) -> f32 {
    if !volume.is_finite() {
        return 1.0;
    }
    volume.clamp(0.0, 1.0)
}

#[tauri::command]
pub fn play_notification_sound(sound: Option<String>, volume: Option<f32>) -> Result<(), String> {
    let id = normalize_sound_id(sound.as_deref().unwrap_or(DEFAULT_SOUND_ID));
    let vol = clamp_volume(volume.unwrap_or(1.0));

    #[cfg(target_os = "macos")]
    {
        let c_id = CString::new(id).map_err(|_| "提示音名称无效".to_string())?;
        let ok = unsafe {
            wao_play_notification_sound(
                c_id.as_ptr(),
                vol,
                BLOOP_AIFF_BYTES.as_ptr(),
                BLOOP_AIFF_BYTES.len(),
            )
        };
        if ok != 1 {
            return Err("无法播放系统提示音".to_string());
        }
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = (id, vol);
    }

    Ok(())
}

#[tauri::command]
pub fn set_notification_sound_preference(
    sound: Option<String>,
    volume: Option<f32>,
) -> Result<(), String> {
    let id = normalize_sound_id(sound.as_deref().unwrap_or(DEFAULT_SOUND_ID));
    let vol = clamp_volume(volume.unwrap_or(1.0));

    #[cfg(target_os = "macos")]
    {
        let c_id = CString::new(id).map_err(|_| "提示音名称无效".to_string())?;
        unsafe {
            wao_set_notification_sound_preference(c_id.as_ptr(), vol);
        }
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = (id, vol);
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_known_and_unknown_sound_ids() {
        assert_eq!(normalize_sound_id("bloop"), "bloop");
        assert_eq!(normalize_sound_id("  Glass "), "glass");
        assert_eq!(normalize_sound_id("POP"), "pop");
        assert_eq!(normalize_sound_id("ping"), "ping");
        assert_eq!(normalize_sound_id("tink"), "tink");
        assert_eq!(normalize_sound_id("none"), "none");
        assert_eq!(normalize_sound_id(""), DEFAULT_SOUND_ID);
        assert_eq!(normalize_sound_id("unknown-sound"), DEFAULT_SOUND_ID);
    }

    #[test]
    fn clamps_volume_safely() {
        assert_eq!(clamp_volume(0.5), 0.5);
        assert_eq!(clamp_volume(-0.2), 0.0);
        assert_eq!(clamp_volume(1.8), 1.0);
        assert_eq!(clamp_volume(f32::NAN), 1.0);
        assert_eq!(clamp_volume(f32::INFINITY), 1.0);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn embedded_bloop_aiff_has_valid_header() {
        assert!(BLOOP_AIFF_BYTES.len() > 54);
        assert_eq!(&BLOOP_AIFF_BYTES[0..4], b"FORM");
        assert_eq!(&BLOOP_AIFF_BYTES[8..12], b"AIFF");
    }
}
