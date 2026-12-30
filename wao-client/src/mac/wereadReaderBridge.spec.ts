// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  WEREAD_FOCUS_NOTES_EVENT,
  createWeReadReaderBridge,
  dispatchWeReadFocusNotes,
  isAllowedWeReadNavigationUrl,
  validateWeReadOpenUrl,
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
});
