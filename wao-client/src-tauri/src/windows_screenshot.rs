use super::{json, Result, Value};
use std::io::Cursor;
use std::mem::size_of;
use windows::{
    core::{BOOL, HSTRING},
    Globalization::Language,
    Graphics::Imaging::BitmapDecoder,
    Media::Ocr::OcrEngine,
    Storage::Streams::{DataWriter, InMemoryRandomAccessStream},
    Win32::{
        Foundation::{COLORREF, HWND, LPARAM, POINT, RECT},
        Graphics::{
            Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS},
            Gdi::{
                BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject,
                EnumDisplayMonitors, GetDC, GetDIBits, GetMonitorInfoW, ReleaseDC, SelectObject,
                BITMAPINFO, BITMAPINFOHEADER, BI_RGB, CAPTUREBLT, DIB_RGB_COLORS, HDC, HMONITOR,
                MONITORINFOEXW, SRCCOPY,
            },
        },
        System::{
            Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED},
            DataExchange::{
                CloseClipboard, EmptyClipboard, GetClipboardData, IsClipboardFormatAvailable,
                OpenClipboard, RegisterClipboardFormatW, SetClipboardData,
            },
            Memory::{GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE},
        },
        UI::{
            Accessibility::{CUIAutomation, IUIAutomation},
            HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI},
            WindowsAndMessaging::{
                EnumWindows, GetCursorPos, GetWindowLongPtrW, GetWindowRect, GetWindowTextW,
                GetWindowThreadProcessId, IsIconic, IsWindowVisible, SetWindowLongPtrW,
                SetWindowPos, GWL_EXSTYLE, HWND_NOTOPMOST, HWND_TOPMOST, SWP_NOACTIVATE,
                SWP_NOMOVE, SWP_NOSIZE, WS_EX_TOOLWINDOW,
            },
        },
    },
};

pub struct CapturedDisplay {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub pixel_width: u32,
    pub pixel_height: u32,
    pub scale: f64,
    pub is_cursor_display: bool,
    pub cursor_x: f64,
    pub cursor_y: f64,
    pub windows: Vec<Value>,
    pub png: Vec<u8>,
}

struct MonitorRaw {
    phys_left: i32,
    phys_top: i32,
    phys_width: i32,
    phys_height: i32,
    scale: f64,
}

struct WinRaw {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
    title: String,
    owner: String,
}

pub fn permission_status() -> Value {
    json!({
        "screen": true,
        "accessibility": true,
        "platform": "windows"
    })
}

pub fn request_permission(_kind: i32) -> Result<()> {
    Ok(())
}

unsafe extern "system" fn enum_monitor_cb(
    hmon: HMONITOR,
    _hdc: HDC,
    _rect: *mut RECT,
    lparam: LPARAM,
) -> BOOL {
    let out = &mut *(lparam.0 as *mut Vec<MonitorRaw>);
    let mut info = MONITORINFOEXW::default();
    info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
    if GetMonitorInfoW(hmon, &mut info.monitorInfo).as_bool() {
        let rc = info.monitorInfo.rcMonitor;
        let mut dpi_x = 96u32;
        let mut dpi_y = 96u32;
        let _ = GetDpiForMonitor(hmon, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y);
        let scale = (dpi_x.max(96) as f64) / 96.0;
        out.push(MonitorRaw {
            phys_left: rc.left,
            phys_top: rc.top,
            phys_width: (rc.right - rc.left).max(1),
            phys_height: (rc.bottom - rc.top).max(1),
            scale,
        });
    }
    BOOL(1)
}

unsafe extern "system" fn enum_window_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
    let (self_pid, out) = &mut *(lparam.0 as *mut (u32, Vec<WinRaw>));
    if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
        return BOOL(1);
    }
    let mut pid = 0u32;
    GetWindowThreadProcessId(hwnd, Some(&mut pid));
    if pid == *self_pid {
        return BOOL(1);
    }
    let mut cloaked = 0u32;
    let _ = DwmGetWindowAttribute(
        hwnd,
        DWMWA_CLOAKED,
        (&mut cloaked as *mut u32).cast(),
        size_of::<u32>() as u32,
    );
    if cloaked != 0 {
        return BOOL(1);
    }
    let mut rc = RECT::default();
    if DwmGetWindowAttribute(
        hwnd,
        DWMWA_EXTENDED_FRAME_BOUNDS,
        (&mut rc as *mut RECT).cast(),
        size_of::<RECT>() as u32,
    )
    .is_err()
    {
        if GetWindowRect(hwnd, &mut rc).is_err() {
            return BOOL(1);
        }
    }
    if rc.right - rc.left < 8 || rc.bottom - rc.top < 8 {
        return BOOL(1);
    }
    let mut title_buf = [0u16; 256];
    let n = GetWindowTextW(hwnd, &mut title_buf);
    let title = if n > 0 {
        String::from_utf16_lossy(&title_buf[..n as usize])
    } else {
        String::new()
    };
    out.push(WinRaw {
        left: rc.left,
        top: rc.top,
        right: rc.right,
        bottom: rc.bottom,
        title,
        owner: String::new(),
    });
    BOOL(1)
}

fn encode_rgba_png(width: u32, height: u32, rgba: &[u8]) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header()?;
        writer.write_image_data(rgba)?;
    }
    Ok(out)
}

fn decode_png_rgba(bytes: &[u8]) -> Result<(u32, u32, Vec<u8>)> {
    let decoder = png::Decoder::new(Cursor::new(bytes));
    let mut reader = decoder.read_info()?;
    let mut buf = vec![0u8; reader.output_buffer_size().ok_or("无效 PNG 缓冲")?];
    let info = reader.next_frame(&mut buf)?;
    let raw = &buf[..info.buffer_size()];
    let rgba = match info.color_type {
        png::ColorType::Rgba => raw.to_vec(),
        png::ColorType::Rgb => raw
            .chunks_exact(3)
            .flat_map(|c| [c[0], c[1], c[2], 255])
            .collect(),
        png::ColorType::GrayscaleAlpha => raw
            .chunks_exact(2)
            .flat_map(|c| [c[0], c[0], c[0], c[1]])
            .collect(),
        png::ColorType::Grayscale => raw.iter().flat_map(|&g| [g, g, g, 255]).collect(),
        _ => return Err("不支持的 PNG 像素格式".into()),
    };
    Ok((info.width, info.height, rgba))
}

pub fn capture_displays() -> Result<Vec<CapturedDisplay>> {
    unsafe {
        let mut monitors: Vec<MonitorRaw> = Vec::new();
        let _ = EnumDisplayMonitors(
            None,
            None,
            Some(enum_monitor_cb),
            LPARAM((&mut monitors as *mut Vec<MonitorRaw>).cast::<()>() as isize),
        );
        if monitors.is_empty() {
            return Err("未检测到可用显示器".into());
        }

        let mut cursor = POINT::default();
        let _ = GetCursorPos(&mut cursor);

        let mut win_arg = (std::process::id(), Vec::<WinRaw>::new());
        let _ = EnumWindows(
            Some(enum_window_cb),
            LPARAM((&mut win_arg as *mut (u32, Vec<WinRaw>)).cast::<()>() as isize),
        );
        let raw_windows = win_arg.1;

        let screen_dc = GetDC(None);
        if screen_dc.is_invalid() {
            return Err("无法获取桌面绘制上下文".into());
        }
        let mem_dc = CreateCompatibleDC(Some(screen_dc));
        if mem_dc.is_invalid() {
            let _ = ReleaseDC(None, screen_dc);
            return Err("无法创建内存绘制上下文".into());
        }

        let mut result = Vec::with_capacity(monitors.len());
        for m in monitors {
            let w = m.phys_width as u32;
            let h = m.phys_height as u32;
            let bmp = CreateCompatibleBitmap(screen_dc, m.phys_width, m.phys_height);
            if bmp.is_invalid() {
                let _ = DeleteDC(mem_dc);
                let _ = ReleaseDC(None, screen_dc);
                return Err("创建屏幕位图失败".into());
            }
            let old = SelectObject(mem_dc, bmp.into());
            let blt_ok = BitBlt(
                mem_dc,
                0,
                0,
                m.phys_width,
                m.phys_height,
                Some(screen_dc),
                m.phys_left,
                m.phys_top,
                SRCCOPY | CAPTUREBLT,
            );
            if blt_ok.is_err() {
                SelectObject(mem_dc, old);
                let _ = DeleteObject(bmp.into());
                let _ = DeleteDC(mem_dc);
                let _ = ReleaseDC(None, screen_dc);
                return Err("抓取屏幕图像失败".into());
            }

            let mut bmi = BITMAPINFO::default();
            bmi.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
            bmi.bmiHeader.biWidth = m.phys_width;
            bmi.bmiHeader.biHeight = -m.phys_height;
            bmi.bmiHeader.biPlanes = 1;
            bmi.bmiHeader.biBitCount = 32;
            bmi.bmiHeader.biCompression = BI_RGB.0;

            let mut pixels = vec![0u8; (w as usize) * (h as usize) * 4];
            let scanlines = GetDIBits(
                mem_dc,
                bmp,
                0,
                h,
                Some(pixels.as_mut_ptr().cast()),
                &mut bmi,
                DIB_RGB_COLORS,
            );
            SelectObject(mem_dc, old);
            let _ = DeleteObject(bmp.into());
            if scanlines == 0 {
                let _ = DeleteDC(mem_dc);
                let _ = ReleaseDC(None, screen_dc);
                return Err("读取屏幕像素失败".into());
            }
            for px in pixels.chunks_exact_mut(4) {
                px.swap(0, 2);
                px[3] = 255;
            }
            let png = encode_rgba_png(w, h, &pixels)?;

            let log_x = (m.phys_left as f64) / m.scale;
            let log_y = (m.phys_top as f64) / m.scale;
            let log_w = (m.phys_width as f64) / m.scale;
            let log_h = (m.phys_height as f64) / m.scale;
            let is_cursor = cursor.x >= m.phys_left
                && cursor.x < m.phys_left + m.phys_width
                && cursor.y >= m.phys_top
                && cursor.y < m.phys_top + m.phys_height;
            let cursor_x = ((cursor.x - m.phys_left) as f64) / m.scale;
            let cursor_y = ((cursor.y - m.phys_top) as f64) / m.scale;

            let mut screen_wins = Vec::new();
            for rw in &raw_windows {
                let il = rw.left.max(m.phys_left);
                let it = rw.top.max(m.phys_top);
                let ir = rw.right.min(m.phys_left + m.phys_width);
                let ib = rw.bottom.min(m.phys_top + m.phys_height);
                if ir - il < 8 || ib - it < 8 {
                    continue;
                }
                screen_wins.push(json!({
                    "x": ((il - m.phys_left) as f64) / m.scale,
                    "y": ((it - m.phys_top) as f64) / m.scale,
                    "width": ((ir - il) as f64) / m.scale,
                    "height": ((ib - it) as f64) / m.scale,
                    "title": rw.title,
                    "owner": rw.owner,
                }));
            }

            result.push(CapturedDisplay {
                x: log_x,
                y: log_y,
                width: log_w,
                height: log_h,
                pixel_width: w,
                pixel_height: h,
                scale: m.scale,
                is_cursor_display: is_cursor,
                cursor_x,
                cursor_y,
                windows: screen_wins,
                png,
            });
        }

        let _ = DeleteDC(mem_dc);
        let _ = ReleaseDC(None, screen_dc);
        Ok(result)
    }
}

pub fn hit_element(global_phys_x: f64, global_phys_y: f64) -> Option<Value> {
    unsafe {
        let init_hr = CoInitializeEx(None, COINIT_MULTITHREADED);
        let should_uninit = init_hr.is_ok();
        let res = (|| -> Option<Value> {
            let uia: IUIAutomation =
                CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok()?;
            let el = uia
                .ElementFromPoint(POINT {
                    x: global_phys_x.round() as i32,
                    y: global_phys_y.round() as i32,
                })
                .ok()?;
            let rc = el.CurrentBoundingRectangle().ok()?;
            let w = rc.right - rc.left;
            let h = rc.bottom - rc.top;
            if w < 4 || h < 4 {
                return None;
            }
            Some(json!({
                "x": rc.left as f64,
                "y": rc.top as f64,
                "width": w as f64,
                "height": h as f64,
                "role": "uia-element"
            }))
        })();
        if should_uninit {
            CoUninitialize();
        }
        res
    }
}

pub fn ocr_png(bytes: &[u8]) -> Result<Value> {
    let (img_w, img_h, _) = decode_png_rgba(bytes)?;
    let wf = img_w.max(1) as f64;
    let hf = img_h.max(1) as f64;

    let stream = InMemoryRandomAccessStream::new()?;
    let writer = DataWriter::CreateDataWriter(&stream)?;
    writer.WriteBytes(bytes)?;
    writer.StoreAsync()?.join()?;
    writer.FlushAsync()?.join()?;
    let _ = writer.DetachStream()?;
    stream.Seek(0)?;

    let decoder = BitmapDecoder::CreateAsync(&stream)?.join()?;
    let bitmap = decoder.GetSoftwareBitmapAsync()?.join()?;

    let engine = OcrEngine::TryCreateFromUserProfileLanguages().or_else(|_| {
        Language::CreateLanguage(&HSTRING::from("zh-Hans-CN"))
            .and_then(|lang| OcrEngine::TryCreateFromLanguage(&lang))
    }).or_else(|_| {
        Language::CreateLanguage(&HSTRING::from("en-US"))
            .and_then(|lang| OcrEngine::TryCreateFromLanguage(&lang))
    })?;

    let ocr_res = engine.RecognizeAsync(&bitmap)?.join()?;
    let lines_view = ocr_res.Lines()?;
    let mut lines = Vec::new();
    let mut texts = Vec::new();
    for i in 0..lines_view.Size()? {
        let line = lines_view.GetAt(i)?;
        let line_text = line.Text()?.to_string();
        if line_text.is_empty() {
            continue;
        }
        texts.push(line_text.clone());
        let words = line.Words()?;
        let mut min_x = f64::MAX;
        let mut min_y = f64::MAX;
        let mut max_r = 0.0f64;
        let mut max_b = 0.0f64;
        for w_idx in 0..words.Size()? {
            let r = words.GetAt(w_idx)?.BoundingRect()?;
            min_x = min_x.min(r.X as f64);
            min_y = min_y.min(r.Y as f64);
            max_r = max_r.max((r.X + r.Width) as f64);
            max_b = max_b.max((r.Y + r.Height) as f64);
        }
        let (x, y, w, h) = if max_r > min_x && max_b > min_y {
            (
                (min_x / wf).clamp(0.0, 1.0),
                (min_y / hf).clamp(0.0, 1.0),
                ((max_r - min_x) / wf).clamp(0.0, 1.0),
                ((max_b - min_y) / hf).clamp(0.0, 1.0),
            )
        } else {
            (0.0, 0.0, 0.0, 0.0)
        };
        lines.push(json!({
            "text": line_text,
            "confidence": 1.0,
            "x": x,
            "y": y,
            "width": w,
            "height": h
        }));
    }
    Ok(json!({
        "text": texts.join("\n"),
        "lines": lines
    }))
}

unsafe fn write_global_bytes(data: &[u8]) -> Result<windows::Win32::Foundation::HGLOBAL> {
    let hmem = GlobalAlloc(GMEM_MOVEABLE, data.len())?;
    let ptr = GlobalLock(hmem);
    if ptr.is_null() {
        return Err("分配剪贴板内存失败".into());
    }
    std::ptr::copy_nonoverlapping(data.as_ptr(), ptr.cast::<u8>(), data.len());
    let _ = GlobalUnlock(hmem);
    Ok(hmem)
}

pub fn copy_png(bytes: &[u8]) -> Result<()> {
    let (w, h, rgba) = decode_png_rgba(bytes)?;
    let mut dib = Vec::with_capacity(size_of::<BITMAPINFOHEADER>() + (w as usize) * (h as usize) * 4);
    let hdr = BITMAPINFOHEADER {
        biSize: size_of::<BITMAPINFOHEADER>() as u32,
        biWidth: w as i32,
        biHeight: h as i32, // bottom-up DIB
        biPlanes: 1,
        biBitCount: 32,
        biCompression: BI_RGB.0,
        biSizeImage: (w * h * 4),
        ..Default::default()
    };
    let hdr_bytes = unsafe {
        std::slice::from_raw_parts((&hdr as *const BITMAPINFOHEADER).cast::<u8>(), size_of::<BITMAPINFOHEADER>())
    };
    dib.extend_from_slice(hdr_bytes);
    let row_bytes = (w as usize) * 4;
    for y in (0..h as usize).rev() {
        let row = &rgba[y * row_bytes..(y + 1) * row_bytes];
        for px in row.chunks_exact(4) {
            dib.extend_from_slice(&[px[2], px[1], px[0], px[3]]);
        }
    }

    unsafe {
        OpenClipboard(None)?;
        let res = (|| -> Result<()> {
            EmptyClipboard()?;
            let png_fmt = RegisterClipboardFormatW(&HSTRING::from("PNG"));
            if png_fmt != 0 {
                let h_png = write_global_bytes(bytes)?;
                SetClipboardData(png_fmt, Some(windows::Win32::Foundation::HANDLE(h_png.0)))?;
            }
            let h_dib = write_global_bytes(&dib)?;
            SetClipboardData(8u32 /* CF_DIB */, Some(windows::Win32::Foundation::HANDLE(h_dib.0)))?;
            Ok(())
        })();
        let _ = CloseClipboard();
        res
    }
}

pub fn copy_text(text: &str) -> Result<()> {
    let wide: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
    let bytes = unsafe {
        std::slice::from_raw_parts(wide.as_ptr().cast::<u8>(), wide.len() * 2)
    };
    unsafe {
        OpenClipboard(None)?;
        let res = (|| -> Result<()> {
            EmptyClipboard()?;
            let h = write_global_bytes(bytes)?;
            SetClipboardData(13u32 /* CF_UNICODETEXT */, Some(windows::Win32::Foundation::HANDLE(h.0)))?;
            Ok(())
        })();
        let _ = CloseClipboard();
        res
    }
}

pub enum ClipboardContent {
    Png(Vec<u8>),
    Text(String),
    Empty,
}

pub fn read_clipboard() -> Result<ClipboardContent> {
    unsafe {
        let png_fmt = RegisterClipboardFormatW(&HSTRING::from("PNG"));
        OpenClipboard(None)?;
        let res = (|| -> Result<ClipboardContent> {
            if png_fmt != 0 && IsClipboardFormatAvailable(png_fmt).is_ok() {
                if let Ok(h) = GetClipboardData(png_fmt) {
                    let hglobal = windows::Win32::Foundation::HGLOBAL(h.0);
                    let len = GlobalSize(hglobal);
                    let ptr = GlobalLock(hglobal);
                    if !ptr.is_null() && len > 0 {
                        let out = std::slice::from_raw_parts(ptr.cast::<u8>(), len).to_vec();
                        let _ = GlobalUnlock(hglobal);
                        return Ok(ClipboardContent::Png(out));
                    }
                }
            }
            if IsClipboardFormatAvailable(8u32 /* CF_DIB */).is_ok() {
                if let Ok(h) = GetClipboardData(8u32) {
                    let hglobal = windows::Win32::Foundation::HGLOBAL(h.0);
                    let len = GlobalSize(hglobal);
                    let ptr = GlobalLock(hglobal);
                    if !ptr.is_null() && len >= size_of::<BITMAPINFOHEADER>() {
                        let data = std::slice::from_raw_parts(ptr.cast::<u8>(), len);
                        let hdr = std::ptr::read_unaligned(data.as_ptr().cast::<BITMAPINFOHEADER>());
                        if hdr.biBitCount == 32 && hdr.biWidth > 0 && hdr.biHeight != 0 {
                            let w = hdr.biWidth as u32;
                            let h_abs = hdr.biHeight.unsigned_abs();
                            let bottom_up = hdr.biHeight > 0;
                            let offset = hdr.biSize as usize;
                            let row_bytes = (w as usize) * 4;
                            if data.len() >= offset + row_bytes * (h_abs as usize) {
                                let mut rgba = Vec::with_capacity(row_bytes * (h_abs as usize));
                                for row_idx in 0..h_abs as usize {
                                    let src_row = if bottom_up { h_abs as usize - 1 - row_idx } else { row_idx };
                                    let slice = &data[offset + src_row * row_bytes..offset + (src_row + 1) * row_bytes];
                                    for px in slice.chunks_exact(4) {
                                        rgba.extend_from_slice(&[px[2], px[1], px[0], if px[3] == 0 { 255 } else { px[3] }]);
                                    }
                                }
                                let _ = GlobalUnlock(hglobal);
                                if let Ok(png) = encode_rgba_png(w, h_abs, &rgba) {
                                    return Ok(ClipboardContent::Png(png));
                                }
                            }
                        }
                        let _ = GlobalUnlock(hglobal);
                    }
                }
            }
            if IsClipboardFormatAvailable(13u32 /* CF_UNICODETEXT */).is_ok() {
                if let Ok(h) = GetClipboardData(13u32) {
                    let hglobal = windows::Win32::Foundation::HGLOBAL(h.0);
                    let len = GlobalSize(hglobal);
                    let ptr = GlobalLock(hglobal);
                    if !ptr.is_null() && len >= 2 {
                        let wide = std::slice::from_raw_parts(ptr.cast::<u16>(), len / 2);
                        let end = wide.iter().position(|&c| c == 0).unwrap_or(wide.len());
                        let text = String::from_utf16_lossy(&wide[..end]);
                        let _ = GlobalUnlock(hglobal);
                        if !text.trim().is_empty() {
                            return Ok(ClipboardContent::Text(text));
                        }
                    }
                }
            }
            Ok(ClipboardContent::Empty)
        })();
        let _ = CloseClipboard();
        res
    }
}

pub fn configure_overlay_window(hwnd_raw: isize) {
    unsafe {
        let hwnd = HWND(hwnd_raw as *mut _);
        let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex | (WS_EX_TOOLWINDOW.0 as isize));
        let _ = SetWindowPos(hwnd, Some(HWND_TOPMOST), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);
    }
}

pub fn configure_pin_window(hwnd_raw: isize, always_on_top: bool) {
    unsafe {
        let hwnd = HWND(hwnd_raw as *mut _);
        let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex | (WS_EX_TOOLWINDOW.0 as isize));
        let insert = if always_on_top { HWND_TOPMOST } else { HWND_NOTOPMOST };
        let _ = SetWindowPos(
            hwnd,
            Some(insert),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        );
    }
}

#[allow(dead_code)]
fn _keep_colorref_unused(_: COLORREF) {}
