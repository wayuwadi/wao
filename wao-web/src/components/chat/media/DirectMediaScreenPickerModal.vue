<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import { canOpenPrivacySettings, openPrivacySettings } from '@/services/directMediaBridge'
import { useDirectMedia } from '@/stores/directMedia'
import type { DirectMediaScreenSource } from '@/types/directMedia'
import './directMedia.css'

const media = useDirectMedia()
const tab = ref<'display' | 'window'>('display')
const selectedId = ref('')
const gridRef = ref<HTMLElement | null>(null)
const hasMoreBelow = ref(false)
let gridObserver: ResizeObserver | null = null

const peerName = computed(() => media.peers[media.picker.roomId]?.name ?? '对方')
const displays = computed(() => media.picker.sources.filter((item) => item.kind === 'display'))
const windows = computed(() => media.picker.sources.filter((item) => item.kind === 'window'))
const visibleSources = computed(() => (tab.value === 'display' ? displays.value : windows.value))
const twoColumns = computed(() => tab.value === 'display' || visibleSources.value.length <= 2)
const selected = computed(() => media.picker.sources.find((item) => item.id === selectedId.value) ?? null)
const settingsAvailable = computed(() => canOpenPrivacySettings())
const pickerGuideTitle = computed(() => {
  if (media.picker.error === 'failed') return '暂时无法读取屏幕内容'
  if (media.picker.error === 'no-frame') return '没有收到屏幕画面'
  return '需要开启屏幕录制权限'
})
const pickerGuideText = computed(() => {
  if (media.picker.error === 'failed') return '请稍后点击「刷新」重试。'
  if (media.picker.error === 'no-frame') {
    return '启动共享后 3 秒内没有收到画面。请确认「系统设置 → 隐私与安全性 → 屏幕与系统录音」已允许 WAO，再点击「刷新」重新选择共享源。'
  }
  return '请在「系统设置 → 隐私与安全性 → 屏幕与系统录音」中允许 WAO，然后回到这里点击「刷新」。'
})

watch(
  () => media.picker.open,
  (open) => {
    if (!open) return
    tab.value = 'display'
    selectedId.value = ''
  },
)

watch(
  () => media.picker.sources,
  (sources) => {
    if (selectedId.value && !sources.some((item) => item.id === selectedId.value)) selectedId.value = ''
    if (!displays.value.length && windows.value.length) tab.value = 'window'
  },
)

function updateScrollFade() {
  const el = gridRef.value
  if (!el) {
    hasMoreBelow.value = false
    return
  }
  hasMoreBelow.value = el.scrollTop + el.clientHeight < el.scrollHeight - 2
}

function disconnectObserver() {
  gridObserver?.disconnect()
  gridObserver = null
}

watch(gridRef, (el) => {
  disconnectObserver()
  if (el && typeof ResizeObserver !== 'undefined') {
    gridObserver = new ResizeObserver(() => updateScrollFade())
    gridObserver.observe(el)
  }
  void nextTick(updateScrollFade)
})

watch(
  () => [media.picker.open, tab.value, visibleSources.value.length] as const,
  () => {
    void nextTick(updateScrollFade)
  },
)

onBeforeUnmount(disconnectObserver)

function sourceName(source: DirectMediaScreenSource) {
  if (source.kind === 'display') return source.title || '整个屏幕'
  return source.title || source.appName || '应用窗口'
}

function sourceMeta(source: DirectMediaScreenSource) {
  const size = source.width && source.height ? `${source.width}×${source.height}` : ''
  if (source.kind === 'display') return size
  return [source.appName && source.appName !== source.title ? source.appName : '', size].filter(Boolean).join(' · ')
}

function start() {
  if (selected.value) void media.chooseScreenSource(selected.value)
}

function openSettings() {
  void openPrivacySettings('screen')
}
</script>

<template>
  <SettingsDialogShell
    v-if="media.picker.open"
    :title="`选择要共享给${peerName}的内容`"
    description="对方只能看到你选中的屏幕或窗口，共享期间随时可以一键停止"
    icon="ri-computer-line"
    width="720px"
    height="min(524px, calc(100dvh - 48px))"
    :close-disabled="media.busy === 'screen'"
    @close="media.closeScreenPicker()"
  >
    <div class="dm-picker dm-ui" data-testid="dm-screen-picker">
      <div class="dm-picker-toolbar">
        <div class="dm-picker-tabs" role="tablist" aria-label="共享范围">
          <button
            type="button"
            role="tab"
            class="dm-picker-tab"
            :class="{ 'is-active': tab === 'display' }"
            :aria-selected="tab === 'display'"
            data-testid="dm-picker-tab-display"
            @click="tab = 'display'"
          >
            <i class="ri-computer-line" aria-hidden="true" />整个屏幕
            <span class="dm-picker-count">{{ displays.length }}</span>
          </button>
          <button
            type="button"
            role="tab"
            class="dm-picker-tab"
            :class="{ 'is-active': tab === 'window' }"
            :aria-selected="tab === 'window'"
            data-testid="dm-picker-tab-window"
            @click="tab = 'window'"
          >
            <i class="ri-window-line" aria-hidden="true" />应用窗口
            <span class="dm-picker-count">{{ windows.length }}</span>
          </button>
        </div>
        <button
          type="button"
          class="dm-ctl dm-picker-refresh"
          :disabled="media.picker.loading"
          data-testid="dm-picker-refresh"
          @click="media.refreshScreenSources()"
        >
          <i class="ri-refresh-line" aria-hidden="true" />刷新
        </button>
      </div>

      <div v-if="media.picker.loading && !media.picker.sources.length" class="dm-picker-state" aria-busy="true">
        <i class="ri-loader-4-line dm-picker-spin" aria-hidden="true" />
        <span>正在读取可共享的屏幕和窗口…</span>
      </div>
      <div
        v-else-if="media.picker.error === 'denied' || media.picker.error === 'empty' || media.picker.error === 'failed' || media.picker.error === 'no-frame'"
        class="dm-picker-state"
        role="alert"
        data-testid="dm-picker-guide"
      >
        <i class="ri-shield-keyhole-line" aria-hidden="true" />
        <strong>{{ pickerGuideTitle }}</strong>
        <span>{{ pickerGuideText }}</span>
        <div class="dm-picker-guide-actions">
          <WaoButton v-if="settingsAvailable && media.picker.error !== 'failed'" variant="primary" size="small" @click="openSettings">
            打开系统设置
          </WaoButton>
          <WaoButton size="small" @click="media.refreshScreenSources()">刷新</WaoButton>
        </div>
      </div>
      <div v-else-if="!visibleSources.length" class="dm-picker-state">
        <i :class="tab === 'display' ? 'ri-computer-line' : 'ri-window-line'" aria-hidden="true" />
        <span>{{ tab === 'display' ? '没有找到可共享的屏幕' : '没有找到可共享的应用窗口' }}</span>
      </div>
      <div v-else class="dm-picker-grid-wrap" :class="{ 'has-more-below': hasMoreBelow }">
        <div
          ref="gridRef"
          class="dm-picker-grid"
          :class="{ 'is-two-col': twoColumns }"
          role="listbox"
          :aria-label="tab === 'display' ? '屏幕' : '应用窗口'"
          data-testid="dm-picker-grid"
          @scroll="updateScrollFade"
        >
          <button
            v-for="source in visibleSources"
            :key="source.id"
            type="button"
            role="option"
            class="dm-picker-card"
            :class="{ 'is-selected': selectedId === source.id }"
            :aria-selected="selectedId === source.id"
            :data-testid="`dm-picker-source-${source.id}`"
            @click="selectedId = source.id"
            @dblclick="selectedId = source.id; start()"
          >
            <span class="dm-picker-thumb">
              <img v-if="source.thumbnailDataUrl" :src="source.thumbnailDataUrl" alt="" />
              <i v-else :class="source.kind === 'display' ? 'ri-computer-line' : 'ri-window-line'" aria-hidden="true" />
              <span v-if="selectedId === source.id" class="dm-picker-check" aria-hidden="true">
                <i class="ri-check-line" />
              </span>
            </span>
            <span class="dm-picker-name">{{ sourceName(source) }}</span>
            <span v-if="sourceMeta(source)" class="dm-picker-meta">{{ sourceMeta(source) }}</span>
          </button>
        </div>
        <div v-if="hasMoreBelow" class="dm-picker-fade" aria-hidden="true" data-testid="dm-picker-fade" />
      </div>
    </div>
    <template #footer>
      <div class="dm-picker-footer">
        <span class="dm-picker-foot-note">共享默认不包含声音，麦克风保持静音</span>
        <WaoButton :disabled="media.busy === 'screen'" @click="media.closeScreenPicker()">取消</WaoButton>
        <WaoButton
          variant="primary"
          :disabled="!selected"
          :loading="media.busy === 'screen'"
          data-testid="dm-picker-start"
          @click="start"
        >
          开始共享
        </WaoButton>
      </div>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.dm-picker {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-height: 0;
  overflow: hidden;
  padding: 16px 26px 0;
}

.dm-picker-toolbar {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.dm-ui .dm-picker-toolbar > button.dm-picker-refresh[type='button'] {
  min-height: 34px;
  padding: 0 12px;
}

.dm-picker-tabs {
  display: inline-flex;
  gap: 2px;
  padding: 3px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-segment-track);
}

.dm-ui .dm-picker-tabs > button.dm-picker-tab[type='button'] {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 30px;
  padding: 0 14px;
  border: 0;
  border-radius: var(--wao-radius-control-inner);
  background: transparent;
  color: var(--wao-text-2);
  font-family: inherit;
  font-size: var(--wao-font-help);
  font-weight: 500;
  cursor: pointer;
}

.dm-ui .dm-picker-tabs > button.dm-picker-tab.is-active[type='button'] {
  background: var(--wao-segment-active);
  color: var(--wao-text);
  font-weight: 600;
  box-shadow: var(--wao-shadow-card-hover);
}

.dm-ui .dm-picker-tabs > button.dm-picker-tab[type='button']:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}

.dm-picker-count {
  min-width: 18px;
  padding: 0 5px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  text-align: center;
}

.dm-picker-tab.is-active .dm-picker-count {
  background: var(--wao-bg-sub-2);
  color: var(--wao-text-2);
}

.dm-picker-grid-wrap {
  position: relative;
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.dm-picker-grid {
  flex: 1;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  align-content: start;
  gap: 12px;
  min-height: 0;
  overflow-y: auto;
  padding-bottom: 16px;
}

.dm-picker-grid.is-two-col {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.dm-picker-grid.is-two-col .dm-picker-thumb {
  aspect-ratio: 16 / 9;
}

.dm-picker-fade {
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  height: 28px;
  pointer-events: none;
  background: linear-gradient(to bottom, transparent, var(--wao-bg-card));
}

.dm-ui .dm-picker-grid > button.dm-picker-card[type='button'] {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 4px;
  min-width: 0;
  padding: 8px 8px 10px;
  border: 1.5px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  transition:
    border-color 0.16s ease,
    background-color 0.16s ease;
}

.dm-ui .dm-picker-grid > button.dm-picker-card[type='button']:hover {
  border-color: var(--wao-line-strong);
  background: var(--wao-bg-hover);
}

.dm-ui .dm-picker-grid > button.dm-picker-card.is-selected[type='button'] {
  border-color: var(--wao-primary);
  background: var(--wao-primary-tint);
}

.dm-ui .dm-picker-grid > button.dm-picker-card[type='button']:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}

.dm-picker-thumb {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  aspect-ratio: 16 / 10;
  margin-bottom: 4px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-dm-thumb-bg);
  color: var(--wao-text-3);
  font-size: var(--wao-font-stat);
}

.dm-picker-thumb > img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.dm-picker-check {
  position: absolute;
  top: 6px;
  right: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: var(--wao-primary);
  color: var(--wao-on-primary);
  font-size: var(--wao-font-help);
}

.dm-picker-name {
  overflow: hidden;
  font-size: var(--wao-font-help);
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dm-picker-meta {
  overflow: hidden;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dm-picker-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 240px;
  padding: 24px;
  border: 1px dashed var(--wao-line-control);
  border-radius: var(--wao-radius-card);
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
  text-align: center;
}

.dm-picker-state > i {
  color: var(--wao-text-3);
  font-size: var(--wao-font-stat);
}

.dm-picker-state > strong {
  color: var(--wao-text);
  font-size: var(--wao-font-body);
  font-weight: 600;
}

.dm-picker-state > span {
  max-width: 420px;
}

.dm-picker-guide-actions {
  display: inline-flex;
  gap: 8px;
  margin-top: 4px;
}

.dm-picker-spin {
  animation: dmPickerSpin 1s linear infinite;
}

@keyframes dmPickerSpin {
  to {
    transform: rotate(360deg);
  }
}

.dm-picker-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  width: 100%;
}

.dm-picker-foot-note {
  margin-right: auto;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

@media (max-width: 650px) {
  .dm-picker {
    padding: 14px 16px 0;
  }
}

@media (max-width: 560px) {
  .dm-picker-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .dm-picker-foot-note {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .dm-picker-spin {
    animation: none;
  }
}
</style>
