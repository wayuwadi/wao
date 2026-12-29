import { invoke, isTauri } from "@tauri-apps/api/core";
import { register, unregisterAll } from "@tauri-apps/plugin-global-shortcut";
import {
  QUICK_OPEN_MIGRATION_KEY,
  QUICK_OPEN_SHORTCUTS,
  buildQuickOpenItemStates,
  cloneQuickOpenConfig,
  createDefaultQuickOpenConfig,
  findQuickOpenShortcutConflicts,
  formatQuickOpenShortcutDisplay,
  isQuickOpenShortcutId,
  notifyQuickOpenShortcutsChanged,
  readQuickOpenConfig,
  recordQuickOpenShortcutFromEvent,
  shortcutBindingId,
  validateQuickOpenShortcut,
  writeQuickOpenConfig,
  type ExtraShortcutOccupation,
  type QuickOpenShortcutApplyResult,
  type QuickOpenShortcutConfig,
  type QuickOpenShortcutId,
  type QuickOpenShortcutItemState,
} from "../../../wao-web/src/utils/globalQuickShortcuts";

export const commands = [
  { id: "note", label: "小记输入框", key: "mac-quick", fallback: "CommandOrControl+Shift+J" },
  { id: "task", label: "添加任务", key: "wao-quick-task", fallback: "CommandOrControl+Shift+U" },
  { id: "todo", label: "任务（待办）", key: "wao-quick-todo", fallback: "CommandOrControl+Shift+T" },
  { id: "drawing", label: "画板（草图）", key: "wao-quick-drawing", fallback: "CommandOrControl+Shift+H" },
  { id: "vault", label: "密码本", key: "wao-quick-vault", fallback: "CommandOrControl+Shift+M" },
  { id: "calendar", label: "日程（日历）", key: "wao-quick-calendar", fallback: "CommandOrControl+Shift+R" },
  { id: "voice-recordings", label: "打开录音纪要", key: "wao-quick-voice", fallback: "CommandOrControl+Shift+Y" },
  { id: "screenshot", label: "屏幕截图", key: "wao-quick-screenshot", fallback: "F1" },
  { id: "pinClipboard", label: "贴图剪贴板", key: "wao-quick-pin", fallback: "F3" },
  { id: "togglePins", label: "隐藏或恢复贴图", key: "wao-toggle-pins", fallback: "F4" },
  { id: "recoverPins", label: "恢复鼠标操作", key: "wao-recover-pins", fallback: "Alt+F4" },
  { id: "toggle-chat", label: "聊天", key: "wao-toggle-chat", fallback: "CommandOrControl+Shift+L" },
  { id: "orca-needs-you", label: "Orca 待我决定", key: "wao-orca-needs-you", fallback: "CommandOrControl+Shift+Slash" },
  { id: "lookup", label: "查词", key: "wao-lookup", fallback: "CommandOrControl+Shift+C" },
  { id: "shot-active", label: "截取前台窗口", key: "wao-shot-active", fallback: "" },
  { id: "shot-last", label: "重复上次选区", key: "wao-shot-last", fallback: "" },
  { id: "shot-delay", label: "延时 3 秒截图", key: "wao-shot-delay", fallback: "" },
  { id: "shot-size", label: "指定尺寸截图", key: "wao-shot-size", fallback: "" },
  { id: "shot-history", label: "截图历史", key: "wao-shot-history", fallback: "" },
  { id: "shot-ocr", label: "识别文字和条码", key: "wao-shot-ocr", fallback: "" },
  { id: "shot-scroll", label: "滚动截图", key: "wao-shot-scroll", fallback: "" },
  { id: "shot-gif", label: "区域录屏", key: "wao-shot-gif", fallback: "" },
] as const;

export type CommandId = (typeof commands)[number]["id"];

export interface ApplyShortcutsDetailedResult {
  ok: boolean;
  message: string;
  errorsById: Partial<Record<CommandId, string>>;
}

const HELD_REPEAT_GUARD_MS = 180;
let recordingPaused = false;
let operationQueue: Promise<unknown> = Promise.resolve();
const heldShortcuts = new Map<string, number>();

function syncRecordingPausedToNative(paused: boolean) {
  if (!isTauri()) return;
  void invoke("workspace", {
    action: "quick_recording_paused",
    profile: "",
    args: { paused },
  }).catch(() => {});
}

function setRecordingPausedFlag(paused: boolean) {
  recordingPaused = paused;
  if (paused) heldShortcuts.clear();
  syncRecordingPausedToNative(paused);
}

function serializeShortcutOp<T>(task: () => Promise<T>): Promise<T> {
  const next = operationQueue.then(task, task);
  operationQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

export function isShortcutRecordingPaused(): boolean {
  return recordingPaused;
}

export function formatShortcutDisplay(key: string, isMac = true): string {
  return formatQuickOpenShortcutDisplay(key, isMac);
}

export function shortcutFromKeyboardEvent(event: KeyboardEvent): string | null {
  return recordQuickOpenShortcutFromEvent(event);
}

function readAuxCommandKeys(): Record<string, string> {
  const shotMigrated = !!localStorage.getItem("wao-shot-keys-v2");
  const saved = commands.map(({ key, id }) => {
    if (isQuickOpenShortcutId(id)) return null;
    const value = localStorage.getItem(key);
    if (
      !shotMigrated &&
      ((id === "screenshot" && value === "CommandOrControl+Shift+X") ||
        (id === "pinClipboard" && value === "CommandOrControl+Shift+T"))
    ) {
      return null;
    }
    return value;
  });

  const reserved = new Set(saved.filter((v): v is string => !!v).map(shortcutBindingId));
  const savedAuxOccupied: ExtraShortcutOccupation[] = [];
  commands.forEach(({ id, label }, index) => {
    if (isQuickOpenShortcutId(id)) return;
    const value = saved[index];
    if (value) {
      savedAuxOccupied.push({ id, label, shortcut: value });
    }
  });
  const quickConfig = readQuickOpenConfig(localStorage, savedAuxOccupied);
  for (const item of QUICK_OPEN_SHORTCUTS) {
    const bind = shortcutBindingId(quickConfig[item.id].shortcut);
    if (bind) reserved.add(bind);
  }
  const result: Record<string, string> = {};
  commands.forEach(({ fallback, id }, index) => {
    if (isQuickOpenShortcutId(id)) return;
    if (saved[index] != null) {
      result[id] = saved[index]!;
      return;
    }
    const defBind = shortcutBindingId(fallback);
    if (!defBind || !reserved.has(defBind)) {
      result[id] = fallback;
      if (defBind) reserved.add(defBind);
    } else {
      result[id] = "";
    }
  });
  return result;
}

export function getExtraOccupiedShortcuts(): ExtraShortcutOccupation[] {
  const aux = readAuxCommandKeys();
  const list: ExtraShortcutOccupation[] = [];
  for (const command of commands) {
    if (isQuickOpenShortcutId(command.id)) continue;
    const shortcut = aux[command.id] ?? "";
    if (shortcut) {
      list.push({ id: command.id, label: command.label, shortcut });
    }
  }
  return list;
}

export function readQuickOpenShortcutConfig(): QuickOpenShortcutConfig {
  return readQuickOpenConfig(localStorage, getExtraOccupiedShortcuts());
}

export function readQuickOpenShortcutStates(
  errors: Partial<Record<QuickOpenShortcutId, string>> = {},
): QuickOpenShortcutItemState[] {
  return buildQuickOpenItemStates(readQuickOpenShortcutConfig(), errors);
}

export function readShortcuts(): string[] {
  const aux = readAuxCommandKeys();
  const quickConfig = readQuickOpenConfig(
    localStorage,
    commands
      .filter((cmd) => !isQuickOpenShortcutId(cmd.id))
      .map((cmd) => ({ id: cmd.id, label: cmd.label, shortcut: aux[cmd.id] ?? "" }))
      .filter((item) => Boolean(item.shortcut)),
  );
  return commands.map(({ id }) => {
    if (isQuickOpenShortcutId(id)) {
      return quickConfig[id].shortcut;
    }
    return aux[id] ?? "";
  });
}

async function applyShortcutsDetailedUnlocked(
  keys: string[],
  quick: (id: string) => void,
): Promise<ApplyShortcutsDetailedResult> {
  const wasPaused = recordingPaused;
  setRecordingPausedFlag(false);

  const previous = readShortcuts();
  const currentQuickConfig = readQuickOpenShortcutConfig();
  const requested = commands.map((_, index) => (keys[index] ?? previous[index] ?? "").trim());

  // Resolve duplicate edits before unregistering working shortcuts. This also
  // allows swapping two assignments in one Apply operation.
  const conflicts = new Map<string, { id: CommandId; label: string }>();
  for (const [index, key] of requested.entries()) {
    if (!key) continue;
    const bindId = shortcutBindingId(key);
    const owner = conflicts.get(bindId);
    const current = commands[index]!;
    if (owner) {
      const display = formatShortcutDisplay(key);
      const message = `${owner.label}与${current.label}使用了相同快捷键${display ? `（${display}）` : ""}，未应用更改`;
      const errorsById: Partial<Record<CommandId, string>> = {
        [current.id]: `与「${owner.label}」快捷键冲突`,
        [owner.id]: `与「${current.label}」快捷键冲突`,
      };
      if (wasPaused) {
        await applyShortcutsDetailedUnlocked(previous, quick);
      }
      return { ok: false, message, errorsById };
    }
    conflicts.set(bindId, { id: current.id, label: current.label });
  }

  const errors: string[] = [];
  const errorsById: Partial<Record<CommandId, string>> = {};
  const bound = new Set<string>();
  const finalQuickConfig = cloneQuickOpenConfig(currentQuickConfig);

  const bind = async (key: string, id: CommandId) => {
    if (!key) return;
    const normalized = shortcutBindingId(key);
    if (bound.has(normalized)) throw Error("occupied");
    const functionKey =
      /^(?:screenshot|pinClipboard|togglePins|recoverPins|shot-[a-z]+)$/.test(id) &&
      /^F(?:[1-9]|1[0-9]|20)$/i.test(key);
    if (
      !functionKey &&
      (!/^(?:(?:CommandOrControl|CmdOrCtrl|Command|Cmd|Control|Ctrl|Alt|Option|Shift|Super)\+)+(?:[a-z\d]+|slash|f(?:[1-9]|1[0-9]|20))$/i.test(
        key,
      ) ||
        /^(shift\+)+[^+]+$|\+comma$/i.test(key))
    ) {
      throw Error("invalid");
    }
    await register(key, (event) => {
      if (event.state === "Released") {
        heldShortcuts.delete(id);
        return;
      }
      if (event.state !== "Pressed" || recordingPaused) return;
      const now = Date.now();
      const lastPressed = heldShortcuts.get(id);
      if (lastPressed !== undefined && now - lastPressed < HELD_REPEAT_GUARD_MS) {
        return;
      }
      heldShortcuts.set(id, now);
      quick(id);
    });
    bound.add(normalized);
  };

  heldShortcuts.clear();
  await unregisterAll();
  for (const [index, command] of commands.entries()) {
    const key = requested[index]!;
    try {
      await bind(key, command.id);
      localStorage.setItem(command.key, key);
      if (isQuickOpenShortcutId(command.id)) {
        finalQuickConfig[command.id].shortcut = key;
      }
    } catch (cause) {
      const invalidFormat = cause instanceof Error && cause.message === "invalid";
      // Store the migrated preference even when another app owns its key.
      // Otherwise the migration marker would bring the obsolete binding back.
      if (key === previous[index]) {
        localStorage.setItem(command.key, key);
        if (isQuickOpenShortcutId(command.id)) {
          finalQuickConfig[command.id].shortcut = key;
        }
      }
      let restored = false;
      if (previous[index] && key !== previous[index]) {
        try {
          await bind(previous[index], command.id);
          restored = true;
          if (isQuickOpenShortcutId(command.id)) {
            finalQuickConfig[command.id].shortcut = previous[index];
          }
        } catch {
          /* also occupied */
        }
      }
      const display = formatShortcutDisplay(key);
      const itemError = invalidFormat
        ? `${command.label}快捷键${display ? `（${display}）` : ""}格式无效${restored ? "，已保留原快捷键" : "，请更换"}`
        : `${command.label}快捷键${display ? `（${display}）` : ""}无效或已被系统/其他应用占用${restored ? "，已保留原快捷键" : "，请更换"}`;
      errorsById[command.id] = itemError;
      errors.push(itemError);
    }
  }

  localStorage.setItem("wao-shot-keys-v2", "1");
  localStorage.setItem("wao-quick-keys-v3", "1");
  localStorage.setItem("wao-quick-keys-v4", "1");
  localStorage.setItem(QUICK_OPEN_MIGRATION_KEY, "1");
  writeQuickOpenConfig(finalQuickConfig, localStorage);
  notifyQuickOpenShortcutsChanged();

  const message = errors.join("。");
  return {
    ok: errors.length === 0,
    message,
    errorsById,
  };
}

export async function setShortcutRecordingPaused(
  paused: boolean,
  quick: (id: string) => void,
  registerActive = true,
): Promise<void> {
  return serializeShortcutOp(async () => {
    setRecordingPausedFlag(paused);
    if (paused) {
      try {
        await unregisterAll();
      } catch {
        /* ignore unregister errors */
      }
      return;
    }
    if (registerActive) {
      await applyShortcutsDetailedUnlocked(readShortcuts(), quick);
    }
  });
}

export async function applyShortcutsDetailed(
  keys: string[],
  quick: (id: string) => void,
): Promise<ApplyShortcutsDetailedResult> {
  return serializeShortcutOp(() => applyShortcutsDetailedUnlocked(keys, quick));
}

export async function applyShortcuts(
  keys: string[],
  quick: (id: string) => void,
): Promise<string> {
  const result = await applyShortcutsDetailed(keys, quick);
  return result.message;
}

export async function applyQuickOpenShortcutConfig(
  nextConfig: QuickOpenShortcutConfig,
  quick: (id: string) => void,
  options?: { registerNative?: boolean },
): Promise<QuickOpenShortcutApplyResult> {
  return serializeShortcutOp(async () => {
    const wasPaused = recordingPaused;
    const registerNative = options?.registerNative !== false;
    const restorePausedIfNeeded = async () => {
      if (!wasPaused) return;
      setRecordingPausedFlag(false);
      if (registerNative) {
        await applyShortcutsDetailedUnlocked(readShortcuts(), quick);
      }
    };

    const candidate = cloneQuickOpenConfig(nextConfig);
    const validationErrors: Partial<Record<QuickOpenShortcutId, string>> = {};
    for (const item of QUICK_OPEN_SHORTCUTS) {
      const check = validateQuickOpenShortcut(candidate[item.id].shortcut);
      if (!check.valid) {
        validationErrors[item.id] = check.error;
      } else {
        candidate[item.id].shortcut = check.normalized;
      }
    }
    if (Object.keys(validationErrors).length > 0) {
      await restorePausedIfNeeded();
      const current = readQuickOpenShortcutConfig();
      return {
        ok: false,
        items: buildQuickOpenItemStates(current, validationErrors),
        errors: validationErrors,
        message: Object.values(validationErrors).join("；"),
      };
    }

    const extra = getExtraOccupiedShortcuts();
    const conflictErrors = findQuickOpenShortcutConflicts(candidate, extra);
    if (Object.keys(conflictErrors).length > 0) {
      await restorePausedIfNeeded();
      const current = readQuickOpenShortcutConfig();
      return {
        ok: false,
        items: buildQuickOpenItemStates(current, conflictErrors),
        errors: conflictErrors,
        message: Object.values(conflictErrors)[0] || "快捷键存在冲突，未应用更改",
      };
    }

    const existing = readShortcuts();
    const nextKeys = commands.map((cmd, idx) =>
      isQuickOpenShortcutId(cmd.id) ? candidate[cmd.id].shortcut : existing[idx]!,
    );
    const keysChanged = nextKeys.some((key, idx) => key !== existing[idx]);

    if (!registerNative) {
      setRecordingPausedFlag(false);
      writeQuickOpenConfig(candidate, localStorage);
      notifyQuickOpenShortcutsChanged();
      return {
        ok: true,
        items: buildQuickOpenItemStates(candidate),
        errors: {},
        message: "",
      };
    }

    // If only floating flags changed and shortcuts were not paused, avoid
    // unnecessary unregisterAll() + full OS re-registration of all 21 hotkeys.
    if (!keysChanged && !wasPaused) {
      writeQuickOpenConfig(candidate, localStorage);
      notifyQuickOpenShortcutsChanged();
      return {
        ok: true,
        items: buildQuickOpenItemStates(candidate),
        errors: {},
        message: "",
      };
    }

    // Save floating toggles before native registration so applyShortcutsDetailed preserves them.
    const mergedBeforeRegister = cloneQuickOpenConfig(readQuickOpenShortcutConfig());
    for (const item of QUICK_OPEN_SHORTCUTS) {
      mergedBeforeRegister[item.id].floating = candidate[item.id].floating;
    }
    writeQuickOpenConfig(mergedBeforeRegister, localStorage);

    const detailed = await applyShortcutsDetailedUnlocked(nextKeys, quick);
    const quickErrors: Partial<Record<QuickOpenShortcutId, string>> = {};
    for (const item of QUICK_OPEN_SHORTCUTS) {
      if (detailed.errorsById[item.id]) {
        quickErrors[item.id] = detailed.errorsById[item.id];
      }
    }
    const actual = readQuickOpenShortcutConfig();
    return {
      ok: detailed.ok,
      items: buildQuickOpenItemStates(actual, quickErrors),
      errors: quickErrors,
      message: detailed.message,
    };
  });
}

export async function resetQuickOpenShortcutConfig(
  quick: (id: string) => void,
  options?: { registerNative?: boolean },
): Promise<QuickOpenShortcutApplyResult> {
  return applyQuickOpenShortcutConfig(createDefaultQuickOpenConfig(), quick, options);
}
