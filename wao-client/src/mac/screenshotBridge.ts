import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

type CaptureMode = "scroll" | "gif" | "ocr";
function fileFromCapture(bytes: ArrayBuffer, filename: string) {
  const magic = String.fromCharCode(...new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 6)));
  const gif = magic === "GIF89a" || magic === "GIF87a";
  return new File([bytes], gif ? filename.replace(/\.[^.]*$/, "") + ".gif" : filename, {
    type: gif ? "image/gif" : "image/png",
  });
}

export interface ScreenshotStartOptions {
  mode?: CaptureMode;
  target?: "free" | "return" | "reference" | "note";
  filename?: string;
  delayMs?: number;
}

export interface ScreenshotPermissionStatus {
  archive?: boolean;
  historyCount?: number;
  groups?: string[];
  screen: boolean;
  accessibility: boolean;
  platform: "macos" | "windows" | "web" | "unknown";
}

export async function startDesktopScreenshot(
  options: ScreenshotStartOptions = {},
): Promise<File | null> {
  const target = options.target ?? "free";
  if (target !== "return") {
    await invoke("screenshot_start", {
      args: { target, mode: options.mode, delayMs: options.delayMs ?? 0 },
    });
    return null;
  }

  return await new Promise<File | null>((resolve, reject) => {
    let settled = false;
    const cleanups: Array<() => void> = [];
    const finish = (cb: () => void) => {
      if (settled) return;
      settled = true;
      while (cleanups.length) cleanups.pop()?.();
      cb();
    };

    void Promise.all([
      listen<{ resultId: string; action: string }>("screenshot-result", async (event) => {
        if (event.payload?.action !== "return") return;
        try {
          const buf = await invoke<ArrayBuffer>("screenshot_take_result", {
            resultId: event.payload.resultId,
          });
          const file = fileFromCapture(buf, options.filename || `WAO截图-${Date.now()}.png`);
          finish(() => resolve(file));
        } catch (err) {
          finish(() => reject(err));
        }
      }),
      listen("screenshot-cancelled", () => {
        finish(() => resolve(null));
      }),
      listen<string>("screenshot-error", (event) => {
        finish(() => reject(new Error(event.payload || "截图失败")));
      }),
    ])
      .then((unsubs) => {
        if (settled) {
          unsubs.forEach((u) => u());
          return;
        }
        cleanups.push(...unsubs);
        return invoke("screenshot_start", {
          args: { target: "return", mode: options.mode, delayMs: options.delayMs ?? 0 },
        });
      })
      .catch((err) => {
        finish(() => reject(err));
      });
  });
}

export async function pinDesktopClipboard(): Promise<void> {
  await invoke("screenshot_pin_clipboard");
}

export async function getDesktopScreenshotPermissions(): Promise<ScreenshotPermissionStatus> {
  return await invoke<ScreenshotPermissionStatus>("screenshot_permission_status");
}

export async function openDesktopScreenshotPermissions(
  kind: "screen" | "accessibility",
): Promise<void> {
  await invoke("screenshot_open_permission_settings", { kind });
}

export async function startBridgeChatScreenshot(filename: string, mode?: CaptureMode): Promise<File | null> {
  const started = await fetch("/_wao_bridge/screenshot_start", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode }) });
  if (!started.ok) throw new Error(await started.text() || "无法开始截图");
  const { sessionId } = await started.json() as { sessionId: string };
  for (;;) {
    const result = await fetch("/_wao_bridge/screenshot_result", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId }),
    });
    if (result.status === 204) return null;
    if (result.status === 202) {
      await new Promise<void>((resolve) => window.setTimeout(resolve, 300));
      continue;
    }
    if (!result.ok) throw new Error(await result.text() || "无法读取截图结果");
    return fileFromCapture(await result.arrayBuffer(), filename);
  }
}
