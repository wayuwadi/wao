<script setup lang="ts">
import { ref, shallowRef, computed, nextTick, onMounted, onBeforeUnmount, watch } from "vue";
import { savePeerWindowsBestEffort, withSavedWindows } from "./uiWindows";
import { applyRemoteDocMove, localPreview, upsertRemoteDocRow, upsertRemoteTaskRow } from "./transport";
import { drawingCache } from "./drawingCache";
import { formatUpdateChangeAuthor, formatUpdateChangeTime, type BuildStage } from "../../../wao-web/src/utils/updateProgress";
import type { DrawingGroupIndex } from "../../../wao-web/src/types/drawingDirectory";
import UpgradeProgress from "./UpgradeProgress.vue";
import { autoUpdate, waitForIdle, UpdateBlocked, updateInterval } from "./autoUpdate";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  commands,
  readShortcuts,
  applyShortcuts,
  applyShortcutsDetailed,
  applyQuickOpenShortcutConfig,
  resetQuickOpenShortcutConfig,
  resetAllShortcutsToDefault,
  readQuickOpenShortcutConfig,
  readQuickOpenShortcutStates,
  getExtraOccupiedShortcuts,
  isShortcutRecordingPaused,
  setShortcutRecordingPaused,
  formatShortcutDisplay,
  shortcutFromKeyboardEvent,
  IN_APP_SHORTCUTS,
  IN_APP_SHORTCUTS_CHANGED_EVENT,
  readInAppShortcutConfig,
  applyInAppShortcutConfig,
  resetInAppShortcutConfig,
  matchesShortcutKeyboardEvent,
  readDesktopCustomShortcutStates,
  applyDesktopCustomShortcuts,
  resetDesktopCustomShortcuts,
  type DesktopCustomShortcutId,
  type InAppShortcutId,
  type ShortcutConflictDetail,
} from "./shortcuts";
import {
  getQuickOpenDefinition,
  isQuickOpenShortcutId,
  readQuickOpenFloating,
  type QuickOpenShortcutConfig,
} from "../../../wao-web/src/utils/globalQuickShortcuts";
import {
  getDesktopScreenshotPermissions,
  openDesktopScreenshotPermissions,
  pinDesktopClipboard,
  startDesktopScreenshot,
  type ScreenshotPermissionStatus,
} from "./screenshotBridge";
import { desktopMacCalendar } from "./eventkitBridge";
import {
  createVoiceSyncController,
  type VoiceCandidateEvent,
} from "./voiceSyncBridge";
import {
  createDirectMediaController,
  type DirectMediaScreenFrame,
} from "./directMediaBridge";
import { createAppIconBridge } from "./appIconBridge";
import {
  buildQuickNoteDraftWithAppend,
  createWeReadReaderBridge,
  deliverWeReadQuickClip,
  dispatchWeReadFocusNotes,
  type WeReadQuickClipPayload,
} from "./wereadReaderBridge";
import { readNoteDraft, writeNoteDraft } from "../../../wao-web/src/utils/noteDraftStorage";
import {
  clearTransientFailures,
  parsePersistedFailures,
  planAttachments,
  pruneAssetFailures,
  recordAssetFailure,
  references,
  serializePersistedFailures,
  type AssetFailureMap,
} from "./attachments";
import { createLocalStore, type DomainCacheEntry, type OutboxItem } from "./localStore";
import type { Account } from "./transport";
import { toast, dismissToast } from "../../../wao-web/src/composables/toast";
import { requiresLoginPassword } from "../../../wao-web/src/utils/desktopLogin";
import WaoButton from "../../../wao-web/src/components/ui/WaoButton.vue";
import {
  acknowledge,
  cascadeAliasesInRows,
  dehydrateCleanRow,
  DRAWIO_SERVER_DROP_BLOCKED,
  taskEnvelope,
  taskSaved,
  create,
  seconds,
  clone,
  labels,
  lease,
  needsConflictPull,
  outgoing,
  reconcile,
  type Row,
  type Kind,
  type Page,
  type Receipt,
  type Item,
} from "./sync";
type Session = {
  profile: string;
  auth?: Account;
  member?: string;
  account?: string;
  name?: string;
  online: boolean;
  canConnect?: boolean;
  folder?: string;
  lastBackup?: string;
  lastServer?: string;
  serverEnabled?: string;
};
const props = defineProps<{ serveQuickNote?: (token: string) => () => void }>()
let quickNote: { token: string; close: () => void } | undefined
let openingNote = false
function releaseQuickNote() {
  quickNote?.close()
  quickNote = undefined
}
const windows = /Windows/.test(navigator.userAgent);

const session = ref<Session>(),
  error = ref(""),
  message = ref(""),
  offline = ref(false);
const busy = ref(false),
  syncing = ref(false),
  settings = ref(false),
  // Commits replace the array. Keep large immutable record payloads out of deep reactivity.
  rows = shallowRef<Row[]>([]);
const sessionOnly = import.meta.env.DEV && !windows;
const profileStorageKey = sessionOnly ? "mac-dev-session-profile" : "mac-profile";
const last = ref(localStorage.getItem(profileStorageKey) || "");
const popup = ref<HTMLDialogElement>();
const account = computed<Account | undefined>(() => {
  const s = session.value;
  if (!s) return;
  if (s.auth) return s.auth;
  const name = s.name || "本机";
  return {
    accountId: s.account || "local",
    member: {
      id: s.member || "local",
      name,
      initial: name.slice(0, 1),
      color: "#4358D6",
      role: "member",
    },
    identities: [],
    createdAt: "",
  };
});
const communicationBadge = shallowRef<{ profile?: string; count: number; room?: string; message?: number }>({ count: 0 });
const pending = computed(() =>
  rows.value.filter((r) => r.dirty && r.value.kind !== "ai"),
);
const expandedCopy = shallowRef<NonNullable<Row["copies"]>[number]>();
const copies = computed(() =>
  rows.value.flatMap(row => row.copies || []).sort((a, b) => b.savedAt - a.savedAt),
);
const call = <T = void,>(action: string, args: unknown = {}) =>
  invoke<T>("workspace", {
    action,
    profile: session.value?.profile || "",
    args,
  });
const localFirstKey = "wao-local-first";
const localFirst = ref(localStorage.getItem(localFirstKey) !== "0");
function setLocalFirst(enabled: boolean) {
  localFirst.value = enabled;
  localStorage.setItem(localFirstKey, enabled ? "1" : "0");
}
const domainStore = createLocalStore({
  async putCache(entries) {
    await call("domain_cache_put", { entries });
  },
  async deleteCache(keys) {
    await call("domain_cache_delete", { keys });
  },
  async enqueueOutbox(item) {
    await call("outbox_enqueue", item);
  },
  async removeOutbox(ids) {
    await call("outbox_remove", { ids });
  },
  async failOutbox(id, error) {
    await call("outbox_fail", { id, error });
  },
});
const outboxItems = shallowRef<OutboxItem[]>([]);
domainStore.onChange(() => {
  outboxItems.value = domainStore.getOutbox();
});
const mediaCacheStats = ref<{ count: number; totalBytes: number; diskBytes: number; dir?: string }>({
  count: 0,
  totalBytes: 0,
  diskBytes: 0,
});
const clearingMediaCache = ref(false);
const mediaCacheNotice = ref("");
async function refreshMediaStats() {
  if (!isTauri() || !session.value) return;
  try {
    const stats = await call<{ count: number; totalBytes: number; diskBytes: number; dir?: string }>("media_cache_stats");
    if (stats && typeof stats.count === "number") mediaCacheStats.value = stats;
  } catch { /* ignore */ }
}
async function clearMediaCache() {
  if (clearingMediaCache.value || !session.value) return;
  if (!(await ask("清理本机缓存的图片与文件？不会删除笔记、文档和云端原件，下次查看在线资源时会重新缓存。"))) {
    return;
  }
  clearingMediaCache.value = true;
  try {
    const cleared = await call<{ clearedCount: number; clearedBytes: number }>("media_cache_clear");
    await refreshMediaStats();
    mediaCacheNotice.value = cleared
      ? `已清理 ${cleared.clearedCount} 项，释放 ${domainStore.formatByteSize(cleared.clearedBytes || 0)}`
      : "已清理本地媒体缓存";
  } catch (e) {
    mediaCacheNotice.value = String(e);
  } finally {
    clearingMediaCache.value = false;
  }
}
async function evictMedia(paths: string[]) {
  if (!paths.length || !isTauri() || !session.value) return;
  await call("media_cache_evict", { paths }).catch(() => {});
  if (settings.value) void refreshMediaStats();
}
const recovery = ref(""),
  restoreKey = ref(""),
  preview = ref<Row[]>([]),
  backups = ref<Backup[]>([]);
const backupStatus = ref("");
const shortcutKeys = ref(readShortcuts());
const shortcutStatus = ref("");
const shortcutConflicts = ref<ShortcutConflictDetail[]>([]);
const inAppShortcuts = ref(readInAppShortcutConfig());
const inAppShortcutStatus = ref("");
const bindingKeys = ref(false);
const recordingShortcutId = ref<string | null>(null);
const recordingInAppId = ref<InAppShortcutId | null>(null);
const activeMainRoute = { module: null as string | null, path: "" };
const inFlightQuickToggles = new Set<string>();
const homeIndex = commands.findIndex((item) => item.id === "home");
const readingIndex = commands.findIndex((item) => item.id === "reading");
const wereadBossHideIndex = commands.findIndex((item) => item.id === "weread_boss_hide");
const triggerGlobalQuick = (id: string) => {
  void quick(id, { fromGlobalShortcut: true });
};
function syncActiveModule(payload: { module: string | null; path: string }) {
  const nextModule = typeof payload?.module === "string" && payload.module.trim() ? payload.module.trim() : null;
  const nextPath = typeof payload?.path === "string" ? payload.path : "";
  if (activeMainRoute.module === nextModule && activeMainRoute.path === nextPath) return;
  activeMainRoute.module = nextModule;
  activeMainRoute.path = nextPath;
  if (!isTauri()) return;
  try {
    if (getCurrentWindow().label !== "main") return;
  } catch {
    return;
  }
  void invoke("workspace", {
    action: "quick_active_module",
    profile: "",
    args: { module: nextModule, path: nextPath },
  }).catch(() => {});
}
const orcaNeedsYouCount = ref(0);
const orcaPrefs = ref<{ enabled: boolean; trayBadge: boolean; notifications: boolean }>({
  enabled: true,
  trayBadge: true,
  notifications: true,
});
const orcaIndex = commands.findIndex(item => item.id === "orca-needs-you");
function displayShortcutKey(key: string) {
  return formatShortcutDisplay(key, !windows);
}
function startShortcutRecord(id: string, event: MouseEvent) {
  (event.currentTarget as HTMLButtonElement).focus();
  recordingShortcutId.value = id;
  shortcutStatus.value = "";
  if (isTauri()) void setShortcutRecordingPaused(true, triggerGlobalQuick, false);
}
function stopShortcutRecord() {
  if (!recordingShortcutId.value && !recordingInAppId.value && !isShortcutRecordingPaused()) return;
  recordingShortcutId.value = null;
  recordingInAppId.value = null;
  if (isTauri()) void setShortcutRecordingPaused(false, triggerGlobalQuick, import.meta.env.PROD);
}
function startInAppShortcutRecord(id: InAppShortcutId, event: MouseEvent) {
  (event.currentTarget as HTMLButtonElement).focus();
  recordingShortcutId.value = null;
  recordingInAppId.value = id;
  inAppShortcutStatus.value = "";
  if (isTauri()) void setShortcutRecordingPaused(true, triggerGlobalQuick, false);
}
function recordInAppShortcutKey(id: InAppShortcutId, event: KeyboardEvent) {
  if (recordingInAppId.value !== id || event.key === "Tab") return;
  event.preventDefault();
  event.stopPropagation();
  if (event.key === "Escape") {
    stopShortcutRecord();
    return;
  }
  if (event.key === "Backspace" || event.key === "Delete") {
    recordingInAppId.value = null;
    applyInAppShortcutAndSync(id, "");
    return;
  }
  const combo = shortcutFromKeyboardEvent(event);
  if (!combo) {
    inAppShortcutStatus.value = "请按住 ⌘、⌥ 或 ⌃ 再按一个字母、数字、/ 或功能键";
    return;
  }
  recordingInAppId.value = null;
  applyInAppShortcutAndSync(id, combo);
}
function applyInAppShortcutAndSync(id: InAppShortcutId, shortcut: string) {
  const result = applyInAppShortcutConfig({ [id]: shortcut });
  inAppShortcuts.value = result.config;
  inAppShortcutStatus.value = result.ok
    ? shortcut
      ? "聊天窗口内快捷键已生效"
      : "已停用该聊天窗口内快捷键"
    : result.message || "应用内快捷键保存失败";
  if (result.ok) syncQuickConfigToNative();
  if (isTauri() && isShortcutRecordingPaused()) {
    void setShortcutRecordingPaused(false, triggerGlobalQuick, import.meta.env.PROD);
  }
}
function resetInAppShortcutAndSync(id: InAppShortcutId) {
  const result = resetInAppShortcutConfig(id);
  inAppShortcuts.value = result.config;
  inAppShortcutStatus.value = result.ok
    ? "已恢复默认聊天窗口内快捷键"
    : result.message || "恢复默认失败";
  if (result.ok) syncQuickConfigToNative();
}
async function restoreDefaultCommandShortcut(index: number) {
  if (index < 0 || bindingKeys.value) return;
  shortcutKeys.value[index] = commands[index]!.fallback;
  await shortcuts();
}
async function disableCommandShortcut(index: number) {
  if (index < 0 || bindingKeys.value) return;
  shortcutKeys.value[index] = "";
  await shortcuts();
}
function onShortcutWindowInterrupt() {
  if (recordingShortcutId.value || recordingInAppId.value) stopShortcutRecord();
}
function onShortcutVisibilityChange() {
  if (document.hidden && (recordingShortcutId.value || recordingInAppId.value)) stopShortcutRecord();
}
function recordShortcutKey(index: number, event: KeyboardEvent) {
  if (recordingShortcutId.value !== commands[index]?.id || event.key === "Tab") return;
  event.preventDefault();
  event.stopPropagation();
  if (event.key === "Escape") {
    stopShortcutRecord();
    return;
  }
  const combo = shortcutFromKeyboardEvent(event);
  if (!combo) {
    shortcutStatus.value = "请按住 ⌘、⌥ 或 ⌃ 再按一个字母、数字、/ 或功能键";
    return;
  }
  shortcutKeys.value[index] = combo;
  recordingShortcutId.value = null;
  void shortcuts();
}
async function setOrcaPref(patch: Partial<{ enabled: boolean; trayBadge: boolean; notifications: boolean }>) {
  if (windows || !isTauri()) return;
  const previous = { ...orcaPrefs.value };
  orcaPrefs.value = { ...orcaPrefs.value, ...patch };
  try {
    const saved = await invoke<{ enabled: boolean; trayBadge: boolean; notifications: boolean }>("workspace", {
      action: "orca_needs_you_prefs",
      profile: "",
      args: patch,
    });
    if (saved) orcaPrefs.value = saved;
  } catch (e) {
    orcaPrefs.value = previous;
    fail(e);
  }
}
async function restoreDefaultOrcaShortcut() {
  if (orcaIndex < 0 || bindingKeys.value) return;
  shortcutKeys.value[orcaIndex] = commands[orcaIndex]!.fallback;
  await shortcuts();
}
async function disableOrcaShortcut() {
  if (orcaIndex < 0 || bindingKeys.value) return;
  shortcutKeys.value[orcaIndex] = "";
  await shortcuts();
}
const screenshotPerms = ref<ScreenshotPermissionStatus | null>(null);
const screenshotStatusMsg = ref("");
type ShotPreferences = { auto_save: boolean; prefix: string; directory?: string; border: boolean; shadow: boolean; sound: boolean };
const shotPreferences = ref<ShotPreferences>();
const savingShotPreferences = ref(false);
async function saveShotPreferences(folder?: "choose" | "reset") {
  if (savingShotPreferences.value) return;
  savingShotPreferences.value = true;
  try {
    shotPreferences.value = await invoke<ShotPreferences>("screenshot_preferences", {
      change: { ...shotPreferences.value, folder },
    });
    screenshotStatusMsg.value = "截图偏好已保存，外观在新贴图上生效";
  } catch (e) {
    screenshotStatusMsg.value = String(e);
  } finally { savingShotPreferences.value = false; }
}
type DesktopHealthStatus = {
  currentVersion: string;
  currentCommit?: string | null;
  updateState: "up_to_date" | "preparing" | "ready" | "failed" | "unknown";
  targetVersion?: string | null;
  behind: number;
  relayOnline: boolean;
  orcaRelayOnline: boolean;
  autoEvolveStatus: string;
  summary: string;
};
type SoftReloadResult = {
  reloaded: boolean;
  message: string;
};
const desktopHealth = ref<DesktopHealthStatus | null>(null);
const softReloading = ref(false);
const softReloadNotice = ref("");
async function refreshDesktopHealth() {
  if (!isTauri()) return;
  try {
    const status = await invoke<DesktopHealthStatus>("desktop_health_status");
    if (status && typeof status.summary === "string") {
      desktopHealth.value = status;
    }
  } catch {
    /* ignore read-only health degrade */
  }
}
async function softReloadMainWebview() {
  if (softReloading.value || !isTauri()) return;
  softReloading.value = true;
  try {
    const res = await invoke<SoftReloadResult>("soft_reload_main_webview");
    if (res && typeof res.message === "string") {
      softReloadNotice.value = res.message;
    }
  } catch (err) {
    softReloadNotice.value = String(err);
  } finally {
    softReloading.value = false;
  }
}
watch(settings, open => {
  if (!open) {
    stopShortcutRecord();
    return;
  }
  void refreshScreenshotPermissions(true);
  void refreshMediaStats();
  void refreshDesktopHealth();
  if (!shotPreferences.value) void invoke<ShotPreferences>("screenshot_preferences")
    .then(value => { shotPreferences.value = value; }).catch(fail);
});
const managingShots = ref(false);
async function manageShots(action: string) {
  if (managingShots.value) return;
  if (action === "disableArchive" && !window.confirm("关闭恢复并清除本机保存的截图与贴图？当前窗口仍会保留到锁定或退出。")) return;
  if (action === "clearHistory" && !window.confirm("清空本账号的截图历史？已打开的贴图不受影响。")) return;
  managingShots.value = true;
  try {
    await invoke("screenshot_manage", { action });
    await refreshScreenshotPermissions(true);
    screenshotStatusMsg.value = "已更新";
  } catch (err) {
    screenshotStatusMsg.value = String(err);
  } finally { managingShots.value = false; }
}
const SCREENSHOT_PERM_FOCUS_COOLDOWN_MS = 30_000;
let lastScreenshotPermCheckAt = 0;
async function refreshScreenshotPermissions(force = false) {
  if (!isTauri()) return;
  if (
    !force &&
    lastScreenshotPermCheckAt > 0 &&
    Date.now() - lastScreenshotPermCheckAt < SCREENSHOT_PERM_FOCUS_COOLDOWN_MS &&
    !settings.value &&
    !awaitingLookupPermission.value &&
    screenshotPerms.value
  ) {
    return;
  }
  lastScreenshotPermCheckAt = Date.now();
  try {
    const current = session.value;
    const permissions = await getDesktopScreenshotPermissions();
    if (current === session.value) screenshotPerms.value = permissions;
  } catch {
    /* ignore */
  }
}
const saving = ref(0),
  failure = ref(""),
  unsaved = new Map<string, Row>();
let writes = Promise.resolve(),
  generation = 0;
type UnsavedUpgradeSummary = {
  docs: Array<{ id: string; title: string; conflict: boolean; error: string }>;
  tasks: Array<{ id: string; title: string }>;
};
let saveWorkspace: (() => Promise<boolean>) | undefined;
function bindUpdateGuard(
  save?: () => Promise<boolean>,
  _inspectUnsaved?: () => UnsavedUpgradeSummary,
) {
  saveWorkspace = save;
}
const installedVersion = ref("");
async function saveForUpdate(timeoutMs = 1500) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flushAll = async () => {
    await Promise.resolve(saveWorkspace?.()).catch(() => false);
    await syncBeforeLeave(timeoutMs).catch(() => {});
    await Promise.allSettled([draftQueue, writes]);
  };
  try {
    await Promise.race([
      flushAll(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  return true;
}
type UiStatus = { version: number; pending?: number; sequence?: number; recovery: boolean }
const ui = ref<UiStatus>()
const uiMessage = ref("")
const applyingUi = ref(false)
let checkingUi = false
let nextUiCheck = 0
async function checkUi(manual = false) {
  if (!import.meta.env.PROD || !session.value?.online || !navigator.onLine ||
      checkingUi || (!manual && Date.now() < nextUiCheck)) return
  checkingUi = true
  nextUiCheck = Date.now() + updateInterval
  try { ui.value = await call<UiStatus>("ui_check"); uiMessage.value = "" }
  catch { uiMessage.value = "界面更新检查失败，稍后自动重试" }
  finally { checkingUi = false }
}
async function applyUi() {
  if (!ui.value?.sequence || updating.value || updater.state.phase === "building") return
  applyingUi.value = true
  const wasInert = document.body.inert
  document.body.inert = true
  const sequence = ui.value.sequence
  try {
    await waitForIdle(() => syncing.value || busy.value || saving.value > 0, 1500)
    await saveForUpdate(1500)
    const windows = await call<string[]>("ui_windows").catch(() => [] as string[])
    await savePeerWindowsBestEffort(windows, 1500)
    await call("ui_apply", { sequence, windows })
  } catch (error) { uiMessage.value = String(error) }
  finally { document.body.inert = wasInert; applyingUi.value = false }
}
let approvedWindows: string[] = []
const updater = autoUpdate({
  buildMain: !windows && import.meta.env.PROD
    ? async (report) => {
        const owner = session.value?.profile
        const stop = await listen<BuildStage>("main-update-stage", event => report(event.payload)).catch(() => null)
        try {
          if (!owner || owner !== session.value?.profile) throw Error("账号已切换")
          return await call<{ version: string; notes?: string }>("build_main_update")
        }
        catch (error) {
          if (typeof error === "string" && /^(本机|同步|更新包|请|已有)/.test(error)) throw new UpdateBlocked(error)
          throw error
        } finally { stop?.() }
      }
    : undefined,
  prepareLocal: !windows && import.meta.env.PROD
    ? () => session.value ? call("prepare_local_update") : Promise.resolve(null)
    : undefined,
  online: () =>
    import.meta.env.PROD && !!session.value?.online && navigator.onLine,
  prepare: () => call("prepare_update"),
  wait: () => {
    if (!blocking.value?.open) blocking.value?.showModal()
    return waitForIdle(() => syncing.value || busy.value || saving.value > 0, 1500)
  },
  save: () => saveForUpdate(1500),
  withSavedWindows: async (install) => {
    const owner = generation
    const current = windows ? [] : await call<string[]>("update_windows").catch(() => [] as string[])
    if (owner !== generation) return
    approvedWindows = current
    if (current.length) {
      await savePeerWindowsBestEffort(current, 1500)
      if (owner !== generation) return
      approvedWindows = windows ? [] : await call<string[]>("update_windows").catch(() => current)
      if (owner !== generation) return
    }
    await install()
  },
  install: async (version) => {
    try {
      if (!blocking.value?.open) blocking.value?.showModal()
      await call("install_update", { version, windows: approvedWindows })
    }
    catch (error) {
      if (typeof error === "string" && /^(无法|请|安装包|更新包|版本)/.test(error))
        throw new UpdateBlocked(error);
      throw error;
    }
  },
});
const updating = computed(() => applyingUi.value || updater.state.phase === "installing");
const updaterChangeItems = computed(() =>
  updater.state.changes.map((title, index) => {
    const rawAuthor = updater.state.changeAuthors[index];
    return {
      title,
      time: formatUpdateChangeTime(updater.state.changeTimes[index]),
      author: formatUpdateChangeAuthor(rawAuthor),
      rawAuthor: typeof rawAuthor === "string" ? rawAuthor.trim() : "",
    };
  }),
);
const hasUpdaterChangeTimes = computed(() => updaterChangeItems.value.some((item) => item.time !== null));
const hasUpdaterChangeAuthors = computed(() => updaterChangeItems.value.some((item) => Boolean(item.author)));
const hasUpdaterChangeMeta = computed(() => hasUpdaterChangeTimes.value || hasUpdaterChangeAuthors.value);
const blocking = ref<HTMLDialogElement>();
const updateProblem = ref<HTMLDialogElement>();
const updateReason = ref("");
watch(
  updating,
  (active) => {
    if (active) {
      if (applyingUi.value) blocking.value?.showModal();
    } else {
      blocking.value?.close();
      if (updater.state.phase === "ready" && updater.state.problem) {
        updateReason.value = updater.state.message;
        updateProblem.value?.showModal();
      }
    }
  },
  { flush: "sync" },
);
function fail(e: unknown) {
  error.value = String(e);
}
const MAX_HYDRATED_CACHE = 8;
const hydratedRowCache = new Map<string, Row>();

function touchHydratedCache(key: string, row: Row) {
  if (hydratedRowCache.has(key)) hydratedRowCache.delete(key);
  hydratedRowCache.set(key, row);
  while (hydratedRowCache.size > MAX_HYDRATED_CACHE) {
    const oldestKey = hydratedRowCache.keys().next().value;
    if (oldestKey === undefined) break;
    hydratedRowCache.delete(oldestKey);
  }
}

async function hydrateRow(key: string): Promise<Row | null> {
  if (!key || !session.value || !isTauri()) return null;
  const cached = hydratedRowCache.get(key);
  if (cached) {
    touchHydratedCache(key, cached);
    return clone(cached);
  }
  const run = generation;
  const full = await call<Row | null>("record_get", { key });
  if (run !== generation || !full || typeof full !== "object") return null;
  touchHydratedCache(key, full);
  return clone(full);
}

function replaceHydratedRow(row: Row) {
  const idx = rows.value.findIndex((r) => r.key === row.key);
  if (idx < 0) return;
  touchHydratedCache(row.key, clone(row));
  const next = rows.value.slice();
  next[idx] = row;
  rows.value = next;
}

let searchDocsCache: Record<string, unknown>[] | null = null;
let searchDocsInFlight: Promise<Record<string, unknown>[] | null> | null = null;

function invalidateSearchDocsCache() {
  searchDocsCache = null;
  searchDocsInFlight = null;
}

async function readSearchDocs(): Promise<Record<string, unknown>[] | null> {
  if (!session.value || !isTauri()) return null;
  if (searchDocsCache !== null) {
    return searchDocsCache.map((d) => ({ ...d }));
  }
  if (searchDocsInFlight) {
    const shared = await searchDocsInFlight;
    return shared ? shared.map((d) => ({ ...d })) : null;
  }
  const run = generation;
  const promise = (async () => {
    const docs = await call<Record<string, unknown>[]>("search_docs_snapshot");
    if (run !== generation || !Array.isArray(docs)) return null;
    searchDocsCache = docs;
    return docs;
  })();
  searchDocsInFlight = promise;
  try {
    const result = await promise;
    return result ? result.map((d) => ({ ...d })) : null;
  } finally {
    if (searchDocsInFlight === promise) {
      searchDocsInFlight = null;
    }
  }
}

function store(batch: Row[]) {
  if (!batch.length) return writes;
  if (batch.some((r) => r.purge || r.value.kind === "doc" || r.value.kind === "note")) {
    invalidateSearchDocsCache();
  }
  const run = generation;
  const snapshots = clone(batch);
  const byKey = new Map(batch.map((r) => [r.key, r]));
  rows.value = [
    ...batch.filter((r) => !r.purge && r.deadline >= 0),
    ...rows.value.filter((r) => !byKey.has(r.key)),
  ];
  saving.value++;
  writes = writes.then(async () => {
    try {
      await call("commit", { rows: snapshots });
      for (const row of snapshots) {
        unsaved.delete(row.key);
        hydratedRowCache.delete(row.key);
      }
      if (!unsaved.size) failure.value = "";
      if (isTauri() && run === generation) {
        const replacements = new Map<string, Row>();
        for (const snap of snapshots) {
          if (snap.purge || snap.deadline < 0 || unsaved.has(snap.key)) continue;
          const originalRef = byKey.get(snap.key);
          const current = rows.value.find((r) => r.key === snap.key);
          if (!current || current !== originalRef) continue;
          const slim = dehydrateCleanRow(current);
          if (slim !== current) {
            replacements.set(snap.key, slim);
          }
        }
        if (replacements.size) {
          rows.value = rows.value.map((r) => replacements.get(r.key) ?? r);
        }
      }
    } catch (e) {
      for (const row of snapshots) unsaved.set(row.key, row);
      failure.value = "保存失败，输入仍在窗口中 · " + String(e);
    } finally {
      saving.value--;
    }
  });
  return writes;
}
watch(failure, (problem, _, cleanup) => {
  if (!problem) return;
  const id = toast("本机保存失败，正在重试。请保持窗口打开。", "ri-error-warning-line");
  cleanup(() => dismissToast(id));
});
watch([failure, saving, busy, syncing], (_, _previous, cleanup) => {
  if (!failure.value || saving.value || busy.value || syncing.value) return;
  const timer = setTimeout(() => {
    const retry = [...unsaved.values()].filter(
      (row) => !row.deadline || row.deadline > seconds() || row.purge,
    );
    if (retry.length) void store(retry);
  }, 5000);
  cleanup(() => clearTimeout(timer));
});
async function persist(batch: Row[]) {
  await store(batch);
  if (failure.value) throw Error(failure.value);
}
// WKWebView does not guarantee a JavaScript confirm panel. Keep every decision inside WAO.
const confirmation = ref<HTMLDialogElement>();
const promptText = ref("");
let answer: ((ok: boolean) => void) | undefined;
const upgradeTitle = ref("")
const forceUpgrade = ref(false)
const decisionCancelLabel = ref("")
const decisionConfirmLabel = ref("")
function ask(
  text: string,
  title = "",
  force = false,
  labels?: { cancelLabel?: string; confirmLabel?: string },
) {
  if (answer || !confirmation.value) return Promise.resolve(false);
  upgradeTitle.value = title;
  forceUpgrade.value = force;
  decisionCancelLabel.value = labels?.cancelLabel || "";
  decisionConfirmLabel.value = labels?.confirmLabel || "";
  promptText.value = text;
  confirmation.value.showModal();
  return new Promise<boolean>((resolve) => {
    answer = resolve;
  });
}
function finishDecision(ok: boolean) {
  const resolve = answer;
  answer = undefined;
  decisionCancelLabel.value = "";
  decisionConfirmLabel.value = "";
  confirmation.value?.close();
  resolve?.(ok);
}
async function resolveConflict(r: Row, remote: boolean) {
  if (
    !(await ask(
      remote
        ? "使用远端版本并放弃本地修改？"
        : "保留本机内容为新副本，并恢复远端版本？",
    ))
  )
    return;
  if (!rows.value.includes(r)) return fail("资料已有更新，请重新核对冲突");
  const changes: Row[] = [];
  if (!remote) {
    const copy = create(r.value.kind);
    copy.value = {
      ...r.value,
      id: copy.value.id,
      version: undefined,
      title: r.value.title.slice(0, 120) + " · 副本",
    };
    copy.files = r.files;
    copy.deadline = r.deadline;
    changes.push(copy);
  }
  if (r.conflict)
    changes.push({
      key: r.key,
      value: r.conflict,
      base: r.conflict,
      files: r.files,
      deadline: lease(r.conflict),
    });
  else changes.push({ ...r, purge: true });
  store(changes);
}
async function retryPendingRow(r: Row) {
  if (!rows.value.includes(r)) return;
  await store([{ ...r, blocked: undefined, flight: undefined, taskFlight: undefined }]);
  void sync("manual");
}
async function discardPendingRow(r: Row) {
  if (
    !(await ask(
      r.base
        ? "放弃此项本机未提交修改并恢复为已同步版本？"
        : "移除此条仅保存在本机的未提交项？",
    ))
  )
    return;
  if (!rows.value.includes(r)) return fail("资料已有更新，请重新核对");
  if (r.base) {
    await store([
      {
        ...r,
        value: clone(r.base),
        dirty: false,
        deleted: false,
        blocked: undefined,
        conflict: undefined,
        flight: undefined,
        taskFlight: undefined,
      },
    ]);
  } else {
    await store([{ ...r, dirty: false, blocked: undefined, purge: true }]);
  }
}
let taskCopies = new Map<string, string>();
let draftQueue = Promise.resolve();
function taskStorage(owner: string, member: string) {
  if (!owner || account.value?.accountId !== owner || account.value.member.id !== member) return;
  const copies = taskCopies;
  function commit(key: string, value?: string, revision?: string) {
    const result = draftQueue.then(async () => {
      if (copies !== taskCopies || account.value?.accountId !== owner || account.value.member.id !== member)
        throw Error("账号已切换");
      await call("task_draft", { key, value, revision });
    });
    draftQueue = result.catch(() => {});
    return result;
  }
  return {
    copies,
    put(key: string, raw: string) {
      copies.set(key, raw);
      return commit(key, raw);
    },
    remove(key: string, revision: string) {
      const raw = copies.get(key);
      if (raw && JSON.parse(raw).revision === revision) copies.delete(key);
      return commit(key, undefined, revision);
    },
  };
}
let drawingGroups: DrawingGroupIndex | undefined;
function localDrawings(accountId: string, member: string) {
  if (account.value?.accountId !== accountId || account.value.member.id !== member) return;
  return drawingCache(rows.value, drawingGroups);
}
function cacheDrawingGroups(index: DrawingGroupIndex) {
  if (!Array.isArray(index?.groups) || !Array.isArray(index.assignments)) return;
  drawingGroups = index;
  void preference("drawing-groups-v1", JSON.stringify(index)).catch(() => {});
}
type LoginHint = { email: string; auto: boolean };
const savedLogin = {
  sessionOnly,
  hint: () => call<LoginHint | null>("login_hint"),
  forget: () => call("forget_login"),
  notice: "",
  passwordRequired: false,
};
const waitingForLogin = ref(false);
let checkedLogin = false;
async function resumeLogin() {
  if (checkedLogin || session.value) return;
  checkedLogin = true;
  const slowLogin = setTimeout(() => (waitingForLogin.value = true), 2000);
  try {
    const hint = await savedLogin.hint();
    if (!hint?.auto || (!localFirst.value && !navigator.onLine) || session.value) return;
    return await open({
      email: hint.email,
      automatic: true,
      saved: true,
      localFirst: localFirst.value,
    });
  } catch (error) {
    const reason = String(error);
    if (reason === "需要手动授权登录钥匙串") {
      savedLogin.notice = "请点击「登录」并完成系统验证。确认是这台 Mac 上的 WAO 后，可在登录钥匙串提示中选择「始终允许」。";
      return;
    }
    savedLogin.passwordRequired = requiresLoginPassword(reason);
    if (reason.startsWith("旧版钥匙串")) savedLogin.notice = reason;
    else savedLogin.notice = savedLogin.passwordRequired
      ? "无法使用已存凭据，请输入 WAO 账号密码登录。"
      : "自动登录未成功，请检查网络后重试。";
  } finally {
    clearTimeout(slowLogin);
    waitingForLogin.value = false;
  }
}
let connectPromise: Promise<boolean> | null = null;
let connectBlockedUntil = 0;
async function ensureConnected(force = false): Promise<boolean> {
  const current = session.value;
  if (!current || current.profile === "local") return false;
  if (current.online) return true;
  if (!current.canConnect || !navigator.onLine) return false;
  if (!force && Date.now() < connectBlockedUntil) return false;
  if (connectPromise) return connectPromise;
  const owner = generation;
  const profileId = current.profile;
  connectPromise = (async () => {
    try {
      const updated = await call<Session>("connect_session");
      if (owner !== generation || !session.value || session.value.profile !== profileId) return false;
      session.value = updated;
      offline.value = !updated.online;
      connectBlockedUntil = 0;
      return !!updated.online;
    } catch {
      connectBlockedUntil = Date.now() + 60_000;
      return false;
    } finally {
      connectPromise = null;
    }
  })();
  return connectPromise;
}
async function open(args: object) {
  if (busy.value || failure.value) throw Error(failure.value || "请稍后重试");
  await writes;
  if (failure.value) throw Error(failure.value);
  busy.value = true;
  try {
    checkedLogin = true;
    const s = await call<Session>("open", args);
    const previousProfile = session.value?.profile;
    savedLogin.notice = "";
    savedLogin.passwordRequired = false;

    updater.reset();
    communicationBadge.value = { count: 0 };
    releaseQuickNote();
    connectBlockedUntil = 0;
    session.value = s;
    voiceSyncController.onSessionOpened(s.profile, previousProfile);
    directMediaController.onSessionOpened(s.profile, previousProfile);
    lookupEnabled.value =
      !windows &&
      (s.online || (localFirst.value && !!s.canConnect)) &&
      localStorage.getItem("lookup-bar:" + s.profile) !== "0";
    screenshotPerms.value = null;
    void refreshScreenshotPermissions();
    offline.value = localFirst.value ? !navigator.onLine : !s.online;
    rows.value = [];
    hydratedRowCache.clear();
    invalidateSearchDocsCache();
    lastScreenshotPermCheckAt = 0;
    preview.value = [];
    backups.value = [];
    recovery.value = "";
    restoreKey.value = "";
    message.value = "";
    error.value = "";
    mediaCacheNotice.value = "";
    pins.value = JSON.parse(localStorage.getItem("pin-" + s.profile) || "[]");
    generation++;
    syncing.value = false;
    lastSyncAt = 0;
    syncedFingerprints = {};
    pendingWriteSync = false;
    flushFollowUpSyncWaiters();
    assetFailures.value = {};
    nowTick.value = seconds();
    if (s.profile !== "local") {
      last.value = s.profile;
      localStorage.setItem(profileStorageKey, s.profile);
    }
    drawingGroups = undefined;
    const groups = preference("drawing-groups-v1").catch(() => null);
    const failureCache = preference("asset-failures-v1").catch(() => null);
    const [draftRows, cachedDomains, cachedOutbox, snapshot] = await Promise.all([
      call<[string, string][]>("task_drafts").catch(() => [] as [string, string][]),
      call<Record<string, DomainCacheEntry>>("domain_cache_all").catch(() => ({})),
      call<OutboxItem[]>("outbox_list").catch(() => [] as OutboxItem[]),
      invoke<ArrayBuffer>("workspace_snapshot", { profile: s.profile }),
    ]);
    taskCopies = new Map(draftRows || []);
    domainStore.hydrate(cachedDomains, cachedOutbox);
    rows.value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(snapshot));
    assetFailures.value = parsePersistedFailures(await failureCache);
    nowTick.value = seconds();
    try {
      const index = JSON.parse((await groups) || "null");
      if (Array.isArray(index?.groups) && Array.isArray(index.assignments)) drawingGroups = index;
    } catch { /* The live index will replace an unreadable cache. */ }
    error.value = "";
    if (!localFirst.value) {
      if (s.online) void sync("open");
    } else if (s.online || (rows.value.length === 0 && s.canConnect && navigator.onLine)) {
      void sync("open");
    } else if (s.canConnect && navigator.onLine) {
      scheduleAutoSync("open", 1500);
    }
    void refreshMediaStats();
    void updater.check(); void checkUi();
  } finally {
    busy.value = false;
  }
  void probeCloud().catch(fail);
  void automaticBackup();
  return account.value!;
}
async function syncBeforeLeave(timeoutMs = 8000) {
  const hasPending = pending.value.length > 0 || outboxItems.value.length > 0;
  if (!hasPending || !session.value || session.value.profile === "local" || !navigator.onLine) return;
  await Promise.race([
    sync("shutdown").catch(() => {}),
    new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
  ]);
}
async function lock() {
  const pendingLock: Promise<void>[] = []
  window.dispatchEvent(new CustomEvent("wao-file-before-lock", {
    detail: { waitUntil: (work: Promise<void>) => pendingLock.push(work) },
  }))
  await Promise.all(pendingLock)
  await syncBeforeLeave(5000);
  await draftQueue;
  await writes;
  if (failure.value || saving.value || busy.value)
    throw Error(failure.value || "请等待保存完成");
  const lockWorkspace = () => {
    generation++
    voiceSyncController.reset({ clearListeners: true });
    void directMediaController.onSessionLocked();
    return call("lock")
  }
  const labels = await call<string[]>("update_windows")
  await withSavedWindows(labels.filter(label => label.startsWith("quick-note-") || label.startsWith("drawing-")), lockWorkspace)
  clearAutoSyncTimer();
  voiceSyncController.reset({ clearListeners: true });
  await directMediaController.onSessionLocked();
  releaseQuickNote()
  updater.reset();
  communicationBadge.value = { count: 0 };
  session.value = undefined;
  lookupEnabled.value = false;
  syncActiveModule({ module: null, path: "" });
  taskCopies = new Map();
  drawingGroups = undefined;
  domainStore.reset();
  hydratedRowCache.clear();
  invalidateSearchDocsCache();
  lastScreenshotPermCheckAt = 0;
  clearNotifyWorkspace();
  connectBlockedUntil = 0;
  mediaCacheStats.value = { count: 0, totalBytes: 0, diskBytes: 0 };
  rows.value = [];
  if (answer) finishDecision(false);
  popup.value?.close?.();
  message.value = "";
  settings.value = false;
  expandedCopy.value = undefined;
  recovery.value = "";
  restoreKey.value = "";
  preview.value = [];
  backups.value = [];
  backupStatus.value = "";
  partner.value = "";
  cloudStatus.value = 0;
  error.value = "";
  syncing.value = false;
  lastSyncAt = 0;
  syncedFingerprints = {};
  pendingWriteSync = false;
  flushFollowUpSyncWaiters();
  assetFailures.value = {};
  nowTick.value = seconds();
}
async function pushTask(row: Row, check: () => void, liveConflictKeys?: Set<string>) {
  const taskFlight = taskEnvelope(row);
  await persist([{ ...row, taskFlight }]);
  check();
  const response = await fetch(
    "/api/tasks/" +
      encodeURIComponent(row.value.id) +
      "/operations/" +
      encodeURIComponent(taskFlight.operation),
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        accountId: account.value!.accountId,
        task: taskFlight.task,
      }),
    },
  );
  const result = await response.json();
  check();
  const live = rows.value.find((r) => r.key === row.key);
  if (!live) return;
  if ([400, 403, 404, 409, 422].includes(response.status)) {
    const isConflict = response.status === 409;
    if (isConflict) liveConflictKeys?.add(live.key);
    await persist([
      {
        ...live,
        taskFlight: undefined,
        blocked: isConflict ? "版本冲突" : "任务未获确认",
        refresh: true,
      },
    ]);
    if (!isConflict) {
      const title = live.value.title || "未命名任务";
      const reason = typeof result?.message === "string" && result.message ? `（${result.message}）` : "";
      toast(
        `任务「${title}」未能同步${reason}，本机修改已保留`,
        "ri-error-warning-line",
        {
          key: `sync-blocked:${live.value.id}`,
          action: {
            label: "查看详情",
            run: () => {
              void details();
            },
          },
        },
      );
    }
    return;
  }
  if (!response.ok || result.code !== 0)
    throw Error("任务未确认，将按原操作重试");
  await persist([taskSaved(live, result.data)]);
}
type SyncTrigger = "open" | "manual" | "online" | "write" | "conversion" | "focus" | "idle" | "backup" | "shutdown";
const AUTO_SYNC_DEBOUNCE_MS = 2500;
const AUTO_SYNC_CHECK_INTERVAL = 30_000;
const FOCUS_SYNC_COOLDOWN = 60;
const AUTO_SYNC_PULL_SECONDS = 180;
let lastSyncAt = 0;
let syncedFingerprints: Partial<Record<Kind, string>> = {};
let pendingWriteSync = false;
let followUpSyncWaiters: Array<() => void> = [];
let autoSyncTimer: ReturnType<typeof setTimeout> | undefined;

function flushFollowUpSyncWaiters() {
  if (!followUpSyncWaiters.length) return;
  const waiters = followUpSyncWaiters;
  followUpSyncWaiters = [];
  waiters.forEach((resolve) => resolve());
}

function clearAutoSyncTimer() {
  if (autoSyncTimer !== undefined) {
    clearTimeout(autoSyncTimer);
    autoSyncTimer = undefined;
  }
}

function hasSyncablePending() {
  const nowSec = seconds();
  const hasDirtyRow = pending.value.some(
    (r) =>
      !r.blocked &&
      !(r.deadline && r.deadline <= nowSec) &&
      !r.value.parent?.startsWith("local-") &&
      !r.value.folder?.startsWith("local-") &&
      !!r.value.title.trim(),
  );
  if (hasDirtyRow) return true;
  return outboxItems.value.some((item) => !item.lastError);
}

function scheduleAutoSync(trigger: SyncTrigger = "write", delayMs = AUTO_SYNC_DEBOUNCE_MS) {
  clearAutoSyncTimer();
  autoSyncTimer = setTimeout(() => {
    autoSyncTimer = undefined;
    if (
      !session.value ||
      session.value.profile === "local" ||
      !navigator.onLine ||
      failure.value ||
      updating.value ||
      busy.value
    ) {
      return;
    }
    void sync(trigger);
  }, delayMs);
}

async function sendDirectToServer(req: {
  method: string;
  url: string;
  body: unknown;
  headers?: Record<string, string>;
}) {
  const init: RequestInit = {
    method: req.method.toUpperCase(),
    headers: {
      ...(req.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(req.headers || {}),
    },
    ...(req.body !== undefined ? { body: JSON.stringify(req.body) } : {}),
  };
  const response = await fetch(req.url, init);
  const data = await response.json().catch(() => null);
  return { status: response.status, data };
}

const DOMAIN_SNAPSHOT_OPEN_TTL_SECS = 600;

async function refreshDomainSnapshots(
  check: () => void,
  options: { forceAll?: boolean } = {},
): Promise<number> {
  if (!isTauri()) return 0;
  const nowSec = seconds();
  const nowDate = new Date();
  const fromDate = new Date(nowDate.getTime() - 90 * 86400_000).toLocaleDateString("sv-SE");
  const toDate = new Date(nowDate.getTime() + 180 * 86400_000).toLocaleDateString("sv-SE");
  const rangeQuery = `from=${encodeURIComponent(fromDate)}&to=${encodeURIComponent(toDate)}`;
  const endpoints: Array<{ path: string; query?: string; cacheKey: string }> = [
    { path: "/api/kb-groups", cacheKey: "kb-groups" },
    { path: "/api/doc-templates", cacheKey: "doc-templates" },
    { path: "/api/favorites", cacheKey: "favorites" },
    { path: "/api/docs/note-tags", cacheKey: "note-tags" },
    { path: "/api/areas", cacheKey: "areas" },
    { path: "/api/members", cacheKey: "members" },
    { path: "/api/org", cacheKey: "org" },
    { path: "/api/task-labels", cacheKey: "task-labels" },
    { path: "/api/task-templates", cacheKey: "task-templates" },
    { path: "/api/drawings/groups", cacheKey: "drawings:groups" },
    { path: "/api/drawings/library", cacheKey: "drawings:library" },
    { path: "/api/calendar/agenda", query: rangeQuery, cacheKey: "calendar:agenda" },
    { path: "/api/calendar/holidays", query: rangeQuery, cacheKey: `calendar:holidays:${fromDate}:${toDate}` },
    { path: "/api/calendar/holidays/settings", cacheKey: "calendar:holiday-settings" },
    { path: "/api/calendar/important-dates", query: rangeQuery, cacheKey: "calendar:important-dates" },
    { path: "/api/vault", cacheKey: "vault:groups" },
    { path: "/api/files", cacheKey: "files:list" },
    { path: "/api/images", cacheKey: "images:list" },
    { path: "/api/reference-images", cacheKey: "reference-images:list" },
    { path: "/api/materials/files", cacheKey: "materials:files" },
    { path: "/api/materials/chat", cacheKey: "materials:chat" },
    { path: "/api/materials/recent", cacheKey: "materials:recent" },
  ];
  const queue = endpoints.filter((target) => {
    if (options.forceAll) return true;
    const updatedAt = domainStore.getUpdatedAt(target.cacheKey);
    return updatedAt === undefined || nowSec - updatedAt >= DOMAIN_SNAPSHOT_OPEN_TTL_SECS;
  });
  if (!queue.length) return 0;
  const pendingEntries: Array<{ key: string; payload: unknown; updatedAt: number }> = [];
  const worker = async () => {
    while (queue.length) {
      check();
      const target = queue.shift()!;
      const query = target.query || "";
      const url = query ? `${target.path}?${query}` : target.path;
      try {
        const res = await fetch(url);
        if (!res.ok) continue;
        const envelope = await res.json().catch(() => null);
        if (envelope?.code !== 0) continue;
        check();
        const responseData = envelope.data;
        if (target.path === "/api/drawings/groups") {
          const prev = domainStore.get("drawings:groups");
          if (JSON.stringify(prev ?? null) !== JSON.stringify(responseData ?? null)) {
            cacheDrawingGroups(responseData);
          }
        }
        if (
          (target.path === "/api/files" || target.path === "/api/images") &&
          !Array.isArray(responseData)
        ) {
          continue;
        }
        if (target.path === "/api/calendar/agenda") {
          if (!Array.isArray(responseData)) continue;
          const existing =
            domainStore.get<{ items: Array<{ entry: { start: string; end: string } }>; ranges?: Array<{ from: string; to: string }> }>("calendar:agenda") ||
            { items: [], ranges: [] };
          const kept = existing.items.filter(
            (item) => item.entry.end.slice(0, 10) < fromDate || item.entry.start.slice(0, 10) > toDate,
          );
          const mergedRanges = [
            ...(existing.ranges || []).filter((r) => !(r.from === fromDate && r.to === toDate)),
            { from: fromDate, to: toDate },
          ];
          pendingEntries.push({
            key: target.cacheKey,
            payload: {
              ...existing,
              items: [...kept, ...responseData],
              ranges: mergedRanges,
            },
            updatedAt: nowSec,
          });
          continue;
        }
        pendingEntries.push({
          key: target.cacheKey,
          payload: responseData,
          updatedAt: nowSec,
        });
      } catch {
        /* 单个扩展接口失败不中断整体同步 */
      }
    }
  };
  await Promise.all([worker(), worker()]);
  check();
  if (!pendingEntries.length) return 0;
  return domainStore.setManyIfChanged(pendingEntries);
}

async function retryOutboxItem(id: string) {
  if (!session.value || session.value.profile === "local" || !navigator.onLine) return;
  if (!(await ensureConnected(true))) return;
  await domainStore.retryOutbox(id, sendDirectToServer);
}

async function discardOutboxItem(id: string) {
  await domainStore.discardOutbox(id);
}

async function sync(trigger: SyncTrigger = "write") {
  if (updating.value || !session.value || session.value.profile === "local" || failure.value) return;
  if (!session.value.online) {
    if (!navigator.onLine || !(await ensureConnected(trigger === "manual"))) {
      if (trigger === "manual") message.value = "当前离线，未同步更改已保存在本机";
      return;
    }
  }
  if (syncing.value) {
    if (trigger === "write" || trigger === "conversion") pendingWriteSync = true;
    if (trigger === "conversion") {
      return new Promise<void>((resolve) => {
        followUpSyncWaiters.push(resolve);
      });
    }
    return;
  }
  if (trigger === "manual") {
    syncedFingerprints = {};
    const cleared = clearTransientFailures(assetFailures.value);
    if (Object.keys(cleared).length !== Object.keys(assetFailures.value).length) {
      assetFailures.value = cleared;
      void persistAssetFailures(cleared);
    }
  }
  if (trigger === "manual" || trigger === "open") {
    const retryDrawio = rows.value
      .filter((r) => r.value.kind === "drawing" && r.dirty && r.blocked === DRAWIO_SERVER_DROP_BLOCKED)
      .map((r) => ({ ...r, blocked: undefined }));
    if (retryDrawio.length) await store(retryDrawio);
  }
  syncing.value = true;
  const run = generation;
  const check = () => {
    if (run !== generation || failure.value) throw Error("同步暂停");
  };
  try {
    await writes;
    check();
    let replayedCount = 0;
    if (domainStore.outboxCount() > 0) {
      message.value = "提交本地更改";
      const replayedDocUpdates: Array<Record<string, unknown>> = [];
      const replayedDocMoves: Array<Record<string, unknown>> = [];
      const replayedTaskUpdates: Array<Record<string, unknown>> = [];
      const replayedKbDirMoves = new Set<string>();
      const summary = await domainStore.replay(async (req) => {
        const res = await sendDirectToServer(req);
        if (res.status >= 200 && res.status < 300) {
          const envelope = res.data as { code?: number; data?: Record<string, unknown> } | null;
          if (envelope?.code === 0) {
            const pathOnly = req.url.split("?")[0] || "";
            const method = req.method.toLowerCase();
            if (
              method === "post" &&
              /^\/api\/docs\/[^/]+\/move$/.test(pathOnly) &&
              envelope.data &&
              typeof envelope.data === "object" &&
              envelope.data.doc &&
              typeof (envelope.data.doc as Record<string, unknown>).id === "string"
            ) {
              replayedDocMoves.push(envelope.data);
            } else if (
              ((method === "patch" && /^\/api\/docs\/[^/]+$/.test(pathOnly)) ||
                (method === "put" && /^\/api\/docs\/notes\/[^/]+$/.test(pathOnly))) &&
              envelope.data &&
              typeof envelope.data === "object" &&
              typeof envelope.data.id === "string"
            ) {
              replayedDocUpdates.push(envelope.data);
            } else if (
              method === "put" &&
              /^\/api\/tasks\/[^/]+\/operations\/[^/]+$/.test(pathOnly) &&
              envelope.data &&
              typeof envelope.data === "object" &&
              typeof envelope.data.id === "string"
            ) {
              replayedTaskUpdates.push(envelope.data);
            } else if (method === "put") {
              const kbDirMatch = /^\/api\/kbs\/([^/]+)\/directory-parent$/.exec(pathOnly);
              if (kbDirMatch) {
                replayedKbDirMoves.add(decodeURIComponent(kbDirMatch[1]));
              }
            }
          }
        }
        return res;
      });
      check();
      replayedCount = summary.synced;
      const replayHost = {
        account: account.value,
        rows: rows.value,
        persist,
        online: online.value,
        offline: offline.value,
        domainStore,
        open,
        lock,
        preference,
        sync,
      };
      const aliasedLocalIds = Object.keys(summary.aliases);
      if (aliasedLocalIds.length) {
        const replacedLocalIds = new Set<string>();
        const replayedDocAliases: Record<string, string> = {};
        const replayedProjectAliases: Record<string, string> = {};
        const replayedKbAliases: Record<string, string> = {};
        const replayedFolderAliases: Record<string, string> = {};
        for (const [localId, remoteId] of Object.entries(summary.aliases)) {
          domainStore.rememberAlias(localId, remoteId);
          const created = summary.createdPayloads?.[localId];
          const existingLocal = rows.value.find((r) => r.value.id === localId);
          if (
            created?.domain === "docs" &&
            created.data &&
            typeof created.data === "object"
          ) {
            await upsertRemoteDocRow(
              replayHost,
              created.data as Record<string, unknown>,
              localId,
            );
            replacedLocalIds.add(localId);
            replayedDocAliases[localId] = remoteId;
          } else if (
            existingLocal &&
            (existingLocal.value.kind === "doc" || existingLocal.value.kind === "note")
          ) {
            replayedDocAliases[localId] = remoteId;
          } else if (
            created?.domain === "projects" ||
            existingLocal?.value.kind === "project"
          ) {
            replayedProjectAliases[localId] = remoteId;
          } else if (
            created?.domain === "kbs" ||
            existingLocal?.value.kind === "kb"
          ) {
            replayedKbAliases[localId] = remoteId;
          } else if (created?.domain === "knowledge") {
            replayedFolderAliases[localId] = remoteId;
          }
        }
        // Cascade local-* aliases to all referencing task/doc/kb rows BEFORE purging local rows.
        const cascadedRows = cascadeAliasesInRows(
          rows.value,
          summary.aliases,
          account.value?.accountId !== "local",
        );
        if (cascadedRows.length) await store(cascadedRows);
        const toPurge = rows.value
          .filter(
            (r) =>
              !r.dirty &&
              aliasedLocalIds.includes(r.value.id) &&
              !replacedLocalIds.has(r.value.id),
          )
          .map((r) => ({ ...r, purge: true }));
        if (toPurge.length) await store(toPurge);
        notifyIdAliases({
          docs: replayedDocAliases,
          projects: replayedProjectAliases,
          kbs: replayedKbAliases,
          folders: replayedFolderAliases,
        });
        syncedFingerprints = {};
      }
      if (replayedDocUpdates.length) {
        const replayedDocRevisions: Record<string, { rev: number; syncedFromRev?: number }> = {};
        for (const docPayload of replayedDocUpdates) {
          replayHost.rows = rows.value;
          const updatedRow = await upsertRemoteDocRow(
            replayHost,
            docPayload,
            undefined,
            { selfConverged: true },
          );
          if (updatedRow && !updatedRow.dirty) {
            const nextRev = Number(
              updatedRow.web?.rev || Number(updatedRow.value.version?.split(":")[0]) || 0,
            );
            if (Number.isSafeInteger(nextRev) && nextRev > 0) {
              replayedDocRevisions[updatedRow.value.id] = {
                rev: nextRev,
                ...(updatedRow.syncedFromRev !== undefined
                  ? { syncedFromRev: updatedRow.syncedFromRev }
                  : {}),
              };
            }
          }
        }
        if (Object.keys(replayedDocRevisions).length) {
          notifyDocRevisions(replayedDocRevisions);
        }
      }
      if (replayedTaskUpdates.length) {
        for (const taskPayload of replayedTaskUpdates) {
          replayHost.rows = rows.value;
          await upsertRemoteTaskRow(replayHost, taskPayload);
        }
      }
      if (replayedDocMoves.length) {
        const movedDocRevisions: Record<string, { rev: number; syncedFromRev?: number }> = {};
        for (const movePayload of replayedDocMoves) {
          replayHost.rows = rows.value;
          const { docRow } = await applyRemoteDocMove(replayHost, movePayload);
          if (docRow && !docRow.dirty) {
            const nextRev = Number(
              docRow.web?.rev || Number(docRow.value.version?.split(":")[0]) || 0,
            );
            if (Number.isSafeInteger(nextRev) && nextRev > 0) {
              movedDocRevisions[docRow.value.id] = {
                rev: nextRev,
                ...(docRow.syncedFromRev !== undefined
                  ? { syncedFromRev: docRow.syncedFromRev }
                  : {}),
              };
            }
          }
        }
        if (Object.keys(movedDocRevisions).length) {
          notifyDocRevisions(movedDocRevisions);
        }
      }
      if (replayedKbDirMoves.size) {
        const affectedDocs = rows.value
          .filter(
            (r) =>
              !r.dirty &&
              !r.deleted &&
              r.value.kind === "doc" &&
              r.value.parent &&
              replayedKbDirMoves.has(r.value.parent),
          )
          .map((r) => ({ ...r, refresh: true }));
        if (affectedDocs.length) await store(affectedDocs);
      }
      if (summary.synced > 0) syncedFingerprints = {};
    }
    const status = await call<{
      protocol: number;
      partner?: string;
      fingerprints?: Partial<Record<Kind, string>>;
    }>("sync/status");
    check();
    partner.value = status.partner || "";
    offline.value = false;
    if (status.protocol !== 1) throw Error("需要匹配版本的 WAO 服务");
    const updated = new Set<Kind>();
    for (const kind of [
      "kb",
      "project",
      "note",
      "doc",
      "task",
      "drawing",
    ] as Kind[]) {
      if (kind === "drawing") void downloadAssets(run);
      const pendingKeys = pending.value
        .filter((r) => r.value.kind === kind)
        .map((r) => r.key);
      const remoteFp = status.fingerprints?.[kind];
      const needsLocalRefresh = rows.value.some(
        (r) =>
          r.value.kind === kind &&
          (r.refresh ||
            (!r.web && ["task", "kb", "project", "note"].includes(kind)) ||
            (r.deadline > 0 &&
              r.base &&
              !r.blocked &&
              r.deadline < seconds() + 6 * 86400)),
      );
      if (
        pendingKeys.length === 0 &&
        !needsLocalRefresh &&
        remoteFp &&
        syncedFingerprints[kind] === remoteFp
      ) {
        continue;
      }
      message.value = "同步" + labels[kind];
      let pushedKind = false;
      const drawingLocalIds: Record<string, string[]> = {};
      const docLocalIds: Record<string, string[]> = {};
      const liveConflictKeys = new Set<string>();
      for (const key of pendingKeys) {
        check();
        let r = rows.value.find((r) => r.key === key);
        if (
          !r ||
          r.blocked ||
          (r.deadline && r.deadline <= seconds()) ||
          r.value.parent?.startsWith("local-") ||
          r.value.folder?.startsWith("local-") ||
          !r.value.title.trim()
        )
          continue;
        pushedKind = true;
        if (!r.flight && !r.deleted && (kind === "note" || kind === "doc")) {
          for (const file of r.files.filter((f) => !f.path)) {
            const path = await call<string>("send_asset", {
              key,
              hash: file.hash,
            });
            check();
            const item = rows.value.find((x) => x.key === key);
            if (!item || item.deleted) break;
            const name = file.name.replace(/[\[\]<>]/g, "_");
            const body =
              (item.value.body || "") + "\n\n[" + name + "](" + path + ")";
            const rich = clone(item.value.rich || null);
            if (rich) {
              const doc = rich.document as { content?: object[] } | null;
              if (doc)
                doc.content = [
                  ...(doc.content || []),
                  {
                    type: "paragraph",
                    content: [
                      {
                        type: "text",
                        text: name,
                        marks: [{ type: "link", attrs: { href: path } }],
                      },
                    ],
                  },
                ];
              rich.markdown = body;
            }
            await store([
              {
                ...item,
                value: { ...item.value, body, rich },
                files: item.files.map((f) =>
                  f.hash === file.hash ? { ...f, path } : f,
                ),
              },
            ]);
            check();
          }
          r = rows.value.find((x) => x.key === key);
          if (!r) continue;
        }
        if (r.deadline && r.deadline <= seconds()) continue;
        if (kind === "task" && (r.taskFlight || r.web?.localOperation)) {
          await pushTask(r, check, liveConflictKeys);
          continue;
        }
        const flight = outgoing(r);
        await store([{ ...r, flight }]);
        check();
        const [result] = await call<Receipt[]>("sync/push", {
          changes: [flight],
        });
        check();
        const live = rows.value.find((r) => r.key === key);
        if (!live) continue;
        if (result.error) {
          const blocked =
            result.error === "conflict"
              ? "版本冲突"
              : result.error === "missing"
                ? "资源不可用"
                : "请检查内容后重试";
          if (result.error === "conflict") liveConflictKeys.add(live.key);
          await store([{ ...live, blocked, flight: undefined }]);
        } else {
          const ackedRows = acknowledge(rows.value, live, result);
          await store(ackedRows);
          const ackedSelf = ackedRows[0];
          if (ackedSelf?.blocked === DRAWIO_SERVER_DROP_BLOCKED) {
            const title = ackedSelf.value.title || "未命名草图";
            toast(
              `云端服务尚未升级支持 Draw.io 更新，画板「${title}」已保留在本机，请先下载备份或稍后重试同步`,
              "ri-error-warning-line",
              { key: `sync-blocked:${ackedSelf.value.id}` },
            );
          } else if (ackedSelf?.dirty && !ackedSelf.blocked) {
            pendingWriteSync = true;
          }
          if (live.value.id.startsWith("local-") && result.id && result.id !== live.value.id) {
            domainStore.rememberAlias(live.value.id, result.id);
            if (live.value.kind === "doc" || live.value.kind === "note") {
              notifyIdAliases({ docs: { [live.value.id]: result.id } });
              (docLocalIds[result.id] ??= []).push(live.value.id);
            } else if (live.value.kind === "project") {
              notifyIdAliases({ projects: { [live.value.id]: result.id } });
            } else if (live.value.kind === "kb") {
              notifyIdAliases({ kbs: { [live.value.id]: result.id } });
            } else if (live.value.kind === "drawing") {
              notifyIdAliases({ drawings: { [live.value.id]: result.id } });
              (drawingLocalIds[result.id] ??= []).push(live.value.id);
            }
          }
        }
      }
      if (pushedKind) {
        delete syncedFingerprints[kind];
      }
      const seen: Record<string, string> = {};
      for (;;) {
        check();
        const existing = rows.value.filter(
          (r) => r.value.kind === kind && (r.base || needsConflictPull(r)),
        );
        const known = Object.fromEntries(
          existing.map((r) => [
            r.value.id,
            needsConflictPull(r) || r.refresh || (!r.web && ["task", "kb", "project", "note"].includes(kind))
              ? ""
              : (r.conflict?.version ?? r.base?.version ?? ""),
          ]),
        );
        const page = await call<Page>(
          existing.length ? "sync/pull" : "sync/bootstrap",
          { kind, known: { ...known, ...seen } },
        );
        check();
        const prevByKey = new Map(rows.value.map((r) => [r.key, r]));
        const changes = reconcile(rows.value, kind, page);
        if (page.items.length || page.removed.length) updated.add(kind);
        for (const item of page.items) seen[item.id] = item.version!;
        if (!page.more) {
          const changed = new Set(changes.map((r) => r.key));
          for (const r of rows.value)
            if (
              r.value.kind === kind &&
              r.deadline > 0 &&
              r.base &&
              Object.hasOwn(known, r.value.id) &&
              !changed.has(r.key) &&
              !r.blocked &&
              r.deadline < seconds() + 6 * 86400
            )
              changes.push({ ...r, deadline: seconds() + 604800 });
        }
        await store(changes);
        check();
        for (const changedRow of changes) {
          const prevRow = prevByKey.get(changedRow.key);
          if (
            kind === "task" &&
            prevRow &&
            needsConflictPull(prevRow) &&
            changedRow.dirty &&
            !changedRow.blocked
          ) {
            pendingWriteSync = true;
          }
          if (
            (changedRow.copies?.length ?? 0) > (prevRow?.copies?.length ?? 0) &&
            (liveConflictKeys.has(changedRow.key) || !prevRow?.blocked)
          ) {
            const label = labels[changedRow.value.kind] || "内容";
            const title = changedRow.value.title || `未命名${label}`;
            toast(
              `${label}「${title}」存在版本冲突，已保留本机修改副本，请点击核对`,
              "ri-error-warning-line",
              {
                key: `sync-conflict:${changedRow.value.id}`,
                action: {
                  label: "查看副本",
                  run: () => {
                    void details();
                  },
                },
              },
            );
          }
        }
        if (kind === "doc" || kind === "note") {
          const docRevisions: Record<string, { rev: number; syncedFromRev?: number }> = {};
          for (const changedRow of changes) {
            const nextRev = Number(
              changedRow.web?.rev || Number(changedRow.value.version?.split(":")[0]) || 0,
            );
            if (
              (changedRow.value.kind === "doc" || changedRow.value.kind === "note") &&
              !changedRow.dirty &&
              !changedRow.purge &&
              Number.isSafeInteger(nextRev) &&
              nextRev > 0
            ) {
              const revPayload = {
                rev: nextRev,
                ...(changedRow.syncedFromRev !== undefined
                  ? { syncedFromRev: changedRow.syncedFromRev }
                  : {}),
              };
              docRevisions[changedRow.value.id] = revPayload;
              for (const localId of docLocalIds[changedRow.value.id] ?? []) {
                docRevisions[localId] = revPayload;
              }
            }
          }
          if (Object.keys(docRevisions).length) {
            notifyDocRevisions(docRevisions);
          }
        }
        if (kind === "drawing") {
          const drawingRevisions: Record<string, { revision: number; syncedFromRevision?: number }> = {};
          for (const changedRow of changes) {
            if (
              changedRow.value.kind === "drawing" &&
              !changedRow.dirty &&
              !changedRow.purge &&
              Number.isSafeInteger(changedRow.web?.revision) &&
              changedRow.web!.revision > 0
            ) {
              const revisionPayload = {
                revision: changedRow.web!.revision,
                ...(changedRow.syncedFromRevision !== undefined
                  ? { syncedFromRevision: changedRow.syncedFromRevision }
                  : {}),
              };
              drawingRevisions[changedRow.value.id] = revisionPayload;
              const knownLocalIds = new Set([
                ...(drawingLocalIds[changedRow.value.id] ?? []),
                ...domainStore.aliasesFor(changedRow.value.id),
              ]);
              for (const localId of knownLocalIds) {
                drawingRevisions[localId] = revisionPayload;
              }
            }
          }
          if (Object.keys(drawingRevisions).length) {
            notifyDrawingRevisions(drawingRevisions);
          }
        }
        if (page.removed.length) notifyWorkspace([kind]);
        message.value =
          labels[kind] + " · " + Object.keys(seen).length + " / " + page.total;
        if (!page.more) {
          if (updated.delete(kind)) notifyWorkspace([kind]);
          const hasRefresh = rows.value.some(
            (r) => r.value.kind === kind && r.refresh,
          );
          if (!pushedKind && remoteFp && !hasRefresh) {
            syncedFingerprints[kind] = remoteFp;
          }
          break;
        }
      }
    }

    if (trigger === "manual" || trigger === "open" || replayedCount > 0) {
      message.value = "刷新本地快照";
      const domainChanged = await refreshDomainSnapshots(check, {
        forceAll: trigger === "manual",
      });
      if (domainChanged > 0 || replayedCount > 0) {
        notifyWorkspace(["kb", "doc", "note", "project", "task", "drawing"]);
      }
    }
    lastSyncAt = seconds();
    nowTick.value = lastSyncAt;
    message.value = "上次同步 " + new Date().toLocaleTimeString();
    if (settings.value) void refreshMediaStats();
  } catch (e) {
    if (run === generation) {
      offline.value =
        !navigator.onLine ||
        /error sending request|网络不可用|连接失败/.test(String(e));
      message.value = "同步异常 · " + message.value + " · " + String(e);
    }
  } finally {
    if (run === generation) {
      syncing.value = false;
      if (pendingWriteSync) {
        pendingWriteSync = false;
        const waiters = followUpSyncWaiters;
        followUpSyncWaiters = [];
        if (!offline.value && !failure.value && !updating.value && session.value && session.value.profile !== "local") {
          void sync("write").finally(() => waiters.forEach((resolve) => resolve()));
        } else {
          waiters.forEach((resolve) => resolve());
        }
      } else {
        flushFollowUpSyncWaiters();
      }
    }
  }
}
const NOTIFY_COALESCE_MS = 120;
const pendingNotifyKinds = new Set<Kind>();
let notifyTimer: ReturnType<typeof setTimeout> | undefined;

function clearNotifyWorkspace() {
  if (notifyTimer !== undefined) {
    clearTimeout(notifyTimer);
    notifyTimer = undefined;
  }
  pendingNotifyKinds.clear();
}

function notifyWorkspace(kinds: Kind[]) {
  for (const kind of kinds) pendingNotifyKinds.add(kind);
  if (notifyTimer !== undefined) return;
  notifyTimer = setTimeout(() => {
    notifyTimer = undefined;
    if (!pendingNotifyKinds.size) return;
    const batch = [...pendingNotifyKinds];
    pendingNotifyKinds.clear();
    window.dispatchEvent(new CustomEvent("wao-data-changed", { detail: batch }));
  }, NOTIFY_COALESCE_MS);
}
function notifyIdAliases(aliases: {
  docs?: Record<string, string>;
  projects?: Record<string, string>;
  kbs?: Record<string, string>;
  folders?: Record<string, string>;
  drawings?: Record<string, string>;
}) {
  if (
    !Object.keys(aliases.docs || {}).length &&
    !Object.keys(aliases.projects || {}).length &&
    !Object.keys(aliases.kbs || {}).length &&
    !Object.keys(aliases.folders || {}).length &&
    !Object.keys(aliases.drawings || {}).length
  ) {
    return;
  }
  window.dispatchEvent(new CustomEvent("wao-id-aliases", { detail: aliases }));
}
function notifyDocRevisions(revisions: Record<string, { rev: number; syncedFromRev?: number }>) {
  if (!Object.keys(revisions).length) return;
  window.dispatchEvent(new CustomEvent("wao-doc-revisions", { detail: revisions }));
}
function notifyDrawingRevisions(revisions: Record<string, { revision: number; syncedFromRevision?: number }>) {
  if (!Object.keys(revisions).length) return;
  window.dispatchEvent(new CustomEvent("wao-drawing-revisions", { detail: revisions }));
}
let downloading = -1;
const nowTick = ref(seconds());
const assetFailures = ref<AssetFailureMap>({});
const assetPlan = computed(() =>
  planAttachments(rows.value, pins.value, assetFailures.value, nowTick.value),
);
const assetPending = computed(
  () => assetPlan.value.due.length + assetPlan.value.retrying.length,
);
const assetFailedItems = computed(() => assetPlan.value.failed);
const pins = ref<string[]>([]),
  startup = ref(false);
function persistAssetFailures(map: AssetFailureMap) {
  if (!session.value?.online) return Promise.resolve();
  return preference("asset-failures-v1", serializePersistedFailures(map)).catch(() => {});
}
function retryAsset(path?: string) {
  if (!session.value?.online) return;
  const next: AssetFailureMap = {};
  for (const [key, value] of Object.entries(assetFailures.value)) {
    if (path ? key !== path : value.ignored) {
      next[key] = value;
    }
  }
  assetFailures.value = next;
  nowTick.value = seconds();
  void persistAssetFailures(next);
  void downloadAssets(generation);
}
function ignoreAsset(path: string) {
  const prev = assetFailures.value[path];
  const next: AssetFailureMap = {
    ...assetFailures.value,
    [path]: {
      attempts: prev?.attempts || 1,
      permanent: true,
      reason: prev?.reason || "已忽略",
      lastErrorAt: prev?.lastErrorAt || seconds(),
      nextRetryAt: 0,
      ignored: true,
    },
  };
  assetFailures.value = next;
  nowTick.value = seconds();
  void persistAssetFailures(next);
}
function restoreIgnoredAssets() {
  const next: AssetFailureMap = {};
  for (const [key, value] of Object.entries(assetFailures.value)) {
    if (!value.ignored) {
      next[key] = value;
    }
  }
  assetFailures.value = next;
  nowTick.value = seconds();
  void persistAssetFailures(next);
  void downloadAssets(generation);
}
async function downloadAssets(run: number) {
  if (downloading === run || run !== generation || offline.value) return;
  downloading = run;
  try {
    const plan = planAttachments(rows.value, pins.value, assetFailures.value, seconds());
    const pruned = pruneAssetFailures(assetFailures.value, plan.allPaths);
    if (Object.keys(pruned).length !== Object.keys(assetFailures.value).length) {
      assetFailures.value = pruned;
      void persistAssetFailures(pruned);
    }
    const queue = [...plan.due];
    if (!queue.length) return;
    const worker = async () => {
      while (
        run === generation &&
        queue.length &&
        !offline.value &&
        !failure.value
      ) {
        const [path, keys] = queue.pop()!;
        const targets = () =>
          rows.value.filter(
            (r) =>
              keys.includes(r.key) &&
              !r.deleted &&
              (!r.deadline || r.deadline > seconds()) &&
              references(r).includes(path),
          );
        try {
          const first = targets()[0];
          if (first) {
            const hash = await call<string>("fetch_asset", {
              key: first.key,
              path,
            });
            if (run !== generation) return;
            await persist(
              targets().map((r) => ({
                ...r,
                files: [...r.files, { name: path.split("/")[3], hash, path }],
              })),
            );
          }
          if (run === generation && assetFailures.value[path]) {
            const next = { ...assetFailures.value };
            delete next[path];
            assetFailures.value = next;
            void persistAssetFailures(next);
          }
        } catch (err) {
          if (run === generation) {
            const next = recordAssetFailure(assetFailures.value, path, err, seconds());
            assetFailures.value = next;
            nowTick.value = seconds();
            void persistAssetFailures(next);
          }
        }
      }
    };
    await Promise.all([worker(), worker()]);
  } finally {
    if (downloading === run) downloading = -1;
    nowTick.value = seconds();
  }
}
type Backup = {
  created: string;
  digest: string;
  size: number;
  chunked: boolean | number;
};
const partner = ref(""),
  cloudStatus = ref(0);
async function probeCloud() {
  const run = generation;
  if (!session.value?.lastBackup) return;
  const result = await call<number>("cloud_status");
  if (run === generation) cloudStatus.value = result;
}
async function backup(manual = true) {
  let s = session.value;
  if (!s || updating.value || busy.value || failure.value) return;
  if (manual && !s.online && s.canConnect && navigator.onLine) {
    await ensureConnected(true);
    s = session.value;
    if (!s) return;
  }
  if (
    manual &&
    s.online &&
    !s.serverEnabled &&
    !(await ask(
      "将当前账号的加密快照上传到 WAO 服务器，并启用每日服务器备份。请确认已单独保存恢复密钥。",
    ))
  )
    return;
  if (s !== session.value || busy.value) return;
  if (manual && localFirst.value && (pending.value.length > 0 || outboxItems.value.length > 0) && navigator.onLine) {
    await sync("backup").catch(() => {});
    s = session.value;
    if (!s || busy.value) return;
  }
  const cloud =
    !!s.folder && (manual || seconds() - Number(s.lastBackup || 0) >= 86400);
  const server =
    s.online &&
    (manual ||
      (s.serverEnabled === "1" &&
        seconds() - Number(s.lastServer || 0) >= 86400));
  if (!cloud && !server) {
    if (manual)
      backupStatus.value = "请联网登录以备份到服务器，或选择备份文件夹";
    return;
  }
  busy.value = true;
  try {
    await writes;
    if (failure.value) return;
    backupStatus.value = "正在创建加密备份";
    if (cloud) cloudStatus.value = 0;
    backupStatus.value = await call<string>("backup", { cloud, server, manual });
    session.value = await call<Session>("info");
    await probeCloud();
  } catch (e) {
    backupStatus.value = String(e);
  } finally {
    busy.value = false;
  }
}
async function automaticBackup() {
  await backup(false);
}
async function restore(backup?: Backup) {
  busy.value = true;
  try {
    preview.value = [];
    preview.value = await call<Row[]>("preview", {
      password: restoreKey.value,
      ...backup,
    });
    restoreKey.value = "";
    backupStatus.value =
      "已读取 " + preview.value.length + " 条个人内容，共享资料需联网复核";
  } catch (e) {
    fail(e);
  } finally {
    busy.value = false;
  }
}
async function recover(row: Row) {
  const run = generation;
  try {
    const copy = create(row.value.kind);
    copy.value = {
      ...row.value,
      id: copy.value.id,
      version: undefined,
      title: row.value.title.slice(0, 120) + " · 恢复",
    };
    copy.files = await call<Row["files"]>("recover", { key: row.key });
    if (run !== generation) return;
    await store([copy]);
  } catch (e) {
    fail(e);
  }
}
async function openQuickNote(): Promise<boolean> {
  if (windows || !session.value || !props.serveQuickNote) return false
  if (updating.value || openingNote) return true
  openingNote = true
  try {
    if (!quickNote) {
      const token = crypto.randomUUID()
      quickNote = { token, close: props.serveQuickNote(token) }
    }
    await call("quick_note", { token: quickNote.token })
    return true
  } catch (cause) {
    // A UI-only update can reach an older host before its native upgrade.
    const reason = cause instanceof Error ? cause.message : String(cause)
    if (reason !== "未知操作") {
      error.value = reason
      return true
    }
    releaseQuickNote()
    return false
  } finally { openingNote = false }
}
if (!windows && typeof window !== "undefined") {
  (window as Window & { waoOpenQuickNote?: () => Promise<boolean> }).waoOpenQuickNote = openQuickNote;
}
function syncQuickConfigToNative() {
  if (!isTauri()) return;
  const quickItems = readQuickOpenShortcutConfig();
  const allKeys = readShortcuts();
  const inApp = readInAppShortcutConfig();
  const items = {
    ...quickItems,
    home: { shortcut: homeIndex >= 0 ? (allKeys[homeIndex] ?? "") : "", floating: false },
    reading: { shortcut: readingIndex >= 0 ? (allKeys[readingIndex] ?? "") : "", floating: false },
    weread_boss_hide: {
      shortcut: wereadBossHideIndex >= 0 ? (allKeys[wereadBossHideIndex] ?? "") : "",
      floating: false,
    },
  };
  void invoke("workspace", {
    action: "quick_shortcut_config",
    profile: "",
    args: { items, inApp },
  }).catch(() => {});
}

function currentMainRouteForToggle(): { module: string | null; path: string } {
  const livePath =
    typeof window !== "undefined" && typeof window.location?.pathname === "string"
      ? window.location.pathname
      : "";
  if (activeMainRoute.module) {
    return {
      module: activeMainRoute.module,
      path: activeMainRoute.path || livePath,
    };
  }
  if (livePath && livePath !== "/") {
    return { module: null, path: livePath };
  }
  return { module: null, path: activeMainRoute.path };
}

function syncSettingsDialogOpenState(): boolean {
  const isOpen = Boolean(settings.value && popup.value?.open);
  if (settings.value && !isOpen) {
    settings.value = false;
  }
  return isOpen;
}

function closeSettingsDialogIfIdle() {
  if (!settings.value || busy.value) return;
  if (popup.value?.open) {
    popup.value.close();
  } else {
    settings.value = false;
  }
}

async function quick(kind: string, options?: { fromGlobalShortcut?: boolean }) {
  const fromGlobalShortcut = options?.fromGlobalShortcut === true;
  if (fromGlobalShortcut && (isShortcutRecordingPaused() || recordingShortcutId.value !== null)) {
    return;
  }
  // Read receipts arrive from the separate chat process, including on scroll.
  // Refresh unread badges without activating the workspace or changing Spaces.
  if (kind === "chat-receipt-confirmed") {
    if (session.value) window.dispatchEvent(new CustomEvent("wao-local-quick", { detail: kind }));
    return;
  }
  if (kind === "orca-needs-you") {
    if (windows || !isTauri()) return;
    // Never activate or focus the WAO main window; 0 items or offline shows a non-activating tip HUD.
    void invoke("workspace", { action: "orca_needs_you_trigger", profile: "", args: {} }).catch(() => {});
    return;
  }
  if (kind === "weread_boss_hide") {
    if (windows || !isTauri() || updating.value) return;
    // Instantaneous boss-key hide/restore of the companion WeRead window without activating WAO main window.
    void wereadReaderBridge.toggleBossHide().catch(() => {});
    return;
  }
  if (kind === "global-search") {
    if (updating.value) return;
    const w = getCurrentWindow();
    await w.show();
    await w.unminimize();
    await w.setFocus();
    if (updating.value || !session.value) return;
    closeSettingsDialogIfIdle();
    try {
      const openEvt = new CustomEvent("wao-open-global-search", { cancelable: true });
      const handledByCustomListener = !window.dispatchEvent(openEvt);
      window.dispatchEvent(
        new CustomEvent("wao-local-quick", { detail: { kind: "global-search" } }),
      );
      if (!handledByCustomListener && typeof KeyboardEvent !== "undefined") {
        const searchAlreadyOpen =
          typeof document !== "undefined" &&
          Boolean(document.querySelector('[aria-label="搜索功能与内容"], .search-bar input'));
        if (!searchAlreadyOpen) {
          window.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "k",
              code: "KeyK",
              metaKey: !windows,
              ctrlKey: windows,
              bubbles: true,
              cancelable: true,
            }),
          );
        }
      }
    } catch {
      /* 静默降级：未挂载前端监听时不抛错 */
    }
    return;
  }
  if (kind === "daily-review") {
    if (updating.value) return;
    const w = getCurrentWindow();
    await w.show();
    await w.unminimize();
    await w.setFocus();
    if (updating.value || !session.value) return;
    closeSettingsDialogIfIdle();
    try {
      window.dispatchEvent(
        new CustomEvent("wao-open-daily-review", {
          detail: { route: "/workday-rhythm", section: "today-review" },
        }),
      );
      window.dispatchEvent(
        new CustomEvent("wao-local-quick", {
          detail: { kind: "daily-review", route: "/workday-rhythm", floating: false },
        }),
      );
    } catch {
      /* 静默降级：未挂载前端监听时不抛错 */
    }
    return;
  }
  if (kind === "auto-evolve") {
    if (updating.value) return;
    const w = getCurrentWindow();
    await w.show();
    await w.unminimize();
    await w.setFocus();
    if (updating.value || !session.value) return;
    closeSettingsDialogIfIdle();
    try {
      window.dispatchEvent(new CustomEvent("wao-open-auto-evolve"));
      window.dispatchEvent(
        new CustomEvent("wao-local-quick", {
          detail: { kind: "auto-evolve" },
        }),
      );
    } catch {
      /* 静默降级：未挂载前端监听时不抛错 */
    }
    return;
  }
  if (kind === "voice-recordings") {
    if (updating.value) return;
    if (!session.value) {
      const w = getCurrentWindow();
      await w.show();
      await w.unminimize();
      await w.setFocus();
      return;
    }
    const w = getCurrentWindow();
    await w.show();
    await w.unminimize();
    await w.setFocus();
    if (updating.value || !session.value) return;
    closeSettingsDialogIfIdle();
    window.dispatchEvent(new CustomEvent("wao-open-voice-recordings"));
    return;
  }
  if (kind === "tray-update-restart") {
    if (updating.value) return;
    const w = getCurrentWindow();
    await w.show();
    await w.unminimize();
    await w.setFocus();
    if (updating.value || !session.value) return;
    if (updater.state.phase !== "ready" && updater.state.phase !== "available") {
      await updater.check(true);
    }
    if (updater.state.phase === "ready" || updater.state.phase === "available") {
      void updater.restart();
    } else {
      settings.value = true;
    }
    return;
  }
  if (kind.startsWith("file-")) {
    window.dispatchEvent(new CustomEvent("wao-file-open", { detail: kind.slice(5) }))
    return
  }
  if (kind === "togglePins" || kind === "recoverPins") {
    try { await invoke("screenshot_manage", { action: kind }); }
    catch (e) { error.value = String(e); }
    return;
  }
  if (kind === "screenshot" || kind.startsWith("shot-")) {
    try {
      const mode = kind.slice(5);
      if (mode === "active" || mode === "last" || mode === "history" || mode === "size" ||
          mode === "ocr" || mode === "scroll" || mode === "gif") {
        await startDesktopScreenshot({ target: "free", mode });
      } else await startDesktopScreenshot({ target: "free", delayMs: kind === "shot-delay" ? 3000 : 0 });
    } catch (e) {
      error.value = String(e).replace(/^SCREEN_PERMISSION_REQUIRED:/, "");
    }
    return;
  }
  if (kind === "pinClipboard") {
    try {
      await pinDesktopClipboard();
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e);
    }
    return;
  }

  // Align tray "communication" with the chat floating preference.
  if (kind === "communication") {
    const chatFloating = readQuickOpenFloating("toggle-chat");
    if (updating.value) return;
    if (!session.value) {
      const w = getCurrentWindow();
      await w.show();
      await w.unminimize();
      await w.setFocus();
      return;
    }
    if (chatFloating && session.value.profile !== "local") {
      try {
        if (!session.value.online) await ensureConnected(true);
        await call("open_communication", { toggle: false, floating: true });
      } catch (cause) {
        error.value = String(cause);
      }
      return;
    }
    const w = getCurrentWindow();
    await w.show();
    await w.unminimize();
    await w.setFocus();
    closeSettingsDialogIfIdle();
    window.dispatchEvent(new CustomEvent("wao-local-quick", { detail: { kind: "toggle-chat", floating: false } }));
    return;
  }

  // Handle desktop-shortcuts-v2 main-window global shortcuts: home (/) and reading (/reading).
  if (kind === "home" || kind === "reading") {
    if (updating.value) return;
    if (fromGlobalShortcut) {
      if (inFlightQuickToggles.has(kind)) return;
      inFlightQuickToggles.add(kind);
      if (typeof window !== "undefined") {
        (window as Window & { __WAO_LAST_GLOBAL_SHORTCUT_AT__?: number }).__WAO_LAST_GLOBAL_SHORTCUT_AT__ = Date.now();
      }
    }
    const targetRoute = kind === "home" ? "/" : "/reading";
    const targetModule = kind === "home" ? "home" : "knowledge";
    try {
      if (!session.value) {
        const w = getCurrentWindow();
        await w.show();
        await w.unminimize();
        await w.setFocus();
        return;
      }
      if (!windows && isTauri() && fromGlobalShortcut) {
        const mainRoute = currentMainRouteForToggle();
        const decision = await invoke<{ action?: string }>("workspace", {
          action: "quick_main_toggle",
          profile: "",
          args: {
            kind,
            toggle: true,
            settingsOpen: syncSettingsDialogOpenState(),
            activeModule: mainRoute.module,
            activePath: mainRoute.path,
          },
        }).catch(() => null);
        if (decision?.action === "hidden" || decision?.action === "ignore") {
          return;
        }
        if (decision?.action === "show") {
          closeSettingsDialogIfIdle();
          syncActiveModule({ module: targetModule, path: targetRoute });
          window.dispatchEvent(
            new CustomEvent("wao-local-quick", {
              detail: { kind, route: targetRoute, floating: false },
            }),
          );
          return;
        }
      }
      const w = getCurrentWindow();
      await w.show();
      await w.unminimize();
      await w.setFocus();
      closeSettingsDialogIfIdle();
      syncActiveModule({ module: targetModule, path: targetRoute });
      window.dispatchEvent(
        new CustomEvent("wao-local-quick", {
          detail: { kind, route: targetRoute, floating: false },
        }),
      );
      return;
    } finally {
      if (fromGlobalShortcut) inFlightQuickToggles.delete(kind);
    }
  }

  // Handle the 7 configurable quick-open modules with dual-mode (floating vs main window) dispatch.
  if (isQuickOpenShortcutId(kind)) {
    const floating = readQuickOpenFloating(kind);
    if (updating.value) return;
    if (fromGlobalShortcut) {
      if (inFlightQuickToggles.has(kind)) return;
      inFlightQuickToggles.add(kind);
      if (typeof window !== "undefined") {
        (window as Window & { __WAO_LAST_GLOBAL_SHORTCUT_AT__?: number }).__WAO_LAST_GLOBAL_SHORTCUT_AT__ = Date.now();
      }
    }
    try {
      if (!session.value) {
        // Strictly preserve workspace lock/unlock security: never open floating vault/modules while locked.
        if (!floating || kind === "vault") {
          const w = getCurrentWindow();
          await w.show();
          await w.unminimize();
          await w.setFocus();
        }
        return;
      }

      // On macOS, arbitrate toggle-chat against both main window (/communication)
      // and detached chat window before falling into the configured floating branch.
      if (kind === "toggle-chat" && !windows && isTauri() && fromGlobalShortcut) {
        const mainRoute = currentMainRouteForToggle();
        const decision = await invoke<{ action?: string; floating?: boolean }>("workspace", {
          action: "quick_main_toggle",
          profile: "",
          args: {
            kind,
            toggle: true,
            floating,
            canConnectDetached:
              session.value.profile !== "local" &&
              (session.value.online || !!session.value.canConnect),
            settingsOpen: syncSettingsDialogOpenState(),
            activeModule: mainRoute.module,
            activePath: mainRoute.path,
          },
        }).catch(() => null);
        if (
          decision?.action === "hidden" ||
          decision?.action === "ignore" ||
          decision?.action === "detached_shown"
        ) {
          return;
        }
        if (decision?.action === "open_detached") {
          if (session.value.profile !== "local") {
            try {
              if (!session.value.online) await ensureConnected(true);
              await call("open_communication", {
                toggle: true,
                floating: typeof decision.floating === "boolean" ? decision.floating : floating,
              });
            } catch (cause) {
              error.value = String(cause);
            }
          }
          return;
        }
        if (decision?.action === "show") {
          closeSettingsDialogIfIdle();
          const targetDef = getQuickOpenDefinition(kind);
          syncActiveModule({ module: targetDef.tabKey, path: targetDef.route });
          window.dispatchEvent(
            new CustomEvent("wao-local-quick", { detail: { kind, floating: false, jumpLatest: true } }),
          );
          return;
        }
      }

      if (floating) {
        if (kind === "note") {
          if (await openQuickNote()) return;
        } else if (kind === "lookup") {
          if (!windows) {
            try {
              if (!session.value.online && session.value.canConnect) await ensureConnected(true);
              await call("lookup", { toggle: fromGlobalShortcut });
            } catch (e) {
              error.value = e instanceof Error ? e.message : String(e);
            }
            return;
          }
        } else if (kind === "toggle-chat") {
          if (session.value.profile !== "local") {
            try {
              if (!session.value.online) await ensureConnected(true);
              await call("open_communication", { toggle: true, floating: true });
            } catch (cause) {
              error.value = String(cause);
            }
            return;
          }
        } else if (kind === "drawing" || kind === "todo" || kind === "calendar" || kind === "vault") {
          if (!windows) {
            window.dispatchEvent(new CustomEvent("wao-local-quick", { detail: { kind, floating: true } }));
            return;
          }
        }
      }

      // Main-window dispatch (floating: false, or fallback when native floating window is unavailable)
      if (!windows && isTauri() && fromGlobalShortcut) {
        const mainRoute = currentMainRouteForToggle();
        const decision = await invoke<{ action?: string }>("workspace", {
          action: "quick_main_toggle",
          profile: "",
          args: {
            kind,
            toggle: true,
            settingsOpen: syncSettingsDialogOpenState(),
            activeModule: mainRoute.module,
            activePath: mainRoute.path,
          },
        }).catch(() => null);
        if (decision?.action === "hidden" || decision?.action === "ignore") {
          return;
        }
        if (decision?.action === "show") {
          closeSettingsDialogIfIdle();
          const targetDef = getQuickOpenDefinition(kind);
          syncActiveModule({ module: targetDef.tabKey, path: targetDef.route });
          window.dispatchEvent(
            new CustomEvent("wao-local-quick", { detail: { kind, floating: false } }),
          );
          return;
        }
      }
      const w = getCurrentWindow();
      await w.show();
      await w.unminimize();
      await w.setFocus();
      closeSettingsDialogIfIdle();
      window.dispatchEvent(
        new CustomEvent("wao-local-quick", {
          detail: kind === "toggle-chat" && fromGlobalShortcut ? { kind, floating, jumpLatest: true } : { kind, floating },
        }),
      );
      return;
    } finally {
      if (fromGlobalShortcut) inFlightQuickToggles.delete(kind);
    }
  }

  const w = getCurrentWindow();
  await w.show();
  await w.unminimize();
  await w.setFocus();
  if (updating.value || !session.value) return;
  if (kind === "settings") closeSettingsDialogIfIdle();
  window.dispatchEvent(new CustomEvent("wao-local-quick", { detail: kind }));
}
const lookupIndex = commands.findIndex(item => item.id === "lookup");
const lookupEnabled = ref(false);
let lookupChange = Promise.resolve();
const awaitingLookupPermission = computed(() =>
  (session.value?.online || (localFirst.value && !!session.value?.canConnect)) &&
  lookupEnabled.value &&
  !screenshotPerms.value?.accessibility,
);
watch([session, lookupEnabled, () => screenshotPerms.value?.accessibility], ([current, enabled, granted], _, cleanup) => {
  if (!current || current.profile === "local" || (!current.online && !(localFirst.value && current.canConnect)) || windows || granted === undefined) return;
  if (enabled && !granted) {
    const notice = toast("跨应用划词需要辅助功能权限。授权后，拖选或双击文字即可显示工具条。", "ri-cursor-line", {
      duration: 10000,
      action: { label: "打开系统设置", run: () => openDesktopScreenshotPermissions("accessibility") },
    });
    cleanup(() => dismissToast(notice));
  }
  // Apply permission changes and explicit toggles in order, only to this login.
  lookupChange = lookupChange.catch(() => {}).then(async () => {
    if (current === session.value) {
      if (enabled && granted && !session.value?.online) await ensureConnected();
      if (current === session.value && session.value?.online) {
        await call("lookup_toolbar", { enabled: enabled && granted });
      }
    }
  });
  void lookupChange.catch(e => {
    if (current === session.value) toast(String(e), "ri-error-warning-line");
  });
});
const lookupSettings = windows ? undefined : {
  read() {
    return {
      enabled: lookupEnabled.value,
      shortcut: readShortcuts()[lookupIndex] || "",
    };
  },
  async toggle(enabled: boolean) {
    const current = session.value;
    if (!current?.profile) throw Error("请先登录");
    if (!current.online) throw Error("请先联网登录再启用跨应用划词");
    if (enabled) await refreshScreenshotPermissions();
    if (session.value !== current) throw Error("账号已切换");
    const previous = lookupEnabled.value;
    lookupEnabled.value = enabled;
    try {
      await nextTick();
      await lookupChange;
      if (session.value !== current) throw Error("账号已切换");
      localStorage.setItem("lookup-bar:" + current.profile, enabled ? "1" : "0");
    } catch (e) {
      if (session.value === current) lookupEnabled.value = previous;
      throw e;
    }
  },
  async bind(key: string) {
    if (bindingKeys.value) {
      if (isTauri() && isShortcutRecordingPaused()) {
        await setShortcutRecordingPaused(false, triggerGlobalQuick, true);
      }
      throw Error("正在应用快捷键，请稍后重试");
    }
    const next = readShortcuts();
    next[lookupIndex] = key;
    bindingKeys.value = true;
    try {
      const errors = await applyShortcuts(next, triggerGlobalQuick);
      shortcutKeys.value = readShortcuts();
      syncQuickConfigToNative();
      shortcutStatus.value = errors || "快捷键已生效";
      const problem = errors.split("。").find(item => item.includes("查词") || item.includes("划词翻译"));
      if (problem) throw Error(problem);
    } finally {
      bindingKeys.value = false;
    }
  },
  async setRecordingPaused(paused: boolean) {
    if (!isTauri()) return;
    await setShortcutRecordingPaused(paused, triggerGlobalQuick, true);
  },
};
const quickShortcuts = {
  read() {
    return readQuickOpenShortcutStates();
  },
  extraOccupied() {
    return getExtraOccupiedShortcuts();
  },
  async save(next: QuickOpenShortcutConfig) {
    if (bindingKeys.value) {
      if (isTauri() && isShortcutRecordingPaused()) {
        await setShortcutRecordingPaused(false, triggerGlobalQuick, true);
      }
      return {
        ok: false,
        items: readQuickOpenShortcutStates(),
        errors: {},
        message: "正在应用快捷键，请稍后重试",
      };
    }
    bindingKeys.value = true;
    try {
      const result = await applyQuickOpenShortcutConfig(next, triggerGlobalQuick, {
        registerNative: isTauri(),
      });
      shortcutKeys.value = readShortcuts();
      shortcutStatus.value = result.message || "快捷键已生效";
      syncQuickConfigToNative();
      return result;
    } finally {
      bindingKeys.value = false;
    }
  },
  async resetAll() {
    if (bindingKeys.value) {
      if (isTauri() && isShortcutRecordingPaused()) {
        await setShortcutRecordingPaused(false, triggerGlobalQuick, true);
      }
      return {
        ok: false,
        items: readQuickOpenShortcutStates(),
        errors: {},
        message: "正在应用快捷键，请稍后重试",
      };
    }
    bindingKeys.value = true;
    try {
      const result = await resetQuickOpenShortcutConfig(triggerGlobalQuick, {
        registerNative: isTauri(),
      });
      shortcutKeys.value = readShortcuts();
      shortcutStatus.value = result.message || "快捷键已恢复默认并生效";
      syncQuickConfigToNative();
      return result;
    } finally {
      bindingKeys.value = false;
    }
  },
  async setRecordingPaused(paused: boolean) {
    if (!isTauri()) return;
    await setShortcutRecordingPaused(paused, triggerGlobalQuick, true);
  },
};
const desktopShortcuts = {
  read() {
    return readDesktopCustomShortcutStates();
  },
  async save(patch: Partial<Record<DesktopCustomShortcutId, string>>) {
    if (bindingKeys.value) {
      if (isTauri() && isShortcutRecordingPaused()) {
        await setShortcutRecordingPaused(false, triggerGlobalQuick, true);
      }
      return {
        ok: false,
        items: readDesktopCustomShortcutStates(),
        errors: {},
        message: "正在应用快捷键，请稍后重试",
      };
    }
    bindingKeys.value = true;
    try {
      const result = await applyDesktopCustomShortcuts(patch, triggerGlobalQuick, {
        registerNative: isTauri(),
      });
      shortcutKeys.value = readShortcuts();
      inAppShortcuts.value = readInAppShortcutConfig();
      shortcutStatus.value = result.message || "快捷键已生效";
      syncQuickConfigToNative();
      return result;
    } finally {
      bindingKeys.value = false;
    }
  },
  async reset(id?: DesktopCustomShortcutId) {
    if (bindingKeys.value) {
      if (isTauri() && isShortcutRecordingPaused()) {
        await setShortcutRecordingPaused(false, triggerGlobalQuick, true);
      }
      return {
        ok: false,
        items: readDesktopCustomShortcutStates(),
        errors: {},
        message: "正在应用快捷键，请稍后重试",
      };
    }
    bindingKeys.value = true;
    try {
      const result = await resetDesktopCustomShortcuts(id, triggerGlobalQuick, {
        registerNative: isTauri(),
      });
      shortcutKeys.value = readShortcuts();
      inAppShortcuts.value = readInAppShortcutConfig();
      shortcutStatus.value = result.message || "快捷键已恢复默认并生效";
      syncQuickConfigToNative();
      return result;
    } finally {
      bindingKeys.value = false;
    }
  },
  async setRecordingPaused(paused: boolean) {
    if (!isTauri()) return;
    await setShortcutRecordingPaused(paused, triggerGlobalQuick, true);
  },
};
async function shortcuts() {
  if (bindingKeys.value) {
    if (isTauri() && isShortcutRecordingPaused()) {
      await setShortcutRecordingPaused(false, triggerGlobalQuick, import.meta.env.PROD);
    }
    return;
  }
  bindingKeys.value = true;
  try {
    const detailed = await applyShortcutsDetailed([...shortcutKeys.value], triggerGlobalQuick);
    shortcutKeys.value = readShortcuts();
    shortcutConflicts.value = Object.values(detailed.conflictsById).filter(
      (item): item is ShortcutConflictDetail => Boolean(item),
    );
    shortcutStatus.value = detailed.message || "快捷键已生效";
    syncQuickConfigToNative();
  } catch {
    shortcutStatus.value = "快捷键注册失败，请稍后重试或点击「恢复全部默认快捷键」";
    if (isTauri() && isShortcutRecordingPaused()) {
      await setShortcutRecordingPaused(false, triggerGlobalQuick, import.meta.env.PROD);
    }
  } finally {
    bindingKeys.value = false;
  }
}
async function resetAllShortcuts() {
  if (bindingKeys.value) {
    if (isTauri() && isShortcutRecordingPaused()) {
      await setShortcutRecordingPaused(false, triggerGlobalQuick, import.meta.env.PROD);
    }
    return;
  }
  recordingShortcutId.value = null;
  recordingInAppId.value = null;
  bindingKeys.value = true;
  try {
    const detailed = await resetAllShortcutsToDefault(triggerGlobalQuick, {
      registerNative: isTauri(),
    });
    shortcutKeys.value = readShortcuts();
    inAppShortcuts.value = readInAppShortcutConfig();
    shortcutConflicts.value = Object.values(detailed.conflictsById).filter(
      (item): item is ShortcutConflictDetail => Boolean(item),
    );
    shortcutStatus.value = detailed.ok
      ? "全部快捷键已恢复默认并生效"
      : detailed.message;
    inAppShortcutStatus.value = "";
    if (isTauri()) {
      await invoke("workspace", {
        action: "quick_shortcut_reset_defaults",
        profile: "",
        args: {},
      }).catch(() => {});
    }
    syncQuickConfigToNative();
  } catch {
    shortcutStatus.value = "恢复默认快捷键失败，请稍后重试";
  } finally {
    bindingKeys.value = false;
  }
}
const today = ref(new Date().toLocaleDateString("sv-SE"));
const todayTasks = computed(
  () =>
    rows.value.filter(
      (r) =>
        r.value.kind === "task" &&
        !r.deleted &&
        r.value.status !== "已完成" &&
        r.value.due === today.value,
    ).length,
);
// Native tray commands run on blocking workers. Submit in order so an older
// unread update cannot finish after the clear from a read receipt or logout.
// Pending sync counts are intentionally excluded from the menu bar: background
// auto-sync handles uploading quietly without distracting the user.
let trayUpdate = Promise.resolve();
watch(
  [
    () => session.value?.profile,
    todayTasks,
    communicationBadge,
    orcaNeedsYouCount,
    () => orcaPrefs.value.enabled && orcaPrefs.value.trayBadge,
  ] as const,
  ([profile, due, badge]) => {
    if (!isTauri()) return;
    const unread = profile && badge.profile === profile ? badge.count : 0;
    const status = [due ? "今日 " + due : ""];
    const args = {
      title: profile ? [unread ? "未读 " + unread : "", ...status].filter(Boolean).join(" ") : "",
      menuTitle: profile ? [unread || "", ...status].filter(Boolean).join(" ") : "",
      unread,
      room: unread ? badge.room : undefined,
      message: unread ? badge.message : undefined,
    };
    trayUpdate = trayUpdate.then(() => invoke<void>("workspace", { action: "tray", profile: profile || "", args })).catch(fail);
  },
  { immediate: true },
);
watch(
  [
    () => pending.value.length,
    () => outboxItems.value.length,
    () => session.value?.profile,
  ] as const,
  ([rowCount, outboxCount, profile]) => {
    if (!profile || profile === "local" || !navigator.onLine) return;
    if (rowCount + outboxCount > 0 && hasSyncablePending()) {
      scheduleAutoSync("write", AUTO_SYNC_DEBOUNCE_MS);
    }
  },
);
// macOS usually consumes a registered key before it reaches WebKit. Keep the
// focused window usable when another app owns the global key, or in live dev.
function foregroundShotKey(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.repeat || updating.value ||
      event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || !/^F\d+$/.test(event.key)) return;
  const saved = readShortcuts();
  const command = commands.find((item, index) =>
    (item.id.startsWith("shot-") || ["screenshot", "pinClipboard", "togglePins", "recoverPins"].includes(item.id)) &&
    saved[index]?.toUpperCase() === event.key);
  if (!command) return;
  event.preventDefault();
  event.stopPropagation();
  void quick(command.id);
}
function isMainChatViewActive(): boolean {
  if (activeMainRoute.module === "communication") return true;
  if (
    activeMainRoute.path === "/communication" ||
    activeMainRoute.path.startsWith("/communication/")
  ) {
    return true;
  }
  const livePath =
    typeof window !== "undefined" && typeof window.location?.pathname === "string"
      ? window.location.pathname
      : "";
  return livePath === "/communication" || livePath.startsWith("/communication/");
}
function handleInAppChatLatestKeydown(event: KeyboardEvent) {
  if (
    !session.value ||
    updating.value ||
    settings.value ||
    recordingShortcutId.value !== null ||
    recordingInAppId.value !== null ||
    isShortcutRecordingPaused()
  ) {
    return;
  }
  if (!isMainChatViewActive()) return;
  const combo = inAppShortcuts.value.chat_latest;
  if (!combo || !matchesShortcutKeyboardEvent(event, combo, !windows)) return;
  event.preventDefault();
  event.stopPropagation();
  (window as Window & { waoPendingChatJumpLatest?: boolean }).waoPendingChatJumpLatest = true;
  window.dispatchEvent(
    new CustomEvent("wao-chat-jump-latest", {
      detail: { source: "in-app-shortcut", id: "chat_latest" },
    }),
  );
}
function onInAppShortcutsExternalChange() {
  inAppShortcuts.value = readInAppShortcutConfig();
}
function openSettings(event: KeyboardEvent) {
  if (event.code !== "Comma" || !event.ctrlKey || event.altKey || event.metaKey ||
      event.shiftKey || event.isComposing || !session.value || updating.value) return;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) void quick("settings");
}
const voiceSyncController = createVoiceSyncController({
  isSupported: () => !windows && isTauri(),
  getActiveProfile: () =>
    session.value && session.value.profile !== "local" ? session.value.profile : null,
  isUpdating: () => updating.value,
  ensureConnected,
  callNative: <T = unknown,>(action: string, args: Record<string, unknown> = {}) =>
    call<T>(action, args),
});
const directMediaController = createDirectMediaController({
  isSupported: () => !windows && isTauri(),
  getActiveProfile: () =>
    session.value && session.value.profile !== "local" ? session.value.profile : null,
  isUpdating: () => updating.value,
});
const appIconBridge = createAppIconBridge({
  isSupported: () => !windows && isTauri(),
});
const wereadReaderBridge = createWeReadReaderBridge({
  isSupported: () => !windows && isTauri(),
});
function isMainDesktopWindow() {
  if (windows || typeof window === "undefined") return false;
  if (!isTauri()) return true;
  try {
    return getCurrentWindow().label === "main";
  } catch {
    return true;
  }
}
if (isMainDesktopWindow()) {
  window.waoVoiceSync = voiceSyncController.api;
  window.waoDirectMedia = directMediaController.api;
  window.waoAppIcon = appIconBridge;
  window.waoWeReadReader = wereadReaderBridge;
}
const cleanups: (() => void)[] = [];
let unmounted = false;
onBeforeUnmount(() => {
  unmounted = true;
  voiceSyncController.dispose();
  directMediaController.dispose();
  if (!windows && typeof window !== "undefined") {
    const win = window as Window & { waoOpenQuickNote?: () => Promise<boolean> };
    if (win.waoOpenQuickNote === openQuickNote) delete win.waoOpenQuickNote;
    if (window.waoVoiceSync === voiceSyncController.api) delete window.waoVoiceSync;
    if (window.waoDirectMedia === directMediaController.api) delete window.waoDirectMedia;
    if (window.waoAppIcon === appIconBridge) delete window.waoAppIcon;
    if (window.waoWeReadReader === wereadReaderBridge) delete window.waoWeReadReader;
  }
  clearAutoSyncTimer();
  clearNotifyWorkspace();
  stopShortcutRecord();
  releaseQuickNote()
  if (answer) finishDecision(false);
  window.removeEventListener("keydown", foregroundShotKey, true);
  window.removeEventListener("keydown", handleInAppChatLatestKeydown, true);
  window.removeEventListener("keydown", openSettings, true);
  window.removeEventListener(IN_APP_SHORTCUTS_CHANGED_EVENT, onInAppShortcutsExternalChange);
  window.removeEventListener("blur", onShortcutWindowInterrupt);
  window.removeEventListener("pagehide", onShortcutWindowInterrupt);
  document.removeEventListener("visibilitychange", onShortcutVisibilityChange);
  while (cleanups.length) cleanups.pop()?.();
});
onMounted(() => {
  window.addEventListener("blur", onShortcutWindowInterrupt);
  window.addEventListener("pagehide", onShortcutWindowInterrupt);
  document.addEventListener("visibilitychange", onShortcutVisibilityChange);
  window.addEventListener("keydown", handleInAppChatLatestKeydown, true);
  window.addEventListener(IN_APP_SHORTCUTS_CHANGED_EVENT, onInAppShortcutsExternalChange);
  if (windows) window.addEventListener("keydown", openSettings, true);
  if (!isTauri()) return;
  if (!windows) window.addEventListener("keydown", foregroundShotKey, true);
  void listen<string>("lookup-error", (e) => fail(e.payload));
  void listen<{ text?: string }>("lookup-open-panel", (event) => {
    if (!session.value || updating.value) return;
    window.dispatchEvent(
      new CustomEvent("wao-lookup-open-panel", {
        detail: { text: String(event.payload?.text ?? "") },
      }),
    );
  })
    .then((unlisten) => {
      if (unmounted) unlisten();
      else cleanups.push(unlisten);
    })
    .catch(() => {});
  void listen("quick-note-open-notes", () => {
    if (!session.value || updating.value) return;
    window.dispatchEvent(new CustomEvent("wao-open-notes"));
  })
    .then((unlisten) => {
      if (unmounted) unlisten();
      else cleanups.push(unlisten);
    })
    .catch(() => {});
  void listen<string>("quick", (e) => void quick(e.payload, { fromGlobalShortcut: false }));
  void listen<{ ok?: boolean; message?: string }>("auto-evolve-tray-stop", (e) => {
    const msg = e.payload?.message?.trim();
    if (msg) toast(msg, e.payload?.ok ? "ri-stop-circle-line" : "ri-information-line");
  })
    .then((unlisten) => {
      if (unmounted) unlisten();
      else cleanups.push(unlisten);
    })
    .catch(() => {});
  void listen<{ roomId?: string; seqs?: number[] }>("chat-conversions-changed", (e) => {
    if (session.value) {
      window.dispatchEvent(new CustomEvent("wao-chat-conversions-changed", { detail: e.payload }));
    }
  });
  void listen("agy-quota-synced", () => window.dispatchEvent(new Event("wao-agy-quota-synced")));
  if (!windows) {
    void listen<DirectMediaScreenFrame>("direct-media-frame", (e) => {
      if (!session.value || updating.value) return;
      directMediaController.handleFrame(e.payload);
    })
      .then((unlisten) => {
        if (unmounted) unlisten();
        else cleanups.push(unlisten);
      })
      .catch(() => {});
    void listen<{ reason?: string }>("direct-media-system-stop", (e) => {
      directMediaController.handleSystemStop(e.payload?.reason);
    })
      .then((unlisten) => {
        if (unmounted) unlisten();
        else cleanups.push(unlisten);
      })
      .catch(() => {});
    void listen<{ fullscreen?: boolean }>("direct-media-fullscreen-changed", (e) => {
      directMediaController.handleFullscreenChanged(e.payload?.fullscreen);
    })
      .then((unlisten) => {
        if (unmounted) unlisten();
        else cleanups.push(unlisten);
      })
      .catch(() => {});
    void listen<{ action?: string }>("direct-media-pip-action", (e) => {
      directMediaController.handleFloatingPipAction(e.payload?.action);
    })
      .then((unlisten) => {
        if (unmounted) unlisten();
        else cleanups.push(unlisten);
      })
      .catch(() => {});
    void listen<{ bookId?: string }>("weread-focus-notes", (e) => {
      if (!session.value || updating.value) return;
      dispatchWeReadFocusNotes(String(e.payload?.bookId ?? ""));
    })
      .then((unlisten) => {
        if (unmounted) unlisten();
        else cleanups.push(unlisten);
      })
      .catch(() => {});
    void listen<WeReadQuickClipPayload>("weread-quick-clip", (e) => {
      if (updating.value || !e.payload) return;
      void deliverWeReadQuickClip(e.payload, {
        hasSession: () => Boolean(session.value),
        canSendOnline: () =>
          Boolean(session.value && session.value.profile !== "local" && session.value.online),
        ensureOnline: async () => {
          if (!session.value || session.value.profile === "local") return false;
          if (session.value.online) return true;
          return ensureConnected(true).catch(() => false);
        },
        saveNote: async ({ title, text }) => {
          if (!session.value || session.value.profile === "local") {
            throw new Error("当前为本地离线模式，无法直接保存小记");
          }
          if (!session.value.online) {
            const connected = await ensureConnected(true).catch(() => false);
            if (!connected) throw new Error("当前离线，无法直接保存小记");
          }
          const noteId = crypto.randomUUID().replace(/-/g, "");
          const blocks = text
            .split(/\n{2,}/)
            .map((part) => part.trim())
            .filter(Boolean)
            .map((part) => ({
              id: crypto.randomUUID(),
              type: part.startsWith("> ") ? "quote" : "text",
              text: part.startsWith("> ") ? part.replace(/^>\s?/gm, "") : part,
            }));
          const response = await fetch(`/api/docs/notes/${encodeURIComponent(noteId)}`, {
            method: "PUT",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              title,
              blocks,
              content: { version: 1, document: null, markdown: text },
              tags: ["微信读书"],
            }),
          });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const payload = (await response.json()) as { code?: number; data?: { id?: string }; message?: string };
          if (payload.code !== 0) throw new Error(payload.message || "保存小记失败");
          return payload.data?.id || noteId;
        },
        prefillNoteDraft: (text) => {
          const member = account.value?.member?.id || session.value?.member || "anonymous";
          const key = `wao-quick-note-draft-v1:${member}`;
          const merged = buildQuickNoteDraftWithAppend(
            readNoteDraft(key),
            text,
            () => crypto.randomUUID().replace(/-/g, ""),
          );
          writeNoteDraft(key, merged);
          return true;
        },
        openQuickNote: async () => {
          if (!(await openQuickNote())) {
            window.dispatchEvent(new CustomEvent("wao-open-notes"));
          }
        },
        sendToSelfChat: async (text) => {
          const roomRes = await fetch("/api/conversations/self", {
            method: "POST",
            credentials: "include",
          });
          if (!roomRes.ok) throw new Error(`HTTP ${roomRes.status}`);
          const roomPayload = (await roomRes.json()) as { code?: number; data?: string; message?: string };
          const roomId = typeof roomPayload.data === "string" ? roomPayload.data.trim() : "";
          if (roomPayload.code !== 0 || !roomId) {
            throw new Error(roomPayload.message || "无法打开自我对话");
          }
          const sendRes = await fetch(`/api/conversations/${encodeURIComponent(roomId)}/messages`, {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              nonce: crypto.randomUUID(),
              body: text,
            }),
          });
          if (!sendRes.ok) throw new Error(`HTTP ${sendRes.status}`);
          const sendPayload = (await sendRes.json()) as { code?: number; message?: string };
          if (sendPayload.code !== 0) {
            throw new Error(sendPayload.message || "发送自我对话失败");
          }
          return roomId;
        },
        openChat: () => {
          window.dispatchEvent(new CustomEvent("wao-open-chat"));
        },
        copyClipboard: async (text) => {
          if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text);
            return true;
          }
          return false;
        },
        notify: (msg, icon) => {
          toast(msg, icon);
        },
        onNoteSaved: () => {
          window.dispatchEvent(new CustomEvent("wao-data-changed", { detail: ["note"] }));
        },
        onSelfChatSent: () => {
          window.dispatchEvent(
            new CustomEvent("wao-local-quick", { detail: "chat-receipt-confirmed" }),
          );
        },
      });
    })
      .then((unlisten) => {
        if (unmounted) unlisten();
        else cleanups.push(unlisten);
      })
      .catch(() => {});
    void listen<VoiceCandidateEvent>("wetype-voice-candidate", (e) => {
      if (!session.value || updating.value) return;
      void voiceSyncController.handleCandidate(e.payload);
    })
      .then((unlisten) => {
        if (unmounted) unlisten();
        else cleanups.push(unlisten);
      })
      .catch(() => {});
    void listen<{ needsYouCount?: number; running?: boolean }>("orca-needs-you-updated", (e) => {
      orcaNeedsYouCount.value = e.payload?.running ? Number(e.payload.needsYouCount) || 0 : 0;
      window.dispatchEvent(new CustomEvent("wao-orca-needs-you-updated", { detail: e.payload }));
    });
    void invoke<{ enabled: boolean; trayBadge: boolean; notifications: boolean }>("workspace", {
      action: "orca_needs_you_prefs",
      profile: "",
      args: {},
    }).then((prefs) => {
      if (prefs) orcaPrefs.value = prefs;
    }).catch(() => {});
    void invoke<{ needsYouCount?: number; running?: boolean }>("workspace", {
      action: "orca_needs_you_snapshot",
      profile: "",
      args: {},
    }).then((snap) => {
      orcaNeedsYouCount.value = snap?.running ? Number(snap.needsYouCount) || 0 : 0;
    }).catch(() => {});
  }
  void listen<{ resultId: string; action: string; brief?: string }>("screenshot-result", async (e) => {
    const action = e.payload?.action;
    if (action !== "reference" && action !== "note" && action !== "task" && action !== "ai" && action !== "devtask") return;
    try {
      const buf = await invoke<ArrayBuffer>("screenshot_take_result", {
        resultId: e.payload.resultId,
      });
      const file = new File([buf], `WAO截图-${Date.now()}.png`, { type: "image/png" });
      window.dispatchEvent(new CustomEvent("wao-screenshot-dispatch", { detail: { action, file, brief: e.payload.brief } }));
    } catch (err) {
      fail(err);
    }
  });
  void listen<string>("screenshot-storage-error", (e) => fail(e.payload));
  void listen<string>("screenshot-error", (e) => {
    if (e.payload) fail(e.payload.replace(/^SCREEN_PERMISSION_REQUIRED:/, ""));
  });
  void refreshScreenshotPermissions();
  void call<boolean>("startup")
    .then((v) => (startup.value = v))
    .catch(fail);
  syncQuickConfigToNative();
  if (import.meta.env.PROD) void shortcuts();
  const onOffline = () => {
    offline.value = true;
  };
  const onOnline = () => {
    offline.value = false;
    connectBlockedUntil = 0;
    const cleared = clearTransientFailures(assetFailures.value);
    if (Object.keys(cleared).length !== Object.keys(assetFailures.value).length) {
      assetFailures.value = cleared;
      void persistAssetFailures(cleared);
    }
    void sync("online");
    voiceSyncController.onOnline();
    void updater.check(); void checkUi();
  };
  const onFocus = () => {
    // Refresh the Dock even when the latest unread count remains zero.
    if (!windows) communicationBadge.value = { ...communicationBadge.value };
    if (settings.value || lookupEnabled.value) void refreshScreenshotPermissions();
    if (
      navigator.onLine &&
      session.value &&
      session.value.profile !== "local" &&
      (hasSyncablePending() || !lastSyncAt || seconds() - lastSyncAt >= FOCUS_SYNC_COOLDOWN)
    ) {
      void sync("focus");
    }
    void updater.check(); void checkUi();
  };
  window.addEventListener("offline", onOffline);
  window.addEventListener("online", onOnline);
  window.addEventListener("focus", onFocus);
  void call<UiStatus>("ui_status").then(value => { ui.value = value }).catch(() => {});
  void getVersion().then((v) => (installedVersion.value = v)).catch(() => {});
  const tUpdate = setInterval(() => {
    if (session.value) { void updater.check(); void checkUi(); }
  }, updateInterval);
  const runIdleCheck = async () => {
    if (awaitingLookupPermission.value) void refreshScreenshotPermissions();
    today.value = new Date().toLocaleDateString("sv-SE");
    if (settings.value || Object.keys(assetFailures.value).length > 0) {
      nowTick.value = seconds();
    }
    if (!session.value || session.value.profile === "local" || syncing.value || busy.value || failure.value) return;
    if (!navigator.onLine) return;
    if (document.hidden && !hasSyncablePending()) return;
    if (
      hasSyncablePending() ||
      !lastSyncAt ||
      seconds() - lastSyncAt >= AUTO_SYNC_PULL_SECONDS
    ) {
      void sync("idle");
    } else if (assetPlan.value.due.length > 0) {
      void downloadAssets(generation);
    }
  };
  const tSync = setInterval(() => void runIdleCheck(), AUTO_SYNC_CHECK_INTERVAL);
  const tBackup = setInterval(() => void automaticBackup(), 300000);
  const tCloud = setInterval(() => {
    if (settings.value) void probeCloud().catch(fail);
  }, 15000);
  const tLease = setInterval(() => {
    const nowSec = seconds();
    if (!rows.value.some((r) => r.deadline && r.deadline <= nowSec)) return;
    const expired = rows.value.filter(
      (r) => r.deadline && r.deadline <= nowSec,
    );
    if (expired.length) {
      if (expired.some((r) => r.value.kind === "doc" || r.value.kind === "note")) {
        invalidateSearchDocsCache();
      }
      rows.value = rows.value.filter(
        (r) => !r.deadline || r.deadline > nowSec,
      );
      notifyWorkspace(expired.map((r) => r.value.kind));
    }
  }, 30_000);
  cleanups.push(
    () => window.removeEventListener("offline", onOffline),
    () => window.removeEventListener("online", onOnline),
    () => window.removeEventListener("focus", onFocus),
    () => clearInterval(tUpdate),
    () => clearInterval(tSync),
    () => clearInterval(tBackup),
    () => clearInterval(tCloud),
    () => clearInterval(tLease),
  );
});
const status = computed(() => {
  if (failure.value || error.value) return failure.value || error.value;
  if (saving.value) return "保存中";
  if (rows.value.some(needsConflictPull)) return "本机修改已保留，联网后自动核对最新版本";
  if (rows.value.some(r => r.blocked)) return "部分修改仅保存在本机，其他内容照常同步";
  if (session.value?.profile === "local") return "仅保存在本机";
  if (offline.value) return "离线工作";
  const queuedCount = pending.value.length + outboxItems.value.length;
  if (queuedCount) return `已保存到本机（${queuedCount} 项待同步）`;
  if (localFirst.value) return message.value || "本地优先 · 毫秒级直读";
  return message.value || "正在连接";
});
const online = computed(() => !!session.value?.online);
const canConnect = computed(() => !!session.value?.canConnect);
async function details(section?: string) {
  if (!session.value) {
    settings.value = false;
    return;
  }
  settings.value = true;
  await nextTick();
  const dialog = popup.value;
  if (!session.value || !dialog || typeof dialog.showModal !== "function") {
    settings.value = false;
    return;
  }
  if (!dialog.open) {
    try {
      dialog.showModal();
    } catch {
      if (!dialog.open) {
        settings.value = false;
        return;
      }
    }
  }
  const target = Array.from(dialog.querySelectorAll<HTMLElement>("[data-mac-setting]"))
    .find(item => item.dataset.macSetting === section);
  if (!target) {
    dialog.scrollTop = 0;
    return;
  }
  target.focus({ preventScroll: true });
  const header = dialog.querySelector("header");
  dialog.scrollTop += target.getBoundingClientRect().top - (header?.getBoundingClientRect().bottom ?? dialog.getBoundingClientRect().top) - 12;
}
async function leave() {
  try {
    await lock();
    location.replace("/");
  } catch (e) {
    fail(e);
  }
}
function preference(key: string, value?: string) {
  return call<string | null>("preference", { key, value });
}
const personalLibraries = computed(() =>
  rows.value.filter(
    (r) =>
      r.value.kind === "kb" &&
      r.base &&
      !r.dirty &&
      !r.deleted &&
      !r.value.shared &&
      ["仅自己", "双人:" + partner.value].includes(r.value.status || ""),
  ),
);
async function share(row: Row) {
  const active = row.value.status === "仅自己";
  if (
    !partner.value ||
    !personalLibraries.value.includes(row) ||
    syncing.value ||
    busy.value
  )
    return;
  if (
    !(await ask(
      active
        ? "允许 " +
            partner.value +
            " 查看并编辑整个知识库「" +
            row.value.title +
            "」？"
        : "停止共享「" + row.value.title + "」？",
    ))
  )
    return;
  try {
    if (!personalLibraries.value.includes(row) || syncing.value || busy.value)
      return fail("资料正在更新，请稍后再试");
    await persist([
      {
        ...row,
        dirty: true,
        value: {
          ...row.value,
          status: active ? "双人:" + partner.value : "仅自己",
        },
      },
    ]);
    await sync("write");
  } catch (e) {
    fail(e);
  }
}
function pin(row: Row) {
  const id = row.value.id;
  pins.value = pins.value.includes(id)
    ? pins.value.filter((x) => x !== id)
    : [...pins.value, id];
  localStorage.setItem(
    "pin-" + session.value!.profile,
    JSON.stringify(pins.value),
  );
  nowTick.value = seconds();
  void downloadAssets(generation);
}
defineExpose({
  installedVersion,
  localFile: (args: unknown) => call("local_file", args),
  focusWorkspace: async () => {
    const main = getCurrentWindow();
    await main.show();
    await main.unminimize();
    await main.setFocus();
  },
  syncActiveModule,
  drawingWindow: windows
    ? undefined
    : (
        operation: "open" | "show" | "hide" | "toggle" | "close" | "set_floating",
        token: string,
        options?: { floating?: boolean },
      ) => call("drawing_window", { operation, token, ...(options?.floating !== undefined ? { floating: options.floating } : {}) }),
  floatingModuleWindow: windows
    ? undefined
    : (
        module: "todo" | "calendar" | "vault",
        operation: "open" | "show" | "hide" | "toggle" | "close" | "set_floating",
        token: string,
        options?: { floating?: boolean },
      ) => call("floating_module_window", { module, operation, token, ...(options?.floating !== undefined ? { floating: options.floating } : {}) }),
  openQuickNote: windows ? undefined : openQuickNote,
  openCommunication: async (
    room?: string,
    message?: number,
    options?: { floating?: boolean; toggle?: boolean },
  ) => {
    if (!session.value?.online) await ensureConnected(true);
    return call("open_communication", {
      room,
      message,
      ...(options?.floating !== undefined ? { floating: options.floating } : {}),
      ...(options?.toggle !== undefined ? { toggle: options.toggle } : {}),
    });
  },
  setCommunicationUnread: (count: number, room?: string, message?: number) => {
    communicationBadge.value = { profile: session.value?.profile, count, room, message };
  },
  notifyCommentMention: () => call("notify_communication", { room: "mentions", title: "WAO · 有人在任务评论中提到了你" }),
  notifyCommunication: (room: string, title: string) => call("notify_communication", { room, title }),
  playNotificationSound: (sound: string, volume: number) =>
    invoke<void>("play_notification_sound", { sound, volume }),
  syncNotificationSoundPreference: (sound: string, volume: number) =>
    invoke<void>("set_notification_sound_preference", { sound, volume }),
  syncAppearance: (payload: unknown) =>
    windows ? Promise.resolve() : call("sync_appearance", payload),
  previewRows(owner: string, member: string, domain: "notes" | "workspace") {
    if (!owner || owner !== account.value?.accountId || member !== account.value.member.id) return;
    return localPreview(rows.value, member, domain, localFirst.value);
  },
  taskAlarm: (owner: string, member: string, change?: {
    key: string; expected: number; at: number; title: string; child: boolean
  }) => {
    if (!owner || owner !== account.value?.accountId || member !== account.value.member.id)
      throw Error("账号已切换");
    return call("task_alarm", change);
  },
  taskStorage,
  localDrawings,
  cacheDrawingGroups,
  savedLogin,
  resumeLogin,
  hasUnsaved(key: string) {
    return unsaved.has(key);
  },
  async taskRecord(owner: string, key: string, value?: string) {
    if (owner !== account.value?.accountId) throw Error("账号已切换");
    if (value === undefined) return preference(key);
    await call("task_record_write", { key, value });
    return null;
  },
  async clearTaskRecord(owner: string, key: string, operation: string) {
    if (owner !== account.value?.accountId) throw Error("账号已切换");
    await call("task_record_clear", { key, operation });
  },
  bindUpdateGuard,
  startScreenshot: startDesktopScreenshot,
  pinClipboard: pinDesktopClipboard,
  lookupSettings,
  quickShortcuts,
  desktopShortcuts,
  syncAgyQuota: windows ? undefined : () => call("sync_agy_quota"),
  screenshotPermissions: getDesktopScreenshotPermissions,
  openScreenshotPermissions: openDesktopScreenshotPermissions,
  macCalendar: windows ? undefined : desktopMacCalendar,
  voiceSync: windows ? undefined : voiceSyncController.api,
  directMedia: windows ? undefined : directMediaController.api,
  appIcon: windows ? undefined : appIconBridge,
  wereadReader: windows ? undefined : wereadReaderBridge,
  syncDirectMediaOrigin: windows ? undefined : directMediaController.syncTrustedOrigin,
  update: computed(() => ui.value?.pending && !["available", "building", "ready", "installing"].includes(updater.state.phase)
    ? { kind: "ui", phase: applyingUi.value ? "installing" : "ready", version: "UI " + ui.value.pending,
        notes: uiMessage.value || "界面更新已就绪", message: uiMessage.value } : updater.state),
  restartUpdate: () => ui.value?.pending && !["available", "building", "ready", "installing"].includes(updater.state.phase) ? applyUi() : updater.restart(),
  preference,
  open,
  lock,
  online,
  canConnect,
  offline,
  localFirst,
  domainStore,
  ensureConnected,
  evictMedia,
  account,
  rows,
  persist,
  hydrateRow,
  replaceHydratedRow,
  readSearchDocs,
  last,
  status,
  details,
  sync,
});
</script>
<template>
  <p v-if="waitingForLogin" role="status" class="login-progress">
    正在打开工作区…
  </p>
  <dialog ref="updateProblem" class="storage" aria-label="升级未完成">
    <strong>升级未完成</strong>
    <p role="alert">{{ updateReason }}</p>
    <WaoButton @click="updateProblem?.close()">知道了</WaoButton>
  </dialog>
  <dialog ref="blocking" class="storage upgrade" aria-label="正在升级" @cancel.prevent>
    <p v-if="applyingUi" role="status">正在更新并刷新界面…</p>
    <UpgradeProgress v-else-if="updating" :version="updater.state.version" :step="updater.state.step" />
  </dialog>
  <dialog
    ref="popup"
    class="storage"
    @close="
      stopShortcutRecord();
      settings = false;
      expandedCopy = undefined;
      recovery = restoreKey = '';
      preview = [];
    "
  >
    <template v-if="session && settings">
      <header>
        <strong>同步与备份</strong
        ><button type="button" aria-label="关闭" @click="popup?.close()">
          <i class="ri-close-line" />
        </button>
      </header>
      <p data-mac-setting="mac-sync" tabindex="-1" role="status">{{ session.name || "独立本地空间" }} · {{ status }}</p>
      <p v-if="session.profile !== 'local'">
        本机 {{ rows.length }} 条 · 待提交 {{ pending.length + outboxItems.length }} 条 · 待下载附件
        {{ assetPending }} 个
        <span v-if="assetFailedItems.length"
          >· 失效附件 {{ assetFailedItems.length }} 个</span
        >
        <span v-else-if="assetPlan.retrying.length"
          >（其中 {{ assetPlan.retrying.length }} 个等待退避重试）</span
        >
      </p>
      <p v-if="session.profile !== 'local'">
        <label><input
          type="checkbox"
          :checked="localFirst"
          @change="setLocalFirst(($event.target as HTMLInputElement).checked)"
        /> 本地优先模式（读写和图片全部先走本机，后台自动静默同步）</label>
      </p>
      <p v-if="session.online && assetPending">
        当前快照仅含已落库的资料和附件。下载完成后请再次备份。
      </p>
      <p v-if="failure" role="status">正在自动重试保存，请保持窗口打开</p>
      <WaoButton v-if="session.profile !== 'local'" :disabled="syncing" @click="sync('manual')"
        >{{ syncing ? "正在同步…" : "立即同步" }}</WaoButton
      >
      <WaoButton :disabled="busy || !!failure" @click="leave"
        >锁定 / 切换账号</WaoButton
      >
      <div v-if="isTauri()" class="media-cache-box">
        <span>本地媒体缓存：{{ mediaCacheStats.count }} 项 · {{ domainStore.formatByteSize(mediaCacheStats.diskBytes || 0) }}</span>
        <WaoButton
          :disabled="clearingMediaCache || mediaCacheStats.count === 0"
          @click="clearMediaCache"
        >{{ clearingMediaCache ? "清理中…" : "清理本地媒体缓存" }}</WaoButton>
        <p v-if="mediaCacheNotice" role="status">{{ mediaCacheNotice }}</p>
      </div>
      <details v-if="outboxItems.length" class="asset-issues">
        <summary>待同步队列（{{ outboxItems.length }}）</summary>
        <div v-for="item in outboxItems" :key="item.id" class="asset-issue-row">
          <div class="asset-issue-meta">
            <strong>{{ item.domain }} · {{ item.method.toUpperCase() }} {{ item.path }}</strong>
            <span v-if="item.lastError">{{ item.lastError }}</span>
            <span v-else>等待联网同步</span>
          </div>
          <div class="asset-issue-actions">
            <WaoButton :disabled="syncing || offline" @click="retryOutboxItem(item.id)">重试</WaoButton>
            <WaoButton :disabled="syncing" @click="discardOutboxItem(item.id)">放弃</WaoButton>
          </div>
        </div>
      </details>
      <details v-if="copies.length" class="saved-copies">
        <summary>自动保留的本机副本（{{ copies.length }}）</summary>
        <p>两边的修改无法合并时，工作区显示最新版本。本机修改保存在这里，可展开查看和复制。</p>
        <details v-for="(copy, index) in copies" :key="index">
          <summary>{{ labels[copy.value.kind] }} · {{ copy.value.title }} · {{ new Date(copy.savedAt * 1000).toLocaleString() }}</summary>
          <p v-if="copy.deleted">其他设备已更新，未执行本机删除。</p>
          <pre>{{ copy.value.body }}</pre>
          <p v-if="copy.value.status">{{ copy.value.status }} {{ copy.value.due }}</p>
          <p v-for="(sub, i) in copy.web?.subs" :key="i">{{ sub.text || sub.title }}</p>
          <p v-for="file in copy.files" :key="file.hash">{{ file.name }}</p>
          <WaoButton :aria-expanded="expandedCopy === copy"
            @click="expandedCopy = expandedCopy === copy ? undefined : copy"
            >{{ expandedCopy === copy ? "收起完整数据" : "查看完整数据" }}</WaoButton>
          <pre v-if="expandedCopy === copy">{{ JSON.stringify(copy, null, 2) }}</pre>
        </details>
      </details>
      <details v-for="row in rows.filter(r => r.blocked && !needsConflictPull(r))" :key="row.key">
        <summary>{{ row.value.title || "（无标题）" }} · {{ row.blocked }}</summary>
        <pre>本机 · {{ row.value.body }}</pre>
        <template v-if="row.conflict !== undefined">
          <pre>远端 · {{ row.conflict?.body || "已删除或不可见" }}</pre>
          <WaoButton @click="resolveConflict(row, false)"
            >另存本机副本</WaoButton
          >
          <WaoButton @click="resolveConflict(row, true)">采用远端</WaoButton>
        </template>
        <template v-else>
          <WaoButton :disabled="syncing || busy" @click="retryPendingRow(row)"
            >重试同步</WaoButton
          >
          <WaoButton :disabled="syncing || busy" @click="discardPendingRow(row)"
            >放弃本机修改</WaoButton
          >
        </template>
      </details>
      <details v-if="session.online && partner">
        <summary>双人共享 · {{ partner }}</summary>
        <p>仅对方可协作。停止共享后，对方下次联网时移除缓存。</p>
        <div v-for="r in personalLibraries" :key="r.key">
          {{ r.value.title }}
          <WaoButton :disabled="syncing || busy || offline" @click="share(r)">{{
            r.value.status === "仅自己" ? "共享给 " + partner : "停止共享"
          }}</WaoButton>
        </div>
      </details>
      <details
        v-if="
          session.online &&
          (assetFailedItems.length || assetPlan.retrying.length || assetPlan.ignoredCount)
        "
        class="asset-issues"
      >
        <summary>
          {{
            assetFailedItems.length + assetPlan.retrying.length
              ? `异常附件（${assetFailedItems.length + assetPlan.retrying.length}）`
              : `异常附件（已忽略 ${assetPlan.ignoredCount} 个）`
          }}
        </summary>
        <div class="asset-issue-toolbar">
          <WaoButton
            v-if="assetFailedItems.length + assetPlan.retrying.length > 0"
            :disabled="offline"
            @click="retryAsset()"
            >重试全部</WaoButton
          >
          <WaoButton
            v-if="assetPlan.ignoredCount > 0"
            @click="restoreIgnoredAssets"
            >恢复显示（{{ assetPlan.ignoredCount }} 个已忽略）</WaoButton
          >
        </div>
        <div
          v-for="item in [...assetFailedItems, ...assetPlan.retrying]"
          :key="item.path"
          class="asset-issue-row"
        >
          <div class="asset-issue-meta">
            <strong>{{
              item.sources.map((s) => `${labels[s.kind]} · ${s.title}`).join(" / ") ||
              "未关联记录"
            }}</strong>
            <span>{{ item.failure.reason }}</span>
            <code class="asset-path">{{ item.path }}</code>
          </div>
          <div class="asset-issue-actions">
            <WaoButton :disabled="offline" @click="retryAsset(item.path)"
              >重试</WaoButton
            >
            <WaoButton @click="ignoreAsset(item.path)">忽略</WaoButton>
          </div>
        </div>
      </details>
      <details v-if="session.online">
        <summary>离线附件</summary>
        <p>自动下载内嵌图片。勾选后再下载正文中引用的文件。</p>
        <div
          v-for="r in rows.filter(
            (r) =>
              r.base && !r.deleted && ['kb', 'project'].includes(r.value.kind),
          )"
          :key="r.key"
        >
          <label
            ><input
              type="checkbox"
              :checked="pins.includes(r.value.id)"
              @change="pin(r)"
            />
            {{ r.value.title }}</label
          >
        </div>
      </details>
      <h3 data-mac-setting="mac-startup" tabindex="-1">桌面偏好</h3>
      <label
        ><input
          type="checkbox"
          :checked="startup"
          @change="
            call<boolean>('startup', { enabled: !startup })
              .then((v) => (startup = v))
              .catch(fail)
          "
        />
        登录系统时启动 WAO</label
      >
      <h3 data-mac-setting="mac-keys" tabindex="-1">快捷键</h3>
      <p>在 WAO 内按 {{ windows ? "Ctrl" : "⌘" }} , 打开设置。</p>
      <p>解锁后可在其他应用中使用。留空并应用可停用对应快捷键。</p>
      <p v-if="windows">CommandOrControl 表示 Ctrl。</p>
      <p v-else>CommandOrControl 表示 ⌘，Alt 表示 ⌥，Shift 表示 ⇧。</p>
      <label class="shortcut-row" v-for="(command, index) in commands" :key="command.id">
        <span>
          {{ command.label }}
          <span v-if="command.id === 'home' || command.id === 'reading' || command.id === 'weread_boss_hide'" class="shortcut-scope-badge">全局</span>
          <small v-if="shortcutKeys[index]">（{{ displayShortcutKey(shortcutKeys[index]!) }}）</small>
        </span>
        <input v-model.trim="shortcutKeys[index]" :disabled="bindingKeys" :placeholder="command.fallback" />
        <div
          v-if="!windows && (isQuickOpenShortcutId(command.id) || command.id === 'home' || command.id === 'reading' || command.id === 'weread_boss_hide' || command.id === 'orca-needs-you' || command.id === 'voice-recordings')"
          class="shortcut-row-actions"
        >
          <WaoButton
            :disabled="bindingKeys"
            @click="startShortcutRecord(command.id, $event)"
            @keydown.capture="recordShortcutKey(index, $event)"
            @blur="stopShortcutRecord"
          >{{ recordingShortcutId === command.id ? "请按组合键 · Esc 取消" : "录制" }}</WaoButton>
          <WaoButton
            v-if="command.id === 'home' || command.id === 'reading' || command.id === 'weread_boss_hide'"
            :disabled="bindingKeys || shortcutKeys[index] === command.fallback"
            @click="restoreDefaultCommandShortcut(index)"
          >恢复默认</WaoButton>
          <WaoButton
            v-if="command.id === 'home' || command.id === 'reading' || command.id === 'weread_boss_hide'"
            :disabled="bindingKeys || !shortcutKeys[index]"
            @click="disableCommandShortcut(index)"
          >停用</WaoButton>
        </div>
      </label>
      <p v-if="!windows">F1 截图，F3 贴出选区或剪贴板。若功能键控制亮度或调度中心，请同时按住 fn。遇到冲突可退出占用的应用后重新应用。</p>
      <p v-if="!windows">Orca 待我决定默认使用 ⌘ ⇧ ?（CommandOrControl+Shift+Slash）。若被 macOS 帮助菜单搜索或其他应用占用，请在下方或此处改绑。</p>
      <p v-if="!windows">查词默认使用 ⌘ ⇧ C（CommandOrControl+Shift+C），支持跨应用选区查询与主窗口查询。首次读取其他应用选区需要辅助功能权限，无法读取时可直接粘贴。</p>
      <div class="shot-perm-actions">
        <WaoButton :disabled="bindingKeys" @click="shortcuts">应用快捷键</WaoButton>
        <WaoButton :disabled="bindingKeys" @click="resetAllShortcuts">恢复全部默认快捷键</WaoButton>
      </div>
      <p role="status">{{ shortcutStatus }}</p>
      <ul v-if="shortcutConflicts.length" class="shortcut-conflict-list" aria-label="快捷键冲突详情">
        <li v-for="conflict in shortcutConflicts" :key="conflict.id">
          <strong>{{ conflict.label }}</strong>
          <span v-if="conflict.displayShortcut">（{{ conflict.displayShortcut }}）</span>
          ：{{ conflict.reason }}。{{ conflict.suggestion }}
        </li>
      </ul>
      <h4 class="shortcut-subhead">聊天窗口内快捷键（不注册系统全局快捷键）</h4>
      <label class="shortcut-row" v-for="item in IN_APP_SHORTCUTS" :key="item.id">
        <span>
          {{ item.label }}
          <span class="shortcut-scope-badge is-inapp">{{ item.scopeLabel }}</span>
          <small v-if="inAppShortcuts[item.id]">（{{ displayShortcutKey(inAppShortcuts[item.id]) }}）</small>
        </span>
        <input
          :value="inAppShortcuts[item.id]"
          :disabled="bindingKeys"
          :placeholder="item.defaultShortcut"
          @change="applyInAppShortcutAndSync(item.id, ($event.target as HTMLInputElement).value.trim())"
        />
        <div class="shortcut-row-actions">
          <WaoButton
            :disabled="bindingKeys"
            @click="startInAppShortcutRecord(item.id, $event)"
            @keydown.capture="recordInAppShortcutKey(item.id, $event)"
            @blur="stopShortcutRecord"
          >{{ recordingInAppId === item.id ? "请按组合键 · Esc 取消" : "录制" }}</WaoButton>
          <WaoButton
            :disabled="bindingKeys || inAppShortcuts[item.id] === item.defaultShortcut"
            @click="resetInAppShortcutAndSync(item.id)"
          >恢复默认</WaoButton>
          <WaoButton
            :disabled="bindingKeys || !inAppShortcuts[item.id]"
            @click="applyInAppShortcutAndSync(item.id, '')"
          >停用</WaoButton>
        </div>
      </label>
      <p v-if="inAppShortcutStatus" role="status">{{ inAppShortcutStatus }}</p>
      <template v-if="!windows && orcaIndex >= 0">
        <h3 data-mac-setting="mac-orca" tabindex="-1">Orca 待我决定</h3>
        <p>
          当前快捷键：{{ displayShortcutKey(shortcutKeys[orcaIndex] || "") || "未设置" }}。
          0 条待决定或未运行时弹出非抢焦点轻量提示；1 条直跳对应 Orca 卡片；多条弹出全 Space 非激活选择器（1–9 秒跳）。
        </p>
        <div class="shot-perm-actions">
          <WaoButton
            :disabled="bindingKeys"
            @click="startShortcutRecord('orca-needs-you', $event)"
            @keydown.capture="recordShortcutKey(orcaIndex, $event)"
            @blur="stopShortcutRecord"
          >{{ recordingShortcutId === "orca-needs-you" ? "请按组合键 · Esc 取消" : "录制快捷键" }}</WaoButton>
          <WaoButton :disabled="bindingKeys" @click="restoreDefaultOrcaShortcut">恢复默认 ⌘ ⇧ ?</WaoButton>
          <WaoButton :disabled="bindingKeys || !shortcutKeys[orcaIndex]" @click="disableOrcaShortcut">停用</WaoButton>
        </div>
        <div class="shot-perm-actions">
          <label><input type="checkbox" :checked="orcaPrefs.enabled" @change="setOrcaPref({ enabled: !orcaPrefs.enabled })" />启用本机 Orca 待决定监控</label>
          <label><input type="checkbox" :checked="orcaPrefs.trayBadge" :disabled="!orcaPrefs.enabled" @change="setOrcaPref({ trayBadge: !orcaPrefs.trayBadge })" />菜单栏显示 ⚡N 角标</label>
          <label><input type="checkbox" :checked="orcaPrefs.notifications" :disabled="!orcaPrefs.enabled" @change="setOrcaPref({ notifications: !orcaPrefs.notifications })" />新待决定问题发送系统通知</label>
        </div>
      </template>
      <h3 data-mac-setting="mac-capture" tabindex="-1">截图与贴图</h3>
      <template v-if="screenshotPerms?.platform === 'macos'">
        <p>
          录屏权限：{{ screenshotPerms.screen ? "已授权" : "未授权（截图前需开启）" }} ·
          辅助功能（控件级吸附）：{{ screenshotPerms.accessibility ? "已授权" : "未授权（当前为窗口级吸附）" }}
        </p>
        <div class="shot-perm-actions">
          <WaoButton
            @click="
              openDesktopScreenshotPermissions('screen')
                .then(() => {
                  screenshotStatusMsg = '请在系统设置中勾选 WAO 录屏权限，授权后即可截图';
                  void refreshScreenshotPermissions();
                })
                .catch(fail)
            "
            >录屏权限设置</WaoButton
          >
          <WaoButton
            @click="
              openDesktopScreenshotPermissions('accessibility')
                .then(() => {
                  screenshotStatusMsg = '请在系统设置中勾选 WAO 辅助功能权限以启用控件吸附';
                  void refreshScreenshotPermissions();
                })
                .catch(fail)
            "
            >辅助功能设置</WaoButton
          >
          <WaoButton @click="refreshScreenshotPermissions">刷新状态</WaoButton>
        </div>
        <p>方向键微调 1 像素，按住 ⇧ 移动 10 像素。⌘ 调整右下边，⌥ 调整左上边。C 复制颜色，逗号和句号回看截图。</p>
        <p>双击隐藏，⇧ 双击缩略，空格重新标注，P 穿透。可从菜单栏恢复鼠标操作。</p>
        <div class="shot-perm-actions">
          <WaoButton @click="manageShots('togglePins')">隐藏或显示全部</WaoButton>
          <WaoButton @click="manageShots('restoreLast')">恢复上一张贴图</WaoButton>
          <WaoButton @click="manageShots('recoverPins')">关闭鼠标穿透</WaoButton>
          <WaoButton v-for="name in screenshotPerms.groups" :key="name" @click="manageShots('group:' + name)">切换分组「{{ name }}」</WaoButton>
        </div>
        <p>最近 {{ screenshotPerms.historyCount || 0 }} / 10 张，仅保留已完成的截图。{{ screenshotPerms.archive ? "已开启本机加密保存，解锁此账号时恢复贴图。" : "仅保留在内存中，锁定或退出后清空。" }}</p>
        <div class="shot-perm-actions">
          <WaoButton :disabled="managingShots" @click="manageShots(screenshotPerms.archive ? 'disableArchive' : 'enableArchive')">{{ screenshotPerms.archive ? "关闭恢复并清除存档" : "在本机加密保存历史与贴图" }}</WaoButton>
          <WaoButton :disabled="managingShots" @click="manageShots('clearHistory')">清空截图历史</WaoButton>
        </div>
        <template v-if="shotPreferences">
          <label class="shortcut-row">文件名前缀
            <input v-model="shotPreferences.prefix" maxlength="40" placeholder="WAO截图 / WAO贴图" :disabled="savingShotPreferences" />
          </label>
          <p>保存时仍会确认位置和文件名，默认目录为 {{ shotPreferences.directory || "系统上次使用的位置" }}</p>
          <div class="shot-perm-actions">
            <label><input type="checkbox" v-model="shotPreferences.auto_save" :disabled="savingShotPreferences" />完成后自动保存静态截图到所选目录或下载目录</label>
            <label><input type="checkbox" v-model="shotPreferences.sound" :disabled="savingShotPreferences" />截图提示音</label>
            <label><input type="checkbox" v-model="shotPreferences.border" :disabled="savingShotPreferences" />贴图边框</label>
            <label><input type="checkbox" v-model="shotPreferences.shadow" :disabled="savingShotPreferences" />贴图阴影</label>
          </div>
          <div class="shot-perm-actions">
            <WaoButton :disabled="savingShotPreferences" @click="saveShotPreferences()">保存偏好</WaoButton>
            <WaoButton :disabled="savingShotPreferences" @click="saveShotPreferences('choose')">选择目录并保存</WaoButton>
            <WaoButton v-if="shotPreferences.directory" :disabled="savingShotPreferences" @click="saveShotPreferences('reset')">恢复默认目录</WaoButton>
          </div>
        </template>
        <p v-if="screenshotStatusMsg" role="status">{{ screenshotStatusMsg }}</p>
      </template>
      <p v-else>本机截图、窗口/控件吸附、贴图与系统离线 OCR 已就绪。</p>
      <h3 data-mac-setting="mac-update" tabindex="-1">版本更新</h3>
      <div v-if="!windows" class="desktop-health-row" data-testid="desktop-health-row">
        <span class="desktop-health-summary">
          {{
            desktopHealth?.summary ||
            (installedVersion ? `v${installedVersion} · 主干状态待读取` : "桌面状态待读取")
          }}
        </span>
        <WaoButton
          size="sm"
          :disabled="softReloading"
          @click="softReloadMainWebview"
          >{{ softReloading ? "重载中…" : "温和重载界面" }}</WaoButton
        >
      </div>
      <p v-if="softReloadNotice" class="desktop-health-notice" role="status">{{ softReloadNotice }}</p>
      <p v-if="installedVersion">安装包版本 {{ installedVersion }}</p>
      <p v-if="ui">界面版本 UI {{ ui.version }}</p>
      <p v-if="ui?.pending" role="status">界面更新已就绪 · UI {{ ui.pending }}</p>
      <WaoButton v-if="ui?.pending" :disabled="updating || updater.state.phase === 'building'" @click="applyUi">保存并刷新</WaoButton>
      <p v-if="ui?.recovery">界面资源缺失，下次启动恢复上一版。</p>
      <p v-if="uiMessage" role="status">{{ uiMessage }}</p>
      <p>{{ updater.state.message }}</p>
      <details v-if="updaterChangeItems.length" class="updater-changes">
        <summary>落后 {{ updater.state.behind }} 个版本 · 最近更新</summary>
        <ul :class="{ 'with-times': hasUpdaterChangeMeta }">
          <li v-for="(item, index) in updaterChangeItems" :key="index">
            <template v-if="hasUpdaterChangeMeta">
              <span class="updater-change-meta">
                <template v-if="hasUpdaterChangeTimes">
                  <time
                    v-if="item.time"
                    class="updater-change-time"
                    :datetime="item.time.iso"
                    :title="item.time.full"
                  >{{ item.time.short }}</time>
                  <span v-else class="updater-change-time" aria-hidden="true">—</span>
                </template>
                <span
                  v-if="hasUpdaterChangeAuthors"
                  class="updater-change-author"
                  :title="item.rawAuthor || undefined"
                >{{ item.author || '—' }}</span>
              </span>
              <span class="updater-change-title">{{ item.title }}</span>
            </template>
            <template v-else>{{ item.title }}</template>
          </li>
        </ul>
      </details>
      <WaoButton v-if="updater.state.phase === 'available'" :disabled="applyingUi" @click="updater.restart">{{ updater.state.problem ? '重试升级' : '就绪后重启升级' }}</WaoButton>
      <WaoButton v-else-if="updater.state.phase === 'ready'" :disabled="applyingUi" @click="updater.restart">重启并升级</WaoButton>
      <WaoButton
        v-else
        :disabled="
          (windows && !session.online) || updating || ['checking', 'building'].includes(updater.state.phase)
        "
        @click="updater.check(true); checkUi(true)"
        >检查更新</WaoButton
      >
      <h3 data-mac-setting="mac-backup" tabindex="-1">加密备份</h3>
      <p>请先单独保管恢复密钥。换电脑恢复时需要它。</p>
      <WaoButton
        @click="
          call<string>('recovery')
            .then((v) => (recovery = v))
            .catch(fail)
        "
        >查看恢复密钥</WaoButton
      >
      <p v-if="recovery">
        <code>{{ recovery }}</code> <button @click="recovery = ''">隐藏</button>
      </p>
      <p v-if="session.online || session.canConnect">
        {{
          session.serverEnabled === "1"
            ? "已开启每日服务器备份。"
            : "点击「立即备份」并确认，即可开启每日服务器备份。"
        }}
        <span v-if="!session.folder">只备份到 WAO 服务器，无需选文件夹。</span>
      </p>
      <p v-else>当前离线，仅可备份到所选文件夹。</p>
      <WaoButton
        :disabled="busy || (!session.online && !session.canConnect && !session.folder)"
        @click="backup()"
        >立即备份</WaoButton
      >
      <p role="status" v-if="backupStatus">{{ backupStatus }}</p>
      <h4>备份文件夹（可选）</h4>
      <p>
        每天额外保存一份加密副本。可选已挂载的另一台电脑共享目录、外置硬盘或云盘同步文件夹。
      </p>
      <WaoButton
        @click="
          call<Session>('folder')
            .then((v) => (session = v))
            .catch(fail)
        "
        >{{ session.folder ? "更换备份文件夹" : "选择备份文件夹" }}</WaoButton
      >

      <p v-if="session.folder">{{ session.folder }}</p>
      <p v-if="session.lastBackup">
        文件夹 ·
        {{ new Date(Number(session.lastBackup) * 1000).toLocaleString() }} ·
        {{
          cloudStatus === 1
            ? "iCloud 已上传"
            : cloudStatus === -1
              ? "iCloud 上传失败"
              : "已写入目录，使用云盘时请在对应客户端确认上传"
        }}
      </p>
      <p v-if="session.lastServer">
        服务器已校验 ·
        {{ new Date(Number(session.lastServer) * 1000).toLocaleString() }}
      </p>
      <h3>从备份恢复</h3>
      <p>
        先预览，再按条恢复为新副本。恢复个人正文与本机附件，不会覆盖现有内容。
      </p>
      <input
        v-model="restoreKey"
        placeholder="本机可留空，换机输入恢复密钥"
        type="password"
      />
      <WaoButton :disabled="busy" @click="restore()">选择本机备份</WaoButton>
      <WaoButton
        v-if="session.online || session.canConnect"
        @click="
          ensureConnected(true)
            .then(() => call<typeof backups>('backups'))
            .then((v) => (backups = v))
            .catch(fail)
        "
        >服务器备份</WaoButton
      >
      <div v-for="b in backups" :key="b.digest">
        <button @click="restore(b)">{{ b.created }} · 预览</button>
      </div>
      <details v-for="r in preview" :key="r.key">
        <summary>{{ labels[r.value.kind] }} · {{ r.value.title }}</summary>
        <pre>{{ r.value.body }}</pre>
        <WaoButton @click="recover(r)">恢复为副本</WaoButton>
      </details>
    </template>
  </dialog>
  <dialog
    ref="confirmation"
    class="storage decision"
    :aria-label="upgradeTitle || '确认操作'"
    aria-describedby="decision-detail"
    @cancel.prevent="finishDecision(false)"
  >
    <strong v-if="upgradeTitle">{{ upgradeTitle }}</strong>
    <p id="decision-detail">{{ promptText }}</p>
    <div class="decision-actions">
      <WaoButton @click="finishDecision(false)">{{ decisionCancelLabel || (upgradeTitle ? "稍后升级" : "取消") }}</WaoButton>
      <WaoButton :variant="forceUpgrade ? 'danger' : upgradeTitle ? 'primary' : 'secondary'" @click="finishDecision(true)">
        {{ decisionConfirmLabel || (forceUpgrade ? "强制升级" : upgradeTitle ? "保存并继续升级" : "确认继续") }}
      </WaoButton>
    </div>
  </dialog>
</template>
<style scoped>
.login-progress {
  position: fixed;
  inset: 45% var(--wao-space-2) auto;
  text-align: center;
  color: var(--wao-text-secondary);
  pointer-events: none;
}
.shortcut-row {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: center;
  gap: var(--wao-space-2);
  margin-block: var(--wao-space-1);
}
.shortcut-row input { min-width: 0; }
.shortcut-row-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.shortcut-subhead {
  margin-block: var(--wao-space-2) var(--wao-space-1);
  font-size: 0.92rem;
}
.shortcut-scope-badge {
  display: inline-block;
  margin-inline-start: 6px;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 0.72rem;
  line-height: 1.4;
  background: var(--wao-surface-subtle, rgba(67, 88, 214, 0.12));
  color: var(--wao-text-secondary);
}
.shortcut-scope-badge.is-inapp {
  background: rgba(16, 185, 129, 0.14);
}
.shot-perm-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.decision-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--wao-space-2);
}
@media (max-width: 360px) {
  .decision-actions { display: grid; grid-template-columns: 1fr; }
}
.storage.decision {
  box-sizing: border-box;
  width: min(420px, 90vw);
}
.storage {
  border: 1px solid var(--wao-line);
  border-radius: 16px;
  background: var(--wao-bg, #fff);
  color: var(--wao-text);
  width: min(560px, 90vw);
  max-height: 80vh;
  margin: auto;
  padding: 24px;
  line-height: 1.7;
  overflow-wrap: anywhere;
  box-shadow: 0 16px 60px #11182720;
}
.storage.upgrade {
  box-sizing: border-box;
  width: min(432px, calc(100vw - 32px));
  padding: 0;
  outline: none;
  background: var(--wao-bg-card);
  box-shadow: var(--wao-shadow-dialog);
}
.storage::backdrop {
  background: rgb(21 28 50 / 25%);
}
header {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--wao-bg);
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 17px;
}
header button {
  border: 0;
  background: none;
  color: inherit;
  font-size: 18px;
  cursor: pointer;
}
h3 {
  font-size: 15px;
  margin: 18px 0 6px;
}
p {
  margin: 8px 0;
  color: var(--wao-text-secondary);
}
input:not([type="checkbox"]) {
  border: 1px solid var(--wao-line);
  border-radius: 8px;
  background: transparent;
  color: inherit;
  padding: 6px 8px;
}
button {
  margin: 4px 6px 4px 0;
}
pre {
  white-space: pre-wrap;
  max-height: 220px;
  overflow: auto;
}
.saved-copies summary {
  cursor: pointer;
  padding-block: var(--wao-space-1);
}
.saved-copies details {
  padding-inline-start: var(--wao-space-3);
}
.saved-copies pre {
  user-select: text;
  -webkit-user-select: text;
}
.media-cache-box {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin: 10px 0;
  color: var(--wao-text-secondary);
  font-size: 13px;
}
.asset-issues {
  margin: 10px 0;
}
.asset-issue-toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 8px 0;
}
.asset-issue-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  margin-top: 6px;
  border: 1px solid var(--wao-line);
  border-radius: 10px;
  background: var(--wao-bg-card);
}
.asset-issue-meta {
  display: grid;
  gap: 2px;
  min-width: 0;
  font-size: 13px;
}
.asset-issue-meta span {
  color: var(--wao-text-secondary);
}
.asset-path {
  font-size: 12px;
  color: var(--wao-text-secondary);
  overflow-wrap: anywhere;
}
.asset-issue-actions {
  display: flex;
  flex-shrink: 0;
  gap: 6px;
}
.updater-changes ul.with-times {
  list-style: none;
  padding-left: 0;
}
.updater-changes ul.with-times li {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 2px 10px;
  align-items: baseline;
  margin-top: 6px;
}
.updater-change-meta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}
.updater-change-time {
  min-width: 74px;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--wao-text-secondary);
  white-space: nowrap;
}
.updater-change-author {
  display: inline-block;
  min-width: 36px;
  padding: 0 6px;
  border: 1px solid var(--wao-line);
  border-radius: 999px;
  background: var(--wao-bg-sub);
  color: var(--wao-text-secondary);
  font-size: 12px;
  line-height: 1.5;
  text-align: center;
}
.updater-change-title {
  min-width: 0;
}
.desktop-health-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  margin: 8px 0;
  border: 1px solid var(--wao-line);
  border-radius: 10px;
  background: var(--wao-bg-card);
}
.desktop-health-summary {
  min-width: 0;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  color: var(--wao-text);
}
.desktop-health-notice {
  margin: 4px 0 8px;
  font-size: 12px;
  color: var(--wao-text-secondary);
}
</style>
