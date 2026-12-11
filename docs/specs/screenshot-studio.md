# WAO 截图与贴图工作室（Mac / Windows / Web）

## 一、定位与目标

将 Snipaste 级别的高频截图、精准吸附、实时取色、丰富标注、桌面贴图（Pin）与离线 OCR 识别能力内置到 WAO，Mac、Windows 与浏览器端使用同一套前端选区标注引擎，桌面端通过 Tauri 原生采集与系统能力实现零盲区体验。

## 二、架构分层

```mermaid
flowchart LR
  HotKey[全局快捷键 / 托盘 / 菜单 / 聊天 / 参考图] --> Coordinator[Rust screenshot.rs 协调器]
  Coordinator --> MacNative[macOS: ScreenCaptureKit + CGWindow + AXUIElement + Vision + NSPasteboard]
  Coordinator --> WinNative[Windows: GDI BitBlt + DWM + UIAutomation + WinRT OCR + CF_DIB/PNG]
  Coordinator --> OverlayWin[无边框置顶透明 Overlay 窗口]
  Coordinator --> PinWin[无边框置顶 Pin 贴图窗口]
  OverlayWin -->|GET /_wao/screenshot/...png| WebProto[web_protocol.rs 只读二进制通道]
  PinWin -->|GET /_wao/screenshot-pin/...png| WebProto
  OverlayWin --> StudioUI[wao-web 共享截图工作室 Canvas]
  WebCapture[浏览器 getDisplayMedia] --> StudioUI
  StudioUI --> Actions[复制 / 贴图 / OCR / 保存 / 参考图库 / 插入小记 / 聊天附件]
```

## 三、三端能力与权限边界

| 能力 | macOS (`WAO Mac`) | Windows (`WAO Desktop`) | 浏览器 (`wao-web`) |
| --- | --- | --- | --- |
| 屏幕与多屏捕获 | `ScreenCaptureKit`（macOS 14+ 排除自身窗口，旧版本回退 `CGDisplayCreateImage`） | `EnumDisplayMonitors` + `BitBlt(SRCCOPY \| CAPTUREBLT)` + DPI 换算 | `navigator.mediaDevices.getDisplayMedia` |
| 窗口级自动吸附 | `CGWindowListCopyWindowInfo` | `EnumWindows` + `DwmGetWindowAttribute(DWMWA_EXTENDED_FRAME_BOUNDS)` | 整屏画面内自由框选 |
| UI 控件级吸附 | `AXUIElementCopyElementAtPosition`（需辅助功能权限，无权限优雅降级到窗口吸附） | `IUIAutomation::ElementFromPoint` | — |
| 像素放大镜与取色 | 11×11 放大镜、`Shift` 切换 HEX/RGB/HSL、`C` 复制 | 同左 | 同左 |
| 标注工具链 | 矩形/椭圆/箭头/直线/画笔/荧光笔/马赛克/模糊/文字/步骤序号 + 撤销重做 | 同左 | 同左 |
| 屏幕贴图（Pin） | 独立无边框置顶窗口，支持缩放、透明度、OCR、跨桌面 | 独立无边框置顶窗口，支持缩放、透明度、OCR | 应用内浮动置顶贴图卡片 |
| 本地离线 OCR | Apple `Vision` (`VNRecognizeTextRequest`，支持中文简繁与英文) | WinRT `Windows.Media.Ocr.OcrEngine` | 明确提示桌面端提供系统离线 OCR |
| 全局快捷键 | 截图 `CommandOrControl+Shift+X`、贴图剪贴板 `CommandOrControl+Shift+T` | 同左 | 页内动态菜单 / 聊天 / 参考图入口 |

桌面聊天点击剪刀直接打开原生选区。完成插入将截图放回发起会话的编辑区，保留发送确认。独立 Mac 消息窗通过现有本机鉴权桥领取一次性截图结果。浏览器仍经系统的画面选择，然后进入同一套标注界面。

## 四、安全与性能约束

1. **零 Base64 截屏传输**：抓屏结果与贴图保留在 Rust 内存会话表内，通过 `web_protocol.rs` 的 `/_wao/screenshot/...` 与 `/_wao/screenshot-pin/...` 按 `Content-Type: image/png` 只读返回。
2. **能力最小化**：`capabilities/screenshot.json` 仅绑定 `screenshot-overlay-*` 与 `screenshot-pin-*` 窗口，不授予工作区数据库、全局快捷键、自动更新或 `/api/*` 访问权限。
3. **不抢焦点**：全局快捷键与托盘触发截图/贴图时，不唤起或前置 `main` 主窗口，避免遮挡目标画面。
4. **隐私与锁屏清理**：锁屏（`lock`）时立即销毁所有 `screenshot-overlay-*` 窗口并清空活动截图内存缓冲。
5. **权限友好降级**：macOS 未授录屏权限时先引导打开「系统设置 → 隐私与安全性 → 录屏」；未授辅助功能权限时悬停不弹窗打扰，仍可使用完整窗口级吸附与框选标注。

## 五、验收范围

- `wao-web`：`npm run type-check`、`npm run ui:check -- --base origin/main`、单元测试（几何吸附、标注渲染、覆盖层交互）与 `npm run build`。
- `wao-client`：`npm test`、`npm run build`、`cargo test --locked --lib`、`cargo check --target x86_64-pc-windows-msvc --lib`，以及 macOS `.app` 构建与 `codesign --verify --deep --strict`。
- Windows NSIS 构建与实机屏幕采集/WinRT OCR/贴图、macOS 实机 TCC 授权与全屏截图贴图链路需在对应真机桌面会话中完成实操验收。
