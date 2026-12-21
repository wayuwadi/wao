<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { desktopHost } from '@/utils/desktopHost'
import {
  QUICK_OPEN_CHANGED_EVENT,
  QUICK_OPEN_SHORTCUTS,
  buildQuickOpenItemStates,
  cloneQuickOpenConfig,
  createDefaultQuickOpenConfig,
  findQuickOpenShortcutConflicts,
  formatQuickOpenShortcutDisplay,
  notifyQuickOpenShortcutsChanged,
  readQuickOpenConfig,
  recordQuickOpenShortcutFromEvent,
  validateQuickOpenShortcut,
  writeQuickOpenConfig,
  type QuickOpenShortcutConfig,
  type QuickOpenShortcutId,
  type QuickOpenShortcutItemState,
} from '@/utils/globalQuickShortcuts'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoCard from '@/components/ui/WaoCard.vue'

const desktop = desktopHost()
const nativeBridge = computed(() => desktop?.quickShortcuts)
const isMac = computed(() =>
  typeof navigator === 'undefined' ? true : !/Windows/i.test(navigator.userAgent),
)

const items = ref<QuickOpenShortcutItemState[]>([])
const rowErrors = ref<Partial<Record<QuickOpenShortcutId, string>>>({})
const statusMessage = ref('')
const globalError = ref('')
const busy = ref(false)
const recordingId = ref<QuickOpenShortcutId | null>(null)
let pauseActive = false

function readCurrentConfig(): QuickOpenShortcutConfig {
  if (nativeBridge.value) {
    const list = nativeBridge.value.read()
    const cfg = createDefaultQuickOpenConfig()
    for (const item of list) {
      cfg[item.id] = { shortcut: item.shortcut, floating: item.floating }
    }
    return cfg
  }
  return readQuickOpenConfig()
}

function refresh(preserveErrors = false) {
  if (nativeBridge.value) {
    items.value = nativeBridge.value.read()
  } else {
    items.value = buildQuickOpenItemStates(readQuickOpenConfig())
  }
  if (!preserveErrors) {
    rowErrors.value = {}
  }
}

const hasAnyNonDefault = computed(() =>
  items.value.some(
    (item) => item.shortcut !== item.defaultShortcut || item.floating !== item.defaultFloating,
  ),
)

function isItemDefault(item: QuickOpenShortcutItemState): boolean {
  return item.shortcut === item.defaultShortcut && item.floating === item.defaultFloating
}

function formatKey(shortcut: string): string {
  return formatQuickOpenShortcutDisplay(shortcut, isMac.value)
}

async function setPaused(paused: boolean) {
  if (pauseActive === paused) return
  pauseActive = paused
  if (!nativeBridge.value) return
  try {
    await nativeBridge.value.setRecordingPaused(paused)
  } catch {
    if (paused) pauseActive = false
  }
}

async function beginRecord(id: QuickOpenShortcutId, event: MouseEvent) {
  if (busy.value) return
  const button = event.currentTarget as HTMLButtonElement
  button.focus()
  recordingId.value = id
  rowErrors.value = { ...rowErrors.value, [id]: undefined }
  globalError.value = ''
  statusMessage.value = ''
  await setPaused(true)
}

async function cancelRecord(resume = true) {
  if (!recordingId.value && !pauseActive) return
  recordingId.value = null
  if (resume) await setPaused(false)
}

async function commitConfig(
  next: QuickOpenShortcutConfig,
  successText = '快捷键设置已保存并立即生效',
) {
  if (busy.value) {
    if (pauseActive) await setPaused(false)
    return
  }
  busy.value = true
  globalError.value = ''
  statusMessage.value = ''
  try {
    if (nativeBridge.value) {
      const result = await nativeBridge.value.save(next)
      // Native save() restores/re-registers hotkeys on both success and early exit.
      pauseActive = false
      items.value = result.items
      rowErrors.value = { ...result.errors }
      if (result.ok) {
        statusMessage.value = successText
      } else {
        globalError.value = result.message || '部分快捷键未能生效，请检查冲突提示'
      }
      return
    }

    // Web browser graceful fallback: validate, check conflicts, persist to localStorage without IPC.
    const validationErrors: Partial<Record<QuickOpenShortcutId, string>> = {}
    const normalized = cloneQuickOpenConfig(next)
    for (const def of QUICK_OPEN_SHORTCUTS) {
      const check = validateQuickOpenShortcut(normalized[def.id].shortcut)
      if (!check.valid) {
        validationErrors[def.id] = check.error
      } else {
        normalized[def.id].shortcut = check.normalized
      }
    }
    if (Object.keys(validationErrors).length > 0) {
      rowErrors.value = validationErrors
      globalError.value = Object.values(validationErrors)[0] || '快捷键格式无效'
      return
    }
    const conflicts = findQuickOpenShortcutConflicts(normalized)
    if (Object.keys(conflicts).length > 0) {
      rowErrors.value = conflicts
      globalError.value = Object.values(conflicts)[0] || '快捷键存在冲突'
      return
    }
    writeQuickOpenConfig(normalized)
    notifyQuickOpenShortcutsChanged()
    items.value = buildQuickOpenItemStates(normalized)
    rowErrors.value = {}
    statusMessage.value = successText
  } catch (cause) {
    globalError.value = cause instanceof Error ? cause.message : '保存快捷键失败，请重试'
    if (pauseActive) await setPaused(false)
  } finally {
    busy.value = false
  }
}

async function onRecordKeydown(id: QuickOpenShortcutId, event: KeyboardEvent) {
  if (recordingId.value !== id || event.key === 'Tab') return
  event.preventDefault()
  event.stopPropagation()

  if (event.key === 'Escape') {
    await cancelRecord(true)
    return
  }

  if (event.key === 'Backspace' || event.key === 'Delete') {
    recordingId.value = null
    const next = readCurrentConfig()
    next[id].shortcut = ''
    await commitConfig(next, '已停用该快捷键')
    return
  }

  if (event.repeat || ['Meta', 'Control', 'Shift', 'Alt'].includes(event.key)) return

  const combo = recordQuickOpenShortcutFromEvent(event)
  if (!combo) {
    rowErrors.value = {
      ...rowErrors.value,
      [id]: '请按住 ⌘、⌥ 或 ⌃（可搭配 ⇧）再按一个字母、数字、/ 或功能键',
    }
    return
  }

  const next = readCurrentConfig()
  next[id].shortcut = combo

  const extra = nativeBridge.value?.extraOccupied() ?? []
  const conflicts = findQuickOpenShortcutConflicts(next, extra)
  if (conflicts[id]) {
    rowErrors.value = { ...rowErrors.value, [id]: conflicts[id] }
    return
  }

  recordingId.value = null
  await commitConfig(next)
}

async function clearItemShortcut(id: QuickOpenShortcutId) {
  if (busy.value) return
  recordingId.value = null
  const next = readCurrentConfig()
  next[id].shortcut = ''
  await commitConfig(next, '已清空并停用该快捷键')
}

async function toggleItemFloating(id: QuickOpenShortcutId, floating: boolean) {
  if (busy.value) return
  const next = readCurrentConfig()
  next[id].floating = floating
  await commitConfig(next, floating ? '已切换为悬浮窗打开并立即生效' : '已切换为主窗口打开并立即生效')
}

async function resetItem(id: QuickOpenShortcutId) {
  if (busy.value) return
  recordingId.value = null
  const def = QUICK_OPEN_SHORTCUTS.find((item) => item.id === id)
  if (!def) return
  const next = readCurrentConfig()
  next[id] = { shortcut: def.defaultShortcut, floating: def.defaultFloating }
  await commitConfig(next, `已恢复「${def.label}」默认配置`)
}

async function resetAll() {
  if (busy.value) {
    if (pauseActive) await setPaused(false)
    return
  }
  recordingId.value = null
  if (nativeBridge.value) {
    busy.value = true
    globalError.value = ''
    statusMessage.value = ''
    try {
      const result = await nativeBridge.value.resetAll()
      pauseActive = false
      items.value = result.items
      rowErrors.value = { ...result.errors }
      if (result.ok) {
        statusMessage.value = '已一键恢复全部 7 项默认配置并立即生效'
      } else {
        globalError.value = result.message || '部分默认快捷键已被占用，请按提示调整'
      }
    } catch (cause) {
      globalError.value = cause instanceof Error ? cause.message : '恢复默认失败，请重试'
      if (pauseActive) await setPaused(false)
    } finally {
      busy.value = false
    }
    return
  }
  await commitConfig(createDefaultQuickOpenConfig(), '已一键恢复全部 7 项默认配置')
}

function onExternalChange() {
  if (!busy.value && !recordingId.value) refresh(true)
}

function onWindowInterrupt() {
  if (recordingId.value || pauseActive) void cancelRecord(true)
}

function onVisibilityChange() {
  if (document.hidden && (recordingId.value || pauseActive)) void cancelRecord(true)
}

onMounted(() => {
  refresh()
  window.addEventListener(QUICK_OPEN_CHANGED_EVENT, onExternalChange)
  window.addEventListener('storage', onExternalChange)
  window.addEventListener('blur', onWindowInterrupt)
  window.addEventListener('pagehide', onWindowInterrupt)
  document.addEventListener('visibilitychange', onVisibilityChange)
})

onBeforeUnmount(() => {
  window.removeEventListener(QUICK_OPEN_CHANGED_EVENT, onExternalChange)
  window.removeEventListener('storage', onExternalChange)
  window.removeEventListener('blur', onWindowInterrupt)
  window.removeEventListener('pagehide', onWindowInterrupt)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  if (recordingId.value || pauseActive) void cancelRecord(true)
})
</script>

<template>
  <div class="quick-shortcuts-panel">
    <div class="panel-head">
      <div class="panel-head-text">
        <strong class="panel-title">全局快捷打开与悬浮模式</strong>
        <p class="panel-desc">
          <template v-if="nativeBridge">
            点击快捷键按钮录制新组合键，保存后立即生效，无需重启。录制期间自动暂停已有全局热键。
          </template>
          <template v-else>
            以下配置保存在本机；跨应用全局热键在 WAO Mac 桌面版中自动注册生效，悬浮打开偏好同样同步适用。
          </template>
        </p>
      </div>
      <WaoButton
        variant="ghost"
        :disabled="busy || !hasAnyNonDefault"
        @mousedown.prevent
        @click="resetAll"
      >
        一键恢复默认
      </WaoButton>
    </div>

    <WaoCard class="shortcuts-card">
      <div
        v-for="item in items"
        :key="item.id"
        class="shortcut-item"
        :data-shortcut-id="item.id"
      >
        <div class="shortcut-main">
          <span class="item-icon"><i :class="item.icon" aria-hidden="true" /></span>
          <div class="item-text">
            <div class="item-title-row">
              <strong class="item-label">{{ item.label }}</strong>
              <span class="mode-badge" :class="{ floating: item.floating }">
                {{ item.floating ? '悬浮窗' : '主窗口' }}
              </span>
            </div>
            <small class="item-hint">{{ item.floating ? item.floatingHint : item.mainHint }}</small>
            <p v-if="rowErrors[item.id]" class="row-error" role="alert">
              {{ rowErrors[item.id] }}
            </p>
          </div>
        </div>

        <div class="shortcut-controls">
          <button
            type="button"
            class="record-btn"
            :class="{ recording: recordingId === item.id, empty: !item.shortcut }"
            :disabled="busy"
            :aria-label="`录制${item.label}快捷键`"
            @click="beginRecord(item.id, $event)"
            @keydown.capture="onRecordKeydown(item.id, $event)"
            @blur="recordingId === item.id && cancelRecord(true)"
          >
            {{
              recordingId === item.id
                ? '请按组合键 · Esc 取消'
                : formatKey(item.shortcut) || '未启用 · 点击录制'
            }}
          </button>

          <label class="floating-switch-wrap" :title="item.floating ? '当前使用悬浮窗打开' : '当前在主窗口打开'">
            <span class="switch-label">悬浮</span>
            <span class="switch-control">
              <input
                type="checkbox"
                role="switch"
                :checked="item.floating"
                :aria-checked="item.floating"
                :aria-label="`${item.label}悬浮打开`"
                :disabled="busy"
                @change="toggleItemFloating(item.id, ($event.target as HTMLInputElement).checked)"
              />
              <span class="switch-track" aria-hidden="true" />
            </span>
          </label>

          <div class="item-ops">
            <button
              type="button"
              class="op-btn"
              :disabled="busy || !item.shortcut"
              :title="`清空并停用${item.label}快捷键`"
              :aria-label="`清空${item.label}快捷键`"
              @mousedown.prevent
              @click="clearItemShortcut(item.id)"
            >
              清空
            </button>
            <button
              type="button"
              class="op-btn"
              :disabled="busy || isItemDefault(item)"
              :title="`恢复${item.label}默认配置`"
              :aria-label="`恢复${item.label}默认`"
              @mousedown.prevent
              @click="resetItem(item.id)"
            >
              恢复默认
            </button>
          </div>
        </div>
      </div>
    </WaoCard>

    <p v-if="globalError" class="panel-feedback error" role="alert">{{ globalError }}</p>
    <p v-else-if="statusMessage" class="panel-feedback ok" role="status">{{ statusMessage }}</p>
  </div>
</template>

<style scoped>
.quick-shortcuts-panel {
  display: grid;
  gap: var(--wao-space-1);
  margin: var(--wao-space-2) 0;
}
.panel-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--wao-space-2);
}
.panel-head-text {
  display: grid;
  gap: 4px;
  min-width: 0;
}
.panel-title {
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}
.panel-desc {
  margin: 0;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
  line-height: 1.55;
}
.shortcuts-card {
  display: grid;
  padding: 0 16px;
}
.shortcut-item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px var(--wao-space-2);
  padding: 14px 0;
  border-bottom: 1px solid var(--wao-divider);
}
.shortcut-item:last-child {
  border-bottom: 0;
}
.shortcut-main {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  flex: 1 1 240px;
  min-width: 0;
}
.item-icon {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-primary-text);
  flex-shrink: 0;
  font-size: var(--wao-font-section);
}
.item-text {
  display: grid;
  gap: 3px;
  min-width: 0;
}
.item-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.item-label {
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}
.mode-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: var(--wao-radius-pill);
  font-size: var(--wao-font-caption);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  border: 1px solid var(--wao-line);
}
.mode-badge.floating {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  border-color: var(--wao-primary-line);
}
.item-hint {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  line-height: 1.5;
}
.row-error {
  margin: 4px 0 0;
  font-size: var(--wao-font-caption);
  color: var(--wao-danger-strong);
  line-height: 1.45;
}
.shortcut-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  margin-left: auto;
}
.record-btn {
  min-width: 146px;
  min-height: 34px;
  padding: 5px 12px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  font-family: var(--wao-font);
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
  cursor: pointer;
  text-align: center;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}
.record-btn:hover:not(:disabled) {
  border-color: var(--wao-primary);
  background: var(--wao-bg-card);
}
.record-btn:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}
.record-btn.empty {
  color: var(--wao-text-3);
  font-weight: var(--wao-weight-body);
}
.record-btn.recording {
  border-color: var(--wao-primary);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}
.record-btn:disabled {
  opacity: 0.55;
  cursor: default;
}
.floating-switch-wrap {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  user-select: none;
}
.switch-label {
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
}
.switch-control {
  position: relative;
  width: 36px;
  height: 21px;
  flex-shrink: 0;
}
.switch-control input {
  position: absolute;
  inset: 0;
  margin: 0;
  opacity: 0;
  width: 100%;
  height: 100%;
  cursor: pointer;
}
.switch-track {
  display: block;
  width: 36px;
  height: 21px;
  background: var(--wao-text-weak);
  border-radius: var(--wao-radius-pill);
  pointer-events: none;
}
.switch-track::after {
  content: '';
  display: block;
  position: absolute;
  left: 3px;
  top: 3px;
  width: 15px;
  height: 15px;
  border-radius: 50%;
  background: var(--wao-bg-card);
  transition: transform 0.15s;
}
.switch-control input:checked + .switch-track {
  background: var(--wao-primary);
}
.switch-control input:checked + .switch-track::after {
  transform: translateX(15px);
  background: var(--wao-on-primary);
}
.switch-control input:focus-visible + .switch-track {
  outline: 2px solid var(--wao-primary);
  outline-offset: 3px;
}
.switch-control input:disabled {
  cursor: default;
}
.switch-control input:disabled + .switch-track {
  opacity: 0.5;
}
.item-ops {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.op-btn {
  padding: 4px 8px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  font-family: var(--wao-font);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.op-btn:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.op-btn:disabled {
  opacity: 0.4;
  cursor: default;
}
.panel-feedback {
  margin: 0;
  font-size: var(--wao-font-help);
  line-height: 1.5;
}
.panel-feedback.error {
  color: var(--wao-danger-strong);
}
.panel-feedback.ok {
  color: var(--wao-success-strong);
}
@media (prefers-reduced-motion: reduce) {
  .switch-track::after,
  .record-btn {
    transition: none;
  }
}
@media (max-width: 640px) {
  .panel-head {
    flex-direction: column;
    align-items: stretch;
  }
  .shortcut-controls {
    width: 100%;
    margin-left: 0;
    justify-content: space-between;
  }
}
</style>
