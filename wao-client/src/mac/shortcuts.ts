import { register, unregisterAll } from "@tauri-apps/plugin-global-shortcut";

export const commands = [
  { id: "note", label: "快速小记", key: "mac-quick", fallback: "CommandOrControl+Shift+X" },
  { id: "task", label: "添加任务", key: "wao-quick-task", fallback: "CommandOrControl+Shift+U" },
  { id: "todo", label: "打开待办", key: "wao-quick-todo", fallback: "CommandOrControl+Shift+T" },
  { id: "drawing", label: "画板墙悬浮框", key: "wao-quick-drawing", fallback: "CommandOrControl+Shift+H" },
  { id: "screenshot", label: "屏幕截图", key: "wao-quick-screenshot", fallback: "F1" },
  { id: "pinClipboard", label: "贴图剪贴板", key: "wao-quick-pin", fallback: "F3" },
  { id: "togglePins", label: "隐藏或恢复贴图", key: "wao-toggle-pins", fallback: "F4" },
  { id: "recoverPins", label: "恢复鼠标操作", key: "wao-recover-pins", fallback: "Alt+F4" },
  { id: "toggle-chat", label: "显示或隐藏聊天", key: "wao-toggle-chat", fallback: "CommandOrControl+Shift+L" },
  { id: "orca-needs-you", label: "Orca 待我决定", key: "wao-orca-needs-you", fallback: "CommandOrControl+Shift+Slash" },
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
  drawing: "CommandOrControl+Alt+Shift+D",
};

function isRetiredShiftJ(value: string) {
  return ["cmd+shift+j", "ctrl+shift+j"].includes(bindingId(value));
}

// Treat modifier aliases and different modifier orders as the same Mac binding.
function normalizeKeyToken(code: string) {
  const lower = code.toLowerCase();
  if (lower === "/" || lower === "?" || lower === "slash") return "slash";
  return lower;
}

function bindingId(key: string) {
  const parts = key.toLowerCase().split("+");
  const code = normalizeKeyToken(parts.pop() ?? "");
  return [...parts.map(part => {
    if (["cmd", "command", "commandorcontrol", "cmdorctrl", "super"].includes(part)) return "cmd";
    if (part === "control") return "ctrl";
    if (part === "option") return "alt";
    return part;
  }).sort(), code].join("+");
}

export function formatShortcutDisplay(key: string, isMac = true): string {
  const trimmed = key.trim();
  if (!trimmed) return "";
  const parts = trimmed.split("+").map(part => part.trim()).filter(Boolean);
  const hasShift = parts.slice(0, -1).some(part => part.toLowerCase() === "shift");
  return parts.map((part, index) => {
    const isLast = index === parts.length - 1;
    const lower = part.toLowerCase();
    if (isLast) {
      if (lower === "slash" || lower === "/") return hasShift ? "?" : "/";
      if (lower === "?") return "?";
      return part.length === 1 ? part.toUpperCase() : part;
    }
    if (isMac) {
      if (["commandorcontrol", "cmdorctrl", "command", "cmd", "super"].includes(lower)) return "⌘";
      if (["control", "ctrl"].includes(lower)) return "⌃";
      if (["alt", "option"].includes(lower)) return "⌥";
      if (lower === "shift") return "⇧";
    } else {
      if (["commandorcontrol", "cmdorctrl", "control", "ctrl"].includes(lower)) return "Ctrl";
      if (["alt", "option"].includes(lower)) return "Alt";
      if (lower === "shift") return "Shift";
    }
    return part;
  }).join(" ");
}

export function shortcutFromKeyboardEvent(event: KeyboardEvent): string | null {
  if (event.repeat || ["Meta", "Control", "Shift", "Alt"].includes(event.key)) return null;
  if (!(event.metaKey || event.ctrlKey || event.altKey)) return null;
  let mainKey = "";
  const codeMatch = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(event.code);
  if (codeMatch) mainKey = codeMatch[1] || codeMatch[2] || "";
  else if (event.code === "Slash") mainKey = "Slash";
  else return null;
  return [
    event.metaKey && "CommandOrControl",
    event.ctrlKey && "Control",
    event.altKey && "Alt",
    event.shiftKey && "Shift",
    mainKey,
  ].filter(Boolean).join("+");
}

export function readShortcuts() {
  const migrate = !localStorage.getItem("wao-quick-keys-v3");
  const migrateShiftJ = !localStorage.getItem("wao-quick-keys-v4");
  const saved = commands.map(({ key, id }) => {
    const value = localStorage.getItem(key);
    if (!localStorage.getItem("wao-shot-keys-v2") &&
        ((id === "screenshot" && value === "CommandOrControl+Shift+X") ||
         (id === "pinClipboard" && value === "CommandOrControl+Shift+T"))) return null;
    if (id === "note" && value && (migrate || migrateShiftJ) && isRetiredShiftJ(value)) return null;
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
  const legacy: Record<string, string> = {};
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
    if (!functionKey && (!/^(?:(?:CommandOrControl|CmdOrCtrl|Command|Cmd|Control|Ctrl|Alt|Option|Shift|Super)\+)+(?:[a-z\d]+|slash)$/i.test(key)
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
      const display = formatShortcutDisplay(key);
      errors.push(`${command.label}快捷键${display ? `（${display}）` : ""}无效或已被系统/其他应用占用` + (restored ? "，已保留原快捷键" : "，请更换"));
    }
  }
  localStorage.setItem("wao-shot-keys-v2", "1");
  localStorage.setItem("wao-quick-keys-v3", "1");
  localStorage.setItem("wao-quick-keys-v4", "1");
  return errors.join("。");
}
