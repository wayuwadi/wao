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

export const DEFAULT_WEREAD_BOSS_HIDE_SHORTCUT = "CommandOrControl+Shift+B";

export const commands = [
  { id: "note", label: "小记输入框", key: "mac-quick", fallback: "CommandOrControl+Shift+J" },
  { id: "task", label: "添加任务", key: "wao-quick-task", fallback: "CommandOrControl+Shift+U" },
  { id: "todo", label: "任务（待办）", key: "wao-quick-todo", fallback: "CommandOrControl+Shift+T" },
  { id: "drawing", label: "画板（草图）", key: "wao-quick-drawing", fallback: "CommandOrControl+Shift+H" },
  { id: "vault", label: "密码本", key: "wao-quick-vault", fallback: "CommandOrControl+Shift+M" },
  { id: "calendar", label: "日程（日历）", key: "wao-quick-calendar", fallback: "CommandOrControl+Shift+R" },
  { id: "home", label: "快速打开 WAO 首页", key: "wao-quick-home", fallback: "CommandOrControl+Shift+1" },
  { id: "reading", label: "快速进入阅读状态", key: "wao-quick-reading", fallback: "CommandOrControl+Shift+2" },
  { id: "weread_boss_hide", label: "微信读书老板键", key: "wao-weread-boss-hide", fallback: DEFAULT_WEREAD_BOSS_HIDE_SHORTCUT },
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

export interface ShortcutConflictDetail {
  id: CommandId;
  label: string;
  shortcut: string;
  displayShortcut: string;
  reason: string;
  suggestion: string;
  restoredPrevious: boolean;
  message: string;
}

export interface ApplyShortcutsDetailedResult {
  ok: boolean;
  message: string;
  errorsById: Partial<Record<CommandId, string>>;
  conflictsById: Partial<Record<CommandId, ShortcutConflictDetail>>;
}

export function formatShortcutConflictDetail(params: {
  id: CommandId;
  label: string;
  shortcut: string;
  kind: "invalid" | "os_occupied" | "duplicate";
  otherLabel?: string;
  restoredPrevious?: boolean;
  isMac?: boolean;
}): ShortcutConflictDetail {
  const displayShortcut = formatShortcutDisplay(params.shortcut, params.isMac ?? true);
  const keyTag = displayShortcut ? `（${displayShortcut}）` : "";
  const restoredPrevious = Boolean(params.restoredPrevious);

  if (params.kind === "duplicate") {
    const other = params.otherLabel || "其他功能";
    const reason = `与「${other}」使用了相同快捷键`;
    const suggestion = "建议：为其中一项更换组合键，或点击「恢复全部默认快捷键」";
    return {
      id: params.id,
      label: params.label,
      shortcut: params.shortcut,
      displayShortcut,
      reason,
      suggestion,
      restoredPrevious: true,
      message: `${params.label}快捷键${keyTag}${reason}，未应用更改。${suggestion}`,
    };
  }

  if (params.kind === "invalid") {
    const reason = "格式无效或不受系统支持";
    const suggestion = restoredPrevious
      ? "已保留原快捷键。建议：使用含 ⌘ / ⌥ / ⌃ 的组合键，或点击「恢复全部默认快捷键」"
      : "建议：更换为含 ⌘ / ⌥ / ⌃ 的组合键，或点击「恢复全部默认快捷键」";
    return {
      id: params.id,
      label: params.label,
      shortcut: params.shortcut,
      displayShortcut,
      reason,
      suggestion,
      restoredPrevious,
      message: `${params.label}快捷键${keyTag}${reason}${restoredPrevious ? "，已保留原快捷键" : "，请更换"}。${suggestion}`,
    };
  }

  const reason = "已被系统或其他应用占用";
  const suggestion = restoredPrevious
    ? "已保留原快捷键。建议：退出占用该快捷键的应用后重试、更换其他组合键，或点击「恢复全部默认快捷键」"
    : "建议：退出占用该快捷键的应用后重试、更换其他组合键，或点击「恢复全部默认快捷键」";
  return {
    id: params.id,
    label: params.label,
    shortcut: params.shortcut,
    displayShortcut,
    reason,
    suggestion,
    restoredPrevious,
    message: `${params.label}快捷键${keyTag}无效或${reason}${restoredPrevious ? "，已保留原快捷键" : "，请更换"}。${suggestion}`,
  };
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
      const currentConflict = formatShortcutConflictDetail({
        id: current.id,
        label: current.label,
        shortcut: key,
        kind: "duplicate",
        otherLabel: owner.label,
      });
      const ownerConflict = formatShortcutConflictDetail({
        id: owner.id,
        label: owner.label,
        shortcut: key,
        kind: "duplicate",
        otherLabel: current.label,
      });
      const display = currentConflict.displayShortcut;
      const message = `${owner.label}与${current.label}使用了相同快捷键${display ? `（${display}）` : ""}，未应用更改。建议：为其中一项更换组合键，或点击「恢复全部默认快捷键」`;
      const errorsById: Partial<Record<CommandId, string>> = {
        [current.id]: currentConflict.message,
        [owner.id]: ownerConflict.message,
      };
      const conflictsById: Partial<Record<CommandId, ShortcutConflictDetail>> = {
        [current.id]: currentConflict,
        [owner.id]: ownerConflict,
      };
      if (wasPaused) {
        await applyShortcutsDetailedUnlocked(previous, quick);
      }
      return { ok: false, message, errorsById, conflictsById };
    }
    conflicts.set(bindId, { id: current.id, label: current.label });
  }

  const errors: string[] = [];
  const errorsById: Partial<Record<CommandId, string>> = {};
  const conflictsById: Partial<Record<CommandId, ShortcutConflictDetail>> = {};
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
      const conflict = formatShortcutConflictDetail({
        id: command.id,
        label: command.label,
        shortcut: key,
        kind: invalidFormat ? "invalid" : "os_occupied",
        restoredPrevious: restored,
      });
      conflictsById[command.id] = conflict;
      errorsById[command.id] = conflict.message;
      errors.push(conflict.message);
    }
  }

  localStorage.setItem("wao-shot-keys-v2", "1");
  localStorage.setItem("wao-quick-keys-v3", "1");
  localStorage.setItem("wao-quick-keys-v4", "1");
  localStorage.setItem(QUICK_OPEN_MIGRATION_KEY, "1");
  writeQuickOpenConfig(finalQuickConfig, localStorage);
  notifyQuickOpenShortcutsChanged();

  const message = errors.join("；");
  return {
    ok: errors.length === 0,
    message,
    errorsById,
    conflictsById,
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

/**
 * 一键恢复全部桌面快捷键为默认配置（含全局快捷打开、辅助快捷键、悬浮开关与应用内快捷键），
 * 同时清理录制暂停态与冲突残留，避免冲突后卡死在无效状态。
 */
export async function resetAllShortcutsToDefault(
  quick: (id: string) => void,
  options?: { registerNative?: boolean },
): Promise<ApplyShortcutsDetailedResult> {
  return serializeShortcutOp(async () => {
    const registerNative = options?.registerNative !== false;
    setRecordingPausedFlag(false);
    heldShortcuts.clear();

    const defaultQuick = createDefaultQuickOpenConfig();
    const defaultInApp = createDefaultInAppShortcutConfig();
    const defaultKeys = commands.map((cmd) =>
      isQuickOpenShortcutId(cmd.id) ? defaultQuick[cmd.id].shortcut : cmd.fallback,
    );

    // 先写入默认配置与应用内快捷键，确保即使某个默认键被外部应用占用也不会卡死在旧的非法/冲突态。
    for (const [idx, cmd] of commands.entries()) {
      safeWriteStorage(cmd.key, defaultKeys[idx] ?? "");
    }
    safeWriteStorage("wao-shot-keys-v2", "1");
    safeWriteStorage("wao-quick-keys-v3", "1");
    safeWriteStorage("wao-quick-keys-v4", "1");
    safeWriteStorage(QUICK_OPEN_MIGRATION_KEY, "1");
    writeQuickOpenConfig(defaultQuick, localStorage);
    writeInAppShortcutConfig(defaultInApp);

    if (!registerNative) {
      notifyQuickOpenShortcutsChanged();
      return {
        ok: true,
        message: "",
        errorsById: {},
        conflictsById: {},
      };
    }

    return applyShortcutsDetailedUnlocked(defaultKeys, quick);
  });
}

// ============================================================================
// In-App Shortcuts (NEVER registered with OS-level global shortcut plugin)
// ============================================================================

export type DesktopShortcutScope = "global" | "chat_window";
export type InAppShortcutId = "chat_latest";
export type DesktopCustomShortcutId = "home" | "reading" | "weread_boss_hide" | "chat_latest";

export interface InAppShortcutDefinition {
  readonly id: InAppShortcutId;
  readonly label: string;
  readonly description: string;
  readonly scope: "chat_window";
  readonly scopeLabel: string;
  readonly storageKey: string;
  readonly defaultShortcut: string;
}

export type InAppShortcutConfig = Record<InAppShortcutId, string>;

export interface InAppShortcutApplyResult {
  ok: boolean;
  config: InAppShortcutConfig;
  errors: Partial<Record<InAppShortcutId, string>>;
  message: string;
}

export interface DesktopCustomShortcutDefinition {
  readonly id: DesktopCustomShortcutId;
  readonly label: string;
  readonly description: string;
  readonly scope: DesktopShortcutScope;
  readonly scopeLabel: string;
  readonly defaultShortcut: string;
  readonly route?: string;
}

export interface DesktopCustomShortcutState extends DesktopCustomShortcutDefinition {
  shortcut: string;
  error?: string;
}

export interface DesktopCustomShortcutApplyResult {
  ok: boolean;
  items: DesktopCustomShortcutState[];
  errors: Partial<Record<DesktopCustomShortcutId, string>>;
  message: string;
}

export const IN_APP_SHORTCUTS_STORAGE_KEY = "wao-inapp-shortcuts-v1";
export const IN_APP_SHORTCUTS_CHANGED_EVENT = "wao-in-app-shortcuts-changed";
export const CHAT_LATEST_STORAGE_KEY = "wao-inapp-chat-latest";
export const DEFAULT_CHAT_LATEST_SHORTCUT = "CommandOrControl+0";

export const IN_APP_SHORTCUTS: readonly InAppShortcutDefinition[] = [
  {
    id: "chat_latest",
    label: "聊天滚动到最新消息",
    description: "在主窗口聊天页或独立聊天窗口内快速跳回最新消息，不占用其他应用快捷键",
    scope: "chat_window",
    scopeLabel: "仅聊天窗口内",
    storageKey: CHAT_LATEST_STORAGE_KEY,
    defaultShortcut: DEFAULT_CHAT_LATEST_SHORTCUT,
  },
] as const;

export const DESKTOP_CUSTOM_SHORTCUTS: readonly DesktopCustomShortcutDefinition[] = [
  {
    id: "home",
    label: "快速打开 WAO 首页",
    description: "从任意应用唤起 WAO 主窗口并切换到首页",
    scope: "global",
    scopeLabel: "全局",
    defaultShortcut: "CommandOrControl+Shift+1",
    route: "/",
  },
  {
    id: "reading",
    label: "快速进入阅读状态",
    description: "从任意应用唤起 WAO 主窗口并进入阅读书房",
    scope: "global",
    scopeLabel: "全局",
    defaultShortcut: "CommandOrControl+Shift+2",
    route: "/reading",
  },
  {
    id: "weread_boss_hide",
    label: "微信读书老板键",
    description: "一键隐藏或恢复微信读书原生伴随阅读窗（隐藏时自动暂停听书音频）",
    scope: "global",
    scopeLabel: "全局",
    defaultShortcut: DEFAULT_WEREAD_BOSS_HIDE_SHORTCUT,
  },
  {
    id: "chat_latest",
    label: "聊天滚动到最新消息",
    description: "在主窗口聊天页或独立聊天窗口内快速滚动到最新消息（仅聊天窗口内生效）",
    scope: "chat_window",
    scopeLabel: "仅聊天窗口内",
    defaultShortcut: DEFAULT_CHAT_LATEST_SHORTCUT,
  },
] as const;

const IN_APP_BY_ID = new Map<InAppShortcutId, InAppShortcutDefinition>(
  IN_APP_SHORTCUTS.map((item) => [item.id, item]),
);

export function isInAppShortcutId(value: string): value is InAppShortcutId {
  return IN_APP_BY_ID.has(value as InAppShortcutId);
}

export function createDefaultInAppShortcutConfig(): InAppShortcutConfig {
  return {
    chat_latest: DEFAULT_CHAT_LATEST_SHORTCUT,
  };
}

function safeReadStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeWriteStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* ignore storage write failure */
  }
}

export function readInAppShortcutConfig(): InAppShortcutConfig {
  const result = createDefaultInAppShortcutConfig();
  let storedItems: Partial<Record<InAppShortcutId, string>> | null = null;
  const rawJson = safeReadStorage(IN_APP_SHORTCUTS_STORAGE_KEY);
  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson) as { items?: Record<string, unknown> };
      if (parsed && typeof parsed === "object" && parsed.items && typeof parsed.items === "object") {
        storedItems = {};
        for (const def of IN_APP_SHORTCUTS) {
          const val = parsed.items[def.id];
          if (typeof val === "string") {
            storedItems[def.id] = val;
          }
        }
      }
    } catch {
      storedItems = null;
    }
  }

  const globalOccupied = new Set(readShortcuts().map(shortcutBindingId).filter(Boolean));
  const usedInApp = new Set<string>();

  for (const def of IN_APP_SHORTCUTS) {
    const raw =
      storedItems && typeof storedItems[def.id] === "string"
        ? storedItems[def.id]!
        : safeReadStorage(def.storageKey);

    if (raw !== null && raw !== undefined) {
      const trimmed = raw.trim();
      if (trimmed === "") {
        result[def.id] = "";
        continue;
      }
      const check = validateQuickOpenShortcut(trimmed);
      if (check.valid) {
        result[def.id] = check.normalized;
        usedInApp.add(shortcutBindingId(check.normalized));
        continue;
      }
    }

    const defBind = shortcutBindingId(def.defaultShortcut);
    if (defBind && !globalOccupied.has(defBind) && !usedInApp.has(defBind)) {
      result[def.id] = def.defaultShortcut;
      usedInApp.add(defBind);
    } else {
      result[def.id] = "";
    }
  }
  return result;
}

export function writeInAppShortcutConfig(config: InAppShortcutConfig): void {
  const payload = {
    version: 1,
    items: {
      chat_latest: config.chat_latest,
    },
  };
  safeWriteStorage(IN_APP_SHORTCUTS_STORAGE_KEY, JSON.stringify(payload));
  for (const def of IN_APP_SHORTCUTS) {
    safeWriteStorage(def.storageKey, config[def.id] ?? "");
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent(IN_APP_SHORTCUTS_CHANGED_EVENT, {
        detail: { ...payload.items },
      }),
    );
  }
}

export function applyInAppShortcutConfig(
  nextConfig: Partial<InAppShortcutConfig>,
): InAppShortcutApplyResult {
  const current = readInAppShortcutConfig();
  const candidate: InAppShortcutConfig = { ...current };
  const errors: Partial<Record<InAppShortcutId, string>> = {};

  for (const def of IN_APP_SHORTCUTS) {
    if (!(def.id in nextConfig)) continue;
    const raw = nextConfig[def.id] ?? "";
    const check = validateQuickOpenShortcut(raw);
    if (!check.valid) {
      errors[def.id] = check.error;
    } else {
      candidate[def.id] = check.normalized;
    }
  }

  if (Object.keys(errors).length > 0) {
    return {
      ok: false,
      config: current,
      errors,
      message: Object.values(errors).join("；"),
    };
  }

  // Check conflicts against active OS-global shortcuts and sibling in-app shortcuts.
  const globalKeys = readShortcuts();
  const owners = new Map<string, { id: string; label: string }>();
  commands.forEach((cmd, idx) => {
    const key = globalKeys[idx] ?? "";
    const bind = shortcutBindingId(key);
    if (bind) owners.set(bind, { id: cmd.id, label: cmd.label });
  });

  for (const def of IN_APP_SHORTCUTS) {
    const shortcut = candidate[def.id];
    if (!shortcut) continue;
    const bind = shortcutBindingId(shortcut);
    const existing = owners.get(bind);
    if (existing && existing.id !== def.id) {
      const display = formatQuickOpenShortcutDisplay(shortcut);
      errors[def.id] = `与「${existing.label}」快捷键（${display}）冲突`;
    } else {
      owners.set(bind, { id: def.id, label: def.label });
    }
  }

  if (Object.keys(errors).length > 0) {
    return {
      ok: false,
      config: current,
      errors,
      message: Object.values(errors)[0] || "应用内快捷键存在冲突，未应用更改",
    };
  }

  writeInAppShortcutConfig(candidate);
  return {
    ok: true,
    config: candidate,
    errors: {},
    message: "",
  };
}

export function resetInAppShortcutConfig(id?: InAppShortcutId): InAppShortcutApplyResult {
  if (id) {
    const def = IN_APP_BY_ID.get(id);
    if (!def) {
      const current = readInAppShortcutConfig();
      return { ok: false, config: current, errors: {}, message: "未知的应用内快捷键" };
    }
    return applyInAppShortcutConfig({ [id]: def.defaultShortcut });
  }
  return applyInAppShortcutConfig(createDefaultInAppShortcutConfig());
}

/**
 * Matches a DOM KeyboardEvent against an accelerator string (e.g. "CommandOrControl+0").
 * Strictly ignores IME composition, repeated keydown, and already-prevented events.
 */
export function matchesShortcutKeyboardEvent(
  event: KeyboardEvent,
  accelerator: string,
  isMac = true,
): boolean {
  if (
    !accelerator ||
    event.defaultPrevented ||
    event.repeat ||
    event.isComposing ||
    event.keyCode === 229
  ) {
    return false;
  }
  const trimmed = accelerator.trim();
  if (!trimmed) return false;
  const parts = trimmed
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length < 2) return false;

  const key = parts.pop()!.toLowerCase();
  let needMeta = false;
  let needCtrl = false;
  let needAlt = false;
  let needShift = false;
  for (const mod of parts) {
    const lower = mod.toLowerCase();
    if (lower === "commandorcontrol" || lower === "cmdorctrl") {
      if (isMac) needMeta = true;
      else needCtrl = true;
    } else if (lower === "command" || lower === "cmd" || lower === "super" || lower === "meta") {
      needMeta = true;
    } else if (lower === "control" || lower === "ctrl") {
      needCtrl = true;
    } else if (lower === "alt" || lower === "option") {
      needAlt = true;
    } else if (lower === "shift") {
      needShift = true;
    } else {
      return false;
    }
  }

  if (!(needMeta || needCtrl || needAlt)) return false;
  if (
    Boolean(event.metaKey) !== needMeta ||
    Boolean(event.ctrlKey) !== needCtrl ||
    Boolean(event.altKey) !== needAlt ||
    Boolean(event.shiftKey) !== needShift
  ) {
    return false;
  }

  const code = event.code || "";
  if (/^[a-z]$/.test(key)) return code === `Key${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return code === `Digit${key}`;
  if (key === "slash" || key === "/" || key === "?") return code === "Slash";
  if (/^f([1-9]|1[0-9]|20)$/.test(key)) return code.toLowerCase() === key;
  return false;
}

export function readDesktopCustomShortcutStates(
  errors: Partial<Record<DesktopCustomShortcutId, string>> = {},
): DesktopCustomShortcutState[] {
  const globalKeys = readShortcuts();
  const inApp = readInAppShortcutConfig();
  return DESKTOP_CUSTOM_SHORTCUTS.map((def) => {
    let shortcut = "";
    if (def.scope === "chat_window") {
      shortcut = inApp[def.id as InAppShortcutId] ?? "";
    } else {
      const idx = commands.findIndex((cmd) => cmd.id === def.id);
      shortcut = idx >= 0 ? (globalKeys[idx] ?? "") : "";
    }
    return {
      ...def,
      shortcut,
      ...(errors[def.id] ? { error: errors[def.id] } : {}),
    };
  });
}

export async function applyDesktopCustomShortcuts(
  patch: Partial<Record<DesktopCustomShortcutId, string>>,
  quick: (id: string) => void,
  options?: { registerNative?: boolean },
): Promise<DesktopCustomShortcutApplyResult> {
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

    const currentGlobal = readShortcuts();
    const currentInApp = readInAppShortcutConfig();
    const nextGlobal = [...currentGlobal];
    const nextInApp: InAppShortcutConfig = { ...currentInApp };
    const validationErrors: Partial<Record<DesktopCustomShortcutId, string>> = {};

    for (const def of DESKTOP_CUSTOM_SHORTCUTS) {
      if (!(def.id in patch)) continue;
      const raw = patch[def.id] ?? "";
      const check = validateQuickOpenShortcut(raw);
      if (!check.valid) {
        validationErrors[def.id] = check.error;
        continue;
      }
      if (def.scope === "chat_window") {
        nextInApp[def.id as InAppShortcutId] = check.normalized;
      } else {
        const idx = commands.findIndex((cmd) => cmd.id === def.id);
        if (idx >= 0) nextGlobal[idx] = check.normalized;
      }
    }

    if (Object.keys(validationErrors).length > 0) {
      await restorePausedIfNeeded();
      return {
        ok: false,
        items: readDesktopCustomShortcutStates(validationErrors),
        errors: validationErrors,
        message: Object.values(validationErrors).join("；"),
      };
    }

    // Conflict check across ALL global shortcuts + in-app shortcuts.
    const isGlobalCustomId = (id: string): id is "home" | "reading" | "weread_boss_hide" =>
      id === "home" || id === "reading" || id === "weread_boss_hide";
    const conflictErrors: Partial<Record<DesktopCustomShortcutId, string>> = {};
    const owners = new Map<string, { id: string; label: string }>();
    commands.forEach((cmd, idx) => {
      const key = nextGlobal[idx] ?? "";
      const bind = shortcutBindingId(key);
      if (!bind) return;
      const existing = owners.get(bind);
      if (existing && existing.id !== cmd.id) {
        const display = formatQuickOpenShortcutDisplay(key);
        if (isGlobalCustomId(cmd.id)) {
          conflictErrors[cmd.id] = `与「${existing.label}」快捷键（${display}）冲突`;
        }
        if (isGlobalCustomId(existing.id)) {
          conflictErrors[existing.id] = `与「${cmd.label}」快捷键（${display}）冲突`;
        }
      } else {
        owners.set(bind, { id: cmd.id, label: cmd.label });
      }
    });
    for (const def of IN_APP_SHORTCUTS) {
      const key = nextInApp[def.id];
      const bind = shortcutBindingId(key);
      if (!bind) continue;
      const existing = owners.get(bind);
      if (existing && existing.id !== def.id) {
        const display = formatQuickOpenShortcutDisplay(key);
        conflictErrors[def.id] = `与「${existing.label}」快捷键（${display}）冲突`;
        if (isGlobalCustomId(existing.id)) {
          conflictErrors[existing.id] = `与「${def.label}」快捷键（${display}）冲突`;
        }
      } else {
        owners.set(bind, { id: def.id, label: def.label });
      }
    }

    if (Object.keys(conflictErrors).length > 0) {
      await restorePausedIfNeeded();
      return {
        ok: false,
        items: readDesktopCustomShortcutStates(conflictErrors),
        errors: conflictErrors,
        message: Object.values(conflictErrors)[0] || "快捷键存在冲突，未应用更改",
      };
    }

    const globalChanged = nextGlobal.some((key, idx) => key !== currentGlobal[idx]);
    const errors: Partial<Record<DesktopCustomShortcutId, string>> = {};
    let message = "";

    // Persist in-app shortcuts first (NEVER registered as OS-level global shortcuts).
    if (nextInApp.chat_latest !== currentInApp.chat_latest || "chat_latest" in patch) {
      writeInAppShortcutConfig(nextInApp);
    }

    if (globalChanged || wasPaused) {
      if (registerNative) {
        const detailed = await applyShortcutsDetailedUnlocked(nextGlobal, quick);
        if (detailed.errorsById.home) errors.home = detailed.errorsById.home;
        if (detailed.errorsById.reading) errors.reading = detailed.errorsById.reading;
        if (detailed.errorsById.weread_boss_hide) {
          errors.weread_boss_hide = detailed.errorsById.weread_boss_hide;
        }
        message = detailed.message;
      } else {
        setRecordingPausedFlag(false);
        for (const id of ["home", "reading", "weread_boss_hide"] as const) {
          const idx = commands.findIndex((cmd) => cmd.id === id);
          if (idx >= 0) safeWriteStorage(commands[idx]!.key, nextGlobal[idx] ?? "");
        }
      }
    }

    return {
      ok: Object.keys(errors).length === 0 && !message,
      items: readDesktopCustomShortcutStates(errors),
      errors,
      message,
    };
  });
}

export async function resetDesktopCustomShortcuts(
  id: DesktopCustomShortcutId | undefined,
  quick: (id: string) => void,
  options?: { registerNative?: boolean },
): Promise<DesktopCustomShortcutApplyResult> {
  const patch: Partial<Record<DesktopCustomShortcutId, string>> = {};
  for (const def of DESKTOP_CUSTOM_SHORTCUTS) {
    if (!id || def.id === id) {
      patch[def.id] = def.defaultShortcut;
    }
  }
  return applyDesktopCustomShortcuts(patch, quick, options);
}
