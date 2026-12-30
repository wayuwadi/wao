import { invoke } from "@tauri-apps/api/core";

export interface WaoWeReadOpenOptions {
  bookId: string;
  title: string;
  url: string;
  mode?: "read" | "audio";
  dockBesideMain?: boolean;
}

export interface WaoWeReadReaderBridge {
  open(options: WaoWeReadOpenOptions): Promise<{ opened: boolean }>;
  toggleBossHide(): Promise<{ hidden: boolean }>;
  isOpen(): Promise<{ open: boolean; hidden: boolean }>;
}

export interface WeReadReaderBridgeDeps {
  isSupported: () => boolean;
  invokeImpl?: typeof invoke;
}

export const WEREAD_FOCUS_NOTES_EVENT = "wao-weread-focus-notes";

declare global {
  interface Window {
    waoWeReadReader?: WaoWeReadReaderBridge;
  }
}

const VALID_HOSTNAME_RE = /^[a-z0-9.-]+$/;

function normalizeError(err: unknown, fallback: string): Error {
  if (err instanceof Error) return err;
  if (typeof err === "string") {
    return new Error(err.trim() || fallback);
  }
  if (
    err &&
    typeof err === "object" &&
    "message" in err &&
    typeof (err as { message?: unknown }).message === "string" &&
    (err as { message: string }).message.trim()
  ) {
    return new Error((err as { message: string }).message.trim());
  }
  const text = err == null ? "" : String(err).trim();
  return new Error(text || fallback);
}

export function isAllowedWeReadHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  if (
    !lower ||
    lower.startsWith(".") ||
    lower.endsWith(".") ||
    lower.includes("..") ||
    !VALID_HOSTNAME_RE.test(lower)
  ) {
    return false;
  }
  return lower === "weread.qq.com" || (lower.endsWith(".weread.qq.com") && lower.length > ".weread.qq.com".length);
}

export function isAllowedWeChatLoginHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  if (
    !lower ||
    lower.startsWith(".") ||
    lower.endsWith(".") ||
    lower.includes("..") ||
    !VALID_HOSTNAME_RE.test(lower)
  ) {
    return false;
  }
  return (
    lower === "open.weixin.qq.com" ||
    lower === "wx.qq.com" ||
    lower === "login.weixin.qq.com" ||
    lower === "res.wx.qq.com"
  );
}

/**
 * Strictly validates an opening URL for the native WeRead companion reader.
 * Only HTTPS URLs on `weread.qq.com` or `*.weread.qq.com` (standard port, no userinfo) are allowed.
 */
export function validateWeReadOpenUrl(raw: string): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed) {
    throw new Error("微信读书链接不能为空");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("微信读书链接格式无效");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("仅允许打开 HTTPS 协议的微信读书链接");
  }
  if (parsed.username || parsed.password) {
    throw new Error("链接不允许包含认证凭据信息");
  }
  if (parsed.port && parsed.port !== "443") {
    throw new Error("链接仅允许标准 HTTPS 端口");
  }
  if (!isAllowedWeReadHost(parsed.hostname)) {
    throw new Error("仅允许打开微信读书官方域名（weread.qq.com）");
  }
  return parsed.toString();
}

export function isAllowedWeReadNavigationUrl(raw: string): boolean {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.port && parsed.port !== "443") return false;
  return isAllowedWeReadHost(parsed.hostname) || isAllowedWeChatLoginHost(parsed.hostname);
}

export function dispatchWeReadFocusNotes(bookId: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent(WEREAD_FOCUS_NOTES_EVENT, {
      detail: { bookId: String(bookId ?? "") },
    }),
  );
}

export function createWeReadReaderBridge(deps: WeReadReaderBridgeDeps): WaoWeReadReaderBridge {
  const invokeImpl = deps.invokeImpl ?? invoke;

  return {
    async open(options: WaoWeReadOpenOptions): Promise<{ opened: boolean }> {
      const safeUrl = validateWeReadOpenUrl(options?.url);
      if (!deps.isSupported()) {
        return { opened: false };
      }
      const mode: "read" | "audio" = options.mode === "audio" ? "audio" : "read";
      try {
        const res = await invokeImpl<{ opened?: boolean }>("weread_reader_open", {
          options: {
            bookId: typeof options.bookId === "string" ? options.bookId.trim() : "",
            title: typeof options.title === "string" ? options.title.trim() : "",
            url: safeUrl,
            mode,
            dockBesideMain: Boolean(options.dockBesideMain),
          },
        });
        return { opened: Boolean(res?.opened) };
      } catch (err) {
        throw normalizeError(err, "打开微信读书伴随阅读窗失败");
      }
    },

    async toggleBossHide(): Promise<{ hidden: boolean }> {
      if (!deps.isSupported()) {
        return { hidden: false };
      }
      try {
        const res = await invokeImpl<{ hidden?: boolean }>("weread_reader_toggle_boss_hide");
        return { hidden: Boolean(res?.hidden) };
      } catch (err) {
        throw normalizeError(err, "切换微信读书老板键隐藏状态失败");
      }
    },

    async isOpen(): Promise<{ open: boolean; hidden: boolean }> {
      if (!deps.isSupported()) {
        return { open: false, hidden: false };
      }
      try {
        const res = await invokeImpl<{ open?: boolean; hidden?: boolean }>("weread_reader_is_open");
        const open = Boolean(res?.open);
        return { open, hidden: open && Boolean(res?.hidden) };
      } catch (err) {
        throw normalizeError(err, "查询微信读书伴随阅读窗状态失败");
      }
    },
  };
}
