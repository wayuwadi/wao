<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import { useUiStore } from '@/stores/ui'
import { SHORTCUT_GROUPS } from '@/composables/shortcuts'
import { useShortcutSettingsStore } from '@/stores/shortcuts'
import { desktopHost } from '@/utils/desktopHost'
import {
  QUICK_OPEN_CHANGED_EVENT,
  buildQuickOpenItemStates,
  formatQuickOpenShortcutDisplay,
  readQuickOpenConfig,
  type QuickOpenShortcutItemState,
} from '@/utils/globalQuickShortcuts'
import {
  DEFAULT_SHORTCUT_SETTINGS,
  SHORTCUT_ACTIONS,
  cloneShortcutSettings,
  displayShortcut,
  shortcutFromEvent,
  type ConfigurableShortcutAction,
  type ShortcutSettings,
} from '@/utils/shortcutConfig'

const router = useRouter()
const ui = useUiStore()
const store = useShortcutSettingsStore()
const draft = ref<ShortcutSettings>(cloneShortcutSettings(store.settings))
const localError = ref('')
const quickOpenItems = ref<QuickOpenShortcutItemState[]>([])
const isMac = typeof navigator === 'undefined' ? true : !/Windows/i.test(navigator.userAgent)

function refreshQuickOpen() {
  const native = desktopHost()?.quickShortcuts
  quickOpenItems.value = native ? native.read() : buildQuickOpenItemStates(readQuickOpenConfig())
}
refreshQuickOpen()
onMounted(() => {
  window.addEventListener(QUICK_OPEN_CHANGED_EVENT, refreshQuickOpen)
  window.addEventListener('storage', refreshQuickOpen)
})
onBeforeUnmount(() => {
  window.removeEventListener(QUICK_OPEN_CHANGED_EVENT, refreshQuickOpen)
  window.removeEventListener('storage', refreshQuickOpen)
})

function openQuickShortcutSettings() {
  ui.closeHelp()
  void router.push({ path: '/settings', query: { tab: 'shortcuts' } })
}

function quickKeyTokens(shortcut: string): string[] {
  const formatted = formatQuickOpenShortcutDisplay(shortcut, isMac)
  return formatted ? formatted.split(' ') : []
}
watch(
  () => store.settings,
  (settings) => {
    draft.value = cloneShortcutSettings(settings)
  },
  { deep: true },
)
void store.load()

/** 把「⌘/Ctrl K」「G H」拆成一个个按键胶囊。 */
function keys(combo: string): string[] {
  return combo.split(' ')
}

function capture(
  scope: 'window' | 'global',
  action: ConfigurableShortcutAction,
  event: KeyboardEvent,
) {
  event.preventDefault()
  event.stopPropagation()
  localError.value = ''
  if ((event.key === 'Backspace' || event.key === 'Delete') && scope === 'global') {
    draft.value.global[action] = ''
    return
  }
  const shortcut = shortcutFromEvent(event)
  if (!shortcut) {
    if (!['Alt', 'Shift', 'Control', 'Meta'].includes(event.key))
      localError.value = '请同时按住 Ctrl/⌘、Alt/⌥ 或 Shift，再按一个字母或数字'
    return
  }
  draft.value[scope][action] = shortcut
}

async function save() {
  localError.value = ''
  try {
    await store.save(draft.value)
  } catch (cause) {
    localError.value = cause instanceof Error ? cause.message : '快捷键配置保存失败，请重试'
  }
}

function reset() {
  draft.value = cloneShortcutSettings(DEFAULT_SHORTCUT_SETTINGS)
  localError.value = ''
}
</script>

<template>
  <SettingsDialogShell
    title="键盘快捷键"
    description="查看常用快捷键，或自定义全局与窗口内组合键"
    icon="ri-keyboard-line"
    appearance="compact"
    width="640px"
    height="min(680px, calc(100dvh - 48px))"
    @close="ui.closeHelp()"
  >
    <div class="shortcuts-body">
      <div class="groups">
        <div class="group configurable">
          <div class="group-title-bar">
            <div class="group-title">全局快捷打开（可在设置中自定义与切换悬浮）</div>
            <WaoButton variant="ghost" size="small" @click="openQuickShortcutSettings">
              前往设置修改
            </WaoButton>
          </div>
          <div v-for="item in quickOpenItems" :key="item.id" class="row">
            <span class="desc">
              {{ item.label }}
              <span class="quick-mode-tag">{{ item.floating ? '悬浮' : '主窗' }}</span>
            </span>
            <span class="keys">
              <template v-if="item.shortcut">
                <kbd v-for="(k, j) in quickKeyTokens(item.shortcut)" :key="j">{{ k }}</kbd>
              </template>
              <span v-else class="quick-disabled">未启用</span>
            </span>
          </div>
        </div>

        <div class="group configurable">
          <div class="group-title">可配置快捷键</div>
          <p class="hint">
            点输入框后直接按新组合键。系统级快捷键仅在 WAO 桌面客户端运行时生效，按 Delete 可关闭。
          </p>
          <div v-for="item in SHORTCUT_ACTIONS" :key="item.id" class="config-row">
            <span class="desc"
              ><b>{{ item.label }}</b
              ><small>{{ item.description }}</small></span
            >
            <label
              >窗口内<input
                :value="displayShortcut(draft.window[item.id])"
                readonly
                :aria-label="`${item.label}窗口内快捷键`"
                @keydown="capture('window', item.id, $event)"
            /></label>
            <label
              >系统级<input
                :value="displayShortcut(draft.global[item.id]) || '未启用'"
                readonly
                :aria-label="`${item.label}系统级快捷键`"
                @keydown="capture('global', item.id, $event)"
            /></label>
          </div>
          <div class="save-actions">
            <WaoButton
              variant="secondary"
              size="small"
              :disabled="store.state === 'saving'"
              @click="reset"
            >
              恢复默认
            </WaoButton>
            <WaoButton
              variant="primary"
              size="small"
              :loading="store.state === 'saving'"
              @click="save"
            >
              {{
                store.state === 'saving'
                  ? '保存中…'
                  : store.state === 'error'
                    ? '重试保存'
                    : '保存配置'
              }}
            </WaoButton>
          </div>
          <p v-if="localError || store.error" class="config-error" role="alert">
            {{ localError || store.error }}
          </p>
          <p v-else-if="store.state === 'loading'" class="config-status" aria-busy="true"></p>
          <p v-else-if="store.state === 'saved'" class="config-status saved" role="status">
            快捷键已保存并同步到桌面客户端
          </p>
        </div>

        <div v-for="g in SHORTCUT_GROUPS" :key="g.title" class="group">
          <div class="group-title">{{ g.title }}</div>
          <div v-for="(row, i) in g.items" :key="i" class="row">
            <span class="desc">{{ row[1] }}</span>
            <span class="keys">
              <kbd v-for="(k, j) in keys(row[0])" :key="j">{{ k }}</kbd>
            </span>
          </div>
        </div>
      </div>
    </div>

    <template #footer>
      <div class="shortcuts-footer">
        <span class="foot-hint">按 <kbd>?</kbd> 或 <kbd>Esc</kbd> 关闭</span>
        <WaoButton variant="ghost" size="small" @click="ui.closeHelp()">关闭</WaoButton>
      </div>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.shortcuts-body {
  padding: var(--wao-space-2) var(--wao-space-3);
}
.groups {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--wao-space-2) var(--wao-space-3);
}
.configurable {
  grid-column: 1 / -1;
}
.hint {
  margin: 0 0 var(--wao-space-1);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
}
.config-row {
  display: grid;
  grid-template-columns: minmax(140px, 1fr) 150px 150px;
  gap: 10px;
  align-items: center;
  padding: var(--wao-space-1) 0;
  border-bottom: 1px solid var(--wao-divider);
}
.config-row .desc {
  display: grid;
  gap: 2px;
}
.config-row .desc small {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.config-row label {
  display: grid;
  gap: 4px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.config-row input {
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  padding: 6px 8px;
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.config-row input:focus-visible {
  border-color: var(--wao-primary);
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}
.save-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--wao-space-1);
  margin-top: 10px;
}
.config-error,
.config-status {
  margin: var(--wao-space-1) 0 0;
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-caption);
  text-align: right;
}
.config-status {
  color: var(--wao-text-3);
}
.config-status.saved {
  color: var(--wao-success-strong);
}
@media (max-width: 560px) {
  .shortcuts-body {
    padding: var(--wao-space-2);
  }
  .groups {
    grid-template-columns: 1fr;
  }
  .config-row {
    grid-template-columns: 1fr 1fr;
  }
  .config-row .desc {
    grid-column: 1 / -1;
  }
}
.group-title-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  margin-bottom: 4px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--wao-divider);
}
.group-title-bar .group-title {
  margin-bottom: 0;
  padding-bottom: 0;
  border-bottom: 0;
}
.quick-mode-tag {
  margin-left: 6px;
  padding: 1px 6px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.quick-disabled {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.group-title {
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text-3);
  margin-bottom: 4px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--wao-divider);
}
.row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 0;
}
.desc {
  flex: 1;
  min-width: 0;
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
}
.keys {
  display: inline-flex;
  gap: 4px;
  flex-shrink: 0;
}
kbd {
  font-family: inherit;
  font-size: var(--wao-font-caption);
  min-width: 20px;
  text-align: center;
  padding: 2px 6px;
  border: 1px solid var(--wao-line-strong);
  border-bottom-width: 2px;
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-sub);
  color: var(--wao-text);
}
.shortcuts-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
}
.foot-hint {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.foot-hint kbd {
  margin: 0 2px;
}
</style>
