// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { register, unregisterAll } from "@tauri-apps/plugin-global-shortcut";
import {
  commands,
  DEFAULT_WEREAD_BOSS_HIDE_SHORTCUT,
  applyShortcuts,
  applyShortcutsDetailed,
  applyQuickOpenShortcutConfig,
  resetQuickOpenShortcutConfig,
  resetAllShortcutsToDefault,
  readQuickOpenShortcutConfig,
  readShortcuts,
  isShortcutRecordingPaused,
  setShortcutRecordingPaused,
  formatShortcutDisplay,
  shortcutFromKeyboardEvent,
  readInAppShortcutConfig,
  applyInAppShortcutConfig,
  resetInAppShortcutConfig,
  matchesShortcutKeyboardEvent,
  readDesktopCustomShortcutStates,
  applyDesktopCustomShortcuts,
  resetDesktopCustomShortcuts,
  IN_APP_SHORTCUTS_CHANGED_EVENT,
} from "./shortcuts";
vi.mock("@tauri-apps/plugin-global-shortcut", () => ({
  register: vi.fn(),
  unregisterAll: vi.fn(),
}));
beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
});

const indexOf = (id: (typeof commands)[number]["id"]) =>
  commands.findIndex((item) => item.id === id);

it("默认注册 7 项全局快捷打开快捷键与悬浮配置，只在按下时触发", async () => {
  const cfg = readQuickOpenShortcutConfig();
  expect(cfg).toEqual({
    todo: { shortcut: "CommandOrControl+Shift+T", floating: false },
    drawing: { shortcut: "CommandOrControl+Shift+H", floating: false },
    "toggle-chat": { shortcut: "CommandOrControl+Shift+L", floating: false },
    note: { shortcut: "CommandOrControl+Shift+J", floating: true },
    vault: { shortcut: "CommandOrControl+Shift+M", floating: false },
    calendar: { shortcut: "CommandOrControl+Shift+R", floating: false },
    lookup: { shortcut: "CommandOrControl+Shift+C", floating: true },
  });

  const quick = vi.fn();
  expect(await applyShortcuts(readShortcuts(), quick)).toBe("");
  for (const [id, shortcut] of [
    ["todo", "CommandOrControl+Shift+T"],
    ["drawing", "CommandOrControl+Shift+H"],
    ["toggle-chat", "CommandOrControl+Shift+L"],
    ["note", "CommandOrControl+Shift+J"],
    ["vault", "CommandOrControl+Shift+M"],
    ["calendar", "CommandOrControl+Shift+R"],
    ["lookup", "CommandOrControl+Shift+C"],
  ] as const) {
    const call = vi.mocked(register).mock.calls.find(([key]) => key === shortcut);
    expect(call, `missing registration for ${id}`).toBeTruthy();
    call![1]({ state: "Pressed", id: 1, shortcut });
    call![1]({ state: "Released", id: 1, shortcut });
    expect(quick).toHaveBeenLastCalledWith(id);
  }
  expect(quick).toHaveBeenCalledTimes(7);
});

it("快捷键冲突保留旧键，支持单独停用，设置不注册为系统快捷键", async () => {
  const original = readShortcuts();
  vi.mocked(register).mockRejectedValueOnce(Error("occupied"));
  const next = [...original];
  next[indexOf("note")] = "Cmd+Shift+N";
  next[indexOf("task")] = "";
  next[indexOf("drawing")] = "Cmd+Comma";
  next[indexOf("screenshot")] = "CommandOrControl+Shift+K";
  next[indexOf("pinClipboard")] = "";
  const errors = await applyShortcuts(next, vi.fn());
  expect(errors).toContain("小记输入框");
  expect(errors).toContain("画板（草图）");
  const actual = readShortcuts();
  expect(actual[indexOf("note")]).toBe(original[indexOf("note")]);
  expect(actual[indexOf("task")]).toBe("");
  expect(actual[indexOf("drawing")]).toBe(original[indexOf("drawing")]);
  expect(actual[indexOf("screenshot")]).toBe("CommandOrControl+Shift+K");
  expect(actual[indexOf("pinClipboard")]).toBe("");
  expect(register).not.toHaveBeenCalledWith("Cmd+Comma", expect.any(Function));
});

it("升级时迁移旧默认键（小记 ⌘⇧X -> ⌘⇧J、查词空 -> ⌘⇧C），同时保留明确停用和自定义设置", async () => {
  localStorage.setItem("wao-quick-keys-v4", "1");
  localStorage.setItem("mac-quick", "CommandOrControl+Shift+X");
  localStorage.setItem("wao-lookup", "");
  localStorage.setItem("wao-quick-screenshot", "CommandOrControl+Shift+X");
  localStorage.setItem("wao-quick-pin", "");

  const keys = readShortcuts();
  expect(keys[indexOf("note")]).toBe("CommandOrControl+Shift+J");
  expect(keys[indexOf("lookup")]).toBe("CommandOrControl+Shift+C");
  expect(keys[indexOf("screenshot")]).toBe("F1");
  expect(keys[indexOf("pinClipboard")]).toBe("");

  const chosen = [...keys];
  chosen[indexOf("note")] = "Cmd+Shift+K";
  chosen[indexOf("lookup")] = "";
  chosen[indexOf("screenshot")] = "CommandOrControl+Shift+X";
  chosen[indexOf("pinClipboard")] = "F8";
  expect(await applyShortcuts(chosen, vi.fn())).toBe("");
  const after = readShortcuts();
  expect(after[indexOf("note")]).toBe("Cmd+Shift+K");
  expect(after[indexOf("lookup")]).toBe("");
  expect(after[indexOf("screenshot")]).toBe("CommandOrControl+Shift+X");
  expect(after[indexOf("pinClipboard")]).toBe("F8");
});

it("F1 被占用时不抢其他快捷键，F3 仍独立工作", async () => {
  localStorage.setItem("wao-quick-screenshot", "CommandOrControl+Shift+X");
  vi.mocked(register).mockImplementation(async (key) => {
    if (key === "F1") throw Error("busy");
  });
  const quick = vi.fn();
  expect(await applyShortcuts(readShortcuts(), quick)).toContain("屏幕截图");
  const note = vi.mocked(register).mock.calls.filter(([key]) => key === "CommandOrControl+Shift+J");
  expect(note).toHaveLength(1);
  note[0]![1]({ state: "Pressed", id: 1, shortcut: "CommandOrControl+Shift+J" });
  expect(quick).toHaveBeenCalledWith("note");
  const pin = vi.mocked(register).mock.calls.find(([key]) => key === "F3")!;
  pin[1]({ state: "Pressed", id: 1, shortcut: "F3" });
  expect(quick).toHaveBeenCalledWith("pinClipboard");
  expect(readShortcuts()[indexOf("screenshot")]).toBe("F1");
  vi.mocked(register).mockResolvedValue(undefined);
  expect(await applyShortcuts(readShortcuts(), quick)).toBe("");
});

it("不接受裸字母或重复功能键，不影响已生效的绑定", async () => {
  const keys = readShortcuts();
  keys[indexOf("screenshot")] = "x";
  expect(await applyShortcuts(keys, vi.fn())).toContain("屏幕截图");
  keys[indexOf("togglePins")] = "F3";
  expect(await applyShortcuts(keys, vi.fn())).toContain("隐藏或恢复贴图");
  expect(readShortcuts()[indexOf("togglePins")]).toBe("F4");
});

it("任务（待办）默认使用 ⌘⇧T 且与添加任务共存，F3 被占用时不再回退抢占 ⌘⇧T", async () => {
  const todoIdx = indexOf("todo");
  expect(todoIdx).toBeGreaterThan(-1);
  expect(readShortcuts()[todoIdx]).toBe("CommandOrControl+Shift+T");
  expect(formatShortcutDisplay("CommandOrControl+Shift+T")).toBe("⌘ ⇧ T");

  vi.mocked(register).mockImplementation(async (key) => {
    if (key === "F3") throw Error("busy");
  });
  const quick = vi.fn();
  const errors = await applyShortcuts(readShortcuts(), quick);
  expect(errors).toContain("贴图剪贴板");
  expect(errors).not.toContain("任务（待办）");
  const todoCalls = vi.mocked(register).mock.calls.filter(([key]) => key === "CommandOrControl+Shift+T");
  expect(todoCalls).toHaveLength(1);
  todoCalls[0]![1]({ state: "Pressed", id: 1, shortcut: "CommandOrControl+Shift+T" });
  todoCalls[0]![1]({ state: "Released", id: 1, shortcut: "CommandOrControl+Shift+T" });
  expect(quick).toHaveBeenCalledExactlyOnceWith("todo");

  vi.mocked(register).mockResolvedValue(undefined);
  const next = readShortcuts();
  next[todoIdx] = "";
  expect(await applyShortcuts(next, quick)).toBe("");
  expect(readShortcuts()[todoIdx]).toBe("");
});

it("原有自定义键优先于新默认键，识别修饰键别名和不同顺序", async () => {
  localStorage.setItem("wao-shot-keys-v2", "1");
  localStorage.setItem("wao-quick-screenshot", "Shift+Cmd+J");
  localStorage.setItem("wao-quick-task", "Cmd+Shift+L");
  localStorage.setItem("wao-quick-drawing", "");
  const keys = readShortcuts();
  expect(keys[indexOf("note")]).toBe("");
  expect(keys[indexOf("drawing")]).toBe("");
  expect(keys[indexOf("toggle-chat")]).toBe("");
  expect(await applyShortcuts(keys, vi.fn())).toBe("");
  expect(readShortcuts()).toEqual(keys);
});

it("录制暂停期间反注册热键并忽略触发，结束录制后立即恢复注册", async () => {
  const quick = vi.fn();
  expect(await applyShortcuts(readShortcuts(), quick)).toBe("");
  const todoHandler = vi
    .mocked(register)
    .mock.calls.find(([key]) => key === "CommandOrControl+Shift+T")![1];

  vi.clearAllMocks();
  await setShortcutRecordingPaused(true, quick);
  expect(unregisterAll).toHaveBeenCalledOnce();
  expect(register).not.toHaveBeenCalled();

  // Even a stale callback arriving while paused must be ignored.
  todoHandler({ state: "Pressed", id: 1, shortcut: "CommandOrControl+Shift+T" });
  expect(quick).not.toHaveBeenCalled();

  await setShortcutRecordingPaused(false, quick);
  expect(isShortcutRecordingPaused()).toBe(false);
  expect(register).toHaveBeenCalledWith("CommandOrControl+Shift+T", expect.any(Function));
});

it("P0-1 回归：录制暂停后直接保存新快捷键，重置 recordingPaused=false 且新回调真实触发 quick", async () => {
  const quick = vi.fn();
  expect(await applyShortcuts(readShortcuts(), quick)).toBe("");

  await setShortcutRecordingPaused(true, quick);
  expect(isShortcutRecordingPaused()).toBe(true);
  vi.clearAllMocks();

  // 1. 通过 applyQuickOpenShortcutConfig 保存新快捷键
  const next = readQuickOpenShortcutConfig();
  next.todo.shortcut = "CommandOrControl+Alt+T";
  const res = await applyQuickOpenShortcutConfig(next, quick);
  expect(res.ok).toBe(true);
  expect(isShortcutRecordingPaused()).toBe(false);
  const newHandler = vi
    .mocked(register)
    .mock.calls.find(([key]) => key === "CommandOrControl+Alt+T")![1];
  newHandler({ state: "Pressed", id: 1, shortcut: "CommandOrControl+Alt+T" });
  expect(quick).toHaveBeenCalledExactlyOnceWith("todo");

  // 2. 通过 applyShortcuts 直接保存也能重置 recordingPaused=false 并正常触发
  quick.mockClear();
  await setShortcutRecordingPaused(true, quick);
  expect(isShortcutRecordingPaused()).toBe(true);
  vi.clearAllMocks();
  const keys = readShortcuts();
  keys[indexOf("calendar")] = "CommandOrControl+Alt+R";
  expect(await applyShortcuts(keys, quick)).toBe("");
  expect(isShortcutRecordingPaused()).toBe(false);
  const calHandler = vi
    .mocked(register)
    .mock.calls.find(([key]) => key === "CommandOrControl+Alt+R")![1];
  calHandler({ state: "Pressed", id: 1, shortcut: "CommandOrControl+Alt+R" });
  expect(quick).toHaveBeenCalledExactlyOnceWith("calendar");
});

it("P0-1 回归：录制暂停态保存因校验/冲突早退时，自动恢复 recordingPaused=false 并重新注册旧热键", async () => {
  const quick = vi.fn();
  expect(await applyShortcuts(readShortcuts(), quick)).toBe("");

  // 1. 非法格式早退
  await setShortcutRecordingPaused(true, quick);
  vi.clearAllMocks();
  const invalid = readQuickOpenShortcutConfig();
  invalid.todo.shortcut = "T";
  const invalidRes = await applyQuickOpenShortcutConfig(invalid, quick);
  expect(invalidRes.ok).toBe(false);
  expect(isShortcutRecordingPaused()).toBe(false);
  const restoredTodo = vi
    .mocked(register)
    .mock.calls.find(([key]) => key === "CommandOrControl+Shift+T")![1];
  restoredTodo({ state: "Pressed", id: 1, shortcut: "CommandOrControl+Shift+T" });
  expect(quick).toHaveBeenCalledExactlyOnceWith("todo");

  // 2. 冲突早退（含 applyShortcuts 路径）
  quick.mockClear();
  await setShortcutRecordingPaused(true, quick);
  vi.clearAllMocks();
  const conflictCfg = readQuickOpenShortcutConfig();
  conflictCfg.calendar.shortcut = "CommandOrControl+Shift+T";
  const conflictRes = await applyQuickOpenShortcutConfig(conflictCfg, quick);
  expect(conflictRes.ok).toBe(false);
  expect(isShortcutRecordingPaused()).toBe(false);
  expect(register).toHaveBeenCalledWith("CommandOrControl+Shift+T", expect.any(Function));

  await setShortcutRecordingPaused(true, quick);
  vi.clearAllMocks();
  const dupKeys = readShortcuts();
  dupKeys[indexOf("calendar")] = "CommandOrControl+Shift+T";
  expect(await applyShortcuts(dupKeys, quick)).toContain("未应用更改");
  expect(isShortcutRecordingPaused()).toBe(false);
  expect(register).toHaveBeenCalledWith("CommandOrControl+Shift+T", expect.any(Function));
});

it("P2-2 回归：仅切换 floating 开关且未改键时，不触发 unregisterAll 与重复注册", async () => {
  const quick = vi.fn();
  expect(await applyShortcuts(readShortcuts(), quick)).toBe("");
  vi.clearAllMocks();

  const next = readQuickOpenShortcutConfig();
  next.todo.floating = !next.todo.floating;
  const res = await applyQuickOpenShortcutConfig(next, quick);
  expect(res.ok).toBe(true);
  expect(unregisterAll).not.toHaveBeenCalled();
  expect(register).not.toHaveBeenCalled();
  expect(readQuickOpenShortcutConfig().todo.floating).toBe(next.todo.floating);
});

it("P1-3 回归：并发触发恢复注册与保存新键时严格串行执行，不交错反注册覆盖", async () => {
  const events: string[] = [];
  let releaseFirstUnregister!: () => void;
  vi.mocked(unregisterAll).mockImplementationOnce(async () => {
    events.push("unregister:1:start");
    await new Promise<void>((resolve) => {
      releaseFirstUnregister = resolve;
    });
    events.push("unregister:1:end");
  });
  vi.mocked(unregisterAll).mockImplementation(async () => {
    events.push("unregister:next");
  });
  vi.mocked(register).mockImplementation(async (key) => {
    if (key === "CommandOrControl+Alt+B") events.push("register:new");
  });

  const quick = vi.fn();
  const next = readQuickOpenShortcutConfig();
  next.todo.shortcut = "CommandOrControl+Alt+B";

  const p1 = setShortcutRecordingPaused(false, quick);
  const p2 = applyQuickOpenShortcutConfig(next, quick);
  await Promise.resolve();
  expect(events).toEqual(["unregister:1:start"]);
  releaseFirstUnregister();
  await Promise.all([p1, p2]);
  expect(events.indexOf("unregister:1:end")).toBeLessThan(events.indexOf("unregister:next"));
  expect(events.at(-1)).toBe("register:new");
  expect(readQuickOpenShortcutConfig().todo.shortcut).toBe("CommandOrControl+Alt+B");
});

it("applyQuickOpenShortcutConfig 支持自定义组合键、悬浮开关、冲突校验、系统占用回传及一键恢复默认", async () => {
  const quick = vi.fn();
  const next = readQuickOpenShortcutConfig();
  next.todo.floating = true;
  next.vault.shortcut = "CommandOrControl+Alt+V";
  next.lookup.floating = false;

  const okRes = await applyQuickOpenShortcutConfig(next, quick);
  expect(okRes.ok).toBe(true);
  expect(readQuickOpenShortcutConfig().todo.floating).toBe(true);
  expect(readQuickOpenShortcutConfig().vault.shortcut).toBe("CommandOrControl+Alt+V");
  expect(readQuickOpenShortcutConfig().lookup.floating).toBe(false);

  // OS registration failure for one key reports error on that item without breaking other keys
  vi.mocked(register).mockImplementation(async (key) => {
    if (key === "CommandOrControl+Alt+K") throw Error("busy");
  });
  const occupiedNext = readQuickOpenShortcutConfig();
  occupiedNext.calendar.shortcut = "CommandOrControl+Alt+K";
  const failRes = await applyQuickOpenShortcutConfig(occupiedNext, quick);
  expect(failRes.ok).toBe(false);
  expect(failRes.errors.calendar).toContain("占用");
  expect(readQuickOpenShortcutConfig().calendar.shortcut).toBe("CommandOrControl+Shift+R");

  // Reset all restores defaults
  vi.mocked(register).mockResolvedValue(undefined);
  const resetRes = await resetQuickOpenShortcutConfig(quick);
  expect(resetRes.ok).toBe(true);
  expect(readQuickOpenShortcutConfig().todo.floating).toBe(false);
  expect(readQuickOpenShortcutConfig().vault.shortcut).toBe("CommandOrControl+Shift+M");
  expect(readQuickOpenShortcutConfig().lookup.floating).toBe(true);
});

it("重复改键不解绑当前全局快捷键，允许两项一起交换", async () => {
  const keys = readShortcuts();
  keys[indexOf("note")] = "Shift+Cmd+H";
  expect(await applyShortcuts(keys, vi.fn())).toContain("未应用更改");
  expect(unregisterAll).not.toHaveBeenCalled();
  keys[indexOf("drawing")] = "Cmd+Shift+J";
  expect(await applyShortcuts(keys, vi.fn())).toBe("");
  expect(readShortcuts()).toEqual(keys);
});

it("Orca 待我决定默认使用 CommandOrControl+Shift+Slash 并展示为 ⌘ ⇧ ?", async () => {
  const index = commands.findIndex((item) => item.id === "orca-needs-you");
  expect(index).toBeGreaterThan(-1);
  const keys = readShortcuts();
  expect(keys[index]).toBe("CommandOrControl+Shift+Slash");
  expect(formatShortcutDisplay("CommandOrControl+Shift+Slash")).toBe("⌘ ⇧ ?");
  expect(formatShortcutDisplay("CommandOrControl+Slash")).toBe("⌘ /");
  expect(formatShortcutDisplay("Alt+Shift+O")).toBe("⌥ ⇧ O");

  const quick = vi.fn();
  expect(await applyShortcuts(keys, quick)).toBe("");
  const call = vi.mocked(register).mock.calls.find(([key]) => key === "CommandOrControl+Shift+Slash");
  expect(call).toBeTruthy();
  call![1]({ state: "Pressed", id: 1, shortcut: "CommandOrControl+Shift+Slash" });
  expect(quick).toHaveBeenCalledExactlyOnceWith("orca-needs-you");

  expect(
    shortcutFromKeyboardEvent({
      code: "Slash",
      key: "?",
      metaKey: true,
      shiftKey: true,
      ctrlKey: false,
      altKey: false,
      repeat: false,
    } as KeyboardEvent),
  ).toBe("CommandOrControl+Shift+Slash");
  expect(
    shortcutFromKeyboardEvent({
      code: "KeyO",
      key: "Ø",
      metaKey: false,
      shiftKey: true,
      ctrlKey: false,
      altKey: true,
      repeat: false,
    } as KeyboardEvent),
  ).toBe("Alt+Shift+O");
  expect(
    shortcutFromKeyboardEvent({
      code: "Slash",
      key: "?",
      metaKey: false,
      shiftKey: true,
      ctrlKey: false,
      altKey: false,
      repeat: false,
    } as KeyboardEvent),
  ).toBeNull();

  vi.mocked(register).mockImplementation(async (key) => {
    if (key === "CommandOrControl+Shift+Slash") throw Error("busy");
  });
  const errors = await applyShortcuts(keys, quick);
  expect(errors).toContain("Orca 待我决定");
  expect(errors).toContain("⌘ ⇧ ?");
  expect(errors).toContain("占用");
});

it("按住全局快捷键产生的连续 Pressed 不会双触发闪烁，松开后二次按下立即再次触发", async () => {
  vi.mocked(register).mockResolvedValue(undefined);
  const quick = vi.fn();
  expect(await applyShortcuts(readShortcuts(), quick)).toBe("");
  const chatHandler = vi
    .mocked(register)
    .mock.calls.find(([key]) => key === "CommandOrControl+Shift+L")![1];

  // 首次按下与未松开的重复按键只触发一次（防显示瞬间又隐藏）
  chatHandler({ state: "Pressed", id: 1, shortcut: "CommandOrControl+Shift+L" });
  chatHandler({ state: "Pressed", id: 1, shortcut: "CommandOrControl+Shift+L" });
  expect(quick).toHaveBeenCalledTimes(1);

  // 松开后再次按下立即触发第二次（用于二次按下隐藏）
  chatHandler({ state: "Released", id: 1, shortcut: "CommandOrControl+Shift+L" });
  chatHandler({ state: "Pressed", id: 1, shortcut: "CommandOrControl+Shift+L" });
  expect(quick).toHaveBeenCalledTimes(2);
  expect(quick).toHaveBeenLastCalledWith("toggle-chat");
});

it("即使跨进程焦点切换丢失 Released，超过短防抖窗（180ms）后快速连按第二次仍可正常触发", async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2026-12-22T12:00:00.000Z"));
    vi.mocked(register).mockResolvedValue(undefined);
    const quick = vi.fn();
    expect(await applyShortcuts(readShortcuts(), quick)).toBe("");
    const chatHandler = vi
      .mocked(register)
      .mock.calls.find(([key]) => key === "CommandOrControl+Shift+L")![1];

    chatHandler({ state: "Pressed", id: 1, shortcut: "CommandOrControl+Shift+L" });
    expect(quick).toHaveBeenCalledTimes(1);

    // 100ms 内的无 Released 重复 Pressed 仍被过滤
    vi.advanceTimersByTime(100);
    chatHandler({ state: "Pressed", id: 1, shortcut: "CommandOrControl+Shift+L" });
    expect(quick).toHaveBeenCalledTimes(1);

    // 200ms 后即使未收到 Released，快速二次按下仍会触发收起
    vi.advanceTimersByTime(100);
    chatHandler({ state: "Pressed", id: 1, shortcut: "CommandOrControl+Shift+L" });
    expect(quick).toHaveBeenCalledTimes(2);
    expect(quick).toHaveBeenLastCalledWith("toggle-chat");
  } finally {
    vi.useRealTimers();
  }
});

it("打开录音纪要默认注册 CommandOrControl+Shift+Y（⌘ ⇧ Y），支持冲突检测、改键、清空与恢复默认", async () => {
  const voiceIdx = indexOf("voice-recordings");
  expect(voiceIdx).toBeGreaterThan(-1);
  expect(commands[voiceIdx]).toEqual({
    id: "voice-recordings",
    label: "打开录音纪要",
    key: "wao-quick-voice",
    fallback: "CommandOrControl+Shift+Y",
  });
  expect(readShortcuts()[voiceIdx]).toBe("CommandOrControl+Shift+Y");
  expect(formatShortcutDisplay("CommandOrControl+Shift+Y")).toBe("⌘ ⇧ Y");

  const quick = vi.fn();
  expect(await applyShortcuts(readShortcuts(), quick)).toBe("");
  const voiceCalls = vi
    .mocked(register)
    .mock.calls.filter(([key]) => key === "CommandOrControl+Shift+Y");
  expect(voiceCalls).toHaveLength(1);
  voiceCalls[0]![1]({ state: "Pressed", id: 1, shortcut: "CommandOrControl+Shift+Y" });
  voiceCalls[0]![1]({ state: "Released", id: 1, shortcut: "CommandOrControl+Shift+Y" });
  expect(quick).toHaveBeenCalledExactlyOnceWith("voice-recordings");

  // 冲突检测：与其他全局快捷键冲突时不应用更改
  vi.clearAllMocks();
  const conflictKeys = readShortcuts();
  conflictKeys[voiceIdx] = "Shift+Cmd+T";
  const conflictMsg = await applyShortcuts(conflictKeys, quick);
  expect(conflictMsg).toContain("打开录音纪要");
  expect(conflictMsg).toContain("未应用更改");
  expect(unregisterAll).not.toHaveBeenCalled();
  expect(readShortcuts()[voiceIdx]).toBe("CommandOrControl+Shift+Y");

  // 冲突检测：快捷打开配置（applyQuickOpenShortcutConfig）也能感知打开录音纪要占用的快捷键
  const quickCfg = readQuickOpenShortcutConfig();
  quickCfg.calendar.shortcut = "CommandOrControl+Shift+Y";
  const quickConflict = await applyQuickOpenShortcutConfig(quickCfg, quick);
  expect(quickConflict.ok).toBe(false);
  expect(quickConflict.errors.calendar).toContain("打开录音纪要");

  // 自定义改键
  const customKeys = readShortcuts();
  customKeys[voiceIdx] = "CommandOrControl+Alt+Y";
  expect(await applyShortcuts(customKeys, quick)).toBe("");
  expect(readShortcuts()[voiceIdx]).toBe("CommandOrControl+Alt+Y");
  expect(localStorage.getItem("wao-quick-voice")).toBe("CommandOrControl+Alt+Y");

  // 清空停用
  const clearedKeys = readShortcuts();
  clearedKeys[voiceIdx] = "";
  expect(await applyShortcuts(clearedKeys, quick)).toBe("");
  expect(readShortcuts()[voiceIdx]).toBe("");
  expect(localStorage.getItem("wao-quick-voice")).toBe("");

  // 恢复默认
  const restoredKeys = readShortcuts();
  restoredKeys[voiceIdx] = commands[voiceIdx]!.fallback;
  expect(await applyShortcuts(restoredKeys, quick)).toBe("");
  expect(readShortcuts()[voiceIdx]).toBe("CommandOrControl+Shift+Y");
  expect(localStorage.getItem("wao-quick-voice")).toBe("CommandOrControl+Shift+Y");
});

it("存量旧版 localStorage 升级迁移后自动带出录音纪要默认 ⌘⇧Y 且不覆盖既有自定义快捷键", async () => {
  const voiceIdx = indexOf("voice-recordings");
  const todoIdx = indexOf("todo");
  const calIdx = indexOf("calendar");
  const shotIdx = indexOf("screenshot");

  // 场景 1：老用户已有 v5 自定义配置但无 wao-quick-voice，升级后自动生效默认 ⌘⇧Y 且保留既有自定义键
  localStorage.setItem("wao-shot-keys-v2", "1");
  localStorage.setItem("wao-quick-keys-v4", "1");
  localStorage.setItem("wao-quick-keys-v5", "1");
  localStorage.setItem(
    "wao-quick-open-config-v5",
    JSON.stringify({
      version: 5,
      items: {
        todo: { shortcut: "CommandOrControl+Alt+T", floating: true },
        calendar: { shortcut: "CommandOrControl+Alt+R", floating: false },
      },
    }),
  );
  localStorage.setItem("wao-quick-todo", "CommandOrControl+Alt+T");
  localStorage.setItem("wao-quick-calendar", "CommandOrControl+Alt+R");
  localStorage.setItem("wao-quick-screenshot", "F7");

  const migrated = readShortcuts();
  expect(migrated[voiceIdx]).toBe("CommandOrControl+Shift+Y");
  expect(migrated[todoIdx]).toBe("CommandOrControl+Alt+T");
  expect(migrated[calIdx]).toBe("CommandOrControl+Alt+R");
  expect(migrated[shotIdx]).toBe("F7");
  expect(await applyShortcuts(migrated, vi.fn())).toBe("");

  // 场景 2：老用户此前已把其他快捷键自定义为 Cmd+Shift+Y，升级后不覆盖既有快捷键且无冲突
  localStorage.clear();
  localStorage.setItem("wao-quick-keys-v5", "1");
  localStorage.setItem(
    "wao-quick-open-config-v5",
    JSON.stringify({
      version: 5,
      items: {
        note: { shortcut: "Cmd+Shift+Y", floating: true },
      },
    }),
  );
  localStorage.setItem("mac-quick", "Cmd+Shift+Y");

  const conflictedUpgrade = readShortcuts();
  expect(conflictedUpgrade[indexOf("note")]).toBe("Cmd+Shift+Y");
  expect(conflictedUpgrade[voiceIdx]).toBe("");
  expect(await applyShortcuts(conflictedUpgrade, vi.fn())).toBe("");
});

it("desktop-shortcuts-v2: 首页(⌘⇧1)与阅读(⌘⇧2)注册为系统全局快捷键，聊天滚动到最新(⌘0)绝不注册为系统全局快捷键", async () => {
  const homeIdx = indexOf("home");
  const readingIdx = indexOf("reading");
  expect(homeIdx).toBeGreaterThan(-1);
  expect(readingIdx).toBeGreaterThan(-1);
  expect(commands.some((c) => (c.id as string) === "chat_latest")).toBe(false);

  const states = readDesktopCustomShortcutStates();
  expect(states.map((s) => ({ id: s.id, scope: s.scope, scopeLabel: s.scopeLabel, shortcut: s.shortcut }))).toEqual([
    { id: "home", scope: "global", scopeLabel: "全局", shortcut: "CommandOrControl+Shift+1" },
    { id: "reading", scope: "global", scopeLabel: "全局", shortcut: "CommandOrControl+Shift+2" },
    {
      id: "weread_boss_hide",
      scope: "global",
      scopeLabel: "全局",
      shortcut: DEFAULT_WEREAD_BOSS_HIDE_SHORTCUT,
    },
    { id: "chat_latest", scope: "chat_window", scopeLabel: "仅聊天窗口内", shortcut: "CommandOrControl+0" },
  ]);
  expect(readInAppShortcutConfig()).toEqual({ chat_latest: "CommandOrControl+0" });

  const quick = vi.fn();
  expect(await applyShortcuts(readShortcuts(), quick)).toBe("");

  const homeCall = vi.mocked(register).mock.calls.find(([key]) => key === "CommandOrControl+Shift+1");
  const readingCall = vi.mocked(register).mock.calls.find(([key]) => key === "CommandOrControl+Shift+2");
  const chatLatestCall = vi.mocked(register).mock.calls.find(([key]) => key === "CommandOrControl+0");
  expect(homeCall).toBeTruthy();
  expect(readingCall).toBeTruthy();
  expect(chatLatestCall).toBeUndefined();

  homeCall![1]({ state: "Pressed", id: 1, shortcut: "CommandOrControl+Shift+1" });
  readingCall![1]({ state: "Pressed", id: 2, shortcut: "CommandOrControl+Shift+2" });
  expect(quick).toHaveBeenNthCalledWith(1, "home");
  expect(quick).toHaveBeenNthCalledWith(2, "reading");
});

it("desktop-shortcuts-v2: 聊天滚动到最新支持自定义、冲突检测、清空停用、恢复默认且绝不触发全局热键注册", async () => {
  const quick = vi.fn();
  expect(await applyShortcuts(readShortcuts(), quick)).toBe("");
  vi.clearAllMocks();

  const changedEvents: unknown[] = [];
  const onChanged = (event: Event) => changedEvents.push((event as CustomEvent).detail);
  window.addEventListener(IN_APP_SHORTCUTS_CHANGED_EVENT, onChanged);
  try {
    // 1. 自定义改键：不调用 global-shortcut register/unregisterAll
    const customRes = await applyDesktopCustomShortcuts({ chat_latest: "CommandOrControl+Shift+0" }, quick);
    expect(customRes.ok).toBe(true);
    expect(readInAppShortcutConfig().chat_latest).toBe("CommandOrControl+Shift+0");
    expect(register).not.toHaveBeenCalled();
    expect(unregisterAll).not.toHaveBeenCalled();
    expect(changedEvents.at(-1)).toEqual({ chat_latest: "CommandOrControl+Shift+0" });

    // 2. 与全局快捷键冲突被拒绝
    const conflictRes = applyInAppShortcutConfig({ chat_latest: "CommandOrControl+Shift+1" });
    expect(conflictRes.ok).toBe(false);
    expect(conflictRes.errors.chat_latest).toContain("快速打开 WAO 首页");
    expect(readInAppShortcutConfig().chat_latest).toBe("CommandOrControl+Shift+0");

    // 3. 清空停用持久化为空字符串，不会回退默认
    const clearRes = applyInAppShortcutConfig({ chat_latest: "" });
    expect(clearRes.ok).toBe(true);
    expect(readInAppShortcutConfig().chat_latest).toBe("");
    expect(localStorage.getItem("wao-inapp-chat-latest")).toBe("");

    // 4. 恢复默认
    const resetRes = resetInAppShortcutConfig("chat_latest");
    expect(resetRes.ok).toBe(true);
    expect(readInAppShortcutConfig().chat_latest).toBe("CommandOrControl+0");
    expect(register).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener(IN_APP_SHORTCUTS_CHANGED_EVENT, onChanged);
  }
});

it("desktop-shortcuts-v2: 存量旧配置升级迁移保留自定义键且不覆盖已被占用的 ⌘⇧1 / ⌘⇧2 / ⌘0", async () => {
  localStorage.setItem("wao-quick-keys-v5", "1");
  localStorage.setItem(
    "wao-quick-open-config-v5",
    JSON.stringify({
      version: 5,
      items: {
        todo: { shortcut: "Cmd+Shift+1", floating: false },
        vault: { shortcut: "Cmd+0", floating: false },
      },
    }),
  );
  localStorage.setItem("wao-quick-todo", "Cmd+Shift+1");
  localStorage.setItem("wao-quick-vault", "Cmd+0");

  const keys = readShortcuts();
  expect(keys[indexOf("todo")]).toBe("Cmd+Shift+1");
  expect(keys[indexOf("home")]).toBe("");
  expect(keys[indexOf("reading")]).toBe("CommandOrControl+Shift+2");
  expect(readInAppShortcutConfig().chat_latest).toBe("");

  // 重置单个全局项或全部项
  const resetReading = await resetDesktopCustomShortcuts("reading", vi.fn());
  expect(resetReading.ok).toBe(true);
  expect(readShortcuts()[indexOf("reading")]).toBe("CommandOrControl+Shift+2");
});

it("desktop-shortcuts-v2: matchesShortcutKeyboardEvent 正确匹配组合键并安全忽略 IME 组合输入与重复按键", () => {
  const base = {
    code: "Digit0",
    key: "0",
    metaKey: true,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    defaultPrevented: false,
    isComposing: false,
    keyCode: 48,
  } as KeyboardEvent;

  expect(matchesShortcutKeyboardEvent(base, "CommandOrControl+0", true)).toBe(true);
  expect(matchesShortcutKeyboardEvent(base, "CommandOrControl+0", false)).toBe(false);
  expect(
    matchesShortcutKeyboardEvent({ ...base, metaKey: false, ctrlKey: true } as KeyboardEvent, "CommandOrControl+0", false),
  ).toBe(true);
  expect(matchesShortcutKeyboardEvent({ ...base, isComposing: true } as KeyboardEvent, "CommandOrControl+0", true)).toBe(
    false,
  );
  expect(matchesShortcutKeyboardEvent({ ...base, keyCode: 229 } as KeyboardEvent, "CommandOrControl+0", true)).toBe(
    false,
  );
  expect(matchesShortcutKeyboardEvent({ ...base, repeat: true } as KeyboardEvent, "CommandOrControl+0", true)).toBe(
    false,
  );
  expect(matchesShortcutKeyboardEvent({ ...base, shiftKey: true } as KeyboardEvent, "CommandOrControl+0", true)).toBe(
    false,
  );
  expect(matchesShortcutKeyboardEvent(base, "", true)).toBe(false);
});

it("weread-reader-v1: 老板键默认注册 CommandOrControl+Shift+B（不与画板 ⌘⇧H 冲突），支持自定义改键、冲突检测、停用与重置", async () => {
  expect(DEFAULT_WEREAD_BOSS_HIDE_SHORTCUT).toBe("CommandOrControl+Shift+B");
  const bossIdx = indexOf("weread_boss_hide");
  const drawingIdx = indexOf("drawing");
  expect(bossIdx).toBeGreaterThan(-1);
  expect(readShortcuts()[bossIdx]).toBe("CommandOrControl+Shift+B");
  expect(readShortcuts()[drawingIdx]).toBe("CommandOrControl+Shift+H");

  const quick = vi.fn();
  expect(await applyShortcuts(readShortcuts(), quick)).toBe("");
  const bossCall = vi.mocked(register).mock.calls.find(([key]) => key === "CommandOrControl+Shift+B");
  expect(bossCall).toBeTruthy();
  bossCall![1]({ state: "Pressed", id: 9, shortcut: "CommandOrControl+Shift+B" });
  expect(quick).toHaveBeenCalledExactlyOnceWith("weread_boss_hide");

  // Conflict with drawing (CommandOrControl+Shift+H) is rejected cleanly
  const conflictRes = await applyDesktopCustomShortcuts(
    { weread_boss_hide: "CommandOrControl+Shift+H" },
    quick,
  );
  expect(conflictRes.ok).toBe(false);
  expect(conflictRes.errors.weread_boss_hide).toContain("画板（草图）");
  expect(readShortcuts()[bossIdx]).toBe("CommandOrControl+Shift+B");

  // Custom rebind to ⌘⌥H succeeds and registers globally
  vi.clearAllMocks();
  const rebindRes = await applyDesktopCustomShortcuts(
    { weread_boss_hide: "CommandOrControl+Alt+H" },
    quick,
  );
  expect(rebindRes.ok).toBe(true);
  expect(readShortcuts()[bossIdx]).toBe("CommandOrControl+Alt+H");
  expect(register).toHaveBeenCalledWith("CommandOrControl+Alt+H", expect.any(Function));

  // Clear / disable persists empty string without falling back to default
  const clearRes = await applyDesktopCustomShortcuts({ weread_boss_hide: "" }, quick);
  expect(clearRes.ok).toBe(true);
  expect(readShortcuts()[bossIdx]).toBe("");
  expect(localStorage.getItem("wao-weread-boss-hide")).toBe("");

  // Reset restores default CommandOrControl+Shift+B
  const resetRes = await resetDesktopCustomShortcuts("weread_boss_hide", quick);
  expect(resetRes.ok).toBe(true);
  expect(readShortcuts()[bossIdx]).toBe("CommandOrControl+Shift+B");
});

it("wave5: 系统占用冲突返回结构化中文提示（含键位、原因与建议），一键恢复默认清空残留冲突与暂停态", async () => {
  const quick = vi.fn();
  const lookupIdx = indexOf("lookup");
  const keys = readShortcuts();
  keys[lookupIdx] = "CommandOrControl+Alt+K";

  // 模拟系统/其他应用占用 CommandOrControl+Alt+K
  vi.mocked(register).mockImplementation(async (key) => {
    if (key === "CommandOrControl+Alt+K") {
      throw new Error("HotKey already registered by another app");
    }
  });

  const detailed = await applyShortcutsDetailed(keys, quick);
  expect(detailed.ok).toBe(false);
  const conflict = detailed.conflictsById.lookup;
  expect(conflict).toBeDefined();
  expect(conflict?.label).toBe("查词");
  expect(conflict?.displayShortcut).toBe("⌘ ⌥ K");
  expect(conflict?.reason).toContain("已被系统或其他应用占用");
  expect(conflict?.suggestion).toContain("恢复全部默认快捷键");
  expect(conflict?.restoredPrevious).toBe(true);
  expect(detailed.message).toContain("⌘ ⌥ K");
  expect(detailed.message).toContain("建议");

  // 故意进入录制暂停态 + 修改其他快捷键 + 修改应用内快捷键
  await setShortcutRecordingPaused(true, quick, false);
  expect(isShortcutRecordingPaused()).toBe(true);
  applyInAppShortcutConfig({ chat_latest: "CommandOrControl+Alt+9" });
  expect(readInAppShortcutConfig().chat_latest).toBe("CommandOrControl+Alt+9");

  // 解除外部占用后一键恢复全部默认
  vi.mocked(register).mockResolvedValue(undefined);
  const resetRes = await resetAllShortcutsToDefault(quick);
  expect(resetRes.ok).toBe(true);
  expect(resetRes.message).toBe("");
  expect(Object.keys(resetRes.conflictsById)).toHaveLength(0);
  expect(isShortcutRecordingPaused()).toBe(false);
  expect(readShortcuts()[lookupIdx]).toBe("CommandOrControl+Shift+C");
  expect(readInAppShortcutConfig().chat_latest).toBe("CommandOrControl+0");
});
