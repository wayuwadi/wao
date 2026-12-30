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
export const WEREAD_QUICK_CLIP_EVENT = "wao-weread-quick-clip";

export type WeReadClipTarget = "note" | "self_chat";

export interface WeReadQuickClipPayload {
  target: WeReadClipTarget;
  selection: string;
  title: string;
  url?: string | null;
  formattedText: string;
}

export interface WeReadQuickClipDeliveryDeps {
  hasSession: () => boolean;
  canSendOnline: () => boolean;
  ensureOnline?: () => Promise<boolean>;
  saveNote: (input: { title: string; text: string }) => Promise<string>;
  prefillNoteDraft: (text: string) => boolean;
  openQuickNote: () => Promise<void> | void;
  sendToSelfChat: (text: string) => Promise<string>;
  openChat: () => Promise<void> | void;
  copyClipboard: (text: string) => Promise<boolean>;
  notify: (message: string, icon?: string) => void;
  onNoteSaved?: () => void;
  onSelfChatSent?: () => void;
}

export interface WeReadQuickClipDeliveryResult {
  delivered: boolean;
  mode: "note_saved" | "self_chat_sent" | "note_draft_fallback" | "clipboard_fallback" | "noop";
}

declare global {
  interface Window {
    waoWeReadReader?: WaoWeReadReaderBridge;
  }
}

const VALID_HOSTNAME_RE = /^[a-z0-9.-]+$/;
const VALID_WEREAD_DEEPLINK_CHARS_RE = /^[A-Za-z0-9\-._~:/?#=&%,+]+$/;
const VALID_WEREAD_DEEPLINK_HOST_RE = /^[A-Za-z0-9._-]+$/;
const MAX_WEREAD_DEEPLINK_LEN = 2048;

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

/**
 * Validates an external `weread://` native deep link before handing off to OS open_url.
 * Mirrors Rust `external_link` / `is_valid_weread_deep_link` strict character & structure rules.
 */
export function isAllowedWeReadDeepLink(raw: string): boolean {
  if (
    typeof raw !== "string" ||
    raw.length <= "weread://".length ||
    raw.length > MAX_WEREAD_DEEPLINK_LEN ||
    raw.slice(0, "weread://".length).toLowerCase() !== "weread://"
  ) {
    return false;
  }
  if (!VALID_WEREAD_DEEPLINK_CHARS_RE.test(raw)) {
    return false;
  }
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === "%") {
      const hex = raw.slice(i + 1, i + 3);
      if (!/^[0-9A-Fa-f]{2}$/.test(hex)) return false;
      const code = parseInt(hex, 16);
      if (code === 0x00 || code === 0x0a || code === 0x0d) return false;
    }
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol !== "weread:") return false;
  if (parsed.username || parsed.password || parsed.port) return false;
  const host = parsed.hostname;
  if (host) {
    if (
      host.startsWith(".") ||
      host.endsWith(".") ||
      host.includes("..") ||
      !VALID_WEREAD_DEEPLINK_HOST_RE.test(host)
    ) {
      return false;
    }
  }
  const afterScheme = raw.slice("weread://".length);
  const rawAuthorityAndPath = afterScheme.split(/[?#]/, 1)[0] ?? "";
  if (rawAuthorityAndPath.split("/").some((seg) => seg === "..")) return false;
  const segments = parsed.pathname.split("/");
  if (segments.some((seg) => seg === "..")) return false;
  const hasNonEmptyPath = segments.some((seg) => seg.length > 0);
  return Boolean(host) || hasNonEmptyPath;
}

export function dispatchWeReadFocusNotes(bookId: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent(WEREAD_FOCUS_NOTES_EVENT, {
      detail: { bookId: String(bookId ?? "") },
    }),
  );
}

/**
 * Safely merges a clipped WeRead excerpt into an existing quick-note draft JSON payload
 * without clobbering any unsaved user text.
 */
export function buildQuickNoteDraftWithAppend(
  existingRaw: string | null,
  appendText: string,
  newId: () => string,
): string {
  const cleanAppend = appendText.trim();
  let id = newId();
  let existingText = "";
  if (existingRaw) {
    try {
      const parsed = JSON.parse(existingRaw) as { id?: unknown; text?: unknown };
      if (typeof parsed.id === "string" && /^[A-Za-z0-9_-]{1,32}$/.test(parsed.id)) {
        id = parsed.id;
      }
      if (typeof parsed.text === "string" && parsed.text.trim()) {
        existingText = parsed.text.trimEnd();
      }
    } catch {
      /* Ignore malformed prior draft and create a fresh one. */
    }
  }
  const merged = existingText ? `${existingText}\n\n${cleanAppend}` : cleanAppend;
  return JSON.stringify({ id, text: merged });
}

/**
 * Delivers a compliant WeRead quick-clip payload to WAO Quick Note or Self-Chat.
 * Never fabricates endpoints or silently swallows errors: if direct persistence is unavailable,
 * safely falls back to draft prefill and/or clipboard copy with a clear non-blocking toast.
 */
export async function deliverWeReadQuickClip(
  payload: WeReadQuickClipPayload,
  deps: WeReadQuickClipDeliveryDeps,
): Promise<WeReadQuickClipDeliveryResult> {
  const text = typeof payload?.formattedText === "string" ? payload.formattedText.trim() : "";
  if (!text) {
    return { delivered: false, mode: "noop" };
  }

  if (!deps.hasSession()) {
    const copied = await deps.copyClipboard(text).catch(() => false);
    deps.notify(
      copied
        ? "请先解锁 WAO，微信读书摘录已复制到剪贴板"
        : "请先解锁 WAO 后再快传微信读书摘录",
      "ri-lock-line",
    );
    return { delivered: false, mode: "clipboard_fallback" };
  }

  if (payload.target === "note") {
    const cleanTitle = (payload.title || "微信读书摘录").trim().slice(0, 120);
    try {
      await deps.saveNote({ title: cleanTitle, text });
      deps.onNoteSaved?.();
      deps.notify("已将微信读书摘录存入小记", "ri-sticky-note-line");
      return { delivered: true, mode: "note_saved" };
    } catch {
      const drafted = (() => {
        try {
          return deps.prefillNoteDraft(text);
        } catch {
          return false;
        }
      })();
      const copied = await deps.copyClipboard(text).catch(() => false);
      await Promise.resolve(deps.openQuickNote()).catch(() => {});
      if (drafted) {
        deps.notify(
          copied
            ? "直接保存小记失败，已预填到小记草稿并复制到剪贴板"
            : "直接保存小记失败，已预填到小记草稿",
          "ri-sticky-note-line",
        );
        return { delivered: false, mode: "note_draft_fallback" };
      }
      deps.notify(
        copied ? "保存小记失败，摘录已复制到剪贴板" : "保存小记失败，请稍后重试",
        "ri-error-warning-line",
      );
      return { delivered: false, mode: "clipboard_fallback" };
    }
  }

  // target === "self_chat"
  let online = deps.canSendOnline();
  if (!online && deps.ensureOnline) {
    online = await deps.ensureOnline().catch(() => false);
  }
  if (!online) {
    const copied = await deps.copyClipboard(text).catch(() => false);
    await Promise.resolve(deps.openChat()).catch(() => {});
    deps.notify(
      copied
        ? "当前离线，无法直发自我对话，摘录已复制到剪贴板"
        : "当前离线，无法直发自我对话，请联网后重试",
      "ri-wifi-off-line",
    );
    return { delivered: false, mode: "clipboard_fallback" };
  }

  try {
    await deps.sendToSelfChat(text);
    deps.onSelfChatSent?.();
    deps.notify("已发送到自我对话", "ri-send-plane-line");
    return { delivered: true, mode: "self_chat_sent" };
  } catch {
    const copied = await deps.copyClipboard(text).catch(() => false);
    await Promise.resolve(deps.openChat()).catch(() => {});
    deps.notify(
      copied
        ? "发送自我对话失败，摘录已复制到剪贴板"
        : "发送自我对话失败，请稍后重试",
      "ri-error-warning-line",
    );
    return { delivered: false, mode: "clipboard_fallback" };
  }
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
