import { register, unregisterAll } from "@tauri-apps/plugin-global-shortcut";

export const commands = [
  { id: "note", label: "快速小记", key: "mac-quick", fallback: "CommandOrControl+Shift+J" },
  { id: "task", label: "添加任务", key: "wao-quick-task", fallback: "CommandOrControl+Shift+U" },
  { id: "drawing", label: "新建草图", key: "wao-quick-drawing", fallback: "CommandOrControl+Alt+Shift+D" },
  { id: "screenshot", label: "屏幕截图", key: "wao-quick-screenshot", fallback: "CommandOrControl+Shift+X" },
  { id: "pinClipboard", label: "贴图剪贴板", key: "wao-quick-pin", fallback: "CommandOrControl+Shift+T" },
] as const;

export function readShortcuts() {
  return commands.map(({ key, fallback }) => localStorage.getItem(key) ?? fallback);
}

export async function applyShortcuts(keys: string[], quick: (id: string) => void) {
  const previous = readShortcuts();
  const errors: string[] = [];
  const bind = async (key: string, id: string) => {
    if (!key) return;
    // Require a modifier, and reserve Settings for the foreground app.
    if (!/^(?:(?:CommandOrControl|CmdOrCtrl|Command|Cmd|Control|Ctrl|Alt|Option|Shift|Super)\+)+[a-z\d]+$/i.test(key)
        || /^(shift\+)+[^+]+$|\+comma$/i.test(key))
      throw Error("invalid");
    await register(key, (event) => {
      if (event.state === "Pressed") quick(id);
    });
  };
  await unregisterAll();
  for (const [index, command] of commands.entries()) {
    const key = keys[index].trim();
    try {
      await bind(key, command.id);
      localStorage.setItem(command.key, key);
    } catch {
      let restored = false;
      if (previous[index] && key !== previous[index]) {
        try { await bind(previous[index], command.id); restored = true; } catch { /* also occupied */ }
      }
      errors.push(command.label + "组合键无效或已占用" + (restored ? "，已保留原快捷键" : "，请更换"));
    }
  }
  return errors.join("。");
}
