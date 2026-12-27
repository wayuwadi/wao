// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ label: "main", destroy: vi.fn() }),
  LogicalSize: vi.fn(),
  LogicalPosition: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));
vi.mock("./mac/uiWindows", () => ({
  protectUiWindow: vi.fn(),
}));

type EntryModule = {
  isCustomUndoElement: (element: Element | null) => boolean;
  postCustomUndoFocus: (focused: boolean, win?: Window) => void;
  installCustomUndoFocusTracker: (options?: {
    win?: Window;
    doc?: Document;
    post?: (focused: boolean) => void;
  }) => () => void;
  ensureCustomUndoFocusTracker: (win?: Window, doc?: Document) => () => void;
  resolveLookupTheme: (
    storage?: { getItem?: (key: string) => string | null } | null,
    prefersDark?: boolean,
  ) => "light" | "dark";
  installLookupThemeSync: (options?: {
    win?: Window;
    doc?: Document;
    storage?: { getItem?: (key: string) => string | null } | null;
  }) => () => void;
  createLookupWindowProps: (options?: {
    win?: { close: () => Promise<void>; setAlwaysOnTop: (value: boolean) => Promise<void> };
    call?: (...args: unknown[]) => Promise<unknown>;
  }) => {
    read: () => Promise<unknown>;
    close: () => Promise<void>;
    pin: (value: boolean) => Promise<void>;
    openPanel: (text: string, closeSelf: boolean) => Promise<unknown>;
    initialPinned: boolean;
  };
  createQuickNoteBridgeProps: (options?: {
    call?: (...args: unknown[]) => Promise<unknown>;
  }) => {
    control: (action: string) => Promise<unknown>;
    openNotes: (closeSelf: boolean) => Promise<unknown>;
  };
};

let entry: EntryModule;

beforeAll(async () => {
  (globalThis as Record<string, unknown>).__WAO_SKIP_DESKTOP_ENTRY_BOOT__ = true;
  // @ts-expect-error Plain JS entry module exported for desktop windows and tested directly.
  entry = (await import("./desktop-entry.js")) as EntryModule;
});

beforeEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = "";
  delete (window as unknown as Record<string, unknown>).webkit;
  delete (window as unknown as Record<string, unknown>).waoCustomUndoFocus;
  delete (window as unknown as Record<string, unknown>).__waoCustomUndoTrackerDispose;
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const flushMicrotasks = () => new Promise<void>((resolve) => queueMicrotask(resolve));

describe("macOS custom undo focus tracker", () => {
  it("聚焦 .ProseMirror、.excalidraw 与 [data-wao-custom-undo] 时上报 true，原生 input/textarea 上报 false", () => {
    const post = vi.fn();
    const dispose = entry.installCustomUndoFocusTracker({ win: window, doc: document, post });
    try {
      const prose = document.createElement("div");
      prose.className = "tiptap ProseMirror";
      prose.tabIndex = 0;
      const proseChild = document.createElement("span");
      proseChild.tabIndex = 0;
      const proseNestedInput = document.createElement("input");
      prose.append(proseChild, proseNestedInput);

      const excalidraw = document.createElement("div");
      excalidraw.className = "excalidraw";
      excalidraw.tabIndex = 0;
      const excalidrawInput = document.createElement("input");
      excalidraw.append(excalidrawInput);

      const custom = document.createElement("div");
      custom.setAttribute("data-wao-custom-undo", "");
      const customChild = document.createElement("div");
      customChild.tabIndex = 0;
      custom.append(customChild);

      const customDisabled = document.createElement("div");
      customDisabled.setAttribute("data-wao-custom-undo", "false");
      customDisabled.tabIndex = 0;

      const searchInput = document.createElement("input");
      const taskTitle = document.createElement("textarea");

      document.body.append(prose, excalidraw, custom, customDisabled, searchInput, taskTitle);

      prose.focus();
      expect(post).toHaveBeenLastCalledWith(true);

      // 切到原生搜索框应立即上报 false
      searchInput.focus();
      expect(post).toHaveBeenLastCalledWith(false);

      // 聚焦 .ProseMirror 子节点仍上报 true
      proseChild.focus();
      expect(post).toHaveBeenLastCalledWith(true);

      // .ProseMirror 内部嵌的原生 <input>（如图片尺寸输入框）应回退原生 undo
      proseNestedInput.focus();
      expect(post).toHaveBeenLastCalledWith(false);

      // 聚焦 .excalidraw 上报 true，内部弹窗 <input> 上报 false
      excalidraw.focus();
      expect(post).toHaveBeenLastCalledWith(true);
      excalidrawInput.focus();
      expect(post).toHaveBeenLastCalledWith(false);

      // 聚焦 [data-wao-custom-undo] 子节点上报 true，显式 ="false" 上报 false
      customChild.focus();
      expect(post).toHaveBeenLastCalledWith(true);
      customDisabled.focus();
      expect(post).toHaveBeenLastCalledWith(false);

      // 聚焦原生 <textarea>（如任务标题）保持 false
      customChild.focus();
      expect(post).toHaveBeenLastCalledWith(true);
      taskTitle.focus();
      expect(post).toHaveBeenLastCalledWith(false);
    } finally {
      dispose();
    }
  });

  it("失焦、窗口失焦、隐藏与动态卸载时重置为 false，窗口重新激活后按当前焦点同步", async () => {
    const post = vi.fn();
    const dispose = entry.installCustomUndoFocusTracker({ win: window, doc: document, post });
    try {
      const prose = document.createElement("div");
      prose.className = "ProseMirror";
      prose.tabIndex = 0;
      const input = document.createElement("input");
      document.body.append(prose, input);

      prose.focus();
      expect(post).toHaveBeenLastCalledWith(true);

      // 元素失焦到 body 立即重置为 false
      prose.blur();
      expect(post).toHaveBeenLastCalledWith(false);
      await flushMicrotasks();
      expect(post).toHaveBeenLastCalledWith(false);

      // 窗口失焦时即使 document.activeElement 仍停在 .ProseMirror 也必须重置为 false
      prose.focus();
      expect(post).toHaveBeenLastCalledWith(true);
      post.mockClear();
      window.dispatchEvent(new Event("blur"));
      expect(post).toHaveBeenCalledExactlyOnceWith(false);
      // 紧随的 focusout 微任务不能把已失焦窗口错误翻回 true
      prose.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: null }));
      await flushMicrotasks();
      expect(post).toHaveBeenCalledExactlyOnceWith(false);

      // 窗口重新聚焦或原生派发 wao-custom-undo-resync 时按当前 activeElement 重同步
      post.mockClear();
      window.dispatchEvent(new Event("focus"));
      expect(post).toHaveBeenCalledExactlyOnceWith(true);

      // 快捷小记隐藏重置为 false，重新聚焦事件恢复为 true
      post.mockClear();
      window.dispatchEvent(new Event("wao-note-hide"));
      expect(post).toHaveBeenCalledExactlyOnceWith(false);
      window.dispatchEvent(new Event("wao-note-focus"));
      await flushMicrotasks();
      expect(post).toHaveBeenLastCalledWith(true);

      // 动态重绘卸载旧编辑器并挂载聚焦新编辑器
      prose.remove();
      document.dispatchEvent(new Event("selectionchange"));
      expect(post).toHaveBeenLastCalledWith(false);

      const remounted = document.createElement("div");
      remounted.className = "ProseMirror";
      remounted.tabIndex = 0;
      document.body.append(remounted);
      remounted.focus();
      expect(post).toHaveBeenLastCalledWith(true);

      // 切到原生输入后触发原生 resync 仍保持上报 false
      input.focus();
      post.mockClear();
      window.dispatchEvent(new Event("wao-custom-undo-resync"));
      await flushMicrotasks();
      expect(post).toHaveBeenCalledWith(false);
      expect(post).not.toHaveBeenCalledWith(true);
    } finally {
      dispose();
    }
  });

  it("ensureCustomUndoFocusTracker 通过 WKWebView messageHandler 上报且防重复注册", () => {
    const postMessage = vi.fn();
    (window as unknown as Record<string, unknown>).webkit = {
      messageHandlers: {
        waoCustomUndoFocus: { postMessage },
      },
    };
    const disposeA = entry.ensureCustomUndoFocusTracker(window, document);
    const disposeB = entry.ensureCustomUndoFocusTracker(window, document);
    expect(disposeA).toBe(disposeB);

    try {
      const prose = document.createElement("div");
      prose.className = "ProseMirror";
      prose.tabIndex = 0;
      const input = document.createElement("input");
      document.body.append(prose, input);

      prose.focus();
      expect(postMessage).toHaveBeenCalledTimes(1);
      expect(postMessage).toHaveBeenLastCalledWith(true);

      input.focus();
      expect(postMessage).toHaveBeenCalledTimes(2);
      expect(postMessage).toHaveBeenLastCalledWith(false);
    } finally {
      disposeA();
    }
  });

  it("inert 容器内的编辑器不启用自定义撤销透传", () => {
    const wrapper = document.createElement("div");
    wrapper.setAttribute("inert", "");
    const prose = document.createElement("div");
    prose.className = "ProseMirror";
    wrapper.append(prose);
    document.body.append(wrapper);

    expect(entry.isCustomUndoElement(prose)).toBe(false);
  });

  it("聚焦带 [data-wao-custom-undo] 的同源 iframe 触发 window.blur 时保持上报 true，普通 iframe 仍上报 false", async () => {
    const post = vi.fn();
    const dispose = entry.installCustomUndoFocusTracker({ win: window, doc: document, post });
    try {
      const drawioFrame = document.createElement("iframe");
      drawioFrame.setAttribute("data-wao-custom-undo", "");
      drawioFrame.tabIndex = 0;

      const wrapper = document.createElement("div");
      wrapper.setAttribute("data-wao-custom-undo", "");
      const wrappedFrame = document.createElement("iframe");
      wrappedFrame.tabIndex = 0;
      wrapper.append(wrappedFrame);

      const plainFrame = document.createElement("iframe");
      plainFrame.tabIndex = 0;

      const disabledFrame = document.createElement("iframe");
      disabledFrame.setAttribute("data-wao-custom-undo", "false");
      disabledFrame.tabIndex = 0;

      const input = document.createElement("input");
      document.body.append(drawioFrame, wrapper, plainFrame, disabledFrame, input);

      // 点击进入 Draw.io iframe：主窗口触发 window.blur 时 activeElement 为该 iframe，应保持上报 true
      drawioFrame.focus();
      expect(post).toHaveBeenLastCalledWith(true);
      post.mockClear();
      window.dispatchEvent(new Event("blur"));
      drawioFrame.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: null }));
      await flushMicrotasks();
      expect(post).not.toHaveBeenCalledWith(false);

      // 从原生输入框直接点进 [data-wao-custom-undo] 容器内的 iframe，window.blur 应立刻翻转为 true
      window.dispatchEvent(new Event("focus"));
      input.focus();
      expect(post).toHaveBeenLastCalledWith(false);
      post.mockClear();
      wrappedFrame.focus();
      window.dispatchEvent(new Event("blur"));
      await flushMicrotasks();
      expect(post).toHaveBeenLastCalledWith(true);

      // 原生窗口隐藏/pagehide 仍必须重置为 false，回到前台 resync 时恢复 true
      post.mockClear();
      window.dispatchEvent(new Event("pagehide"));
      expect(post).toHaveBeenCalledExactlyOnceWith(false);
      window.dispatchEvent(new Event("wao-custom-undo-resync"));
      await flushMicrotasks();
      expect(post).toHaveBeenLastCalledWith(true);

      // 普通 iframe 与显式关闭 custom-undo 的 iframe 触发 window.blur 时必须上报 false
      window.dispatchEvent(new Event("focus"));
      plainFrame.focus();
      window.dispatchEvent(new Event("blur"));
      await flushMicrotasks();
      expect(post).toHaveBeenLastCalledWith(false);

      window.dispatchEvent(new Event("focus"));
      disabledFrame.focus();
      window.dispatchEvent(new Event("blur"));
      await flushMicrotasks();
      expect(post).toHaveBeenLastCalledWith(false);
    } finally {
      dispose();
    }
  });
});

describe("lookup window theme sync", () => {
  afterEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.removeAttribute("data-wao-theme");
    document.documentElement.style.colorScheme = "";
  });

  it("resolveLookupTheme 优先读取 wao-theme-mode-v1，其次回退 wao-theme 与系统偏好", () => {
    const store = (entries: Record<string, string>) => ({
      getItem: (key: string) => entries[key] ?? null,
    });
    expect(entry.resolveLookupTheme(store({ "wao-theme-mode-v1": "dark", "wao-theme": "light" }), false)).toBe("dark");
    expect(entry.resolveLookupTheme(store({ "wao-theme-mode-v1": "light", "wao-theme": "dark" }), true)).toBe("light");
    expect(entry.resolveLookupTheme(store({ "wao-theme-mode-v1": "system", "wao-theme": "light" }), true)).toBe("dark");
    expect(entry.resolveLookupTheme(store({ "wao-theme-mode-v1": "system", "wao-theme": "dark" }), false)).toBe("light");
    expect(entry.resolveLookupTheme(store({ "wao-theme": "dark" }), false)).toBe("dark");
    expect(entry.resolveLookupTheme(store({ "wao-theme": "light" }), true)).toBe("light");
    expect(entry.resolveLookupTheme(store({}), true)).toBe("dark");
    expect(entry.resolveLookupTheme(store({}), false)).toBe("light");
    expect(
      entry.resolveLookupTheme(
        {
          getItem: () => {
            throw new Error("storage blocked");
          },
        },
        true,
      ),
    ).toBe("dark");
  });

  it("installLookupThemeSync 同步主题属性、响应 storage 与 matchMedia 变更并在 dispose 后解绑", () => {
    let mediaMatches = false;
    let mediaListener: (() => void) | undefined;
    const matchMedia = vi.fn(() => ({
      get matches() {
        return mediaMatches;
      },
      addEventListener: (_type: string, cb: () => void) => {
        mediaListener = cb;
      },
      removeEventListener: (_type: string, cb: () => void) => {
        if (mediaListener === cb) mediaListener = undefined;
      },
    }));
    vi.stubGlobal("matchMedia", matchMedia);

    const dispose = entry.installLookupThemeSync({ win: window, doc: document, storage: localStorage });
    try {
      expect(document.documentElement.getAttribute("data-theme")).toBe("light");
      expect(document.documentElement.getAttribute("data-wao-theme")).toBe("light");
      expect(document.documentElement.style.colorScheme).toBe("light");

      // 系统主题切换为暗色
      mediaMatches = true;
      mediaListener?.();
      expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
      expect(document.documentElement.getAttribute("data-wao-theme")).toBe("dark");
      expect(document.documentElement.style.colorScheme).toBe("dark");

      // 显式写入亮色并通过 storage 事件跨窗同步
      localStorage.setItem("wao-theme-mode-v1", "light");
      window.dispatchEvent(new StorageEvent("storage", { key: "wao-theme-mode-v1", newValue: "light" }));
      expect(document.documentElement.getAttribute("data-theme")).toBe("light");
      expect(document.documentElement.getAttribute("data-wao-theme")).toBe("light");
      expect(document.documentElement.style.colorScheme).toBe("light");

      // 忽略无关 key
      localStorage.setItem("wao-theme-mode-v1", "dark");
      window.dispatchEvent(new StorageEvent("storage", { key: "unrelated", newValue: "dark" }));
      expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    } finally {
      dispose();
    }

    // dispose 后不再响应变更
    mediaListener?.();
    window.dispatchEvent(new StorageEvent("storage", { key: "wao-theme-mode-v1", newValue: "dark" }));
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    vi.unstubAllGlobals();
  });
});

describe("lookup window IPC props", () => {
  it("透传 read、close、pin、initialPinned 与 openPanel 到 Tauri invoke 与窗口实例", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    const win = {
      close: vi.fn(async () => {}),
      setAlwaysOnTop: vi.fn(async () => {}),
    };
    const props = entry.createLookupWindowProps({ win });
    expect(props.initialPinned).toBe(true);

    await props.read();
    expect(invoke).toHaveBeenLastCalledWith("lookup_input");

    await props.openPanel("take for granted", true);
    expect(invoke).toHaveBeenLastCalledWith("lookup_open_panel", {
      text: "take for granted",
      closeSelf: true,
    });

    await props.openPanel("pinned phrase", false);
    expect(invoke).toHaveBeenLastCalledWith("lookup_open_panel", {
      text: "pinned phrase",
      closeSelf: false,
    });

    await props.close();
    expect(win.close).toHaveBeenCalledOnce();

    await props.pin(false);
    expect(win.setAlwaysOnTop).toHaveBeenCalledExactlyOnceWith(false);
  });
});

describe("quick note window IPC props", () => {
  it("透传 control 与 openNotes 到 Tauri invoke", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    const props = entry.createQuickNoteBridgeProps();

    await props.control("ready");
    expect(invoke).toHaveBeenLastCalledWith("quick_note_control", {
      action: "ready",
    });

    await props.openNotes(true);
    expect(invoke).toHaveBeenLastCalledWith("quick_note_open_notes", {
      closeSelf: true,
    });

    await props.openNotes(false);
    expect(invoke).toHaveBeenLastCalledWith("quick_note_open_notes", {
      closeSelf: false,
    });
  });
});
