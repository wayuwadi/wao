<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { desktopHost } from '@/utils/desktopHost'
import {
  QUICK_OPEN_CHANGED_EVENT,
  formatQuickOpenShortcutDisplay,
  recordQuickOpenShortcutFromEvent,
} from '@/utils/globalQuickShortcuts'
import { readLookupOptions, type LookupOptions } from '@/composables/lookupPreferences'
import AiSettingsToggleRow from '@/components/ui/AiSettingsToggleRow.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoCard from '@/components/ui/WaoCard.vue'

const props = defineProps<{ owner: string }>()
const desktop = desktopHost()
const mac = desktop?.lookupSettings
const current = ref(mac?.read())
const options = ref(readLookupOptions(props.owner))
const granted = ref<boolean>()
const error = ref('')
const busy = ref(false)
const recording = ref(false)
let pauseActive = false
const rows = [
  ['words', '英文单词', '查询英文单词后自动收录，例如 curious。', 'ri-font-size'],
  ['phrases', '英文短语', '包括普通搭配和动词短语，例如 pursuing a goal。', 'ri-double-quotes-l'],
] as const

function update(field: keyof LookupOptions, value: boolean) {
  try {
    const latest = { ...readLookupOptions(props.owner), [field]: value }
    localStorage.setItem('wao-lookup-options:' + props.owner, JSON.stringify(latest))
    options.value = latest
    error.value = ''
  } catch {
    error.value = '无法保存本机偏好，请检查存储权限后重试'
  }
}
async function refresh() {
  options.value = readLookupOptions(props.owner)
  if (!mac) return
  current.value = mac.read()
  try {
    granted.value = (await desktop?.screenshotPermissions?.())?.accessibility
  } catch {
    granted.value = undefined
  }
}
async function setPaused(paused: boolean) {
  if (pauseActive === paused) return
  pauseActive = paused
  if (!mac?.setRecordingPaused) return
  try {
    await mac.setRecordingPaused(paused)
  } catch {
    if (paused) pauseActive = false
  }
}
async function apply(task: () => Promise<void>, restoresPause = false) {
  if (busy.value) {
    if (pauseActive) await setPaused(false)
    return
  }
  busy.value = true
  recording.value = false
  error.value = ''
  try {
    await task()
    if (restoresPause) pauseActive = false
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
    if (pauseActive) await setPaused(false)
  } finally {
    await refresh()
    busy.value = false
  }
}
function beginRecording(e: MouseEvent) {
  if (busy.value) return
  ;(e.currentTarget as HTMLButtonElement).focus()
  recording.value = true
  error.value = ''
  void setPaused(true)
}
function stopRecording(resume = true) {
  if (!recording.value && !pauseActive) return
  recording.value = false
  if (resume) void setPaused(false)
}
function record(e: KeyboardEvent) {
  if (!recording.value || !mac || e.key === 'Tab') return
  e.stopPropagation()
  e.preventDefault()
  if (e.key === 'Escape') {
    error.value = ''
    stopRecording(true)
    return
  }
  if (e.repeat || ['Meta', 'Control', 'Shift', 'Alt'].includes(e.key)) return
  const combo = recordQuickOpenShortcutFromEvent(e)
  if (!combo) {
    error.value = '请按住 ⌘、⌥ 或 ⌃ 再按一个字母、数字、/ 或功能键'
    return
  }
  recording.value = false
  void apply(() => mac.bind(combo), true)
}
function display(key: string) {
  return formatQuickOpenShortcutDisplay(key, true)
}
function onWindowInterrupt() {
  if (recording.value || pauseActive) stopRecording(true)
}
function onVisibilityChange() {
  if (document.hidden && (recording.value || pauseActive)) stopRecording(true)
}
onMounted(() => {
  void refresh()
  window.addEventListener('focus', refresh)
  window.addEventListener('storage', refresh)
  window.addEventListener(QUICK_OPEN_CHANGED_EVENT, refresh)
  window.addEventListener('blur', onWindowInterrupt)
  window.addEventListener('pagehide', onWindowInterrupt)
  document.addEventListener('visibilitychange', onVisibilityChange)
})
onBeforeUnmount(() => {
  window.removeEventListener('focus', refresh)
  window.removeEventListener('storage', refresh)
  window.removeEventListener(QUICK_OPEN_CHANGED_EVENT, refresh)
  window.removeEventListener('blur', onWindowInterrupt)
  window.removeEventListener('pagehide', onWindowInterrupt)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  if (recording.value || pauseActive) stopRecording(true)
})
</script>
<template>
  <section class="lookup-settings">
    <h1>查词与翻译</h1>
    <p>设置即时生效。收录的词条归当前账号，在登录的设备间同步。</p>
    <h2 data-field="lookup-keys">划词工具条</h2>
    <WaoCard class="group">
      <AiSettingsToggleRow
        title="在 WAO 中划词"
        control-label="在 WAO 中划词"
        icon="ri-cursor-line"
        description="在消息、小记、知识库和待办正文中选中文字，显示查词、解释、保存和复制。"
        :model-value="options.toolbar"
        @update:model-value="update('toolbar', $event)"
      />
      <template v-if="mac && current">
        <AiSettingsToggleRow
          title="在其他 App 中划词"
          control-label="在其他 App 中划词"
          icon="ri-mac-line"
          description="授权后默认开启。拖选或双击文字显示浮条，仅在本机读取选区，点击翻译、解释或保存才发送给 AI。"
          :model-value="current.enabled"
          :disabled="busy"
          @update:model-value="apply(() => mac!.toggle($event))"
        />
        <div class="detail">
          <div>
            <strong
              >辅助功能权限 ·
              {{ granted === undefined ? '待检测' : granted ? '已授权' : '未授权' }}</strong
            >
            <p>{{ granted ? '支持提供文字选区的应用，密码框不会触发。' : '请在系统设置 → 隐私与安全性 → 辅助功能中允许当前 WAO。授权后自动生效。' }}</p>
          </div>
          <WaoButton
            v-if="!granted"
            :disabled="busy"
            @click="apply(() => desktop!.openScreenshotPermissions!('accessibility'))"
            >打开系统设置</WaoButton
          >
          <WaoButton v-else variant="ghost" @click="refresh">重新检测</WaoButton>
        </div>
        <div class="detail">
          <div>
            <strong>全局查词快捷键</strong>
            <p>这台 Mac 通用。选中文字后按快捷键，核对内容并回车查询。</p>
          </div>
          <div class="keys">
            <WaoButton
              aria-label="录制划词快捷键"
              :disabled="busy"
              @click="beginRecording"
              @keydown.capture="record"
              @blur="stopRecording(true)"
            >
              {{ recording ? '请按组合键 · Esc 取消' : display(current.shortcut) || '录制快捷键' }}
            </WaoButton>
            <WaoButton
              v-if="current.shortcut"
              variant="ghost"
              :disabled="busy"
              @mousedown.prevent
              @click="apply(() => mac!.bind(''), true)"
              >停用</WaoButton
            >
            <WaoButton
              v-else
              variant="ghost"
              :disabled="busy"
              @mousedown.prevent
              @click="apply(() => mac!.bind('CommandOrControl+Shift+C'), true)"
              >恢复默认 ⌘ ⇧ C</WaoButton
            >
          </div>
        </div>
      </template>
      <p v-else class="detail">跨应用划词和全局快捷键请在 WAO Mac 版中设置。</p>
    </WaoCard>
    <p v-if="error" role="alert">{{ error }}</p>
    <h2 data-field="collection">自动收录到我的单词本</h2>
    <WaoCard class="group">
      <AiSettingsToggleRow
        v-for="[key, label, description, icon] in rows"
        :key="key"
        :title="label"
        :control-label="'自动收录' + label"
        :description="description"
        :icon="icon"
        :model-value="options[key]"
        @update:model-value="update(key, $event)"
      />
    </WaoCard>
    <p>整句、追问和解释不会自动收录。任何翻译结果都可以手动加入单词本。以上偏好仅保存在本机。</p>
  </section>
</template>
<style scoped>
.lookup-settings {
  color: var(--wao-text);
  font-size: var(--wao-font-body);
}
h1,
h2,
p {
  margin: 0;
}
h1 {
  font-size: var(--wao-font-title);
}
h2 {
  margin: 26px 0 12px;
  font-size: var(--wao-font-section);
}
p {
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
  margin-top: 6px;
  line-height: 1.65;
}
.group {
  display: grid;
  padding: 0 18px;
}
.group > * {
  padding: 16px 0;
}
.group > * + * {
  border-top: 1px solid var(--wao-line);
}
.detail,
.keys {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.detail {
  justify-content: space-between;
}
[role='alert'] {
  color: var(--wao-danger-strong);
}
</style>
