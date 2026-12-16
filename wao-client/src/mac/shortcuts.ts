import { register, unregisterAll } from "@tauri-apps/plugin-global-shortcut";

export const commands = [
  { id: "note", label: "快速小记", key: "mac-quick", fallback: "CommandOrControl+Shift+X" },
  { id: "task", label: "添加任务", key: "wao-quick-task", fallback: "CommandOrControl+Shift+U" },
  { id: "drawing", label: "新建草图", key: "wao-quick-drawing", fallback: "CommandOrControl+Shift+H" },
  { id: "screenshot", label: "屏幕截图", key: "wao-quick-screenshot", fallback: "F1" },
  { id: "pinClipboard", label: "贴图剪贴板", key: "wao-quick-pin", fallback: "F3" },
  { id: "togglePins", label: "隐藏或恢复贴图", key: "wao-toggle-pins", fallback: "F4" },
  { id: "recoverPins", label: "恢复鼠标操作", key: "wao-recover-pins", fallback: "Alt+F4" },
  { id: "toggle-chat", label: "显示或隐藏聊天", key: "wao-toggle-chat", fallback: "CommandOrControl+Shift+L" },
  { id: "lookup", label: "划词翻译", key: "wao-lookup", fallback: "" },
  { id: "shot-active", label: "截取前台窗口", key: "wao-shot-active", fallback: "" },
  { id: "shot-last", label: "重复上次选区", key: "wao-shot-last", fallback: "" },
  { id: "shot-delay", label: "延时 3 秒截图", key: "wao-shot-delay", fallback: "" },
  { id: "shot-size", label: "指定尺寸截图", key: "wao-shot-size", fallback: "" },
  { id: "shot-history", label: "截图历史", key: "wao-shot-history", fallback: "" },
  { id: "shot-ocr", label: "识别文字和条码", key: "wao-shot-ocr", fallback: "" },
  { id: "shot-scroll", label: "滚动截图", key: "wao-shot-scroll", fallback: "" },
  { id: "shot-gif", label: "区域录屏", key: "wao-shot-gif", fallback: "" },
] as const;

const previousDefaults: Record<string, string> = {
  note: "CommandOrControl+Shift+J",
  drawing: "CommandOrControl+Alt+Shift+D",
};

// Treat modifier aliases and different modifier orders as the same Mac binding.
function bindingId(key: string) {
  const parts = key.toLowerCase().split("+");
  const code = parts.pop();
  return [...parts.map(part => {
    if (["cmd", "command", "commandorcontrol", "cmdorctrl", "super"].includes(part)) return "cmd";
    if (part === "control") return "ctrl";
    if (part === "option") return "alt";
    return part;
  }).sort(), code].join("+");
}

export function readShortcuts() {
  const migrate = !localStorage.getItem("wao-quick-keys-v3");
  const saved = commands.map(({ key, id }) => {
    const value = localStorage.getItem(key);
    if (!localStorage.getItem("wao-shot-keys-v2") &&
        ((id === "screenshot" && value === "CommandOrControl+Shift+X") ||
         (id === "pinClipboard" && value === "CommandOrControl+Shift+T"))) return null;
    if (migrate && value === previousDefaults[id]) return null;
    return value;
  });
  const reserved = new Set(saved.filter((value): value is string => !!value).map(bindingId));
  return commands.map(({ fallback, id }, index) => {
    if (saved[index] != null) return saved[index];
    if (!reserved.has(bindingId(fallback))) return fallback;
    // A user may already have assigned the new default to another tool.
    const old = previousDefaults[id];
    return old && !reserved.has(bindingId(old)) ? old : "";
  });
}

export async function applyShortcuts(keys: string[], quick: (id: string) => void) {
  const previous = readShortcuts();
  const legacy: Record<string, string> = { pinClipboard: "CommandOrControl+Shift+T" };
  // Resolve duplicate edits before unregistering working shortcuts. This also
  // allows swapping two assignments in one Apply operation.
  const requested = commands.map((_, index) => (keys[index] ?? previous[index] ?? "").trim());
  const conflicts = new Map<string, string>();
  for (const [index, key] of requested.entries()) {
    if (!key) continue;
    const id = bindingId(key);
    const owner = conflicts.get(id);
    if (owner) return owner + "与" + commands[index]!.label + "使用了相同快捷键，未应用更改";
    conflicts.set(id, commands[index]!.label);
  }
  const errors: string[] = [];
  const bound = new Set<string>();
  const bind = async (key: string, id: string) => {
    if (!key) return;
    const normalized = bindingId(key);
    if (bound.has(normalized)) throw Error("occupied");
    // Plain function keys do not intercept text input.
    const functionKey = /^(?:screenshot|pinClipboard|togglePins|recoverPins|shot-[a-z]+)$/.test(id) && /^F(?:[1-9]|1[0-9]|20)$/i.test(key);
    if (!functionKey && (!/^(?:(?:CommandOrControl|CmdOrCtrl|Command|Cmd|Control|Ctrl|Alt|Option|Shift|Super)\+)+[a-z\d]+$/i.test(key)
        || /^(shift\+)+[^+]+$|\+comma$/i.test(key)))
      throw Error("invalid");
    await register(key, (event) => {
      if (event.state === "Pressed") quick(id);
    });
    bound.add(normalized);
  };
  await unregisterAll();
  for (const [index, command] of commands.entries()) {
    const key = requested[index]!;
    try {
      await bind(key, command.id);
      localStorage.setItem(command.key, key);
    } catch {
      // Store the migrated preference even when another app owns its key.
      // Otherwise the migration marker would bring the obsolete binding back.
      if (key === previous[index]) localStorage.setItem(command.key, key);
      let restored = false;
      if (previous[index] && key !== previous[index]) {
        try { await bind(previous[index], command.id); restored = true; } catch { /* also occupied */ }
      }
      if (!restored && legacy[command.id] && key !== legacy[command.id]) {
        try {
          await bind(legacy[command.id]!, command.id);
          if (key === command.fallback) localStorage.setItem(command.key, key);
          errors.push(command.label + "快捷键已占用，暂用 " + legacy[command.id] + "。释放后请重新应用快捷键");
          continue;
        } catch { /* Both keys are occupied. */ }
      }
      errors.push(command.label + "组合键无效或已占用" + (restored ? "，已保留原快捷键" : "，请更换"));
    }
  }
  localStorage.setItem("wao-shot-keys-v2", "1");
  localStorage.setItem("wao-quick-keys-v3", "1");
  return errors.join("。");
}
