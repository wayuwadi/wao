use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    ffi::{CStr, CString},
    fs,
    io::Write,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
};
use tauri::Manager;

use super::{communication_label, random, web_protocol, Result, State};

const MAX_CLIPBOARD_IMAGES: usize = 20;
const MAX_CLIPBOARD_IMAGE_BYTES: usize = 20 * 1024 * 1024;
const MAX_CLIPBOARD_TOTAL_BYTES: usize = 60 * 1024 * 1024;
const MAX_CLIPBOARD_TEXT_BYTES: usize = 128 * 1024;
const CLIPBOARD_RETENTION: Duration = Duration::from_secs(3600);
const MAX_RETAINED_BATCHES: usize = 8;

extern "C" {
    fn wao_chat_copy_media_general(
        payload_json: *const libc::c_char,
        out_error: *mut *mut libc::c_char,
    ) -> i32;
    #[cfg(test)]
    fn wao_chat_copy_media_unique_inspect(
        payload_json: *const libc::c_char,
        out_inspect_json: *mut *mut libc::c_char,
        out_error: *mut *mut libc::c_char,
    ) -> i32;
    fn wao_chat_clipboard_free_str(ptr: *mut libc::c_char);
}

fn take_c_string(ptr: *mut libc::c_char) -> Option<String> {
    if ptr.is_null() {
        return None;
    }
    let text = unsafe { CStr::from_ptr(ptr) }.to_string_lossy().into_owned();
    unsafe { wao_chat_clipboard_free_str(ptr) };
    Some(text)
}

#[derive(Debug, Clone)]
pub(super) struct StagedClipboardImage {
    pub(super) file_path: String,
    pub(super) file_name: String,
    pub(super) mime: &'static str,
}

#[derive(Debug, Clone)]
pub(super) enum ClipboardSegment {
    Text { text: String, html: Option<String> },
    Image { image_index: usize },
}

pub(super) fn detect_image_format(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some(("png", "image/png"))
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some(("jpg", "image/jpeg"))
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some(("gif", "image/gif"))
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some(("webp", "image/webp"))
    } else if bytes.len() >= 2 && &bytes[0..2] == b"BM" {
        Some(("bmp", "image/bmp"))
    } else if bytes.starts_with(b"II*\0") || bytes.starts_with(b"MM\0*") {
        Some(("tiff", "image/tiff"))
    } else {
        None
    }
}

fn is_valid_batch_id(raw: &str) -> bool {
    !raw.is_empty()
        && raw.len() <= 64
        && raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub(super) fn sanitize_clipboard_filename(raw: &str, index: usize, ext: &str) -> String {
    let base = raw
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .chars()
        .map(|ch| {
            if ch.is_control() || "/\\:*?\"<>|".contains(ch) {
                '_'
            } else {
                ch
            }
        })
        .collect::<String>();
    let trimmed = base.trim_matches(|c: char| c == ' ' || c == '.');
    let safe = if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        format!("image-{index}.{ext}")
    } else {
        let lower = trimmed.to_ascii_lowercase();
        let has_matching_image_ext = [
            ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".tif", ".tiff",
        ]
        .iter()
        .any(|suffix| lower.ends_with(suffix));
        if has_matching_image_ext {
            if let Some((stem, orig_ext)) = trimmed.rsplit_once('.') {
                let keep_ext = orig_ext.to_ascii_lowercase();
                let compatible = keep_ext == ext
                    || (ext == "jpg" && keep_ext == "jpeg")
                    || (ext == "tiff" && keep_ext == "tif");
                if compatible {
                    trimmed.to_owned()
                } else {
                    let clean_stem = stem.trim_end_matches('.');
                    let clean_stem = if clean_stem.is_empty() {
                        format!("image-{index}")
                    } else {
                        clean_stem.to_owned()
                    };
                    format!("{clean_stem}.{ext}")
                }
            } else {
                format!("{trimmed}.{ext}")
            }
        } else {
            format!("{trimmed}.{ext}")
        }
    };
    if safe.chars().count() <= 120 {
        return safe;
    }
    let suffix = format!(".{ext}");
    let keep = 120usize.saturating_sub(suffix.chars().count()).max(1);
    let stem = safe.rsplit_once('.').map(|(s, _)| s).unwrap_or(&safe);
    let short_stem: String = stem.chars().take(keep).collect();
    format!("{short_stem}{suffix}")
}

fn ensure_private_dir(dir: &Path) -> Result<()> {
    fs::create_dir_all(dir)?;
    fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
    Ok(())
}

pub(super) fn cleanup_old_clipboard_dirs(
    root: &Path,
    now: SystemTime,
    max_age: Duration,
    max_keep: usize,
) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    let mut dirs: Vec<(SystemTime, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_dir() {
            continue;
        }
        let modified = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        if let Ok(elapsed) = now.duration_since(modified) {
            if elapsed > max_age {
                let _ = fs::remove_dir_all(&path);
                continue;
            }
        }
        dirs.push((modified, path));
    }
    if dirs.len() > max_keep {
        dirs.sort_by_key(|(modified, _)| *modified);
        let remove_count = dirs.len() - max_keep;
        for (_, path) in dirs.into_iter().take(remove_count) {
            let _ = fs::remove_dir_all(&path);
        }
    }
}

pub(super) fn stage_clipboard_images(
    root: &Path,
    batch_id: &str,
    items: &[(String, &'static str, &'static str, Vec<u8>)],
) -> Result<(PathBuf, Vec<StagedClipboardImage>)> {
    if !is_valid_batch_id(batch_id) {
        return Err("剪贴板临时目录标识无效".into());
    }
    if items.is_empty() {
        return Err("没有可复制的图片".into());
    }
    ensure_private_dir(root)?;
    cleanup_old_clipboard_dirs(root, SystemTime::now(), CLIPBOARD_RETENTION, MAX_RETAINED_BATCHES);

    let batch_dir = root.join(batch_id);
    ensure_private_dir(&batch_dir)?;

    let mut staged = Vec::with_capacity(items.len());
    for (idx, (raw_name, ext, mime, bytes)) in items.iter().enumerate() {
        if bytes.is_empty() || bytes.len() > MAX_CLIPBOARD_IMAGE_BYTES {
            let _ = fs::remove_dir_all(&batch_dir);
            return Err(format!("图片「{raw_name}」为空或超过 20 MB 上限").into());
        }
        let safe_name = sanitize_clipboard_filename(raw_name, idx + 1, ext);
        let target_name = format!("{:02}-{safe_name}", idx + 1);
        let target_path = batch_dir.join(&target_name);
        if let Err(err) = fs::File::create(&target_path).and_then(|mut file| {
            file.write_all(bytes)?;
            file.flush()
        }) {
            let _ = fs::remove_dir_all(&batch_dir);
            return Err(format!("暂存图片「{raw_name}」失败：{err}").into());
        }
        if let Err(err) = fs::set_permissions(&target_path, fs::Permissions::from_mode(0o600)) {
            let _ = fs::remove_dir_all(&batch_dir);
            return Err(format!("设置图片权限失败：{err}").into());
        }
        staged.push(StagedClipboardImage {
            file_path: target_path.to_string_lossy().into_owned(),
            file_name: safe_name,
            mime,
        });
    }
    Ok((batch_dir, staged))
}

fn escape_html(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn plain_text_to_html_fragment(text: &str) -> String {
    text.split('\n')
        .map(|line| format!("<p>{}</p>", escape_html(line)))
        .collect::<Vec<_>>()
        .join("")
}

fn is_safe_html_snippet(raw: &str) -> bool {
    let lower = raw.to_ascii_lowercase();
    if lower.contains("<script")
        || lower.contains("<style")
        || lower.contains("<iframe")
        || lower.contains("<object")
        || lower.contains("<embed")
        || lower.contains("javascript:")
        || lower.contains("vbscript:")
        || lower.contains("data-chat-attachment")
    {
        return false;
    }
    // Reject inline event handlers such as onclick= / onerror=.
    let bytes = lower.as_bytes();
    for i in 0..bytes.len().saturating_sub(3) {
        if bytes[i] == b' ' || bytes[i] == b'\t' || bytes[i] == b'\n' || bytes[i] == b'/' {
            let rest = &lower[i + 1..];
            if rest.starts_with("on") && rest[2..].chars().take_while(|c| c.is_ascii_alphabetic()).count() >= 2 {
                let after = rest[2..].trim_start_matches(|c: char| c.is_ascii_alphabetic());
                if after.trim_start().starts_with('=') {
                    return false;
                }
            }
        }
    }
    true
}

pub(super) fn build_rich_html(
    segments: &[ClipboardSegment],
    staged: &[StagedClipboardImage],
    raw_bytes: &[Vec<u8>],
) -> String {
    let mut out = String::from("<meta charset=\"utf-8\"><div>");
    for seg in segments {
        match seg {
            ClipboardSegment::Text { text, html } => {
                if text.is_empty() && html.as_deref().is_none_or(str::is_empty) {
                    continue;
                }
                if let Some(snippet) = html.as_deref().filter(|s| !s.is_empty() && is_safe_html_snippet(s)) {
                    out.push_str(snippet);
                } else {
                    out.push_str(&plain_text_to_html_fragment(text));
                }
            }
            ClipboardSegment::Image { image_index } => {
                let Some(img) = staged.get(*image_index) else {
                    continue;
                };
                let Some(bytes) = raw_bytes.get(*image_index) else {
                    continue;
                };
                let b64 = STANDARD.encode(bytes);
                let alt = escape_html(&img.file_name);
                out.push_str(&format!(
                    "<p><img src=\"data:{};base64,{b64}\" alt=\"{alt}\" style=\"max-width:100%;height:auto;\"></p>",
                    img.mime
                ));
            }
        }
    }
    out.push_str("</div>");
    out
}

fn parse_segments(args: &Value, image_count: usize, fallback_text: &str) -> Vec<ClipboardSegment> {
    let mut out = Vec::new();
    if let Some(arr) = args.get("segments").and_then(Value::as_array) {
        for item in arr {
            match item.get("kind").and_then(Value::as_str) {
                Some("text") => {
                    let text = item.get("text").and_then(Value::as_str).unwrap_or("");
                    let html = item
                        .get("html")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .map(str::to_owned);
                    if !text.is_empty() || html.is_some() {
                        out.push(ClipboardSegment::Text {
                            text: text.to_owned(),
                            html,
                        });
                    }
                }
                Some("image") => {
                    if let Some(idx) = item.get("imageIndex").and_then(Value::as_u64) {
                        let idx = idx as usize;
                        if idx < image_count {
                            out.push(ClipboardSegment::Image { image_index: idx });
                        }
                    }
                }
                _ => {}
            }
        }
    }
    if out.is_empty() {
        if !fallback_text.is_empty() {
            out.push(ClipboardSegment::Text {
                text: fallback_text.to_owned(),
                html: None,
            });
        }
        for i in 0..image_count {
            out.push(ClipboardSegment::Image { image_index: i });
        }
    }
    out
}

pub(super) fn resolve_clipboard_filename(
    requested: Option<&str>,
    content_disposition: &str,
    index: usize,
) -> String {
    let trimmed = requested.map(str::trim).filter(|s| !s.is_empty());
    if let Some(name) = trimmed.filter(|s| !s.eq_ignore_ascii_case("image.png")) {
        return name.to_owned();
    }
    if let Some(from_header) = web_protocol::extract_disposition_filename(content_disposition) {
        return from_header;
    }
    trimmed
        .map(str::to_owned)
        .unwrap_or_else(|| format!("image-{index}.png"))
}

pub(super) fn copy_chat_media(app: &tauri::AppHandle, label: &str, args: &Value) -> Result<Value> {
    let state = app.state::<State>();
    {
        let session = state.http_session().ok_or("请先解锁当前工作区")?;
        if label != "main" && label != communication_label(&session.profile) {
            return Err("工作区已切换".into());
        }
    }

    let mode = args.get("mode").and_then(Value::as_str).unwrap_or("");
    let is_rich = match mode {
        "rich" => true,
        "image" => false,
        _ => return Err("不支持的复制模式".into()),
    };

    let raw_images = args
        .get("images")
        .and_then(Value::as_array)
        .ok_or("缺少图片列表")?;
    if raw_images.is_empty() {
        return Err("没有可复制的图片".into());
    }
    if raw_images.len() > MAX_CLIPBOARD_IMAGES {
        return Err("单次最多复制 20 张图片".into());
    }

    let text = if is_rich {
        let raw_text = args.get("text").and_then(Value::as_str).unwrap_or("");
        if raw_text.trim().is_empty() {
            return Err("图文复制缺少正文内容".into());
        }
        if raw_text.len() > MAX_CLIPBOARD_TEXT_BYTES {
            return Err("正文过长，无法写入剪贴板".into());
        }
        raw_text.to_owned()
    } else {
        String::new()
    };

    let mut total_bytes = 0usize;
    let mut fetched: Vec<(String, &'static str, &'static str, Vec<u8>)> =
        Vec::with_capacity(raw_images.len());
    let mut raw_bytes_list: Vec<Vec<u8>> = Vec::with_capacity(raw_images.len());

    for (idx, item) in raw_images.iter().enumerate() {
        let requested_name = item
            .get("fileName")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let fallback_name = requested_name
            .map(str::to_owned)
            .unwrap_or_else(|| format!("image-{}.png", idx + 1));

        let (file_name, bytes) =
            if let Some(path) = item.get("path").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                let entry = web_protocol::fetch_chat_file_entry(app, label, path)
                    .map_err(|err| format!("未能读取图片「{fallback_name}」：{err}"))?;
                let resolved = resolve_clipboard_filename(
                    requested_name,
                    &entry.content_disposition,
                    idx + 1,
                );
                (resolved, entry.bytes)
            } else if let Some(b64) = item
                .get("dataBase64")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            {
                if b64.len() > ((MAX_CLIPBOARD_IMAGE_BYTES + 2) / 3) * 4 {
                    return Err(format!("图片「{fallback_name}」超过 20 MB 上限").into());
                }
                let decoded = STANDARD
                    .decode(b64)
                    .map_err(|_| format!("图片「{fallback_name}」编码无效，请重试"))?;
                (fallback_name.clone(), decoded)
            } else {
                return Err(format!("缺少图片「{fallback_name}」的数据").into());
            };

        if bytes.is_empty() || bytes.len() > MAX_CLIPBOARD_IMAGE_BYTES {
            return Err(format!("图片「{file_name}」为空或超过 20 MB 上限").into());
        }
        total_bytes = total_bytes.saturating_add(bytes.len());
        if total_bytes > MAX_CLIPBOARD_TOTAL_BYTES {
            return Err("图片总大小超过 60 MB 上限".into());
        }
        let Some((ext, mime)) = detect_image_format(&bytes) else {
            return Err("图片内容无效，请重试".into());
        };
        raw_bytes_list.push(bytes.clone());
        fetched.push((file_name, ext, mime, bytes));
    }

    let clipboard_root = app.path().app_cache_dir()?.join("clipboard");
    let batch_id = format!("clip_{}", &random()?[..24]);
    let (batch_dir, staged) = stage_clipboard_images(&clipboard_root, &batch_id, &fetched)?;

    let segments = if is_rich {
        parse_segments(args, staged.len(), &text)
    } else {
        (0..staged.len())
            .map(|image_index| ClipboardSegment::Image { image_index })
            .collect()
    };

    let html = if is_rich {
        build_rich_html(&segments, &staged, &raw_bytes_list)
    } else {
        String::new()
    };

    let payload = json!({
        "mode": if is_rich { "rich" } else { "image" },
        "text": text,
        "html": html,
        "segments": segments.iter().map(|seg| match seg {
            ClipboardSegment::Text { text, .. } => json!({ "kind": "text", "text": text }),
            ClipboardSegment::Image { image_index } => json!({ "kind": "image", "imageIndex": image_index }),
        }).collect::<Vec<_>>(),
        "images": staged.iter().map(|img| json!({
            "filePath": img.file_path,
            "fileName": img.file_name,
            "mime": img.mime,
        })).collect::<Vec<_>>(),
    });

    let c_payload = CString::new(payload.to_string()).map_err(|_| "剪贴板参数包含非法字符")?;
    let mut err_ptr: *mut libc::c_char = std::ptr::null_mut();
    let ok = unsafe { wao_chat_copy_media_general(c_payload.as_ptr(), &mut err_ptr) };
    if ok == 0 {
        let _ = fs::remove_dir_all(&batch_dir);
        let msg = take_c_string(err_ptr).unwrap_or_else(|| "写入系统剪贴板失败，请重试".to_owned());
        return Err(msg.into());
    }
    let _ = take_c_string(err_ptr);

    Ok(json!({
        "imageCount": staged.len(),
        "hasText": is_rich,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn crc32(bytes: &[u8]) -> u32 {
        let mut crc = 0xffff_ffffu32;
        for &b in bytes {
            crc ^= u32::from(b);
            for _ in 0..8 {
                if crc & 1 != 0 {
                    crc = (crc >> 1) ^ 0xedb8_8320;
                } else {
                    crc >>= 1;
                }
            }
        }
        !crc
    }

    fn png_chunk(tag: &[u8; 4], data: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(12 + data.len());
        out.extend_from_slice(&(data.len() as u32).to_be_bytes());
        out.extend_from_slice(tag);
        out.extend_from_slice(data);
        let mut crc_input = Vec::with_capacity(4 + data.len());
        crc_input.extend_from_slice(tag);
        crc_input.extend_from_slice(data);
        out.extend_from_slice(&crc32(&crc_input).to_be_bytes());
        out
    }

    fn adler32(bytes: &[u8]) -> u32 {
        let mut a = 1u32;
        let mut b = 0u32;
        for &x in bytes {
            a = (a + u32::from(x)) % 65521;
            b = (b + a) % 65521;
        }
        (b << 16) | a
    }

    fn tiny_png(r: u8, g: u8, b: u8) -> Vec<u8> {
        // Valid 2x2 RGB PNG with uncompressed zlib stored block.
        let mut out = vec![0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
        let mut ihdr = Vec::new();
        ihdr.extend_from_slice(&2u32.to_be_bytes());
        ihdr.extend_from_slice(&2u32.to_be_bytes());
        ihdr.extend_from_slice(&[8, 2, 0, 0, 0]);
        out.extend(png_chunk(b"IHDR", &ihdr));
        let raw = vec![
            0, r, g, b, r, g, b,
            0, r, g, b, r, g, b,
        ];
        let mut zlib = vec![0x78, 0x01, 0x01];
        zlib.extend_from_slice(&(raw.len() as u16).to_le_bytes());
        zlib.extend_from_slice(&(!(raw.len() as u16)).to_le_bytes());
        zlib.extend_from_slice(&raw);
        zlib.extend_from_slice(&adler32(&raw).to_be_bytes());
        out.extend(png_chunk(b"IDAT", &zlib));
        out.extend(png_chunk(b"IEND", &[]));
        out
    }

    fn tiny_gif() -> Vec<u8> {
        // Minimal valid 1x1 GIF89a.
        vec![
            b'G', b'I', b'F', b'8', b'9', b'a', 0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00,
            0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00,
            0x01, 0x00, 0x00, 0x02, 0x02, 0x44, 0x01, 0x00, 0x3b,
        ]
    }

    fn tiny_jpeg() -> Vec<u8> {
        // Generate a real valid 2x2 JPEG using macOS built-in sips from tiny_png.
        let dir = tempfile::tempdir().unwrap();
        let png_path = dir.path().join("in.png");
        let jpg_path = dir.path().join("out.jpg");
        fs::write(&png_path, tiny_png(120, 160, 200)).unwrap();
        let status = std::process::Command::new("/usr/bin/sips")
            .args(["-s", "format", "jpeg"])
            .arg(&png_path)
            .args(["--out"])
            .arg(&jpg_path)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .expect("sips failed to run");
        assert!(status.success(), "sips jpeg conversion failed");
        fs::read(&jpg_path).unwrap()
    }

    fn inspect_private(payload: &Value) -> Value {
        let c_payload = CString::new(payload.to_string()).unwrap();
        let mut out_ptr: *mut libc::c_char = std::ptr::null_mut();
        let mut err_ptr: *mut libc::c_char = std::ptr::null_mut();
        let ok = unsafe {
            wao_chat_copy_media_unique_inspect(c_payload.as_ptr(), &mut out_ptr, &mut err_ptr)
        };
        let err = take_c_string(err_ptr);
        assert_eq!(ok, 1, "private pasteboard write failed: {err:?}");
        let raw = take_c_string(out_ptr).expect("missing inspect json");
        serde_json::from_str(&raw).unwrap()
    }

    #[test]
    fn private_pasteboard_pure_single_image_png_jpeg_gif() {
        let dir = tempfile::tempdir().unwrap();
        for (idx, (name, bytes, expect_gif)) in [
            ("shot.png", tiny_png(22, 120, 210), false),
            ("photo.jpg", tiny_jpeg(), false),
            ("anim.gif", tiny_gif(), true),
        ]
        .into_iter()
        .enumerate()
        {
            let (ext, mime) = detect_image_format(&bytes).unwrap();
            let (batch_dir, staged) = stage_clipboard_images(
                dir.path(),
                &format!("single_{idx}"),
                &[(name.to_owned(), ext, mime, bytes)],
            )
            .unwrap();
            assert_eq!(fs::metadata(&batch_dir).unwrap().permissions().mode() & 0o777, 0o700);
            assert_eq!(
                fs::metadata(&staged[0].file_path).unwrap().permissions().mode() & 0o777,
                0o600
            );
            let payload = json!({
                "mode": "image",
                "text": "",
                "html": "",
                "segments": [{ "kind": "image", "imageIndex": 0 }],
                "images": [{
                    "filePath": staged[0].file_path,
                    "fileName": staged[0].file_name,
                    "mime": staged[0].mime,
                }],
            });
            let report = inspect_private(&payload);
            println!("pure_single[{name}] types={}", report["types"]);
            assert_eq!(report["itemCount"].as_u64(), Some(1));
            assert_eq!(report["fileUrls"].as_array().unwrap().len(), 1);
            assert!(Path::new(report["fileUrls"][0].as_str().unwrap()).is_file());
            assert!(report["pngLen"].as_u64().unwrap() > 0);
            assert_eq!(report["pngValid"].as_bool(), Some(true));
            assert!(report["tiffLen"].as_u64().unwrap() > 0);
            if expect_gif {
                assert!(report["gifLen"].as_u64().unwrap() > 0);
            }
            assert!(report["plainText"].is_null());
            assert!(report["html"].is_null());
            assert_eq!(report["rtfdLen"].as_u64(), Some(0));
        }
    }

    #[test]
    fn private_pasteboard_pure_multi_image() {
        let dir = tempfile::tempdir().unwrap();
        let png = tiny_png(255, 100, 50);
        let gif = tiny_gif();
        let (_, staged) = stage_clipboard_images(
            dir.path(),
            "multi_pure",
            &[
                ("first.png".to_owned(), "png", "image/png", png),
                ("second.gif".to_owned(), "gif", "image/gif", gif),
            ],
        )
        .unwrap();
        let payload = json!({
            "mode": "image",
            "text": "",
            "html": "",
            "segments": [
                { "kind": "image", "imageIndex": 0 },
                { "kind": "image", "imageIndex": 1 }
            ],
            "images": staged.iter().map(|img| json!({
                "filePath": img.file_path,
                "fileName": img.file_name,
                "mime": img.mime,
            })).collect::<Vec<_>>(),
        });
        let report = inspect_private(&payload);
        println!("pure_multi types={} itemTypes={}", report["types"], report["itemTypes"]);
        assert_eq!(report["itemCount"].as_u64(), Some(2));
        assert_eq!(report["fileUrls"].as_array().unwrap().len(), 2);
        for url in report["fileUrls"].as_array().unwrap() {
            assert!(Path::new(url.as_str().unwrap()).is_file());
        }
        assert!(report["pngLen"].as_u64().unwrap() > 0);
        assert_eq!(report["pngValid"].as_bool(), Some(true));
        assert!(report["tiffLen"].as_u64().unwrap() > 0);
        assert!(report["plainText"].is_null());
        assert!(report["html"].is_null());
        assert_eq!(report["rtfdLen"].as_u64(), Some(0));
    }

    #[test]
    fn private_pasteboard_rich_single_image_and_text() {
        let dir = tempfile::tempdir().unwrap();
        let png = tiny_png(40, 180, 90);
        let (_, staged) = stage_clipboard_images(
            dir.path(),
            "rich_single",
            &[("feedback.png".to_owned(), "png", "image/png", png.clone())],
        )
        .unwrap();
        let segments = vec![
            ClipboardSegment::Text {
                text: "请看截图反馈".to_owned(),
                html: None,
            },
            ClipboardSegment::Image { image_index: 0 },
        ];
        let html = build_rich_html(&segments, &staged, &[png]);
        let payload = json!({
            "mode": "rich",
            "text": "请看截图反馈",
            "html": html,
            "segments": [
                { "kind": "text", "text": "请看截图反馈" },
                { "kind": "image", "imageIndex": 0 }
            ],
            "images": [{
                "filePath": staged[0].file_path,
                "fileName": staged[0].file_name,
                "mime": staged[0].mime,
            }],
        });
        let report = inspect_private(&payload);
        println!("rich_single types={} itemTypes={}", report["types"], report["itemTypes"]);
        assert_eq!(report["itemCount"].as_u64(), Some(1));
        assert_eq!(report["fileUrls"].as_array().unwrap().len(), 1);
        assert_eq!(report["pngValid"].as_bool(), Some(true));
        assert!(report["tiffLen"].as_u64().unwrap() > 0);
        assert!(report["rtfdLen"].as_u64().unwrap() > 0);
        assert_eq!(report["rtfdAttachmentCount"].as_u64(), Some(1));
        assert!(report["rtfdAttachmentSizes"][0].as_u64().unwrap() > 0);
        let rtfd_text = report["rtfdText"].as_str().unwrap();
        assert!(rtfd_text.contains("请看截图反馈"));
        assert!(!rtfd_text.contains("[图片]"));
        let out_html = report["html"].as_str().unwrap();
        assert!(out_html.contains("<meta charset=\"utf-8\">"));
        assert!(out_html.contains("data:image/png;base64,"));
        assert!(out_html.contains("请看截图反馈"));
        assert!(!out_html.contains("[图片]"));
        let plain = report["plainText"].as_str().unwrap();
        assert_eq!(plain, "请看截图反馈");
        assert!(!plain.contains("[图片]"));
    }

    #[test]
    fn private_pasteboard_rich_multi_image_interleaved_text() {
        let dir = tempfile::tempdir().unwrap();
        let png1 = tiny_png(10, 20, 30);
        let png2 = tiny_png(200, 150, 100);
        let (_, staged) = stage_clipboard_images(
            dir.path(),
            "rich_multi",
            &[
                ("one.png".to_owned(), "png", "image/png", png1.clone()),
                ("two.png".to_owned(), "png", "image/png", png2.clone()),
            ],
        )
        .unwrap();
        let segments = vec![
            ClipboardSegment::Text {
                text: "第一段".to_owned(),
                html: None,
            },
            ClipboardSegment::Image { image_index: 0 },
            ClipboardSegment::Text {
                text: "第二段".to_owned(),
                html: None,
            },
            ClipboardSegment::Image { image_index: 1 },
        ];
        let html = build_rich_html(&segments, &staged, &[png1, png2]);
        let payload = json!({
            "mode": "rich",
            "text": "第一段\n第二段",
            "html": html,
            "segments": [
                { "kind": "text", "text": "第一段" },
                { "kind": "image", "imageIndex": 0 },
                { "kind": "text", "text": "第二段" },
                { "kind": "image", "imageIndex": 1 }
            ],
            "images": staged.iter().map(|img| json!({
                "filePath": img.file_path,
                "fileName": img.file_name,
                "mime": img.mime,
            })).collect::<Vec<_>>(),
        });
        let report = inspect_private(&payload);
        println!("rich_multi types={} itemTypes={}", report["types"], report["itemTypes"]);
        assert_eq!(report["itemCount"].as_u64(), Some(2));
        assert_eq!(report["fileUrls"].as_array().unwrap().len(), 2);
        assert_eq!(report["pngValid"].as_bool(), Some(true));
        assert!(report["tiffLen"].as_u64().unwrap() > 0);
        assert!(report["rtfdLen"].as_u64().unwrap() > 0);
        assert_eq!(report["rtfdAttachmentCount"].as_u64(), Some(2));
        for size in report["rtfdAttachmentSizes"].as_array().unwrap() {
            assert!(size.as_u64().unwrap() > 0);
        }
        let rtfd_text = report["rtfdText"].as_str().unwrap();
        assert!(rtfd_text.contains("第一段"));
        assert!(rtfd_text.contains("第二段"));
        assert!(!rtfd_text.contains("[图片]"));
        let out_html = report["html"].as_str().unwrap();
        assert_eq!(out_html.matches("data:image/png;base64,").count(), 2);
        let p1 = out_html.find("第一段").unwrap();
        let i1 = out_html.find("one.png").unwrap();
        let p2 = out_html.find("第二段").unwrap();
        let i2 = out_html.find("two.png").unwrap();
        assert!(p1 < i1 && i1 < p2 && p2 < i2);
        assert!(!out_html.contains("[图片]"));
        assert_eq!(report["plainText"].as_str(), Some("第一段\n第二段"));
        assert!(!report["plainText"].as_str().unwrap().contains("[图片]"));
    }

    #[test]
    fn staging_sanitizes_cleans_rejects_bad_bytes_and_escapes_html() {
        assert_eq!(detect_image_format(b"<html>error</html>"), None);
        assert_eq!(detect_image_format(b""), None);
        assert_eq!(sanitize_clipboard_filename("../../evil:name", 1, "png"), "evil_name.png");
        assert_eq!(sanitize_clipboard_filename("photo.jpeg", 1, "jpg"), "photo.jpeg");
        assert_eq!(sanitize_clipboard_filename("wrong.jpg", 1, "png"), "wrong.png");

        let dir = tempfile::tempdir().unwrap();
        let old_dir = dir.path().join("old_batch");
        fs::create_dir(&old_dir).unwrap();
        let link = dir.path().join("keep_symlink");
        std::os::unix::fs::symlink(&old_dir, &link).unwrap();
        cleanup_old_clipboard_dirs(dir.path(), SystemTime::now() + Duration::from_secs(7200), CLIPBOARD_RETENTION, 8);
        assert!(!old_dir.exists());
        assert!(fs::symlink_metadata(&link).unwrap().file_type().is_symlink());

        // Retain at most max_keep recent batches.
        let keep_root = tempfile::tempdir().unwrap();
        for i in 0..4 {
            let d = keep_root.path().join(format!("b{i}"));
            fs::create_dir(&d).unwrap();
            std::thread::sleep(Duration::from_millis(15));
        }
        cleanup_old_clipboard_dirs(keep_root.path(), SystemTime::now(), Duration::from_secs(3600), 2);
        let remaining: Vec<_> = fs::read_dir(keep_root.path()).unwrap().collect();
        assert_eq!(remaining.len(), 2);

        let html = build_rich_html(
            &[ClipboardSegment::Text {
                text: "<script>alert(1)</script>".to_owned(),
                html: Some("<script>alert(1)</script>".to_owned()),
            }],
            &[],
            &[],
        );
        assert!(!html.contains("<script>"));
        assert!(html.contains("&lt;script&gt;alert(1)&lt;/script&gt;"));
    }

    fn sized_png(width: u32, height: u32, r: u8, g: u8, b: u8) -> Vec<u8> {
        let mut out = vec![0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
        let mut ihdr = Vec::new();
        ihdr.extend_from_slice(&width.to_be_bytes());
        ihdr.extend_from_slice(&height.to_be_bytes());
        ihdr.extend_from_slice(&[8, 2, 0, 0, 0]);
        out.extend(png_chunk(b"IHDR", &ihdr));
        let row_bytes = 1 + (width as usize) * 3;
        let mut raw = Vec::with_capacity((height as usize) * row_bytes);
        for _ in 0..height {
            raw.push(0);
            for _ in 0..width {
                raw.extend_from_slice(&[r, g, b]);
            }
        }
        let mut zlib = vec![0x78, 0x01];
        let chunks: Vec<&[u8]> = raw.chunks(65535).collect();
        for (idx, chunk) in chunks.iter().enumerate() {
            let is_last = idx + 1 == chunks.len();
            zlib.push(if is_last { 0x01 } else { 0x00 });
            let len = chunk.len() as u16;
            zlib.extend_from_slice(&len.to_le_bytes());
            zlib.extend_from_slice(&(!len).to_le_bytes());
            zlib.extend_from_slice(chunk);
        }
        zlib.extend_from_slice(&adler32(&raw).to_be_bytes());
        out.extend(png_chunk(b"IDAT", &zlib));
        out.extend(png_chunk(b"IEND", &[]));
        out
    }

    #[test]
    fn resolve_clipboard_filename_prefers_explicit_name_then_header() {
        assert_eq!(
            resolve_clipboard_filename(Some("设计稿.png"), "attachment; filename=\"other.png\"", 1),
            "设计稿.png"
        );
        assert_eq!(
            resolve_clipboard_filename(
                Some("image.png"),
                "attachment; filename=\"fallback.png\"; filename*=UTF-8''%E6%A1%8C%E9%9D%A2%E6%88%AA%E5%9B%BE.png",
                1
            ),
            "桌面截图.png"
        );
        assert_eq!(resolve_clipboard_filename(Some("image.png"), "", 1), "image.png");
        assert_eq!(resolve_clipboard_filename(None, "", 3), "image-3.png");
    }

    #[test]
    fn private_pasteboard_high_res_screenshot_image() {
        let dir = tempfile::tempdir().unwrap();
        let bytes = sized_png(512, 320, 36, 98, 180);
        let (ext, mime) = detect_image_format(&bytes).unwrap();
        let file_name = resolve_clipboard_filename(
            Some("image.png"),
            "attachment; filename*=UTF-8''%E9%AB%98%E5%88%86%E6%88%AA%E5%9B%BE.png",
            1,
        );
        let (_, staged) = stage_clipboard_images(
            dir.path(),
            "high_res_shot",
            &[(file_name, ext, mime, bytes)],
        )
        .unwrap();
        let payload = json!({
            "mode": "image",
            "text": "",
            "html": "",
            "segments": [{ "kind": "image", "imageIndex": 0 }],
            "images": [{
                "filePath": staged[0].file_path,
                "fileName": staged[0].file_name,
                "mime": staged[0].mime,
            }],
        });
        let report = inspect_private(&payload);
        assert_eq!(report["itemCount"].as_u64(), Some(1));
        assert_eq!(report["fileUrls"].as_array().unwrap().len(), 1);
        assert!(Path::new(report["fileUrls"][0].as_str().unwrap()).is_file());
        assert_eq!(report["pngValid"].as_bool(), Some(true));
        assert!(report["tiffLen"].as_u64().unwrap() > 0);
        assert!(report["plainText"].is_null());
    }
}
