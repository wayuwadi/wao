// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { register, unregisterAll } from "@tauri-apps/plugin-global-shortcut";
import { commands, applyShortcuts, readShortcuts, formatShortcutDisplay, shortcutFromKeyboardEvent } from "./shortcuts";
vi.mock("@tauri-apps/plugin-global-shortcut", () => ({
  register: vi.fn(), unregisterAll: vi.fn(),
}));
beforeEach(() => { localStorage.clear(); vi.clearAllMocks(); });

it("保留小记偏好，各项独立注册，只在按下时触发", async () => {
  localStorage.setItem("mac-quick", "Cmd+Shift+M");
  const quick = vi.fn();
  expect(await applyShortcuts(readShortcuts(), quick)).toBe("");
  expect(register).toHaveBeenNthCalledWith(1, "Cmd+Shift+M", expect.any(Function));
  expect(register).toHaveBeenNthCalledWith(4, "F1", expect.any(Function));
  expect(register).toHaveBeenNthCalledWith(5, "F3", expect.any(Function));
  const handler = vi.mocked(register).mock.calls[2]![1];
  handler({ state: "Pressed", id: 1, shortcut: "D" });
  handler({ state: "Released", id: 1, shortcut: "D" });
  expect(quick).toHaveBeenCalledExactlyOnceWith("drawing");
});
it("快捷键冲突保留旧键，支持单独停用，设置不注册为系统快捷键", async () => {
  const original = readShortcuts();
  vi.mocked(register).mockRejectedValueOnce(Error("occupied"));
  const errors = await applyShortcuts(["Cmd+Shift+M", "", "Cmd+Comma", "CommandOrControl+Shift+Y", ""], vi.fn());
  expect(errors).toContain("快速小记");
  expect(errors).toContain("新建草图");
  expect(readShortcuts()).toEqual([original[0], "", original[2], "CommandOrControl+Shift+Y", "", ...original.slice(5)]);
  expect(register).not.toHaveBeenCalledWith("Cmd+Comma", expect.any(Function));
});

it("升级时只迁移旧默认键，保留明确停用和自定义设置", async () => {
  localStorage.setItem("wao-quick-screenshot", "CommandOrControl+Shift+X");
  localStorage.setItem("wao-quick-pin", "");
  expect(readShortcuts().slice(3,5)).toEqual(["F1", ""]);
  const chosen = readShortcuts();
  chosen[0] = "Cmd+Shift+Y";
  chosen[3] = "CommandOrControl+Shift+X";
  chosen[4] = "F8";
  expect(await applyShortcuts(chosen, vi.fn())).toBe("");
  expect(readShortcuts().slice(3,5)).toEqual(["CommandOrControl+Shift+X", "F8"]);
});

it("F1 被占用时不抢便捷小记的快捷键，F3 仍独立工作", async () => {
  localStorage.setItem("wao-quick-screenshot", "CommandOrControl+Shift+X");
  vi.mocked(register).mockImplementation(async key => {
    if (key === "F1") throw Error("busy");
  });
  const quick = vi.fn();
  expect(await applyShortcuts(readShortcuts(), quick)).toContain("屏幕截图");
  const note = vi.mocked(register).mock.calls.filter(([key]) => key === "CommandOrControl+Shift+X");
  expect(note).toHaveLength(1);
  note[0]![1]({ state: "Pressed", id: 1, shortcut: "X" });
  expect(quick).toHaveBeenCalledWith("note");
  const pin = vi.mocked(register).mock.calls.find(([key]) => key === "F3")!;
  pin[1]({ state: "Pressed", id: 1, shortcut: "F3" });
  expect(quick).toHaveBeenCalledWith("pinClipboard");
  expect(readShortcuts()[3]).toBe("F1");
  vi.mocked(register).mockResolvedValue(undefined);
  expect(await applyShortcuts(readShortcuts(), quick)).toBe("");
});

it("不接受裸字母或重复功能键，不影响已生效的绑定", async () => {
  const keys = readShortcuts();
  keys[3] = "x";
  expect(await applyShortcuts(keys, vi.fn())).toContain("屏幕截图");
  keys[5] = "F3";
  expect(await applyShortcuts(keys, vi.fn())).toContain("隐藏或恢复贴图");
  expect(readShortcuts()[5]).toBe("F4");
});

it("划词仅显式设置后注册一次，清空停用", async () => {
  const keys = readShortcuts()
  const index = commands.findIndex(item => item.id === "lookup")
  expect(keys[index]).toBe("")
  keys[index] = "CommandOrControl+Alt+L"
  const quick = vi.fn()
  await applyShortcuts(keys, quick)
  const handler = vi.mocked(register).mock.calls.at(-1)![1]
  handler({state:"Pressed", id:1, shortcut:"L"})
  handler({state:"Released", id:1, shortcut:"L"})
  expect(quick).toHaveBeenCalledExactlyOnceWith("lookup")
  keys[index] = ""
  vi.clearAllMocks()
  await applyShortcuts(keys, quick)
  expect(register).not.toHaveBeenCalledWith("CommandOrControl+Alt+L", expect.any(Function))
})

it("截图扩展快捷键默认不占用，按命令独立设置", async () => {
  const keys = readShortcuts()
  const index = commands.findIndex(item => item.id === "shot-last")
  expect(keys[index]).toBe("")
  keys[index] = "F9"
  const quick = vi.fn()
  expect(await applyShortcuts(keys, quick)).toBe("")
  const handler = vi.mocked(register).mock.calls.find(([key]) => key === "F9")![1]
  handler({ state: "Pressed", id: 1, shortcut: "F9" })
  expect(quick).toHaveBeenCalledExactlyOnceWith("shot-last")
})

it("升级默认键，聊天、画图和小记可以改键或停用，重开后仍然有效", async () => {
  localStorage.setItem("mac-quick", "CommandOrControl+Shift+J");
  localStorage.setItem("wao-quick-drawing", "CommandOrControl+Alt+Shift+D");
  const quick = vi.fn();
  const keys = readShortcuts();
  expect(await applyShortcuts(keys, quick)).toBe("");
  for (const [id, key] of [["toggle-chat", "L"], ["drawing", "H"], ["note", "X"]] as const) {
    const shortcut = "CommandOrControl+Shift+" + key;
    const handler = vi.mocked(register).mock.calls.find(([value]) => value === shortcut)![1];
    handler({ state: "Pressed", id: 1, shortcut });
    handler({ state: "Released", id: 1, shortcut });
    expect(quick).toHaveBeenLastCalledWith(id);
  }
  expect(quick).toHaveBeenCalledTimes(3);
  keys[commands.findIndex(item => item.id === "toggle-chat")] = "Cmd+Shift+G";
  keys[0] = "Cmd+Shift+M";
  keys[2] = "";
  expect(await applyShortcuts(keys, quick)).toBe("");
  expect(readShortcuts()).toEqual(keys);
});

it("原有自定义键优先于新默认键，识别修饰键别名和不同顺序", async () => {
  localStorage.setItem("wao-shot-keys-v2", "1");
  localStorage.setItem("wao-quick-screenshot", "Shift+Cmd+X");
  localStorage.setItem("wao-quick-task", "Cmd+Shift+L");
  localStorage.setItem("wao-quick-drawing", "");
  const keys = readShortcuts();
  expect(keys[0]).toBe("");
  expect(keys[2]).toBe("");
  expect(keys[commands.findIndex(item => item.id === "toggle-chat")]).toBe("");
  expect(await applyShortcuts(keys, vi.fn())).toBe("");
  expect(readShortcuts()).toEqual(keys);
});

it("已升级过 v3 的 Shift+J 小记绑定也会迁移走，不会再注册 Shift+J", async () => {
  localStorage.setItem("wao-shot-keys-v2", "1");
  localStorage.setItem("wao-quick-keys-v3", "1");
  localStorage.setItem("mac-quick", "CommandOrControl+Shift+J");
  const keys = readShortcuts();
  expect(keys[0]).toBe("CommandOrControl+Shift+X");
  expect(await applyShortcuts(keys, vi.fn())).toBe("");
  expect(register).not.toHaveBeenCalledWith("CommandOrControl+Shift+J", expect.any(Function));
  expect(localStorage.getItem("wao-quick-keys-v4")).toBe("1");

  localStorage.clear();
  localStorage.setItem("wao-shot-keys-v2", "1");
  localStorage.setItem("wao-quick-keys-v3", "1");
  localStorage.setItem("mac-quick", "Ctrl+Shift+J");
  localStorage.setItem("wao-quick-task", "Shift+Cmd+X");
  expect(readShortcuts()[0]).toBe("");
});

it("重复改键不解绑当前全局快捷键，允许两项一起交换", async () => {
  const keys = readShortcuts();
  keys[0] = "Shift+Cmd+H";
  expect(await applyShortcuts(keys, vi.fn())).toContain("未应用更改");
  expect(unregisterAll).not.toHaveBeenCalled();
  keys[2] = "Cmd+Shift+X";
  expect(await applyShortcuts(keys, vi.fn())).toBe("");
  expect(readShortcuts()).toEqual(keys);
});

it("Orca 待我决定默认使用 CommandOrControl+Shift+Slash 并展示为 ⌘ ⇧ ?", async () => {
  const index = commands.findIndex(item => item.id === "orca-needs-you");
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

  expect(shortcutFromKeyboardEvent({ code: "Slash", key: "?", metaKey: true, shiftKey: true, ctrlKey: false, altKey: false, repeat: false } as KeyboardEvent)).toBe("CommandOrControl+Shift+Slash");
  expect(shortcutFromKeyboardEvent({ code: "KeyO", key: "Ø", metaKey: false, shiftKey: true, ctrlKey: false, altKey: true, repeat: false } as KeyboardEvent)).toBe("Alt+Shift+O");
  expect(shortcutFromKeyboardEvent({ code: "Slash", key: "?", metaKey: false, shiftKey: true, ctrlKey: false, altKey: false, repeat: false } as KeyboardEvent)).toBeNull();

  vi.mocked(register).mockImplementation(async key => {
    if (key === "CommandOrControl+Shift+Slash") throw Error("busy");
  });
  const errors = await applyShortcuts(keys, quick);
  expect(errors).toContain("Orca 待我决定");
  expect(errors).toContain("⌘ ⇧ ?");
  expect(errors).toContain("占用");
});
