import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

type CaptureMode = "scroll" | "gif" | "ocr";
function fileFromCapture(bytes: ArrayBuffer, filename: string) {
  const magic = String.fromCharCode(...new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 6)));
  if (bytes.byteLength >= 12 && String.fromCharCode(...new Uint8Array(bytes,4,4)) === "ftyp") {
    return new File([bytes], filename.replace(/\.[^.]*$/, "") + ".mp4", { type: "video/mp4" });
  }
  const gif = magic === "GIF89a" || magic === "GIF87a";
  return new File([bytes], gif ? filename.replace(/\.[^.]*$/, "") + ".gif" : filename, {
    type: gif ? "image/gif" : "image/png",
  });
}

type AcceptDraft = (file: File) => string;
type Claim = { sessionId: string; ticket: string; error?: string };

async function receiveDraft(
  sessionId: string, filename: string, accept: AcceptDraft,
  request: (args: Claim) => Promise<ArrayBuffer>,
): Promise<null> {
  for (;;) {
    const ticket = crypto.randomUUID();
    const bytes = await request({ sessionId, ticket });
    if (bytes.byteLength === 1) return null;
    if (!bytes.byteLength) {
      await new Promise(resolve => window.setTimeout(resolve, 300));
      continue;
    }
    let error: string;
    try {
      error = accept(fileFromCapture(bytes, filename));
    } catch {
      error = "未能加入聊天草稿，请重试或另存为";
    }
    await request({ sessionId, ticket, error });
    if (!error) return null;
  }
}

export interface ScreenshotStartOptions {
  acceptDraft?: AcceptDraft;
  mode?: CaptureMode | "last" | "active" | "history" | "size";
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

  const filename = options.filename || `WAO截图-${Date.now()}.png`;
  if (options.acceptDraft) {
    const id = await invoke<string>("screenshot_start", {
      args: { target: "draft", mode: options.mode, delayMs: options.delayMs ?? 0 },
    });
    return receiveDraft(id, filename, options.acceptDraft, args => invoke<ArrayBuffer>("screenshot_draft", { args }));
  }

  // Only invocation errors belong to this caller. Tray errors are presented
  // separately by Workspace. Events can race the start command's response.
  type Result = { sessionId: string; resultId?: string; action?: string };
  const pending: Result[] = [];
  let sessionId: string | undefined;
  let complete!: (result: Result) => void;
  const result = new Promise<Result>(resolve => { complete = resolve; });
  function receive(payload: Result) {
    if (!sessionId) pending.push(payload);
    else if (payload.sessionId === sessionId) complete(payload);
  }
  const cleanups: Array<() => void> = [];
  try {
    cleanups.push(await listen<Result>("screenshot-result", ({ payload }) => {
      if (payload?.action === "return") receive(payload);
    }));
    cleanups.push(await listen<Result>("screenshot-cancelled", ({ payload }) => receive(payload)));
    sessionId = await invoke<string>("screenshot_start", {
      args: { target: "return", mode: options.mode, delayMs: options.delayMs ?? 0 },
    });
    pending.forEach(receive);
    const { resultId } = await result;
    if (!resultId) return null;
    const buf = await invoke<ArrayBuffer>("screenshot_take_result", { resultId });
    return fileFromCapture(buf, filename);
  } finally {
    cleanups.forEach(cleanup => cleanup());
  }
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

export async function startBridgeChatScreenshot(filename: string, mode?: CaptureMode, acceptDraft?: AcceptDraft): Promise<File | null> {
  const started = await fetch("/_wao_bridge/screenshot_start", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode, draft: acceptDraft ? true : undefined }) });
  if (!started.ok) throw new Error(await started.text() || "无法开始截图");
  const { sessionId } = await started.json() as { sessionId: string };
  if (acceptDraft) return receiveDraft(sessionId, filename, acceptDraft, async args => {
    const response = await fetch("/_wao_bridge/screenshot_draft", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(args),
    });
    if (!response.ok) throw new Error(await response.text() || "无法确认聊天附件");
    return response.arrayBuffer();
  });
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
