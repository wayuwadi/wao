// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { register } from "@tauri-apps/plugin-global-shortcut";
import { commands, applyShortcuts, readShortcuts } from "./shortcuts";
vi.mock("@tauri-apps/plugin-global-shortcut", () => ({
  register: vi.fn(), unregisterAll: vi.fn(),
}));
beforeEach(() => { localStorage.clear(); vi.clearAllMocks(); });

it("保留小记偏好，七项独立注册，只在按下时触发", async () => {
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
  const errors = await applyShortcuts(["Cmd+Shift+M", "", "Cmd+Comma", "CommandOrControl+Shift+X", ""], vi.fn());
  expect(errors).toContain("快速小记");
  expect(errors).toContain("新建草图");
  expect(readShortcuts()).toEqual([original[0], "", original[2], "CommandOrControl+Shift+X", "", ...original.slice(5)]);
  expect(register).not.toHaveBeenCalledWith("Cmd+Comma", expect.any(Function));
});

it("升级时只迁移旧默认键，保留明确停用和自定义设置", async () => {
  localStorage.setItem("wao-quick-screenshot", "CommandOrControl+Shift+X");
  localStorage.setItem("wao-quick-pin", "");
  expect(readShortcuts().slice(3,5)).toEqual(["F1", ""]);
  const chosen = readShortcuts();
  chosen[3] = "CommandOrControl+Shift+X";
  chosen[4] = "F8";
  expect(await applyShortcuts(chosen, vi.fn())).toBe("");
  expect(readShortcuts().slice(3,5)).toEqual(["CommandOrControl+Shift+X", "F8"]);
});

it("F1 被占用时临时回退并在再次应用时恢复，F3 仍独立工作", async () => {
  localStorage.setItem("wao-quick-screenshot", "CommandOrControl+Shift+X");
  vi.mocked(register).mockImplementation(async key => {
    if (key === "F1") throw Error("busy");
  });
  const quick = vi.fn();
  expect(await applyShortcuts(readShortcuts(), quick)).toContain("暂用 CommandOrControl+Shift+X");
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
  keys[5] = "F3";
  const errors = await applyShortcuts(keys, vi.fn());
  expect(errors).toContain("屏幕截图");
  expect(errors).toContain("隐藏或恢复贴图");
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
