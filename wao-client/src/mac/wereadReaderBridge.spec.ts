// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  WEREAD_FOCUS_NOTES_EVENT,
  buildQuickNoteDraftWithAppend,
  createWeReadReaderBridge,
  deliverWeReadQuickClip,
  dispatchWeReadFocusNotes,
  isAllowedWeReadDeepLink,
  isAllowedWeReadNavigationUrl,
  validateWeReadOpenUrl,
  type WeReadQuickClipDeliveryDeps,
  type WeReadQuickClipPayload,
} from "./wereadReaderBridge";

describe("wereadReaderBridge", () => {
  it("严格校验微信读书打开链接与导航白名单，拒绝非 HTTPS、危险协议与伪造域名", () => {
    expect(validateWeReadOpenUrl("https://weread.qq.com/web/reader/abc")).toBe(
      "https://weread.qq.com/web/reader/abc",
    );
    expect(validateWeReadOpenUrl("https://i.weread.qq.com/book/info?id=1")).toBe(
      "https://i.weread.qq.com/book/info?id=1",
    );

    for (const loginUrl of [
      "https://open.weixin.qq.com/connect/qrconnect",
      "https://wx.qq.com/login",
      "https://login.weixin.qq.com/qrcode/123",
      "https://res.wx.qq.com/connect/zh_CN/htmledition/js/wxLogin.js",
    ]) {
      expect(() => validateWeReadOpenUrl(loginUrl)).toThrow();
      expect(isAllowedWeReadNavigationUrl(loginUrl)).toBe(true);
    }

    for (const bad of [
      "",
      "http://weread.qq.com/",
      "javascript:alert(1)",
      "file:///etc/passwd",
      "data:text/html,<h1>xss</h1>",
      "https://evil.com/",
      "https://weread.qq.com.evil.com/web/reader/1",
      "https://evilweread.qq.com/",
      "https://weread.qq.com@evil.com/",
      "https://weread.qq.com:8443/web/reader/1",
    ]) {
      expect(() => validateWeReadOpenUrl(bad), `should reject open ${bad}`).toThrow();
      expect(isAllowedWeReadNavigationUrl(bad), `should reject nav ${bad}`).toBe(false);
    }
  });

  it("open / toggleBossHide / isOpen 正确转发到 Tauri 命令并在不支持平台安全降级", async () => {
    const invokeImpl = vi.fn(async (cmd: string) => {
      if (cmd === "weread_reader_open") return { opened: true };
      if (cmd === "weread_reader_toggle_boss_hide") return { hidden: true };
      if (cmd === "weread_reader_is_open") return { open: true, hidden: true };
      throw new Error(`unexpected cmd ${cmd}`);
    }) as unknown as typeof import("@tauri-apps/api/core").invoke;

    const bridge = createWeReadReaderBridge({
      isSupported: () => true,
      invokeImpl,
    });

    await expect(
      bridge.open({
        bookId: " book-42 ",
        title: " 置身事内 ",
        url: "https://weread.qq.com/web/reader/book42",
        mode: "audio",
        dockBesideMain: true,
      }),
    ).resolves.toEqual({ opened: true });
    expect(invokeImpl).toHaveBeenCalledWith("weread_reader_open", {
      options: {
        bookId: "book-42",
        title: "置身事内",
        url: "https://weread.qq.com/web/reader/book42",
        mode: "audio",
        dockBesideMain: true,
      },
    });

    await expect(bridge.toggleBossHide()).resolves.toEqual({ hidden: true });
    expect(invokeImpl).toHaveBeenCalledWith("weread_reader_toggle_boss_hide");

    await expect(bridge.isOpen()).resolves.toEqual({ open: true, hidden: true });
    expect(invokeImpl).toHaveBeenCalledWith("weread_reader_is_open");

    // Rejects evil URL before invoking native layer
    vi.mocked(invokeImpl).mockClear();
    await expect(
      bridge.open({
        bookId: "x",
        title: "x",
        url: "javascript:alert(1)",
      }),
    ).rejects.toThrow();
    expect(invokeImpl).not.toHaveBeenCalled();

    // Unsupported platform returns safe defaults without invoking Tauri
    const unsupported = createWeReadReaderBridge({
      isSupported: () => false,
      invokeImpl,
    });
    await expect(
      unsupported.open({
        bookId: "book-1",
        title: "Book",
        url: "https://weread.qq.com/",
      }),
    ).resolves.toEqual({ opened: false });
    await expect(unsupported.toggleBossHide()).resolves.toEqual({ hidden: false });
    await expect(unsupported.isOpen()).resolves.toEqual({ open: false, hidden: false });
    expect(invokeImpl).not.toHaveBeenCalled();
  });

  it("isAllowedWeReadDeepLink 严格校验 weread:// 原生深链，且不影响伴随窗 HTTPS 白名单", () => {
    for (const valid of [
      "weread://book/principles",
      "weread://audio/alb-1",
      "weread://book/123456?chapter=2&from=wao",
      "weread://reader/CB_12345?pos=100#top",
      "weread://home",
      "weread:///book/12345",
      "weread://book/%E7%BD%AE%E8%BA%AB%E4%BA%8B%E5%86%85",
      "WEREAD://book/abc",
    ]) {
      expect(isAllowedWeReadDeepLink(valid), `should allow deep link ${valid}`).toBe(true);
      // Companion WKWebView allowlist MUST still reject weread://
      expect(() => validateWeReadOpenUrl(valid)).toThrow();
      expect(isAllowedWeReadNavigationUrl(valid)).toBe(false);
    }

    for (const invalid of [
      "",
      "   ",
      "https://weread.qq.com/web/reader/1",
      "wechat://book/1",
      "weread-evil://book/1",
      "weread:",
      "weread:x",
      "weread:book/1",
      "weread://",
      "weread:///",
      "weread://?bookId=1",
      "weread://#top",
      "weread://user:pass@book/1",
      "weread://book:8080/1",
      "weread://book/1 2",
      " weread://book/1",
      "weread://book/1\nopen -a Calculator",
      "weread://book/1\r\n2",
      "weread://book/1\t2",
      "weread://book/1;rm -rf /",
      "weread://book/1|cat /etc/passwd",
      "weread://book/`id`",
      "weread://book/$(whoami)",
      "weread://book/1\"--flag",
      "weread://book/1'quote",
      "weread://book/1\\escape",
      "weread://book/../../etc/passwd",
      "weread://book/%00null",
      "weread://book/%0acrlf",
      "weread://book/%ZZbad",
    ]) {
      expect(isAllowedWeReadDeepLink(invalid), `should reject deep link ${invalid}`).toBe(false);
    }
  });

  it("dispatchWeReadFocusNotes 派发 wao-weread-focus-notes 自定义事件并携带 bookId", () => {
    const received: unknown[] = [];
    const listener = (event: Event) => {
      received.push((event as CustomEvent).detail);
    };
    window.addEventListener(WEREAD_FOCUS_NOTES_EVENT, listener);
    try {
      dispatchWeReadFocusNotes("book-99");
      expect(received).toEqual([{ bookId: "book-99" }]);
    } finally {
      window.removeEventListener(WEREAD_FOCUS_NOTES_EVENT, listener);
    }
  });

  it("buildQuickNoteDraftWithAppend 保留既有未保存草稿并安全追加书摘", () => {
    const fresh = JSON.parse(
      buildQuickNoteDraftWithAppend(null, "> 新书摘\n\n——《置身事内》", () => "id123456"),
    );
    expect(fresh).toEqual({
      id: "id123456",
      text: "> 新书摘\n\n——《置身事内》",
    });

    const merged = JSON.parse(
      buildQuickNoteDraftWithAppend(
        JSON.stringify({ id: "keep_id_9", text: "原有草稿内容" }),
        "> 第二条书摘",
        () => "unused_id",
      ),
    );
    expect(merged).toEqual({
      id: "keep_id_9",
      text: "原有草稿内容\n\n> 第二条书摘",
    });
  });

  it("deliverWeReadQuickClip 正确投递到小记与自我对话，并在离线/失败/锁定时安全降级", async () => {
    const notePayload: WeReadQuickClipPayload = {
      target: "note",
      selection: "以人民为中心",
      title: "置身事内",
      url: "https://weread.qq.com/web/reader/abc",
      formattedText: "> 以人民为中心\n\n——《置身事内》\nhttps://weread.qq.com/web/reader/abc",
    };

    const makeDeps = (overrides: Partial<WeReadQuickClipDeliveryDeps> = {}): WeReadQuickClipDeliveryDeps => ({
      hasSession: () => true,
      canSendOnline: () => true,
      saveNote: vi.fn(async () => "note-1"),
      prefillNoteDraft: vi.fn(() => true),
      openQuickNote: vi.fn(),
      sendToSelfChat: vi.fn(async () => "self-room-1"),
      openChat: vi.fn(),
      copyClipboard: vi.fn(async () => true),
      notify: vi.fn(),
      onNoteSaved: vi.fn(),
      onSelfChatSent: vi.fn(),
      ...overrides,
    });

    // 1. Note direct save succeeds
    const depsNoteOk = makeDeps();
    await expect(deliverWeReadQuickClip(notePayload, depsNoteOk)).resolves.toEqual({
      delivered: true,
      mode: "note_saved",
    });
    expect(depsNoteOk.saveNote).toHaveBeenCalledWith({
      title: "置身事内",
      text: notePayload.formattedText,
    });
    expect(depsNoteOk.onNoteSaved).toHaveBeenCalledTimes(1);
    expect(depsNoteOk.notify).toHaveBeenCalledWith("已将微信读书摘录存入小记", "ri-sticky-note-line");

    // 2. Note direct save fails -> prefills draft + copies clipboard + opens quick note
    const depsNoteFallback = makeDeps({
      saveNote: vi.fn(async () => {
        throw new Error("network");
      }),
    });
    await expect(deliverWeReadQuickClip(notePayload, depsNoteFallback)).resolves.toEqual({
      delivered: false,
      mode: "note_draft_fallback",
    });
    expect(depsNoteFallback.prefillNoteDraft).toHaveBeenCalledWith(notePayload.formattedText);
    expect(depsNoteFallback.copyClipboard).toHaveBeenCalledWith(notePayload.formattedText);
    expect(depsNoteFallback.openQuickNote).toHaveBeenCalledTimes(1);

    // 3. Self-chat direct send succeeds
    const chatPayload: WeReadQuickClipPayload = {
      ...notePayload,
      target: "self_chat",
    };
    const depsChatOk = makeDeps();
    await expect(deliverWeReadQuickClip(chatPayload, depsChatOk)).resolves.toEqual({
      delivered: true,
      mode: "self_chat_sent",
    });
    expect(depsChatOk.sendToSelfChat).toHaveBeenCalledWith(chatPayload.formattedText);
    expect(depsChatOk.onSelfChatSent).toHaveBeenCalledTimes(1);
    expect(depsChatOk.notify).toHaveBeenCalledWith("已发送到自我对话", "ri-send-plane-line");

    // 4. Self-chat offline -> copies clipboard + opens chat + clear toast
    const depsChatOffline = makeDeps({
      canSendOnline: () => false,
      ensureOnline: vi.fn(async () => false),
    });
    await expect(deliverWeReadQuickClip(chatPayload, depsChatOffline)).resolves.toEqual({
      delivered: false,
      mode: "clipboard_fallback",
    });
    expect(depsChatOffline.sendToSelfChat).not.toHaveBeenCalled();
    expect(depsChatOffline.copyClipboard).toHaveBeenCalledWith(chatPayload.formattedText);
    expect(depsChatOffline.openChat).toHaveBeenCalledTimes(1);

    // 5. Locked session -> copies clipboard + notifies without touching backend
    const depsLocked = makeDeps({ hasSession: () => false });
    await expect(deliverWeReadQuickClip(notePayload, depsLocked)).resolves.toEqual({
      delivered: false,
      mode: "clipboard_fallback",
    });
    expect(depsLocked.saveNote).not.toHaveBeenCalled();
    expect(depsLocked.copyClipboard).toHaveBeenCalledWith(notePayload.formattedText);
  });
});
