use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::Path;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, WebviewWindow};

pub const CONFIG_FILE_NAME: &str = "app-icon-config.json";
pub const ICON_FILE_NAME: &str = "app-icon-applied.png";
pub const MAX_PNG_BYTES: usize = 2 * 1024 * 1024;
pub const PNG_MAGIC: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
const MAX_BASE64_LEN: usize = ((MAX_PNG_BYTES + 2) / 3) * 4;

static APP_ICON_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppIconConfig {
    pub mode: String,
    pub preset_id: String,
}

impl Default for AppIconConfig {
    fn default() -> Self {
        Self {
            mode: "preset".to_string(),
            preset_id: "classic".to_string(),
        }
    }
}

impl AppIconConfig {
    fn is_default(&self) -> bool {
        self.mode == "preset" && self.preset_id == "classic"
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppIconApplyPayload {
    pub mode: String,
    pub preset_id: String,
    #[serde(default)]
    pub png_base64: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppIconApplyResult {
    pub applied: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppIconPersisted {
    pub mode: String,
    pub preset_id: String,
    pub has_custom_file: bool,
}

impl Default for AppIconPersisted {
    fn default() -> Self {
        Self {
            mode: "preset".to_string(),
            preset_id: "classic".to_string(),
            has_custom_file: false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RestoreOutcome {
    Default,
    Restored,
    SkippedUnsupported,
    Degraded,
}

pub trait AppIconPlatform {
    fn set_icon_png(&self, bytes: &[u8]) -> Result<bool, String>;
    fn reset_icon(&self) -> Result<bool, String>;
}

pub struct NativeAppIconPlatform;

#[cfg(target_os = "macos")]
extern "C" {
    fn wao_set_application_icon_png(bytes: *const u8, len: usize) -> i32;
    fn wao_reset_application_icon();
}

impl AppIconPlatform for NativeAppIconPlatform {
    fn set_icon_png(&self, bytes: &[u8]) -> Result<bool, String> {
        #[cfg(target_os = "macos")]
        {
            let ok = unsafe { wao_set_application_icon_png(bytes.as_ptr(), bytes.len()) };
            if ok == 1 {
                Ok(true)
            } else {
                Err("应用 macOS Dock 图标失败：PNG 图像无效或无法解码".to_string())
            }
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = bytes;
            Ok(false)
        }
    }

    fn reset_icon(&self) -> Result<bool, String> {
        #[cfg(target_os = "macos")]
        {
            unsafe { wao_reset_application_icon() };
            Ok(true)
        }
        #[cfg(not(target_os = "macos"))]
        {
            Ok(false)
        }
    }
}

pub fn validate_mode(mode: &str) -> Result<&'static str, String> {
    match mode {
        "preset" => Ok("preset"),
        "custom" => Ok("custom"),
        _ => Err("不支持的图标模式，仅支持 preset 或 custom".to_string()),
    }
}

pub fn validate_preset_id(preset_id: &str) -> Result<&'static str, String> {
    match preset_id {
        "classic" => Ok("classic"),
        "indigo" => Ok("indigo"),
        "obsidian" => Ok("obsidian"),
        "aurora" => Ok("aurora"),
        "ink" => Ok("ink"),
        _ => Err("不支持的预设图标标识".to_string()),
    }
}

pub fn strip_data_uri_base64_prefix(raw: &str) -> Result<&str, String> {
    let trimmed = raw.trim();
    if trimmed.len() >= 5 && trimmed[..5].eq_ignore_ascii_case("data:") {
        let Some((header, body)) = trimmed.split_once(',') else {
            return Err("无效的 data URI 图片数据".to_string());
        };
        if header.len() < 7 || !header[header.len() - 7..].eq_ignore_ascii_case(";base64") {
            return Err("仅支持 base64 编码的 data URI 图片数据".to_string());
        }
        Ok(body.trim())
    } else {
        Ok(trimmed)
    }
}

pub fn validate_png_bytes(bytes: &[u8]) -> Result<(), String> {
    if bytes.is_empty() {
        return Err("PNG 图标数据不能为空".to_string());
    }
    if bytes.len() > MAX_PNG_BYTES {
        return Err("PNG 图标大小超过 2 MiB 上限".to_string());
    }
    if bytes.len() < PNG_MAGIC.len() || bytes[..PNG_MAGIC.len()] != PNG_MAGIC {
        return Err("图标文件头不是有效的 PNG 格式".to_string());
    }
    Ok(())
}

pub fn decode_and_validate_png_base64(raw: &str) -> Result<Vec<u8>, String> {
    let encoded = strip_data_uri_base64_prefix(raw)?;
    if encoded.is_empty() {
        return Err("PNG 图标 base64 数据不能为空".to_string());
    }
    if encoded.len() > MAX_BASE64_LEN {
        return Err("PNG 图标大小超过 2 MiB 上限".to_string());
    }
    let bytes = STANDARD
        .decode(encoded)
        .map_err(|_| "PNG 图标 base64 解码失败".to_string())?;
    validate_png_bytes(&bytes)?;
    Ok(bytes)
}

fn read_validated_png_file(path: &Path) -> Result<Vec<u8>, String> {
    let meta = fs::metadata(path).map_err(|e| format!("读取图标文件元数据失败：{e}"))?;
    if !meta.is_file() {
        return Err("图标文件不是常规文件".to_string());
    }
    if meta.len() > MAX_PNG_BYTES as u64 {
        return Err("图标文件大小超过 2 MiB 上限".to_string());
    }
    let bytes = fs::read(path).map_err(|e| format!("读取图标文件失败：{e}"))?;
    validate_png_bytes(&bytes)?;
    Ok(bytes)
}

fn atomic_write_file(dir: &Path, target: &Path, bytes: &[u8]) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("创建应用数据目录失败：{e}"))?;
    let mut temp =
        tempfile::NamedTempFile::new_in(dir).map_err(|e| format!("创建临时文件失败：{e}"))?;
    temp.write_all(bytes)
        .map_err(|e| format!("写入临时文件失败：{e}"))?;
    temp.as_file()
        .sync_all()
        .map_err(|e| format!("刷盘临时文件失败：{e}"))?;
    temp.persist(target)
        .map_err(|e| format!("原子替换文件失败：{}", e.error))?;
    Ok(())
}

fn write_config_atomic(dir: &Path, config: &AppIconConfig) -> Result<(), String> {
    let serialized =
        serde_json::to_vec_pretty(config).map_err(|e| format!("序列化图标配置失败：{e}"))?;
    atomic_write_file(dir, &dir.join(CONFIG_FILE_NAME), &serialized)
}

fn read_and_validate_config(path: &Path) -> Result<AppIconConfig, String> {
    let raw = fs::read(path).map_err(|e| format!("读取图标配置失败：{e}"))?;
    let config: AppIconConfig =
        serde_json::from_slice(&raw).map_err(|e| format!("解析图标配置失败：{e}"))?;
    validate_mode(&config.mode)?;
    validate_preset_id(&config.preset_id)?;
    Ok(config)
}

fn remove_icon_file_if_exists(dir: &Path) -> Result<(), String> {
    let icon_path = dir.join(ICON_FILE_NAME);
    match fs::remove_file(&icon_path) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(format!("删除自定义图标文件失败：{err}")),
    }
}

pub fn reset_icon_in_dir(dir: &Path, platform: &dyn AppIconPlatform) -> Result<bool, String> {
    let _guard = APP_ICON_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    write_config_atomic(dir, &AppIconConfig::default())?;
    remove_icon_file_if_exists(dir)?;
    platform.reset_icon()
}

pub fn apply_icon_in_dir(
    dir: &Path,
    payload: &AppIconApplyPayload,
    platform: &dyn AppIconPlatform,
) -> Result<AppIconApplyResult, String> {
    let mode = validate_mode(&payload.mode)?;
    let preset_id = validate_preset_id(&payload.preset_id)?;
    if mode == "preset" && preset_id == "classic" {
        let applied = reset_icon_in_dir(dir, platform)?;
        return Ok(AppIconApplyResult { applied });
    }
    let raw_b64 = payload
        .png_base64
        .as_deref()
        .ok_or_else(|| "缺少 PNG 图标 base64 数据".to_string())?;
    let png_bytes = decode_and_validate_png_base64(raw_b64)?;

    let _guard = APP_ICON_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let applied = platform.set_icon_png(&png_bytes)?;
    if applied {
        atomic_write_file(dir, &dir.join(ICON_FILE_NAME), &png_bytes)?;
        write_config_atomic(
            dir,
            &AppIconConfig {
                mode: mode.to_string(),
                preset_id: preset_id.to_string(),
            },
        )?;
    }
    Ok(AppIconApplyResult { applied })
}

pub fn get_persisted_icon_in_dir(dir: &Path) -> AppIconPersisted {
    let config_path = dir.join(CONFIG_FILE_NAME);
    let Ok(config) = read_and_validate_config(&config_path) else {
        return AppIconPersisted::default();
    };
    let has_valid_png = read_validated_png_file(&dir.join(ICON_FILE_NAME)).is_ok();
    let has_custom_file = config.mode == "custom" && has_valid_png;
    AppIconPersisted {
        mode: config.mode,
        preset_id: config.preset_id,
        has_custom_file,
    }
}

pub fn restore_persisted_icon_in_dir(dir: &Path, platform: &dyn AppIconPlatform) -> RestoreOutcome {
    let config_path = dir.join(CONFIG_FILE_NAME);
    match fs::metadata(&config_path) {
        Ok(meta) if meta.is_file() => {}
        Ok(_) => {
            eprintln!("[app_icon] 警告：图标配置路径不是常规文件，已安全降级为默认图标");
            return RestoreOutcome::Degraded;
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return RestoreOutcome::Default;
        }
        Err(err) => {
            eprintln!("[app_icon] 警告：读取图标配置元数据失败（{err}），已安全降级为默认图标");
            return RestoreOutcome::Degraded;
        }
    }

    let config = match read_and_validate_config(&config_path) {
        Ok(cfg) => cfg,
        Err(err) => {
            eprintln!("[app_icon] 警告：{err}，已安全降级为默认图标");
            return RestoreOutcome::Degraded;
        }
    };
    if config.is_default() {
        return RestoreOutcome::Default;
    }

    let png_bytes = match read_validated_png_file(&dir.join(ICON_FILE_NAME)) {
        Ok(bytes) => bytes,
        Err(err) => {
            eprintln!("[app_icon] 警告：恢复图标文件校验失败（{err}），已安全降级为默认图标");
            return RestoreOutcome::Degraded;
        }
    };

    match platform.set_icon_png(&png_bytes) {
        Ok(true) => RestoreOutcome::Restored,
        Ok(false) => RestoreOutcome::SkippedUnsupported,
        Err(err) => {
            eprintln!("[app_icon] 警告：冷启动应用图标失败（{err}），已安全降级为默认图标");
            RestoreOutcome::Degraded
        }
    }
}

pub fn restore_on_startup(app: &AppHandle) {
    match app.path().app_data_dir() {
        Ok(dir) => {
            let _ = restore_persisted_icon_in_dir(&dir, &NativeAppIconPlatform);
        }
        Err(err) => {
            eprintln!("[app_icon] 警告：无法解析 app_data_dir（{err}），跳过冷启动图标恢复");
        }
    }
}

fn require_main_window(window: &WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("仅主窗口可操作应用图标".to_string());
    }
    Ok(())
}

#[tauri::command]
pub async fn apply_app_icon(
    app: AppHandle,
    window: WebviewWindow,
    payload: AppIconApplyPayload,
) -> Result<AppIconApplyResult, String> {
    require_main_window(&window)?;
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        apply_icon_in_dir(&dir, &payload, &NativeAppIconPlatform)
    })
    .await
    .map_err(|_| "应用图标任务被中断".to_string())?
}

#[tauri::command]
pub async fn reset_app_icon(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    require_main_window(&window)?;
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let _ = reset_icon_in_dir(&dir, &NativeAppIconPlatform)?;
        Ok(())
    })
    .await
    .map_err(|_| "重置图标任务被中断".to_string())?
}

#[tauri::command]
pub async fn get_persisted_icon(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<AppIconPersisted, String> {
    require_main_window(&window)?;
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || Ok(get_persisted_icon_in_dir(&dir)))
        .await
        .map_err(|_| "读取图标配置任务被中断".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    struct MockPlatform {
        applied: RefCell<Vec<Vec<u8>>>,
        resets: RefCell<usize>,
        apply_result: RefCell<Result<bool, String>>,
    }

    impl MockPlatform {
        fn new() -> Self {
            Self {
                applied: RefCell::new(Vec::new()),
                resets: RefCell::new(0),
                apply_result: RefCell::new(Ok(true)),
            }
        }
    }

    impl AppIconPlatform for MockPlatform {
        fn set_icon_png(&self, bytes: &[u8]) -> Result<bool, String> {
            let res = self.apply_result.borrow().clone()?;
            if res {
                self.applied.borrow_mut().push(bytes.to_vec());
            }
            Ok(res)
        }

        fn reset_icon(&self) -> Result<bool, String> {
            *self.resets.borrow_mut() += 1;
            Ok(true)
        }
    }

    fn sample_png_bytes(total_len: usize) -> Vec<u8> {
        assert!(total_len >= PNG_MAGIC.len());
        let mut out = vec![0x42u8; total_len];
        out[..PNG_MAGIC.len()].copy_from_slice(&PNG_MAGIC);
        out
    }

    #[test]
    fn persists_valid_png_and_restores_on_cold_start() {
        let dir = tempfile::tempdir().unwrap();
        let platform = MockPlatform::new();
        let png = sample_png_bytes(64);
        let b64 = STANDARD.encode(&png);

        let result = apply_icon_in_dir(
            dir.path(),
            &AppIconApplyPayload {
                mode: "custom".to_string(),
                preset_id: "indigo".to_string(),
                png_base64: Some(b64),
            },
            &platform,
        )
        .unwrap();
        assert_eq!(result, AppIconApplyResult { applied: true });
        assert_eq!(platform.applied.borrow().len(), 1);
        assert_eq!(platform.applied.borrow()[0], png);

        let persisted = get_persisted_icon_in_dir(dir.path());
        assert_eq!(
            persisted,
            AppIconPersisted {
                mode: "custom".to_string(),
                preset_id: "indigo".to_string(),
                has_custom_file: true,
            }
        );

        let cold_start_platform = MockPlatform::new();
        let outcome = restore_persisted_icon_in_dir(dir.path(), &cold_start_platform);
        assert_eq!(outcome, RestoreOutcome::Restored);
        assert_eq!(cold_start_platform.applied.borrow().as_slice(), &[png]);

        // Non-classic preset also persists and restores, with has_custom_file == false.
        let preset_png = sample_png_bytes(32);
        let preset_platform = MockPlatform::new();
        apply_icon_in_dir(
            dir.path(),
            &AppIconApplyPayload {
                mode: "preset".to_string(),
                preset_id: "aurora".to_string(),
                png_base64: Some(STANDARD.encode(&preset_png)),
            },
            &preset_platform,
        )
        .unwrap();
        assert_eq!(
            get_persisted_icon_in_dir(dir.path()),
            AppIconPersisted {
                mode: "preset".to_string(),
                preset_id: "aurora".to_string(),
                has_custom_file: false,
            }
        );
        let preset_restore = MockPlatform::new();
        assert_eq!(
            restore_persisted_icon_in_dir(dir.path(), &preset_restore),
            RestoreOutcome::Restored
        );
        assert_eq!(preset_restore.applied.borrow().as_slice(), &[preset_png]);
    }

    #[test]
    fn strips_data_uri_base64_prefix_and_rejects_malformed_data_uri() {
        let dir = tempfile::tempdir().unwrap();
        let platform = MockPlatform::new();
        let png = sample_png_bytes(40);
        let b64 = STANDARD.encode(&png);

        let with_png_prefix = format!("  data:image/png;base64,{b64}  ");
        assert_eq!(decode_and_validate_png_base64(&with_png_prefix).unwrap(), png);

        let with_generic_prefix = format!("DATA:application/octet-stream;BASE64,{b64}");
        assert_eq!(
            decode_and_validate_png_base64(&with_generic_prefix).unwrap(),
            png
        );

        apply_icon_in_dir(
            dir.path(),
            &AppIconApplyPayload {
                mode: "custom".to_string(),
                preset_id: "ink".to_string(),
                png_base64: Some(with_png_prefix),
            },
            &platform,
        )
        .unwrap();
        assert_eq!(platform.applied.borrow().as_slice(), &[png]);

        assert!(strip_data_uri_base64_prefix("data:image/png,notbase64").is_err());
        assert!(strip_data_uri_base64_prefix("data:image/png;base64").is_err());
    }

    #[test]
    fn rejects_invalid_mode_preset_base64_empty_and_non_png_magic() {
        let dir = tempfile::tempdir().unwrap();
        let platform = MockPlatform::new();
        let valid_b64 = STANDARD.encode(sample_png_bytes(24));

        assert!(apply_icon_in_dir(
            dir.path(),
            &AppIconApplyPayload {
                mode: "unknown".to_string(),
                preset_id: "indigo".to_string(),
                png_base64: Some(valid_b64.clone()),
            },
            &platform,
        )
        .is_err());

        assert!(apply_icon_in_dir(
            dir.path(),
            &AppIconApplyPayload {
                mode: "preset".to_string(),
                preset_id: "neon".to_string(),
                png_base64: Some(valid_b64),
            },
            &platform,
        )
        .is_err());

        for bad_b64 in [
            None,
            Some("".to_string()),
            Some("   ".to_string()),
            Some("data:image/png;base64,   ".to_string()),
            Some("!!!not-base64!!!".to_string()),
            Some(STANDARD.encode([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, b'J', b'F'])),
            Some(STANDARD.encode([0x89, b'P', b'N', b'G'])),
            Some(STANDARD.encode(b"plain text not a png")),
        ] {
            assert!(
                apply_icon_in_dir(
                    dir.path(),
                    &AppIconApplyPayload {
                        mode: "custom".to_string(),
                        preset_id: "obsidian".to_string(),
                        png_base64: bad_b64,
                    },
                    &platform,
                )
                .is_err()
            );
        }

        assert!(platform.applied.borrow().is_empty());
        assert!(!dir.path().join(CONFIG_FILE_NAME).exists());
        assert!(!dir.path().join(ICON_FILE_NAME).exists());
    }

    #[test]
    fn enforces_exact_2mib_boundary_without_overwriting_existing_icon() {
        let dir = tempfile::tempdir().unwrap();
        let platform = MockPlatform::new();

        let exact = sample_png_bytes(MAX_PNG_BYTES);
        let res = apply_icon_in_dir(
            dir.path(),
            &AppIconApplyPayload {
                mode: "custom".to_string(),
                preset_id: "indigo".to_string(),
                png_base64: Some(STANDARD.encode(&exact)),
            },
            &platform,
        )
        .unwrap();
        assert_eq!(res, AppIconApplyResult { applied: true });

        let oversized = sample_png_bytes(MAX_PNG_BYTES + 1);
        let err = apply_icon_in_dir(
            dir.path(),
            &AppIconApplyPayload {
                mode: "custom".to_string(),
                preset_id: "aurora".to_string(),
                png_base64: Some(STANDARD.encode(&oversized)),
            },
            &platform,
        );
        assert!(err.is_err());

        assert_eq!(
            get_persisted_icon_in_dir(dir.path()),
            AppIconPersisted {
                mode: "custom".to_string(),
                preset_id: "indigo".to_string(),
                has_custom_file: true,
            }
        );
        assert_eq!(fs::read(dir.path().join(ICON_FILE_NAME)).unwrap().len(), MAX_PNG_BYTES);
    }

    #[test]
    fn classic_apply_and_reset_remove_custom_file_and_restore_default_config() {
        let dir = tempfile::tempdir().unwrap();
        let platform = MockPlatform::new();
        let png = sample_png_bytes(48);

        apply_icon_in_dir(
            dir.path(),
            &AppIconApplyPayload {
                mode: "custom".to_string(),
                preset_id: "obsidian".to_string(),
                png_base64: Some(STANDARD.encode(&png)),
            },
            &platform,
        )
        .unwrap();
        assert!(dir.path().join(ICON_FILE_NAME).exists());

        let classic_res = apply_icon_in_dir(
            dir.path(),
            &AppIconApplyPayload {
                mode: "preset".to_string(),
                preset_id: "classic".to_string(),
                png_base64: None,
            },
            &platform,
        )
        .unwrap();
        assert_eq!(classic_res, AppIconApplyResult { applied: true });
        assert_eq!(*platform.resets.borrow(), 1);
        assert!(!dir.path().join(ICON_FILE_NAME).exists());
        assert_eq!(get_persisted_icon_in_dir(dir.path()), AppIconPersisted::default());

        // Re-apply and test explicit reset_icon_in_dir
        apply_icon_in_dir(
            dir.path(),
            &AppIconApplyPayload {
                mode: "custom".to_string(),
                preset_id: "ink".to_string(),
                png_base64: Some(STANDARD.encode(&png)),
            },
            &platform,
        )
        .unwrap();
        assert!(dir.path().join(ICON_FILE_NAME).exists());
        assert!(reset_icon_in_dir(dir.path(), &platform).unwrap());
        assert_eq!(*platform.resets.borrow(), 2);
        assert!(!dir.path().join(ICON_FILE_NAME).exists());
        assert_eq!(get_persisted_icon_in_dir(dir.path()), AppIconPersisted::default());

        let cold_start = MockPlatform::new();
        assert_eq!(
            restore_persisted_icon_in_dir(dir.path(), &cold_start),
            RestoreOutcome::Default
        );
        assert!(cold_start.applied.borrow().is_empty());
    }

    #[test]
    fn degrades_safely_on_missing_or_corrupted_persisted_files() {
        let platform = MockPlatform::new();

        // Missing config on fresh install -> Default
        let fresh = tempfile::tempdir().unwrap();
        assert_eq!(restore_persisted_icon_in_dir(fresh.path(), &platform), RestoreOutcome::Default);
        assert_eq!(get_persisted_icon_in_dir(fresh.path()), AppIconPersisted::default());

        // Corrupt JSON config -> Degraded
        let bad_json = tempfile::tempdir().unwrap();
        fs::write(bad_json.path().join(CONFIG_FILE_NAME), b"{not valid json").unwrap();
        assert_eq!(
            restore_persisted_icon_in_dir(bad_json.path(), &platform),
            RestoreOutcome::Degraded
        );
        assert_eq!(get_persisted_icon_in_dir(bad_json.path()), AppIconPersisted::default());

        // Invalid enum in JSON -> Degraded
        let bad_enum = tempfile::tempdir().unwrap();
        fs::write(
            bad_enum.path().join(CONFIG_FILE_NAME),
            br#"{"mode":"preset","presetId":"bogus"}"#,
        )
        .unwrap();
        assert_eq!(
            restore_persisted_icon_in_dir(bad_enum.path(), &platform),
            RestoreOutcome::Degraded
        );
        assert_eq!(get_persisted_icon_in_dir(bad_enum.path()), AppIconPersisted::default());

        // Missing PNG file for non-default config -> Degraded
        let missing_png = tempfile::tempdir().unwrap();
        fs::write(
            missing_png.path().join(CONFIG_FILE_NAME),
            br#"{"mode":"custom","presetId":"indigo"}"#,
        )
        .unwrap();
        assert_eq!(
            restore_persisted_icon_in_dir(missing_png.path(), &platform),
            RestoreOutcome::Degraded
        );
        assert_eq!(
            get_persisted_icon_in_dir(missing_png.path()),
            AppIconPersisted {
                mode: "custom".to_string(),
                preset_id: "indigo".to_string(),
                has_custom_file: false,
            }
        );

        // Corrupt PNG magic bytes -> Degraded
        let bad_png = tempfile::tempdir().unwrap();
        fs::write(
            bad_png.path().join(CONFIG_FILE_NAME),
            br#"{"mode":"custom","presetId":"indigo"}"#,
        )
        .unwrap();
        fs::write(bad_png.path().join(ICON_FILE_NAME), b"corrupted data").unwrap();
        assert_eq!(
            restore_persisted_icon_in_dir(bad_png.path(), &platform),
            RestoreOutcome::Degraded
        );
        assert!(!get_persisted_icon_in_dir(bad_png.path()).has_custom_file);

        // Oversized (> 2 MiB) PNG file -> Degraded
        let huge_png = tempfile::tempdir().unwrap();
        fs::write(
            huge_png.path().join(CONFIG_FILE_NAME),
            br#"{"mode":"custom","presetId":"indigo"}"#,
        )
        .unwrap();
        fs::write(huge_png.path().join(ICON_FILE_NAME), sample_png_bytes(MAX_PNG_BYTES + 1))
            .unwrap();
        assert_eq!(
            restore_persisted_icon_in_dir(huge_png.path(), &platform),
            RestoreOutcome::Degraded
        );
        assert!(!get_persisted_icon_in_dir(huge_png.path()).has_custom_file);

        // Platform error on cold start -> Degraded (never panics)
        let fail_apply = tempfile::tempdir().unwrap();
        fs::write(
            fail_apply.path().join(CONFIG_FILE_NAME),
            br#"{"mode":"custom","presetId":"indigo"}"#,
        )
        .unwrap();
        fs::write(fail_apply.path().join(ICON_FILE_NAME), sample_png_bytes(32)).unwrap();
        let failing_platform = MockPlatform::new();
        *failing_platform.apply_result.borrow_mut() = Err("decode failed".to_string());
        assert_eq!(
            restore_persisted_icon_in_dir(fail_apply.path(), &failing_platform),
            RestoreOutcome::Degraded
        );
    }
}
