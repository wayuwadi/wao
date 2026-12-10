// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { register } from "@tauri-apps/plugin-global-shortcut";
import { applyShortcuts, readShortcuts } from "./shortcuts";
vi.mock("@tauri-apps/plugin-global-shortcut", () => ({
  register: vi.fn(), unregisterAll: vi.fn(),
}));
beforeEach(() => { localStorage.clear(); vi.clearAllMocks(); });

it("保留小记偏好，五项独立注册，只在按下时触发", async () => {
  localStorage.setItem("mac-quick", "Cmd+Shift+M");
  const quick = vi.fn();
  expect(await applyShortcuts(readShortcuts(), quick)).toBe("");
  expect(register).toHaveBeenNthCalledWith(1, "Cmd+Shift+M", expect.any(Function));
  expect(register).toHaveBeenNthCalledWith(4, "CommandOrControl+Shift+X", expect.any(Function));
  expect(register).toHaveBeenNthCalledWith(5, "CommandOrControl+Shift+T", expect.any(Function));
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
  expect(readShortcuts()).toEqual([original[0], "", original[2], "CommandOrControl+Shift+X", ""]);
  expect(register).not.toHaveBeenCalledWith("Cmd+Comma", expect.any(Function));
});
